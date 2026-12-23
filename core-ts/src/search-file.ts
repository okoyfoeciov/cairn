/* One note searched: which lines match, and what the result list shows of them.
 *
 * What is NOT searched is part of the contract, because the count line reports
 * it: a note over 8 MB, a credentials note, and a note with a line of 64 KiB or
 * more (unless enough lines before that one matched already). */

import { isUtf8 } from 'node:buffer'
import { closeSync, readSync } from 'node:fs'

import type { Snippet } from '../../src/ipc.d'
import { MAX_NOTE_BYTES } from './note-frame.ts'
import { findRanges } from './query.ts'
import type { Matchers } from './query.ts'
import { openRegular } from './read.ts'
import { isSecretHead } from './secret-head.ts'

/** A larger note can be found by its name only. */
export const MAX_SCAN_BYTES = MAX_NOTE_BYTES
/** A line has to be shorter than this, without its line feed. */
export const MAX_LINE_BYTES = 1 << 16
export const MAX_SNIPPETS_PER_FILE = 8
export const MAX_RANGES_PER_LINE = 8
export const SNIPPET_WINDOW_CHARS = 260

const LF = 0x0a

/* ── reading ──────────────────────────────────────────────────────────────── */

export interface NoteText {
  /** What is searched. Every byte that is not UTF-8 is a lone surrogate, which
   *  no query can match. */
  text: string
  /** The same lines as they are shown, with U+FFFD, when that is different. */
  shown: string[] | undefined
  /** A line that is too long comes after `text`. */
  tooLong: boolean
}

/** `skipped` was not opened or not looked into; `unreadable` failed on the way. */
export type LoadedNote = NoteText | 'skipped' | 'unreadable'

/** Enough for nearly every note, so nothing is allocated for them. */
const space = Buffer.allocUnsafeSlow(256 * 1024)

export function loadNote(abs: string): LoadedNote {
  let file: ReturnType<typeof openRegular>
  try {
    file = openRegular(abs)
  } catch {
    return 'skipped'
  }
  try {
    if (file.st.size > MAX_SCAN_BYTES) return 'skipped'
    const bytes = readAll(file.fd, Number(file.st.size))
    if (bytes === undefined || isSecretHead(bytes)) return 'skipped'
    return decode(bytes)
  } catch {
    return 'unreadable'
  } finally {
    closeSync(file.fd)
  }
}

/** `undefined` when the file has grown over the limit. The result is valid until
 *  the next call. */
function readAll(fd: number, size: number): Buffer | undefined {
  let into = size < space.length ? space : Buffer.allocUnsafeSlow(size + 1)
  let n = 0
  for (;;) {
    const got = readSync(fd, into, n, into.length - n, null)
    n += got
    if (got === 0) return into.subarray(0, n)
    if (n < into.length) continue
    if (n > MAX_SCAN_BYTES) return undefined
    into = Buffer.concat([into], Math.min(2 * n, MAX_SCAN_BYTES + 1))
  }
}

function decode(raw: Buffer): NoteText {
  let bytes = raw
  if (raw.length >= 2) {
    const mark = raw.readUInt16BE(0)
    if (mark === 0xfffe) bytes = Buffer.from(new TextDecoder('utf-16le').decode(raw))
    else if (mark === 0xfeff) bytes = Buffer.from(new TextDecoder('utf-16be').decode(raw))
    else if (mark === 0xefbb && raw[2] === 0xbf) bytes = raw.subarray(3)
  }
  const { end, tooLong } = searchableBytes(bytes, bytes === raw)
  bytes = bytes.subarray(0, end)
  if (isUtf8(bytes)) return { text: bytes.toString('utf8'), shown: undefined, tooLong }
  return { text: decodeMarked(bytes), shown: bytes.toString('utf8').split('\n'), tooLong }
}

/** How much of the file is searched: up to a line that is too long, and up to
 *  the block that holds a NUL byte, which makes the file a binary one.
 *
 *  Blocks matter only then. A block is what fits in 64 KiB after the unfinished
 *  line of the one before, up to its last line feed; the very first read is 3
 *  bytes, for the byte order mark. */
function searchableBytes(bytes: Buffer, unmarked: boolean): { end: number; tooLong: boolean } {
  const nul = bytes.indexOf(0)
  if (nul < 0) {
    for (let start = 0; bytes.length - start >= MAX_LINE_BYTES; ) {
      const lf = bytes.indexOf(LF, start)
      if ((lf < 0 ? bytes.length : lf) - start >= MAX_LINE_BYTES) return { end: start, tooLong: true }
      start = lf + 1
    }
    return { end: bytes.length, tooLong: false }
  }
  /* `start` is where the unfinished line starts, `end` how far we have read. */
  let start = 0
  let end = 0
  for (;;) {
    const room = start + MAX_LINE_BYTES - end
    if (room === 0) return { end: start, tooLong: true }
    const next = end + (end === 0 && unmarked ? 3 : room)
    if (nul < next) return { end: start, tooLong: false }
    const lf = bytes.lastIndexOf(LF, next - 1)
    if (lf >= end) start = lf + 1
    end = next
  }
}

