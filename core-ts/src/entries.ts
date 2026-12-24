/* Every change to the vault except saving a note: create, rename, move, import,
 * delete (CONTRACT §7.1, §7.3 cases 3, 6, 10 and 11).
 *
 * Paths are absolute and already resolved through the tree, which is what keeps
 * them inside the vault. A NAME is checked here.
 *
 * Nothing is ever replaced: a name somebody typed that is taken is refused, and
 * a move or an import takes the next free one. Each function records what it did
 * in `sw`, so the watcher does not report it as somebody else's change. */

import { spawn } from 'node:child_process'
import {
  closeSync,
  fchmodSync,
  fdatasyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { copyWhole, forGroup, inFolder, writeAll } from './copy-file.ts'
import { about, errnoName, errorText, orIo, quietly, VaultError } from './error.ts'
import { asciiLower, fileExt, fileStem, isEpub, isMd, validateName } from './path.ts'
import { MAX_BOOK_BYTES, withRegular } from './read.ts'
import { removeTree } from './remove-tree.ts'
import { isSecretHead } from './secret-head.ts'
import type { SelfWrites } from './self-writes.ts'
import { isFolder, lstatIfAny, lstatOrUndefined, sameFile } from './stat.ts'
import { renameTmpPath, tempPath } from './temp-names.ts'

const BIGINT = { bigint: true } as const

/* ── folders ──────────────────────────────────────────────────────────────── */

/** The one spelling of the vault's path, used by the tree and the watcher. The
 *  system reports changes under the real path, so with a second spelling (a
 *  symlink, or `/var` on macOS) none of them would match. */
export function canonicalRoot(path: string): string {
  const abs = about(path, () => realpathSync.native(path))
  requireFolder(abs, path)
  return abs
}

function requireFolder(abs: string, label = abs): void {
  if (!isFolder(abs)) throw VaultError.notADirectory(label)
}

/* ── names ────────────────────────────────────────────────────────────────── */

/** The least a name must be for a path built from it to stay in its folder. It
 *  holds whatever the caller checked. */
function rejectPathComponent(name: string): void {
  if (name === '') throw VaultError.invalidName(name, 'it is empty')
  if (name.includes('/')) throw VaultError.invalidName(name, "it contains '/'")
  if (name.includes('\0')) throw VaultError.invalidName(name, 'it contains a NUL')
  if (name === '.' || name === '..') {
    throw VaultError.invalidName(name, 'it is a directory reference')
  }
}

/** Both the typed name and the one that lands on disk, because each catches
 *  what the other hides: `Ideas ` becomes `Ideas .md`, whose last character is
 *  no space, and only `CON.md` shows that `CON` is reserved. */
export function validateNewName(typed: string, final: string): void {
  validateName(typed)
  validateName(final)
  rejectPathComponent(final)
  /* The walk skips dot-names: the note would exist and never be shown. */
  if (final.startsWith('.')) {
    throw VaultError.invalidName(
      final,
      'a name cannot start with a period - the note would be hidden from the tree'
    )
  }
}

const withMd = (name: string): string => (isMd(name) ? name : `${name}.md`)
const withEpub = (name: string): string => (isEpub(name) ? name : `${name}.epub`)

/** `ext` in its on-disk case, whatever was typed. */
function withExt(name: string, ext: string): string {
  const typedIt = asciiLower(fileExt(name)) === asciiLower(ext)
  return `${typedIt ? fileStem(name) : name}.${ext}`
}

/** What has the name now. */
function lookAt(abs: string): BigIntStats | undefined {
  return about(basename(abs), () => lstatIfAny(abs))
}

/** `lstat`: a dangling symlink still holds its name. It also gives the file
 *  system's own answer about case. */
function isTaken(abs: string): boolean {
  return lookAt(abs) !== undefined
}

/** `<stem><suffix>`, then `<stem> 1<suffix>`, and so on. */
function firstFree(dir: string, stem: string, suffix: string): string {
  for (let n = 0; n < 10_000; n++) {
    const name = n === 0 ? `${stem}${suffix}` : `${stem} ${n}${suffix}`
    if (!isTaken(join(dir, name))) return name
  }
  throw VaultError.alreadyExists(`${stem}${suffix}`)
}

/** The next free name for something that already has one. The number goes before
 *  the LAST dot: `v1.2 plan.md` becomes `v1.2 plan 1.md`. */
function firstFreeLike(dir: string, name: string, isDir: boolean): string {
  const dot = isDir ? -1 : name.lastIndexOf('.')
  return dot > 0 ? firstFree(dir, name.slice(0, dot), name.slice(dot)) : firstFree(dir, name, '')
}

/** The name the folder really holds. HFS+ stores an accented name in another
 *  Unicode form, and a note known by the typed form would be found by nobody. */
function trueAbs(abs: string): string {
  const st = lstatOrUndefined(abs)
  if (st === undefined) return abs
  const dir = dirname(abs)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return abs
  }
  if (names.includes(basename(abs))) return abs
  const actual = names.find((name) => {
    const other = lstatOrUndefined(join(dir, name))
    return other !== undefined && sameFile(other, st)
  })
  return actual === undefined ? abs : join(dir, actual)
}

