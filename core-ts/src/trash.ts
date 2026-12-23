/* The Linux trash: the freedesktop.org Trash specification 1.0, for one file or
 * folder at a time.
 *
 * A trashed item is two files: `files/<name>`, the item itself, and
 * `info/<name>.trashinfo`, which says where it came from. An item goes to the
 * trash of the disk it is on, so that trashing is a rename and not a copy. */

import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { copyWhole, isUnchanged, syncFolder } from './copy-file.ts'
import { errnoName, orIo, quietly, VaultError } from './error.ts'
import { withRegular } from './read.ts'
import { joinBytes, removeTree } from './remove-tree.ts'
import { lstatIfAny } from './self-writes.ts'

const BIGINT = { bigint: true } as const
const S_ISVTX = 0o1000
/** For a folder of the trash: the notes in it are nobody else's business. */
const PRIVATE = 0o700

/** Throws an Error whose message a person can read. The item is then still where
 *  it was and nothing is in the trash, with one exception, which the message
 *  names: a full copy is in the trash, and the original could only be deleted in
 *  part or not at all. */
export function trashOnLinux(abs: string): void {
  trashWithMounts(abs, mountPoints())
}

/** `mounts` is every mount point, so a test can call a folder a mounted disk. */
export function trashWithMounts(abs: string, mounts: readonly string[]): void {
  /* The folder is resolved and the item is not: a symlink is trashed itself. */
  const parent = dirname(abs)
  const item = join(orIo(parent, () => realpathSync.native(parent)), basename(abs))
  const home = resolveExistingPart(homeTrash())

  const disk = diskOf(item, mounts)
  /* Its trash would be a folder in itself. */
  if (disk === item) throw new Error('it is a disk of its own, and only what is on it can be trashed')
  moveInto(disk === diskOf(home, mounts) ? home : trashOnDisk(disk), item)
}

/* ── which trash ──────────────────────────────────────────────────────────── */

/** A relative path depends on where the app was started. The XDG specification
 *  says to ignore one. */
function homeTrash(): string {
  const { XDG_DATA_HOME = '', HOME = '' } = process.env
  if (isAbsolute(XDG_DATA_HOME)) return join(XDG_DATA_HOME, 'Trash')
  if (isAbsolute(HOME)) return join(HOME, '.local/share/Trash')
  throw new Error('neither XDG_DATA_HOME nor HOME is a full path, so there is no trash folder')
}

/** The real path of something that may not exist yet. */
function resolveExistingPart(path: string): string {
  const missing: string[] = []
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), ...missing)
    } catch (e) {
      if (errnoName(e) !== 'ENOENT' || dirname(at) === at) throw VaultError.io(at, e)
      missing.unshift(basename(at))
    }
  }
}

/** The trash at the top of a disk that is not the home folder's: a shared
 *  `.Trash/<uid>` if an administrator made one, or our own `.Trash-<uid>`. */
function trashOnDisk(top: string): string {
  const uid = String(process.getuid?.())
  const shared = join(top, '.Trash')
  if (isFolder(shared)) {
    /* Without the sticky bit, or through a symlink, another user could take
     * what is put there. */
    const st = orIo(shared, () => lstatSync(shared))
    const mine = join(shared, uid)
    if (!st.isSymbolicLink() && (st.mode & S_ISVTX) !== 0 && isFolder(mine)) return mine
  }
  const own = join(top, `.Trash-${uid}`)
  if (!isFolder(own)) orIo(own, () => mkdirSync(own, PRIVATE))
  return own
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function diskOf(path: string, mounts: readonly string[]): string {
  let best = '/'
  for (const mount of mounts) {
    const holds = path === mount || path.startsWith(`${mount}/`)
    if (holds && mount.length > best.length) best = mount
  }
  return best
}

function mountPoints(): string[] {
  let table: string
  try {
    table = readFileSync('/proc/mounts', 'utf8')
  } catch {
    table = orIo('/etc/mtab', () => readFileSync('/etc/mtab', 'utf8'))
  }
  const mounts = parseMounts(table)
  if (mounts.length === 0) throw new Error('the list of mounted disks is empty')
  return mounts
}

/** The second field of each line, where a space, a tab, a newline and a
 *  backslash are written as `\040` and so on. */
export function parseMounts(table: string): string[] {
  return table.split('\n').flatMap((line) => {
    const mount = line.startsWith('#') ? undefined : line.trim().split(/[ \t]+/)[1]
    if (mount === undefined) return []
    return [mount.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)))]
  })
}

/* ── the move ─────────────────────────────────────────────────────────────── */

function moveInto(trash: string, item: string): void {
  const files = join(trash, 'files')
  const infos = join(trash, 'info')
  for (const dir of [files, infos]) {
    orIo(dir, () => mkdirSync(dir, { recursive: true, mode: PRIVATE }))
  }
  const { inTrash, record } = claimName(files, infos, basename(item))
  try {
    /* Before the move, so there is never an item in the trash that nobody can
     * put back. */
    orIo(record, () => writeFileSync(record, recordOf(item), { flush: true }))
    if (renamed(item, inTrash)) return
    copyToTrash(item, inTrash)
  } catch (e) {
    quietly(() => unlinkSync(record))
    throw e
  }
  /* The trash holds all of it now, so from here on the record stays. */
  try {
    removeTree(item)
  } catch (e) {
    const { message } = VaultError.io(item, e)
    throw new Error(`a full copy is in the Trash, but the original could not be deleted: ${message}`)
  }
}

