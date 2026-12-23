/* The Linux trash: the freedesktop.org Trash specification 1.0, for one file or
 * folder at a time.
 *
 * A trashed item is two files: `files/<name>`, the item itself, and
 * `info/<name>.trashinfo`, which says where it came from. An item goes to the
 * trash of the disk it is on, so that trashing is a rename and not a copy. */

import {
  closeSync,
  copyFileSync,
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
import type { Dirent } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { errnoName, osError } from './error.ts'
import { joinBytes, removeTree } from './remove-tree.ts'

const S_ISVTX = 0o1000

/** Throws an Error whose message a person can read. The item is then still
 *  where it was. */
export function trashOnLinux(abs: string): void {
  trashWithMounts(abs, mountPoints())
}

/** `mounts` is every mount point, so a test can call a folder a mounted disk. */
export function trashWithMounts(abs: string, mounts: readonly string[]): void {
  /* The folder is resolved and the item is not: a symlink is trashed itself. */
  const parent = dirname(abs)
  const item = join(naming(parent, () => realpathSync.native(parent)), basename(abs))
  const home = resolveExistingPart(homeTrash())

  const disk = diskOf(item, mounts)
  moveInto(disk === diskOf(home, mounts) ? home : trashOnDisk(disk), item)
}

/* ── which trash ──────────────────────────────────────────────────────────── */

function homeTrash(): string {
  const { XDG_DATA_HOME, HOME } = process.env
  if (XDG_DATA_HOME) return join(XDG_DATA_HOME, 'Trash')
  if (HOME) return join(HOME, '.local/share/Trash')
  throw new Error('neither XDG_DATA_HOME nor HOME is set, so there is no trash folder')
}

/** The real path of something that may not exist yet. */
function resolveExistingPart(path: string): string {
  const missing: string[] = []
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), ...missing)
    } catch (e) {
      if (errnoName(e) !== 'ENOENT' || dirname(at) === at) throw explain(at, e)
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
    const st = naming(shared, () => lstatSync(shared))
    const mine = join(shared, uid)
    if (!st.isSymbolicLink() && (st.mode & S_ISVTX) !== 0 && isFolder(mine)) return mine
  }
  const own = join(top, `.Trash-${uid}`)
  if (!isFolder(own)) naming(own, () => mkdirSync(own))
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
    table = naming('/etc/mtab', () => readFileSync('/etc/mtab', 'utf8'))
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
  naming(files, () => mkdirSync(files, { recursive: true }))
  naming(infos, () => mkdirSync(infos, { recursive: true }))

  const name = basename(item)
  for (let n = 1; ; n++) {
    const inTrash = n === 1 ? name : `${name}.${n}`
    const info = join(infos, `${inTrash}.trashinfo`)
    try {
      writeInfo(info, item)
    } catch (e) {
      if (isTaken(e)) continue
      throw e
    }
    try {
      moveWithoutReplacing(item, join(files, inTrash))
      return
    } catch (e) {
      try {
        unlinkSync(info)
      } catch {
        /* The first error is the one worth telling. */
      }
      if (!isTaken(e)) throw e
    }
  }
}

/** Before the move, so there is never an item in the trash that nobody can put
 *  back. */
function writeInfo(info: string, item: string): void {
  const text = `[Trash Info]\nPath=${encodePath(item)}\nDeletionDate=${localTime(new Date())}\n`
  naming(info, () => writeFileSync(info, text, { flag: 'wx' }))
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

/** A rename replaces what is at the destination, so the name is first claimed
 *  with an empty file or folder that fails if anything is there. */
function moveWithoutReplacing(src: string, dst: string): void {
  const st = naming(src, () => lstatSync(src))
  naming(dst, () => {
    if (st.isDirectory()) mkdirSync(dst)
    else closeSync(openSync(dst, 'wx'))
  })
  try {
    renameSync(src, dst)
    return
  } catch (e) {
    if (errnoName(e) !== 'EXDEV') throw explain(src, e)
  }
  /* The mount table did not say so, but it is another disk. The original goes
   * only when the whole copy is there. */
  if (st.isDirectory()) {
    copyTree(Buffer.from(src), Buffer.from(dst))
    naming(src, () => removeTree(src))
  } else {
    copyRegular(st.isFile(), src, dst)
    naming(src, () => unlinkSync(src))
  }
}

function copyTree(src: Buffer, dst: Buffer): void {
  naming(dst, () => mkdirSync(dst, { recursive: true }))
  const entries: Dirent<Buffer>[] = naming(src, () =>
    readdirSync(src, { withFileTypes: true, encoding: 'buffer' })
  )
  for (const entry of entries) {
    const from = joinBytes(src, entry.name)
    const to = joinBytes(dst, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else if (entry.isSymbolicLink()) {
      naming(from, () => symlinkSync(readlinkSync(from, 'buffer'), to))
    } else copyRegular(entry.isFile(), from, to)
  }
}

/** Opening a pipe to copy it would wait for a writer that may never come. */
function copyRegular(isFile: boolean, src: string | Buffer, dst: string | Buffer): void {
  naming(src, () => {
    if (!isFile) throw new Error('it is not a regular file')
    copyFileSync(src, dst)
  })
}

/* ── errors ───────────────────────────────────────────────────────────────── */

function explain(path: string | Buffer, e: unknown): Error {
  return new Error(`“${path.toString()}”: ${osError(e).message}`, { cause: e })
}

function naming<T>(path: string | Buffer, run: () => T): T {
  try {
    return run()
  } catch (e) {
    throw explain(path, e)
  }
}

function isTaken(e: unknown): boolean {
  return e instanceof Error && errnoName(e.cause) === 'EEXIST'
}