/* ── create ───────────────────────────────────────────────────────────────── */

const UNTITLED = 'Untitled'

/** Without a name, the first free `Untitled`. A typed name is never numbered:
 *  a note that quietly got another name is a note somebody cannot find. */
export function createNote(
  parentAbs: string,
  name: string | null,
  sw: SelfWrites,
  text: string | null = null
): { abs: string; name: string } {
  requireFolder(parentAbs)
  const fileName = name === null ? firstFree(parentAbs, UNTITLED, '.md') : withMd(name)
  if (name !== null) validateNewName(name, fileName)

  const abs = join(parentAbs, fileName)
  const original = originalOf(parentAbs, fileName)
  if (text === null) about(fileName, () => makeNote(abs, original))
  else makeWhole(abs, original, Buffer.from(text))
  return created(abs, sw)
}

/** For text that must be in the file from the start: an empty secret file is an
 *  ordinary note. So the file is complete before it gets its name. */
function makeWhole(abs: string, original: BigIntStats | undefined, text: Uint8Array): void {
  const name = basename(abs)
  if (isTaken(abs)) throw VaultError.alreadyExists(name)
  const tmp = tempPath(dirname(abs), name)
  inFolder(dirname(abs), (folder) => {
    try {
      about(name, () => makeNote(tmp, original, text))
      if (!publishNoReplace(tmp, abs)) throw VaultError.alreadyExists(name)
    } catch (e) {
      folder.drop(basename(tmp))
      throw e
    }
    quietly(() => folder.sync())
  })
}

/** The form of the name is that of `src/conflict-copy.ts`. */
const CONFLICT_COPY = /^(.+)\.conflict-\d+(?:-\d+)?\.md$/

/** The note that a copy made by "Keep mine" stands beside. The page sends such a
 *  copy as any new note, and it may be the text of a private one. */
function originalOf(dir: string, fileName: string): BigIntStats | undefined {
  const stem = CONFLICT_COPY.exec(fileName)?.[1]
  if (stem === undefined) return undefined
  let names: string[] = [`${stem}.md`]
  try {
    names = readdirSync(dir).filter((name) => isMd(name) && fileStem(name) === stem)
  } catch {
    /* A folder that one may write to but not list. */
  }
  return names.map((name) => lstatOrUndefined(join(dir, name))).find((st) => st?.isFile())
}

/** Nobody may read the file who may not read `original`, and a secret file is for
 *  its owner only. */
function makeNote(abs: string, original: BigIntStats | undefined, text?: Uint8Array): void {
  let mode = original === undefined ? 0o644 : 0o600 | (Number(original.mode) & 0o044)
  if (text !== undefined && isSecretHead(text)) mode &= 0o600
  const fd = openSync(abs, 'wx', mode)
  try {
    if (original !== undefined) {
      const allowed = forGroup(fd, Number(original.gid), mode)
      if (allowed !== mode) fchmodSync(fd, allowed)
    }
    if (text !== undefined) {
      writeAll(fd, text)
      fdatasyncSync(fd)
    }
  } finally {
    closeSync(fd)
  }
}

export function createFolder(
  parentAbs: string,
  name: string | null,
  sw: SelfWrites
): { abs: string; name: string } {
  requireFolder(parentAbs)
  const folder = name ?? firstFree(parentAbs, UNTITLED, '')
  if (name !== null) validateNewName(name, name)

  const abs = join(parentAbs, folder)
  /* Not recursive: the parent exists, so a missing one is a bug to hear about. */
  about(folder, () => mkdirSync(abs))
  return created(abs, sw)
}

function created(abs: string, sw: SelfWrites): { abs: string; name: string } {
  const st = lstatOrUndefined(abs)
  if (st !== undefined) sw.recordExisting(abs, st)
  const actual = trueAbs(abs)
  return { abs: actual, name: basename(actual) }
}

/* ── rename ───────────────────────────────────────────────────────────────── */

/** Where a rename goes: the same folder, a new name. What a file IS comes from
 *  its present name and never changes, so a typed `x.md` makes `x.md.png` of a
 *  picture. Only a file without an extension takes the typed name as it is. */
