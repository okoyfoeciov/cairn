/* Names and vault-relative paths (CONTRACT §7.3 cases 11-13, §3.2).
 *
 * TWO VALIDATORS, and they are different on purpose: `validateName` is strict
 * and only for names this app creates; `validateRelForLookup` is loose, because
 * a file that already exists with an awkward name must still open.
 *
 * Neither is the traversal guard. That is the tree: a path is resolved by
 * walking the scanned entries, so it cannot name anything outside the vault.
 *
 * Names are NEVER Unicode-normalised: that would change which file on disk a
 * name refers to. */

import { VaultError } from './error.ts'

/** Bytes, not characters. */
export const MAX_NAME_BYTES = 255
export const MAX_COMPONENTS = 255

const RESERVED = /[\\/:*?"<>|]/
const CONTROL = /[\u0000-\u001f]/
/** Windows device names, with or without an extension. The stem is everything
 *  before the FIRST dot, which is what Windows reserves. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** For names this app creates. Stricter than either system needs, so a vault
 *  synced to Windows can always be checked out there. */
export function validateName(name: string): void {
  const bad = (reason: string): VaultError => VaultError.invalidName(name, reason)
  if (name === '') throw bad('a name cannot be empty')
  if (Buffer.byteLength(name) > MAX_NAME_BYTES) {
    throw bad('a name cannot be longer than 255 bytes')
  }
  /* Whichever forbidden character comes first decides the reason. */
  const reserved = name.search(RESERVED)
  const control = name.search(CONTROL)
  if (reserved >= 0 && (control < 0 || reserved < control)) {
    throw bad('a name cannot contain \\ / : * ? " < > or |')
  }
  if (control >= 0) throw bad('a name cannot contain control characters')
  if (isBlank(name)) throw bad('a name cannot be only whitespace')
  if (name === '.' || name === '..') throw bad('"." and ".." are not names')
  if (name.startsWith(' ') || name.endsWith(' ')) {
    throw bad('a name cannot start or end with a space')
  }
  if (name.endsWith('.')) throw bad('a name cannot end with a period')
  const dot = name.indexOf('.')
  if (DEVICE_NAME.test(dot < 0 ? name : name.slice(0, dot))) {
    throw bad('this name is reserved on Windows')
  }
}

/** Unicode White_Space, which is not JavaScript's `\s`: that adds U+FEFF and
 *  leaves out U+0085. */
function isBlank(s: string): boolean {
  return /^\p{White_Space}*$/u.test(s)
}

/** For every path that arrives from the page. Anything refused here beyond
 *  these rules would be a note the user can SEE and cannot open. `''` is the
 *  vault root. */
export function validateRelForLookup(rel: string): void {
  if (rel === '') return
  const bad = (reason: string): VaultError => VaultError.invalidPath(rel, reason)
  if (rel.includes('\0')) throw bad('a path cannot contain a NUL byte')
  if (rel.startsWith('/')) throw bad('a path must be vault-relative, not absolute')
  if (rel.endsWith('/')) throw bad('a path cannot end with a separator')
  let n = 0
  for (const comp of rel.split('/')) {
    n += 1
    if (n > MAX_COMPONENTS) throw bad('a path cannot have more than 255 components')
    if (comp === '') throw bad('a path cannot contain an empty component')
    if (comp === '.' || comp === '..') throw bad('"." and ".." are not allowed in a path')
  }
}

/** A note: a name ending `.md` in any case, with something before it. */
export function isMd(name: string): boolean {
  return name.length > 3 && /\.md$/i.test(name)
}

/** A book: a name ending `.epub` in any case, with something before it. */
export function isEpub(name: string): boolean {
  return name.length > 5 && /\.epub$/i.test(name)
}

/** Obsidian's rule, and `splitExt` in `src/inline-edit.ts`: the LAST dot, unless
 *  it is the name's first or last character. -1 when there is none. */
function extDot(name: string): number {
  const i = name.lastIndexOf('.')
  return i > 0 && i + 1 < name.length ? i : -1
}

/** `x.tar.gz` -> `x.tar`, `README` -> `README`, `.bashrc` -> `.bashrc`. */
export function fileStem(name: string): string {
  const i = extDot(name)
  return i < 0 ? name : name.slice(0, i)
}

/** The last extension without its dot, in its on-disk case; `''` when none. */
export function fileExt(name: string): string {
  const i = extDot(name)
  return i < 0 ? '' : name.slice(i + 1)
}

/** What the tree shows: a note without `.md`, a book without `.epub`, anything
 *  else as it is. */
export function displayName(name: string, isDir: boolean): string {
  if (isDir) return name
  if (isMd(name)) return name.slice(0, -3)
  if (isEpub(name)) return name.slice(0, -5)
  return name
}

/** The case of a stripped extension, one bit per letter, lowest bit first; 0
 *  when all lower-case. Without it `Foo.MD` would be rebuilt as `Foo.md`, which
 *  is a different file or none. */
function upperBits(letters: string): number {
  let bits = 0
  for (let i = 0; i < letters.length; i++) {
    const c = letters.charCodeAt(i)
    if (c >= 0x41 && c <= 0x5a) bits |= 1 << i
  }
  return bits
}

export function mdExtCase(name: string): number {
  return isMd(name) ? upperBits(name.slice(-2)) : 0
}

export function epubExtCase(name: string): number {
  return isEpub(name) ? upperBits(name.slice(-4)) : 0
}

export function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1)
}

/** `''` for an entry at the vault root. */
export function parentRel(rel: string): string {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}

export function joinRel(parent: string, name: string): string {
  return parent === '' ? name : `${parent}/${name}`
}

/** `rel` below a folder on the disk. */
export function joinAbs(dir: string, rel: string): string {
  return dir.endsWith('/') ? dir + rel : `${dir}/${rel}`
}

/** `toLowerCase` also folds other alphabets, turns the Kelvin sign into `k`, and
 *  can change the length. */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (caps) => caps.toLowerCase())
}

/** The order of the UTF-8 bytes, which is the order of the code points.
 *  JavaScript's own `<` compares UTF-16 units and puts an emoji before U+E000. */
export function compareUtf8(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i)
    let y = b.charCodeAt(i)
    if (x === y) continue
    /* Move surrogates above every other unit. */
    if (x >= 0xd800 && y >= 0xd800) {
      x = x >= 0xe000 ? x - 0x800 : x + 0x2000
      y = y >= 0xe000 ? y - 0x800 : y + 0x2000
    }
    return x < y ? -1 : 1
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1
}
