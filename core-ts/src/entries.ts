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
  constants as fsc,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { errnoName, VaultError } from './error.ts'
import { fileExt, fileStem, isEpub, isMd, validateName } from './path.ts'
import { MAX_BOOK_BYTES } from './read.ts'
import { removeTree } from './remove-tree.ts'
import { lstatOrUndefined } from './self-writes.ts'
import type { SelfWrites } from './self-writes.ts'
import { renameTmpPath, tempPath } from './temp-names.ts'

const BIGINT = { bigint: true } as const

/* ── the vault root ───────────────────────────────────────────────────────── */

/** The one spelling of the vault's path, used by the tree and the watcher. The
 *  system reports changes under the real path, so with a second spelling (a
 *  symlink, or `/var` on macOS) none of them would match. */
export function canonicalRoot(path: string): string {
  const abs = about(path, () => realpathSync.native(path))
  requireFolder(abs, path)
  return abs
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
function validateNewName(typed: string, final: string): void {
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

/** `toLowerCase` alone also folds other alphabets, and the Kelvin sign into `k`. */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (caps) => caps.toLowerCase())
}

/** `lstat`: a dangling symlink still holds its name. It also gives the file
 *  system's own answer about case. */
function isTaken(abs: string): boolean {
  return lstatOrUndefined(abs) !== undefined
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
  sw: SelfWrites
): { abs: string; name: string } {
  requireFolder(parentAbs)
  const fileName = name === null ? firstFree(parentAbs, UNTITLED, '.md') : withMd(name)
  if (name !== null) validateNewName(name, fileName)

  const abs = join(parentAbs, fileName)
  about(fileName, () => closeSync(openSync(abs, 'wx', 0o644)))
  return created(abs, sw)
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

  const dst = lstatOrUndefined(dstAbs)
  if (dst === undefined) about(dstName, () => renameSync(srcAbs, dstAbs))
  else if (sameFile(src, dst)) renameCaseOnly(srcAbs, dstAbs)
  else throw VaultError.alreadyExists(dstName)

  /* A rename keeps the time and size, and `src` was read before it: a write that
   * lands right after is then not taken for ours. */
  sw.recordRemoved(srcAbs)
  sw.recordExisting(dstAbs, src)
  return trueAbs(dstAbs)
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

/** `notes.md` to `Notes.md` where the file system sees one name. Between the two
 *  renames the intermediate is the only copy, so its name is one that is never
 *  swept, and that the next open puts in place. */
function renameCaseOnly(srcAbs: string, dstAbs: string): void {
  const dstName = basename(dstAbs)
  const tmp = renameTmpPath(dirname(dstAbs), dstName)
  aboutScratch(basename(srcAbs), () => renameSync(srcAbs, tmp))
  aboutScratch(dstName, () => {
    try {
      renameSync(tmp, dstAbs)
    } catch (e) {
      quietly(() => renameSync(tmp, srcAbs))
      throw e
    }
  })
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
  let placed: string
  try {
    copyBook(sourceAbs, tmp)
    do {
      placed = join(dstDirAbs, firstFreeLike(dstDirAbs, name, false))
    } while (!publishNoReplace(tmp, placed))
  } catch (e) {
    quietly(() => unlinkSync(tmp))
    throw e
  }
  placed = trueAbs(placed)

  if (process.platform === 'linux') syncFolder(dstDirAbs)
  /* It must really be there before the only other copy goes. */
  const post = about(placed, () => lstatSync(placed, BIGINT))
  aboutScratch(sourceAbs, () => unlinkSync(sourceAbs))
  sw.recordRemoved(sourceAbs)
  sw.recordExisting(placed, post)
  return placed
}

const COPY_CHUNK = 1024 * 1024

function copyBook(sourceAbs: string, tmp: string): void {
  /* Checked again on the open file: it may have been swapped since. */
  const flags = fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK
  const input = aboutScratch(sourceAbs, () => openSync(sourceAbs, flags))
  try {
    const before = aboutScratch(sourceAbs, () => fstatSync(input, BIGINT))
    requireBook(sourceAbs, before)
    const output = aboutScratch(tmp, () => openSync(tmp, 'wx', 0o644))
    try {
      const copied = aboutScratch(tmp, () => copyBytes(input, output, MAX_BOOK_BYTES + 1))
      if (copied > MAX_BOOK_BYTES) {
        throw VaultError.tooLarge(sourceAbs, copied, MAX_BOOK_BYTES)
      }
      /* A file that is still being downloaded is refused, not cut and deleted. */
      const after = aboutScratch(sourceAbs, () => fstatSync(input, BIGINT))
      if (BigInt(copied) !== before.size || after.size !== before.size) {
        throw VaultError.io(sourceAbs, new Error('the source changed during import'))
      }
      aboutScratch(tmp, () => {
        fchmodSync(output, Number(before.mode) & 0o7777)
        fsyncSync(output)
      })
    } finally {
      closeSync(output)
    }
  } finally {
    closeSync(input)
  }
}

/** Until the end of `input`, or `max` bytes. */
function copyBytes(input: number, output: number, max: number): number {
  const chunk = Buffer.allocUnsafe(COPY_CHUNK)
  let total = 0
  while (total < max) {
    const got = readSync(input, chunk, 0, Math.min(chunk.length, max - total), null)
    if (got === 0) break
    for (let sent = 0; sent < got; ) sent += writeSync(output, chunk, sent, got - sent)
    total += got
  }
  return total
}

/** Gives `tmp` the name `dst`, or says `false` when something already has it. A
 *  plain rename would replace a file that appeared a moment ago; a hard link
 *  never does. Not every disk has links, so there the name is claimed first. */
export function publishNoReplace(tmp: string, dst: string): boolean {
  return aboutScratch(dst, () => {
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
  renameSync(tmp, dst)
  return true
}

/** So that the new name itself survives a power cut. */
function syncFolder(dir: string): void {
  let fd: number
  try {
    fd = openSync(dir, 'r')
  } catch {
    return
  }
  try {
    aboutScratch(dir, () => fsyncSync(fd))
  } finally {
    closeSync(fd)
  }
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
 *  entry is not in the trash. */
export function deleteEntry(
  abs: string,
  rel: string,
  permanent: boolean,
  sw: SelfWrites,
  trash: (abs: string) => void
): void {
  const st = about(rel, () => lstatSync(abs))
  if (permanent) {
    about(rel, () => (st.isDirectory() ? removeTree(abs) : unlinkSync(abs)))
  } else {
    try {
      trash(abs)
    } catch (e) {
      throw VaultError.trashUnavailable(rel, e instanceof Error ? e.message : String(e))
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

/* ── small helpers ────────────────────────────────────────────────────────── */

function requireFolder(abs: string, label = abs): void {
  let isFolder = false
  try {
    isFolder = statSync(abs).isDirectory()
  } catch {
    /* Whatever is wrong with it, it is no folder to work in. */
  }
  if (!isFolder) throw VaultError.notADirectory(label)
}

/** `path` is what the caller asked about: when it is missing or in the way, the
 *  error says so. */
function about<T>(path: string, run: () => T): T {
  try {
    return run()
  } catch (e) {
    throw VaultError.fromIo(path, e)
  }
}

/** For a step on the way, where a missing file is not "your note is gone". */
function aboutScratch<T>(path: string, run: () => T): T {
  try {
    return run()
  } catch (e) {
    throw VaultError.io(path, e)
  }
}

function quietly(run: () => void): void {
  try {
    run()
  } catch {
    /* Nothing more can be done, and the first error is the one worth telling. */
  }
}