export function renameTarget(srcAbs: string, newName: string, isFile: boolean): string {
  const srcName = basename(srcAbs)
  if (srcName === '') {
    throw VaultError.invalidName(newName, 'the source has no parent directory')
  }
  const ext = fileExt(srcName)
  let name = newName
  if (isFile) {
    if (isMd(srcName)) name = withMd(newName)
    else if (isEpub(srcName)) name = withEpub(newName)
    else if (ext !== '') name = withExt(newName, ext)
  }
  validateNewName(newName, name)
  return join(dirname(srcAbs), name)
}

/** Returns where the entry is now. Refused when another file has the name. */
export function renameEntry(srcAbs: string, dstAbs: string, sw: SelfWrites): string {
  const srcName = basename(srcAbs)
  const dstName = basename(dstAbs)
  rejectPathComponent(dstName)
  const src = about(srcName, () => lstatSync(srcAbs, BIGINT))
  if (srcAbs === dstAbs) return srcAbs

  const dst = lookAt(dstAbs)
  if (dst === undefined) about(dstName, () => renameSync(srcAbs, dstAbs))
  else if (sameFile(src, dst)) renameCaseOnly(srcAbs, dstAbs)
  else throw VaultError.alreadyExists(dstName)

  /* A rename keeps the time and size, and `src` was read before it: a write that
   * lands right after is then not taken for ours. */
  sw.recordRemoved(srcAbs)
  sw.recordExisting(dstAbs, src)
  return trueAbs(dstAbs)
}

/** `notes.md` to `Notes.md` where the file system sees one name. Between the two
 *  renames the intermediate is the only copy, so its name is one that is never
 *  swept, and that the next open puts in place. */
function renameCaseOnly(srcAbs: string, dstAbs: string): void {
  const dstName = basename(dstAbs)
  const tmp = renameTmpPath(dirname(dstAbs), dstName)
  orIo(basename(srcAbs), () => renameSync(srcAbs, tmp))
  orIo(dstName, () => {
    try {
      renameSync(tmp, dstAbs)
    } catch (e) {
      quietly(() => renameSync(tmp, srcAbs))
      throw e
    }
    dropSecondName(tmp, dstAbs)
  })
}

/** Between two hard links of one file a rename does nothing and reports success.
 *  The intermediate that is then still there would become a note again at the
 *  first open after the real one was deleted. */
function dropSecondName(tmp: string, dstAbs: string): void {
  const left = lstatOrUndefined(tmp)
  const dst = lstatOrUndefined(dstAbs)
  if (left !== undefined && dst !== undefined && sameFile(left, dst)) unlinkSync(tmp)
}

/* ── move ─────────────────────────────────────────────────────────────────── */

/** Into another folder, under the next free name, as Obsidian does. Returns
 *  where it is now. */
export function moveEntry(
  srcAbs: string,
  dstDirAbs: string,
  isDir: boolean,
  sw: SelfWrites
): string {
  const name = basename(srcAbs)
  if (name === '') throw VaultError.invalidPath(srcAbs, 'the source has no name')
  rejectPathComponent(name)
  requireFolder(dstDirAbs)
  /* Before the search for a free name: its own name is taken, by itself. */
  if (join(dstDirAbs, name) === srcAbs) return srcAbs
  const dstAbs = join(dstDirAbs, firstFreeLike(dstDirAbs, name, isDir))
  renameEntry(srcAbs, dstAbs, sw)
  return dstAbs
}

/* ── import ───────────────────────────────────────────────────────────────── */

/** MOVES a book the system's file dialog chose into the vault. Anything refused
 *  leaves the source where it was. Returns where the book is now. */
export function importEpub(sourceAbs: string, dstDirAbs: string, sw: SelfWrites): string {
  if (!isAbsolute(sourceAbs)) {
    throw VaultError.invalidPath(sourceAbs, 'the imported file must be absolute')
  }
  const src = about(sourceAbs, () => lstatSync(sourceAbs, BIGINT))
  if (src.isSymbolicLink()) throw VaultError.invalidPath(sourceAbs, 'symlinks are not imported')
  requireBook(sourceAbs, src)
  const name = basename(sourceAbs)
  if (!isEpub(name)) {
    throw VaultError.invalidPath(sourceAbs, 'only an .epub file can be imported')
  }
  if (name.startsWith('.')) {
    throw VaultError.invalidName(name, "the scanner would hide a name starting with '.'")
  }
  rejectPathComponent(name)
  validateName(name)
  requireFolder(dstDirAbs)
  if (dirname(sourceAbs) === dstDirAbs) return sourceAbs

  const dstDir = about(dstDirAbs, () => statSync(dstDirAbs, BIGINT))
  if (src.dev === dstDir.dev) {
    return renameEntry(sourceAbs, join(dstDirAbs, firstFreeLike(dstDirAbs, name, false)), sw)
  }
  return importFromOtherDisk(sourceAbs, dstDirAbs, name, sw)
}