/** The first name that is free, held by an empty record. Every program makes the
 *  record first and refuses one that exists, so nobody else takes the name now.
 *  An item can also be there without a record; it is not replaced either. */
function claimName(files: string, infos: string, name: string): { inTrash: string; record: string } {
  for (let n = 1; ; n++) {
    const free = n === 1 ? name : `${name}.${n}`
    const inTrash = join(files, free)
    const record = join(infos, `${free}.trashinfo`)
    if (orIo(inTrash, () => lstatIfAny(inTrash)) !== undefined) continue
    try {
      closeSync(openSync(record, 'wx'))
      return { inTrash, record }
    } catch (e) {
      if (errnoName(e) !== 'EEXIST') throw VaultError.io(record, e)
    }
  }
}

function recordOf(item: string): string {
  return `[Trash Info]\nPath=${encodePath(item)}\nDeletionDate=${localTime(new Date())}\n`
}

/** Every byte but the unreserved ones, which is stricter than
 *  `encodeURIComponent`. */
export function encodePath(path: string): string {
  let out = ''
  for (const byte of Buffer.from(path)) {
    const c = String.fromCharCode(byte)
    out += /[A-Za-z0-9\-._~/]/.test(c) ? c : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}

/** `YYYY-MM-DDThh:mm:ss` in local time, as the specification wants. */
function localTime(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
  return `${date}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

/** `false` when the two are on different disks after all: the mount table does not
 *  list every border, a btrfs subvolume for one. */
function renamed(src: string, dst: string): boolean {
  try {
    renameSync(src, dst)
    return true
  } catch (e) {
    if (errnoName(e) === 'EXDEV') return false
    throw VaultError.io(src, e)
  }
}

/** Every entry that has a copy in the trash, as it was just before. It is added as
 *  soon as the copy exists, so that one that fails halfway is known to be ours. */
type Copied = { path: Buffer; before: BigIntStats }[]

/** All of it, or nothing. Every file is flushed by itself, which takes about 3 s
 *  for 1,000 notes; `renamed` says how rarely that is needed. */
function copyToTrash(item: string, inTrash: string): void {
  const copied: Copied = []
  try {
    copyEntry(Buffer.from(item), Buffer.from(inTrash), copied)
    orIo(inTrash, () => syncFolder(dirname(inTrash)))
    /* A big folder takes a while. A note that was saved or added there after its
     * turn would now be deleted without a copy. */
    for (const { path, before } of copied) orIo(path, () => requireUnchanged(path, before))
  } catch (e) {
    /* With nothing copied, whatever is there was put there by somebody else. */
    if (copied.length > 0) quietly(() => removeTree(inTrash))
    throw e
  }
}

function requireUnchanged(path: Buffer, before: BigIntStats): void {
  if (!isUnchanged(before, lstatSync(path, BIGINT))) {
    throw new Error('it changed while it was being copied')
  }
}

/** Not for a pipe or a device: opening one can wait for ever. */
function copyEntry(src: Buffer, dst: Buffer, copied: Copied): void {
  const before = orIo(src, () => lstatSync(src, BIGINT))
  if (before.isDirectory()) copyFolder(src, dst, before, copied)
  else if (before.isFile()) copyFile(src, dst, copied)
  else if (before.isSymbolicLink()) copyLink(src, dst, before, copied)
  else throw VaultError.io(src.toString(), new Error('it is not a file, a folder or a link'))
}

function copyFolder(src: Buffer, dst: Buffer, before: BigIntStats, copied: Copied): void {
  /* As private as the original, but the copy has to be filled and, if that
   * fails, emptied again. */
  orIo(dst, () => mkdirSync(dst, (Number(before.mode) & 0o777) | PRIVATE))
  copied.push({ path: src, before })
  for (const name of orIo(src, () => readdirSync(src, 'buffer'))) {
    copyEntry(joinBytes(src, name), joinBytes(dst, name), copied)
  }
  orIo(dst, () => syncFolder(dst))
}

function copyFile(src: Buffer, dst: Buffer, copied: Copied): void {
  withRegular(src, src.toString(), (input, before) => {
    const output = orIo(dst, () => openSync(dst, 'wx', 0o600))
    copied.push({ path: src, before })
    try {
      copyWhole({ fd: input, path: src, before }, { fd: output, path: dst })
    } finally {
      closeSync(output)
    }
  })
}

function copyLink(src: Buffer, dst: Buffer, before: BigIntStats, copied: Copied): void {
  const target = orIo(src, () => readlinkSync(src, 'buffer'))
  orIo(dst, () => symlinkSync(target, dst))
  copied.push({ path: src, before })
}