/** Each byte of a broken sequence becomes U+DC00 + the byte. */
function decodeMarked(bytes: Buffer): string {
  let out = ''
  let from = 0
  for (let i = 0; i < bytes.length; ) {
    const lead = bytes[i] as number
    const size = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
    if (size === 1 || (i + size <= bytes.length && isUtf8(bytes.subarray(i, i + size)))) {
      i += size
      continue
    }
    out += bytes.toString('utf8', from, i) + String.fromCharCode(0xdc00 + lead)
    i += 1
    from = i
  }
  return out + bytes.toString('utf8', from)
}

/* ── matching ─────────────────────────────────────────────────────────────── */

export interface NoteMatches {
  /** Lines with more of the query's words first, then in the note's order. */
  snippets: Snippet[]
  /** A lower bound once there are `MAX_SNIPPETS_PER_FILE` snippets. */
  matchCount: number
  /** Every word of the query is somewhere on the lines that were looked at. */
  complete: boolean
}

/** `undefined` when the search came to a line that is too long: then nothing of
 *  the note counts. `stopped` is asked at every matching line. */
export function searchNote(
  note: NoteText,
  { any, tokens, fullMask }: Matchers,
  stopped: () => boolean
): NoteMatches | undefined {
  const { text } = note
  const found: { snippet: Snippet; words: number }[] = []
  let matchCount = 0
  let seen = 0
  let line = 1
  let counted = 0
  let enough = false
  for (let from = 0; from < text.length && !enough && !stopped(); ) {
    any.lastIndex = from
    if (!any.test(text)) break
    /* No match contains a line feed, so its end is on the matching line. */
    const at = any.lastIndex
    const start = at === 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1
    /* After the last line feed there is no line. */
    if (start === text.length) break
    const lf = text.indexOf('\n', at)
    const end = lf < 0 ? text.length : lf
    from = end + 1
    matchCount += 1

    const wanted = found.length < MAX_SNIPPETS_PER_FILE
    if (wanted) {
      for (let i = text.indexOf('\n', counted); i >= 0 && i < start; i = text.indexOf('\n', i + 1)) {
        line += 1
      }
      counted = start
    }
    let raw = text.slice(start, end)
    if (raw.endsWith('\r')) raw = raw.slice(0, -1)
    let mask = tokens.length === 1 ? 1 : 0
    if (tokens.length > 1) {
      for (let i = 0; i < tokens.length; i++) if (tokens[i]?.test(raw)) mask |= 1 << i
    }
    seen |= mask
    if (wanted) {
      const shown = note.shown?.[line - 1]?.replace(/\r$/, '') ?? raw
      found.push({ snippet: makeSnippet(shown, line, any), words: bitCount(mask) })
    }
    /* Not simply after 8 lines: a later one may have the last word, and without
     * it the note would be lost from the results. */
    enough = found.length >= MAX_SNIPPETS_PER_FILE && seen === fullMask
  }
  if (note.tooLong && !enough) return undefined
  found.sort((a, b) => b.words - a.words || a.snippet.line - b.snippet.line)
  return { snippets: found.map((f) => f.snippet), matchCount, complete: seen === fullMask }
}

function bitCount(mask: number): number {
  let n = 0
  for (let m = mask; m !== 0; m &= m - 1) n += 1
  return n
}

/** `text` is one line without its end. */
export function makeSnippet(text: string, line: number, any: RegExp): Snippet {
  const found = findRanges(any, text, MAX_RANGES_PER_LINE)
  const [first, firstEnd] = found[0] ?? [0, 0]
  const { from, to } = snippetWindow(text, first)
  const lead = from > 0 ? '…' : ''
  const shift = lead.length - from
  return {
    line,
    text: lead + text.slice(from, to) + (to < text.length ? '…' : ''),
    ranges: found.filter(([a, b]) => a >= from && b <= to).map(([a, b]) => [a + shift, b + shift]),
    col: first,
    len: firstEnd - first,
  }
}

/** At most `SNIPPET_WINDOW_CHARS` characters of a long line, with the match about
 *  a third of the way in, so that there is text on both sides of it. */
export function snippetWindow(text: string, match: number): { from: number; to: number } {
  if (text.length <= SNIPPET_WINDOW_CHARS) return { from: 0, to: text.length }
  const total = charCount(text, text.length)
  if (total <= SNIPPET_WINDOW_CHARS) return { from: 0, to: text.length }
  const want = Math.max(charCount(text, match) - Math.floor(SNIPPET_WINDOW_CHARS / 3), 0)
  const from = skipChars(text, 0, Math.min(want, total - SNIPPET_WINDOW_CHARS))
  return { from, to: skipChars(text, from, SNIPPET_WINDOW_CHARS) }
}

/* In characters, never in the middle of a surrogate pair. */

const charSize = (text: string, at: number): number => {
  const unit = text.charCodeAt(at)
  return unit >= 0xd800 && unit <= 0xdbff ? 2 : 1
}

function charCount(text: string, end: number): number {
  let n = 0
  for (let i = 0; i < end; i += charSize(text, i)) n += 1
  return n
}

function skipChars(text: string, from: number, count: number): number {
  let i = from
  for (let n = 0; n < count; n++) i += charSize(text, i)
  return i
}
