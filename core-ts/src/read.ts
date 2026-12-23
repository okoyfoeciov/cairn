/* Reading a file the walk listed (CONTRACT §2, §7.3 cases 14 and 15; E108,
 * E112). Every function takes a path already resolved through the tree.
 *
 * Every `Uint8Array` returned here owns its whole `ArrayBuffer`: it is
 * transferred to another thread, which would take a shared buffer with it. */

import { isUtf8 } from 'node:buffer'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import type { BigIntStats } from 'node:fs'

import { VaultError, errnoName } from './error.ts'
import { MAX_NOTE_BYTES, encodeNote, normalise } from './note-frame.ts'
import { isEpub, isMd } from './path.ts'
import { mtimeMs } from './self-writes.ts'

/** The largest EPUB. Not the note limit: a book carries its images. */
export const MAX_BOOK_BYTES = 256 * 1024 * 1024
/** The most `readFile` returns. A larger request is cut to it, not refused. */
export const MAX_FILE_BYTES = 256 * 1024 * 1024
/** `C R F 1`, little-endian. */
export const FILE_FRAME_MAGIC = 0x3146_5243
/** Also written into the frame, so the reader does not have to assume it. */
export const FILE_FRAME_HEADER = 24

/** How much is read at a time once a file turns out longer than its size. */
const GROWTH_CHUNK = 64 * 1024

/** Open a file for reading; the caller closes it. The tree can be behind the
 *  disk, so the entry may have been replaced since the walk:
 *
 *  - O_NONBLOCK: opening a FIFO must not wait for a writer that never comes;
 *  - O_NOFOLLOW: a symlink must not lead out of the vault;
 *  - the check for "a regular file" is on the open handle, so nothing can be
 *    swapped between the check and the read.
 *
 *  Anything but a regular file is `ENOENT`: the entry the tree listed is gone. */
export function openRegular(abs: string): { fd: number; st: BigIntStats } {
  let fd: number
  try {
    fd = openSync(abs, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  } catch (e) {
    /* What O_NOFOLLOW answers for a symlink. */
    throw errnoName(e) === 'ELOOP' ? noEntry(abs) : e
  }
  try {
    const st = fstatSync(fd, { bigint: true })
    if (!st.isFile()) throw noEntry(abs)
    return { fd, st }
  } catch (e) {
    closeSync(fd)
    throw e
  }
}

function noEntry(abs: string): Error {
  return Object.assign(new Error(`ENOENT: not a regular file, open '${abs}'`), {
    code: 'ENOENT',
    errno: -2,
    syscall: 'open',
    path: abs,
  })
}

/** Run `use` on the open file. An open that fails names `rel`, the path the
 *  person sees, never the absolute one. */
function withRegular<R>(abs: string, rel: string, use: (fd: number, st: BigIntStats) => R): R {
  let file: { fd: number; st: BigIntStats }
  try {
    file = openRegular(abs)
  } catch (e) {
    throw VaultError.fromIo(rel, e)
  }
  try {
    return use(file.fd, file.st)
  } finally {
    closeSync(file.fd)
  }
}

export function readNote(
  abs: string,
  rel: string
): { text: Uint8Array; mtimeMs: number; flags: number } {
  const note = loadNote(abs, rel)
  return { ...note, text: owned(note.text) }
}

/** The frame of CONTRACT §2. */
export function readNoteFramed(abs: string, rel: string): Uint8Array {
  const { text, mtimeMs: mtime, flags } = loadNote(abs, rel)
  return encodeNote(mtime, flags, text)
}

function loadNote(
  abs: string,
  rel: string
): { text: Uint8Array; mtimeMs: number; flags: number } {
  return withRegular(abs, rel, (fd, st) => {
    const { text, flags } = normalise(readWhole(fd, st, rel, MAX_NOTE_BYTES))
    /* Refused, never decoded with replacement characters: the next autosave
     * would write those over the original bytes. */
    if (!isUtf8(text)) throw VaultError.notUtf8(rel)
    return { text, mtimeMs: mtimeMs(st), flags }
  })
}

/** The bytes on disk, untouched: the page's ZIP reader needs exactly those. */
export function readBook(abs: string, rel: string): Uint8Array {
  if (!isEpub(rel)) throw VaultError.invalidPath(rel, 'not an EPUB book')
  return withRegular(abs, rel, (fd, st) => readWhole(fd, st, rel, MAX_BOOK_BYTES))
}

/** The first `maxBytes` of any file that is not a note, untouched, in a frame:
 *
 *    0 u32 magic | 4 u32 header length | 8 u64 size | 16 i64 mtime_ms | 24 bytes
 *
 *  `maxBytes` 0 asks for the size and time only. A note is refused: its own
 *  frame carries the BOM and CRLF flags that the write needs. */
export function readFile(abs: string, rel: string, maxBytes: number): Uint8Array {
  if (isMd(rel)) throw VaultError.invalidPath(rel, 'a note is read through read_note')
  return withRegular(abs, rel, (fd, st) => frameFile(fd, st, rel, maxBytes))
}

/** `st` is what the handle said when it was opened. A file that grew since is
 *  cut at that size; one that shrank gives fewer bytes, and the frame's size
 *  still says what `st` saw. */
export function frameFile(
  fd: number,
  st: BigIntStats,
  rel: string,
  maxBytes: number
): Uint8Array {
  const n = Math.min(Number(st.size), maxBytes, MAX_FILE_BYTES)
  const out = readUpTo(fd, rel, n, n, FILE_FRAME_HEADER)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, FILE_FRAME_MAGIC, true)
  dv.setUint32(4, FILE_FRAME_HEADER, true)
  dv.setBigUint64(8, st.size, true)
  dv.setBigInt64(16, BigInt(mtimeMs(st)), true)
  return out
}