/** A copy that is whole, on disk and in place before the source is deleted. */
function importFromOtherDisk(
  sourceAbs: string,
  dstDirAbs: string,
  name: string,
  sw: SelfWrites
): string {
  const tmp = tempPath(dstDirAbs, name)
  const placed = inFolder(dstDirAbs, (folder) => {
    let abs: string
    try {
      copyBook(sourceAbs, tmp)
      do {
        abs = join(dstDirAbs, firstFreeLike(dstDirAbs, name, false))
      } while (!publishNoReplace(tmp, abs))
    } catch (e) {
      folder.drop(basename(tmp))
      throw e
    }
    orIo(dstDirAbs, () => folder.sync())
    return trueAbs(abs)
  })

  /* It must really be there before the only other copy goes. */
  const post = about(placed, () => lstatSync(placed, BIGINT))
  orIo(sourceAbs, () => unlinkSync(sourceAbs))
  sw.recordRemoved(sourceAbs)
  sw.recordExisting(placed, post)
  return placed
}

function copyBook(sourceAbs: string, tmp: string): void {
  withRegular(sourceAbs, sourceAbs, (input, st) => {
    /* Checked again on the open file: it may have been swapped since. */
    requireBook(sourceAbs, st)
    /* The book's own rights come with its last byte, and it may be private. */
    const output = orIo(tmp, () => openSync(tmp, 'wx', 0o600))
    try {
      copyWhole({ fd: input, path: sourceAbs, before: st }, { fd: output, path: tmp })
    } finally {
      orIo(tmp, () => closeSync(output))
    }
  })
}

/** Gives `tmp` the name `dst`, or says `false` when something already has it. A
 *  plain rename would replace a file that appeared a moment ago; a hard link
 *  never does. Not every disk has links, so there the name is claimed first. */
export function publishNoReplace(tmp: string, dst: string): boolean {
  return orIo(dst, () => {
    try {
      linkSync(tmp, dst)
    } catch (e) {
      if (errnoName(e) === 'EEXIST') return false
      return publishByClaim(tmp, dst)
    }
    unlinkSync(tmp)
    return true
  })
}

function publishByClaim(tmp: string, dst: string): boolean {
  try {
    closeSync(openSync(dst, 'wx'))
  } catch (e) {
    if (errnoName(e) === 'EEXIST') return false
    throw e
  }
  try {
    renameSync(tmp, dst)
  } catch (e) {
    /* An empty note would keep the name, and look like one that was made. By now the
     * file can be another program's, or the rename can have worked after all. */
    quietly(() => {
      if (lstatSync(dst, BIGINT).size === 0n) unlinkSync(dst)
    })
    throw e
  }
  return true
}

function requireBook(abs: string, st: BigIntStats): void {
  if (!st.isFile()) throw VaultError.notFound(abs)
  if (st.size > BigInt(MAX_BOOK_BYTES)) {
    throw VaultError.tooLarge(abs, Number(st.size), MAX_BOOK_BYTES)
  }
}

/* ── delete ───────────────────────────────────────────────────────────────── */

/** To the system trash, unless the user chose `permanent` in so many words:
 *  there is no other way back. A folder goes whole. `trash` must throw when the
 *  entry is not in the trash, or is still in the vault too. */
export function deleteEntry(
  abs: string,
  rel: string,
  permanent: boolean,
  sw: SelfWrites,
  trash: (abs: string) => void
): void {
  if (permanent) {
    about(rel, () => removeTree(abs))
  } else {
    /* A missing entry is that, and not a trash that refused. */
    about(rel, () => lstatSync(abs))
    try {
      trash(abs)
    } catch (e) {
      if (e instanceof VaultError && e.wire.kind === 'originalLeft') {
        throw VaultError.originalLeft(rel, e.wire.message)
      }
      throw VaultError.trashUnavailable(rel, errorText(e))
    }
  }
  sw.recordRemoved(abs)
}

/* ── reveal ───────────────────────────────────────────────────────────────── */

/** Shows the entry in Finder. On Linux it is an error by ruling. */
export function revealInOs(abs: string, rel: string): void {
  if (!isTaken(abs)) throw VaultError.notFound(rel)
  if (process.platform !== 'darwin') {
    throw VaultError.io(rel, new Error('Reveal is macOS-only'))
  }
  const child = spawn('/usr/bin/open', ['-R', abs], { stdio: 'ignore' })
  child.on('error', () => {
    /* Told below; without a listener it would be an uncaught exception. */
  })
  if (child.pid === undefined) {
    throw VaultError.io(rel, new Error('/usr/bin/open could not be started'))
  }
  child.unref()
}
