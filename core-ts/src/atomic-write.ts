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
import type { SpawnSyncOptions } from 'node:child_process'
import {
  closeSync,
  fchmodSync,
  fdatasyncSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { basename, dirname } from 'node:path'

import type { WriteReceipt } from '../../src/ipc.d'
import { VaultError, errnoName } from './error.ts'
import { MAX_NOTE_BYTES, denormalise } from './note-frame.ts'
import type { WriteArgs } from './note-frame.ts'
import { openRegular } from './read.ts'
import { lstatOrUndefined, mtimeMs } from './self-writes.ts'
import type { SelfWrites } from './self-writes.ts'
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
  /** Give the new file the old one's extended attributes. */
  keepAttributes: boolean
  selfWrites: SelfWrites
}

/** Replace `abs`, or create it. No conflict check: this is for `state.json`.
 *  `priorMode` null means a new file. */
export function atomicWrite(
  abs: string,
  bytes: Uint8Array,
  priorMode: number | null
): BigIntStats {
  return replaceFile(abs, bytes, priorMode, undefined)
}

/** Save a note. `body` is what the editor holds: no BOM, LF line endings. */
export function writeNote(
  abs: string,
  args: WriteArgs,
  body: Uint8Array,
  selfWrites: SelfWrites
): WriteReceipt {
  const { rel } = args
  const existing = lstatOrUndefined(abs)
  if (existing?.isDirectory()) throw VaultError.notADirectory(rel)
  if (existing !== undefined && args.baseMtimeMs !== null) {
    const disk = mtimeMs(existing)
    if (disk !== args.baseMtimeMs) throw VaultError.conflict(rel, disk)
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
  const st = replaceFile(abs, bytes, replaced ? Number(replaced.mode & 0o7777n) : null, {
    rel,
    expected:
      existing === undefined ? 'absent' : args.baseMtimeMs === null ? 'present' : existing,
    keepAttributes: replaced !== undefined,
    selfWrites,
  })
  /* The same fingerprint again: a burst of saves keeps it from expiring. */
  selfWrites.recordExisting(abs, st)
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

  const { tmp, fd } = createTemp(dir, name)
  let renamed = false
  try {
    const st = fillTemp(tmp, fd, bytes, priorMode, note?.keepAttributes ? abs : undefined)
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
    syncDir(dir)
    return st
  } finally {
    if (!renamed) bestEffort(() => unlinkSync(tmp))
  }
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
  attributesFrom: string | undefined
): BigIntStats {
  return orIo(tmp, () => {
    try {
      if (attributesFrom !== undefined) {
        /* First, because on macOS this also copies the old text and time. */
        copyAttributes(attributesFrom, tmp, fd)
        ftruncateSync(fd, 0)
      }
      writeFileSync(fd, bytes)
      fdatasyncSync(fd)
      /* The rename replaces the file, so its permissions have to be put back.
       * An ACL copied above survives this: its mask is the same group bits. */
      fchmodSync(fd, priorMode ?? NEW_FILE_MODE)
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
  if (expected !== 'present' && !sameFile(expected, now)) {
    throw VaultError.conflict(rel, mtimeMs(now))
  }
}

/** A replaced file has another inode, an edited one another time or size. Not
 *  ctime: macOS changes it when only an attribute does. */
function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.size === b.size
}

/** On Linux the rename is only durable once the folder is flushed too. */
function syncDir(dir: string): void {
  if (process.platform !== 'linux') return
  bestEffort(() => {
    const fd = openSync(dir, 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  })
}

/* The rename also drops what is attached to the old file: Finder tags on macOS,
 * `user.*` attributes and the ACL on Linux. Node cannot read those, so `cp`
 * copies them. A failure is ignored: metadata must never stop a save. */

/** The empty environment matters on macOS: a COMMAND_MODE of `legacy` makes `cp`
 *  delete the destination and create another file in its place. */
const CP_OPTIONS: SpawnSyncOptions = { env: {}, timeout: 5_000, killSignal: 'SIGKILL' }

function copyAttributes(src: string, tmp: string, fd: number): void {
  if (process.platform === 'linux') bestEffort(() => copyAttributesLinux(src, fd))
  else if (process.platform === 'darwin') copyAttributesMac(src, tmp, fd)
}

/** Both files go to `cp` as open handles, so nothing swapped in at either path
 *  can be read or written. */
function copyAttributesLinux(src: string, fd: number): void {
  const source = openRegular(src).fd
  try {
    spawnSync(
      '/usr/bin/cp',
      ['--attributes-only', '--preserve=mode,xattr', '/proc/self/fd/3', '/proc/self/fd/4'],
      { ...CP_OPTIONS, stdio: ['ignore', 'ignore', 'ignore', source, fd] }
    )
  } finally {
    closeSync(source)
  }
}

/** Without `-p`: that would also copy a locked file's lock, and the new file
 *  could then be neither written nor deleted. */
function copyAttributesMac(src: string, tmp: string, fd: number): void {
  bestEffort(() => spawnSync('/bin/cp', [src, tmp], { ...CP_OPTIONS, stdio: 'ignore' }))
  /* If `tmp` were no longer the file we write to, the rename would put the old
   * text back and report a successful save. */
  if (lstatSync(tmp, { bigint: true }).ino !== fstatSync(fd, { bigint: true }).ino) {
    throw new Error('the temporary file was replaced')
  }
}

function orIo<R>(path: string, op: () => R): R {
  try {
    return op()
  } catch (e) {
    throw VaultError.io(path, e)
  }
}

function bestEffort(op: () => void): void {
  try {
    op()
  } catch {
    /* Ignored on purpose; see the caller. */
  }
}