/** All of the file, or `tooLarge`: a shortened text that the person could then
 *  edit and save would lose the rest of it. */
function readWhole(fd: number, st: BigIntStats, rel: string, limit: number): Uint8Array {
  const size = Number(st.size)
  if (size > limit) throw VaultError.tooLarge(rel, size, limit)
  /* One byte past the limit is enough to know that the file grew over it. */
  const raw = readUpTo(fd, rel, size, limit + 1, 0)
  if (raw.length > limit) throw VaultError.tooLarge(rel, raw.length, limit)
  return raw
}

/** Read to the end of the file but never past `limit` bytes, after `header`
 *  empty bytes. With `expected` right, the result is filled in place. */
function readUpTo(
  fd: number,
  rel: string,
  expected: number,
  limit: number,
  header: number
): Uint8Array<ArrayBuffer> {
  let buf = new Uint8Array(header + expected)
  let n = header
  for (;;) {
    if (n < buf.length) {
      const got = read(fd, rel, buf, n)
      if (got === 0) return buf.slice(0, n)
      n += got
      continue
    }
    if (n >= header + limit) return buf
    const extra = new Uint8Array(Math.min(GROWTH_CHUNK, header + limit - n))
    const got = read(fd, rel, extra, 0)
    if (got === 0) return buf
    const grown = new Uint8Array(Math.min(header + limit, Math.max(n + got, 2 * n)))
    grown.set(buf)
    grown.set(extra.subarray(0, got), n)
    buf = grown
    n += got
  }
}

/** One read from the current position; 0 is the end of the file. */
function read(fd: number, rel: string, into: Uint8Array, at: number): number {
  for (;;) {
    try {
      return readSync(fd, into, at, into.length - at, null)
    } catch (e) {
      if (errnoName(e) !== 'EINTR') throw VaultError.io(rel, e)
    }
  }
}

/** `normalise` can give back a part of a larger buffer. */
function owned(bytes: Uint8Array): Uint8Array {
  return bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()
}
