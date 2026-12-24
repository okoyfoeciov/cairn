/* Saving a file so that it is always whole: the old bytes or the new ones,
 * never a mix and never nothing (CONTRACT §7.1 rule 2).
 *
 *  - A save never creates a note unless `create` says so. Otherwise an autosave
 *    that fires after a delete would bring the note back.
 *  - Nothing is silently overwritten: a note that changed since it was read is a
 *    `conflict`, looked for before the work and again just before the rename.
 *  - The bytes are written beside the note, flushed to the disk, then renamed
 *    over it. The rename is the only moment the note changes.
 *
 * All of it is synchronous. An `await` anywhere in here would let a second save
 * pass its conflict check before the first one lands. */

import { spawnSync } from 'node:child_process'
import {
  closeSync,
  fchmodSync,
  fdatasyncSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  renameSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { basename, dirname } from 'node:path'

import type { WriteReceipt } from '../../src/ipc-types.ts'
import { forGroup, inFolder, isUnchanged, withoutGroup, writeAll } from './copy-file.ts'
import { closeQuietly, errnoName, orIo, osError, quietly, VaultError } from './error.ts'
import { HandedOut } from './handed-out.ts'
import { log } from './log.ts'
import { MAX_NOTE_BYTES, denormalise } from './note-frame.ts'
import type { WriteArgs } from './note-frame.ts'
import { openRegular } from './read.ts'
import { isSecretHead } from './secret-head.ts'
import type { SelfWrites } from './self-writes.ts'
import { lstatOrUndefined, mtimeMs } from './stat.ts'
import { tempPath } from './temp-names.ts'

const NEW_FILE_MODE = 0o644
const TEMP_NAME_TRIES = 8

/** For tests: called once, then cleared. `beforeRecheck` runs when the new file
 *  is complete and the note has not been looked at again yet. */
export const seams: {
  beforeRecheck?: ((abs: string) => void) | undefined
  afterRename?: ((abs: string) => void) | undefined
} = {}

function runSeam(name: keyof typeof seams, abs: string): void {
  const f = seams[name]
  seams[name] = undefined
  f?.(abs)
}

/** What must be at the note's path just before the rename. Writing and flushing
 *  take milliseconds, in which another program can save, delete or create it.
 *
 *  - `absent`: Save As. Nothing may have taken the name.
 *  - `present`: "Keep mine". Any content is overwritten, but a note somebody
 *    just deleted stays deleted.
 *  - the metadata from the conflict check: still exactly that file. */
type Expected = 'absent' | 'present' | BigIntStats

/** The parts of a save that only a note needs; `state.json` has none of them. */
interface NoteSave {
  rel: string
  expected: Expected
  attributes: Attributes
  /** The group of the file that is replaced. */
  gid: number | undefined
  selfWrites: SelfWrites
}

/** Of the file that is replaced. `lose`: no program can be started now that would
 *  copy them. */
type Attributes = 'none' | 'keep' | 'lose'

/** Replace `abs`, or create it. No conflict check: this is for `state.json`.
 *  `priorMode` null means a new file. */
export function atomicWrite(
  abs: string,
  bytes: Uint8Array,
  priorMode: number | null
): BigIntStats {
  return replaceFile(abs, bytes, priorMode, undefined)
}

/** Save a note. `body` is what the editor holds: no BOM, LF line endings.
 *  `mayStartPrograms`: see `CoreHost`. Without it the note loses its attributes. */
export function writeNote(
  abs: string,
  args: WriteArgs,
  body: Uint8Array,
  selfWrites: SelfWrites,
  mayStartPrograms = true,
  handedOut = new HandedOut()
): WriteReceipt {
  const { rel } = args
  const existing = lstatOrUndefined(abs)
  if (existing?.isDirectory()) throw VaultError.notADirectory(rel)
  if (existing !== undefined && args.baseMtimeMs !== null) {
    if (!handedOut.isStill(abs, args.baseMtimeMs, existing)) {
      throw VaultError.conflict(rel, mtimeMs(existing))
    }
  }
  if (!args.create && existing === undefined) throw VaultError.notFound(rel)
  if (args.create && existing !== undefined) throw VaultError.alreadyExists(rel)

  /* The limit is on the bytes that land on the disk. Without it the app could
   * save a note that it then refuses to open. */
  const bytes = denormalise(body, args.flags)
  if (bytes.length > MAX_NOTE_BYTES) {
    throw VaultError.tooLarge(rel, bytes.length, MAX_NOTE_BYTES)
  }

  /* Only from a regular file. A symlink's own mode is 0777, which would leave
   * the note writable by everybody. */
  const replaced = existing?.isFile() ? existing : undefined
  let mode = replaced ? Number(replaced.mode & 0o7777n) : NEW_FILE_MODE
  /* A note that has text already keeps the rights that somebody gave it. */
  const isFirstText = replaced === undefined || replaced.size === 0n
  if (isFirstText && isSecretHead(bytes)) mode &= 0o600
  const st = replaceFile(abs, bytes, mode, {
    rel,
    expected:
      existing === undefined ? 'absent' : args.baseMtimeMs === null ? 'present' : existing,
    attributes: replaced === undefined ? 'none' : mayStartPrograms ? 'keep' : 'lose',
    gid: replaced && Number(replaced.gid),
    selfWrites,
  })
  /* The same fingerprint again: a burst of saves keeps it from expiring. */
  selfWrites.recordExisting(abs, st)
  handedOut.record(abs, st)
  return { mtimeMs: mtimeMs(st), size: Number(st.size) }
}

/** The metadata returned is of OUR bytes, taken before the rename. Looking at
 *  `abs` afterwards could describe another program's file, and the editor would
 *  then take that file's time as its base and overwrite it on the next save. */
function replaceFile(
  abs: string,
  bytes: Uint8Array,
  priorMode: number | null,
  note: NoteSave | undefined
): BigIntStats {
  const dir = dirname(abs)
  const name = basename(abs)
  if (name === '') throw VaultError.invalidPath(abs, 'the path has no parent directory')

  return inFolder(dir, (folder) => {
    const { tmp, fd } = createTemp(dir, name)
    let renamed = false
    try {
      const st = fillTemp(tmp, fd, bytes, priorMode, abs, note)
      runSeam('beforeRecheck', abs)
      if (note !== undefined) {
        recheck(abs, note)
        /* Before the rename, because the event for it can arrive at once. After
         * the recheck, so that a refused save leaves nothing behind. */
        note.selfWrites.recordExisting(abs, st)
      }
      orIo(abs, () => renameSync(tmp, abs))
      renamed = true
      runSeam('afterRename', abs)
      /* The save has landed, so nothing after it may call it a failure. */
      quietly(() => folder.sync())
      return st
    } finally {
      if (!renamed) folder.drop(basename(tmp))
    }
  })
}

/** A new empty file that nobody else has: the open fails if the name is taken. */
function createTemp(dir: string, name: string): { tmp: string; fd: number } {
  for (let left = TEMP_NAME_TRIES - 1; ; left--) {
    const tmp = tempPath(dir, name)
    try {
      return { tmp, fd: openSync(tmp, 'wx', 0o600) }
    } catch (e) {
      if (errnoName(e) !== 'EEXIST' || left === 0) throw VaultError.io(dir, e)
    }
  }
}

/** Everything the new file needs before it can take the note's place. Closes
 *  `fd`. */
function fillTemp(
  tmp: string,
  fd: number,
  bytes: Uint8Array,
  priorMode: number | null,
  old: string,
  note: NoteSave | undefined
): BigIntStats {
  return orIo(tmp, () => {
    let mode = priorMode ?? NEW_FILE_MODE
    try {
      if (note?.attributes === 'keep') {
        /* First, because on macOS this also copies the old text and time. */
        if (!copyAttributes(old, tmp, fd)) mode = withoutAclMask(mode)
        ftruncateSync(fd, 0)
      } else if (note?.attributes === 'lose') {
        tellLost('another disk does not answer')
        /* On macOS an ACL is not part of the mode. */
        if (process.platform !== 'darwin') mode = withoutAclMask(mode)
      }
      if (note?.gid !== undefined) {
        const allowed = forGroup(fd, note.gid, mode)
        /* Before the text is in it: the attributes brought the old rights along. */
        if (allowed !== mode) fchmodSync(fd, allowed)
        mode = allowed
      }
      writeAll(fd, bytes)
      fdatasyncSync(fd)
      /* The rename replaces the file, so its permissions have to be put back. The
       * last step, because a new group and new text take some of them away. An ACL
       * copied above survives this: its mask is the same group bits. */
      fchmodSync(fd, mode)
    } finally {
      closeSync(fd)
    }
    return lstatSync(tmp, { bigint: true })
  })
}

function recheck(abs: string, { rel, expected }: NoteSave): void {
  let now: BigIntStats | undefined
  try {
    now = lstatSync(abs, { bigint: true })
  } catch (e) {
    if (errnoName(e) !== 'ENOENT') throw VaultError.io(rel, e)
  }
  if (expected === 'absent') {
    if (now !== undefined) throw VaultError.alreadyExists(rel)
    return
  }
  if (now === undefined) throw VaultError.notFound(rel)
  if (expected !== 'present' && !isUnchanged(expected, now)) {
    throw VaultError.conflict(rel, mtimeMs(now))
  }
}

/* The rename also drops what is attached to the old file: Finder tags on macOS,
 * `user.*` attributes and the ACL on Linux. Node cannot read those, so `cp`
 * copies them. When that fails the save goes on: metadata must never stop it. */

/** `false` when the new file may be without the ACL that the old one had. */
function copyAttributes(src: string, tmp: string, fd: number): boolean {
  if (process.platform === 'darwin') {
    copyAttributesMac(src, tmp, fd)
    /* An ACL is not part of the mode there. */
    return true
  }
  return copyAttributesLinux(src, fd)
}

/** Both files go to `cp` as open handles, so nothing swapped in at either path
 *  can be read or written. */
function copyAttributesLinux(src: string, fd: number): boolean {
  let source: number
  try {
    source = openRegular(src).fd
  } catch (e) {
    tellLost(osError(e).message)
    return false
  }
  const copy = (what: string): number | null =>
    runCp(
      '/usr/bin/cp',
      ['--attributes-only', `--preserve=${what}`, '/proc/self/fd/3', '/proc/self/fd/4'],
      [source, fd]
    )
  try {
    const status = copy('mode,xattr')
    if (status === 0) return true
    /* One attribute that cannot be stored fails the whole command. The ACL,
     * which `mode` includes, is worth a second try without them. After a `cp`
     * that hung, a second one would only hold up the save again. */
    return status !== null && copy('mode') === 0
  } finally {
    closeQuietly(source)
  }
}

/** Without `-p`: that would also copy a locked file's lock, and the new file
 *  could then be neither written nor deleted. */
function copyAttributesMac(src: string, tmp: string, fd: number): void {
  runCp('/bin/cp', [src, tmp], [])
  /* If `tmp` were no longer the file we write to, the rename would put the old
   * text back and report a successful save. */
  if (lstatSync(tmp, { bigint: true }).ino !== fstatSync(fd, { bigint: true }).ino) {
    throw new Error('the temporary file was replaced')
  }
}

const CP_LIMIT_MS = 5_000
/** After a `cp` that hung. The next one would hang as well, and every command waits
 *  for a save. */
const CP_REST_MS = 5 * 60_000
/** On the clock of `performance.now()`. Tests set it back. */
export const cpRest = { until: 0 }

/** Returns the exit status, or `null` when `cp` was stopped or never started.
 *
 *  `handles` are 3, 4 and so on in the child. The empty environment matters on
 *  macOS: a COMMAND_MODE of `legacy` makes `cp` delete the destination and create
 *  another file in its place. */
function runCp(cp: string, args: string[], handles: number[]): number | null {
  if (performance.now() < cpRest.until) return null
  const { status, signal, error, stderr } = spawnSync(cp, args, {
    env: {},
    timeout: CP_LIMIT_MS,
    killSignal: 'SIGKILL',
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe', ...handles],
  })
  if (errnoName(error) === 'ETIMEDOUT') cpRest.until = performance.now() + CP_REST_MS
  if (error !== undefined) tellLost(error.message)
  else if (status !== 0) {
    /* A `cp` that got paths would name the note in its own words. */
    const words = handles.length > 0 ? stderr.trim() : ''
    tellLost(words || `cp ended with ${signal ?? status}`)
  }
  return status
}

let told = false

/** Once per run: on such a machine it happens on every save. */
function tellLost(reason: string): void {
  if (told) return
  told = true
  const line = reason.replaceAll('\n', ' ')
  log(`a save may lose attributes or the ACL of a note: ${line}`)
}

/** The group bits of a file with an ACL are its mask, which looks the same as real
 *  group rights. */
const withoutAclMask = withoutGroup
