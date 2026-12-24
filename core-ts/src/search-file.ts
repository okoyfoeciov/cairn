/* One note searched: which lines match, and what the result list shows of them.
 *
 * What is NOT searched is part of the contract, because the count line reports
 * it: a note over 8 MB, a credentials note, and a note with a line of 64 KiB or
 * more (unless enough lines before that one matched already). */

import { readSync } from 'node:fs'

import type { Snippet } from '../../src/ipc-types.ts'
import { closeQuietly } from './error.ts'
import { MAX_NOTE_BYTES } from './note-frame.ts'
import type { ForQuery } from './query.ts'
import { openRegular } from './read.ts'
import type { Line, Matcher } from './regex-match.ts'
import { fromUtf16, isSecretHead } from './secret-head.ts'

/** A larger note can be found by its name only. */
export const MAX_SCAN_BYTES = MAX_NOTE_BYTES
/** A line has to be shorter than this, without its line feed. */
export const MAX_LINE_BYTES = 1 << 16
export const MAX_SNIPPETS_PER_FILE = 8
export const MAX_RANGES_PER_LINE = 8
export const SNIPPET_WINDOW_CHARS = 260

const LF = 0x0a
const CR = 0x0d

/* ── reading ──────────────────────────────────────────────────────────────── */

export interface NoteBytes {
  /** What is searched, as UTF-8. */
  bytes: Buffer
  /** A line that is too long comes after it. */
  tooLong: boolean
}

/** `skipped` was not opened or not looked into; `unreadable` failed on the way. */
export type LoadedNote = NoteBytes | 'skipped' | 'unreadable'

/** Enough for nearly every note, so nothing is allocated for them. */
const space = Buffer.allocUnsafeSlow(256 * 1024)
/** The memory that the text of a note is in. */
let filled = space.subarray(0, 0)

/** Runs `use` on a note, and then wipes its bytes. A thread lives long, and only
 *  the text itself tells that a note is a credentials note.
 *
 *  `stopped` is asked before each read, which can take seconds on a slow disk. The
 *  note is then `skipped`. */
export function withNote<R>(
  abs: string,
  use: (note: LoadedNote) => R,
  stopped: () => boolean = () => false
): R {
  try {
    return use(loadNote(abs, stopped))
  } finally {
    filled.fill(0)
    filled = space.subarray(0, 0)
  }
}

function loadNote(abs: string, stopped: () => boolean): LoadedNote {
  let file: ReturnType<typeof openRegular>
  try {
    file = openRegular(abs)
  } catch {
    return 'skipped'
  }
  try {
    if (file.st.size > MAX_SCAN_BYTES) return 'skipped'
    const bytes = readAll(file.fd, Number(file.st.size), stopped)
    if (bytes === undefined || isSecretHead(bytes)) return 'skipped'
    return searchable(bytes)
  } catch {
    return 'unreadable'
  } finally {
    closeQuietly(file.fd)
  }
}

/** `undefined` when the file has grown over the limit, or when `stopped` says so. */
function readAll(fd: number, size: number, stopped: () => boolean): Buffer | undefined {
  let into = size < space.length ? space : Buffer.allocUnsafeSlow(size + 1)
  let n = 0
  for (;;) {
    if (stopped()) return undefined
    const got = readSync(fd, into, n, into.length - n, null)
    n += got
    filled = into.subarray(0, n)
    if (got === 0) return filled
    if (n < into.length) continue
    if (n > MAX_SCAN_BYTES) return undefined
    const larger = Buffer.allocUnsafeSlow(Math.min(2 * n, MAX_SCAN_BYTES + 1))
    larger.set(into)
    into.fill(0)
    into = larger
  }
}

function searchable(raw: Buffer): NoteBytes {
  const hasMark = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
  const bytes = fromUtf16(raw) ?? (hasMark ? raw.subarray(3) : raw)
  const { end, tooLong } = searchedLength(bytes, bytes === raw)
  return { bytes: bytes.subarray(0, end), tooLong }
}

/** How much of the file is searched: up to a line that is too long, and up to
 *  the block that holds a NUL byte, which makes the file a binary one.
 *
 *  Blocks matter only then. A block is what fits in 64 KiB after the unfinished
 *  line of the one before, up to its last line feed; the very first read is 3
 *  bytes, for the byte order mark. */
function searchedLength(bytes: Buffer, unmarked: boolean): { end: number; tooLong: boolean } {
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

/* ── matching ─────────────────────────────────────────────────────────────── */

export interface NoteMatches {
  /** Lines with more of the query's words first, then in the note's order. Most of
   *  the work, so only for a result that is shown, and while the note's bytes are
   *  there. */
  snippets: () => Snippet[]
  matchCount: number
  /** There may be more matching lines than `matchCount`. */
  more: boolean
  /** Every word of the query is somewhere on the lines that were looked at. */
  complete: boolean
}

interface FoundLine extends Line {
  number: number
  /** How many of the query's words are on it. */
  words: number
}

/** `undefined` when the search came to a line that is too long: then nothing of
 *  the note counts. */
export function searchNote(
  { bytes, tooLong }: NoteBytes,
  { any, words }: ForQuery<Matcher>,
  maxSnippets: number
): NoteMatches | undefined {
  const allWords = (1 << words.length) - 1
  const lines: FoundLine[] = []
  let matchCount = 0
  let seen = 0
  let number = 1
  let counted = 0
  let enough = false
  for (let from = 0; !enough; ) {
    const line = any.nextLine(bytes, from)
    if (line === undefined) break
    from = line.end + 1
    matchCount += 1

    let mask = 0
    for (const [i, word] of words.entries()) {
      /* With enough lines, only a word that was not seen yet matters. */
      const isKnown = lines.length >= MAX_SNIPPETS_PER_FILE && (seen & (1 << i)) !== 0
      if (!isKnown && word.isOn(bytes, line)) mask |= 1 << i
    }
    seen |= mask
    if (lines.length < MAX_SNIPPETS_PER_FILE) {
      const { start } = line
      for (let i = bytes.indexOf(LF, counted); i >= 0 && i < start; i = bytes.indexOf(LF, i + 1)) {
        number += 1
      }
      counted = start
      lines.push({ ...line, number, words: bitCount(mask) })
    }
    /* Not simply after 8 lines: a later one may have the last word, and without
     * it the note would be lost from the results. */
    enough = lines.length >= MAX_SNIPPETS_PER_FILE && seen === allWords
  }
  if (tooLong && !enough) return undefined
  return {
    snippets: () =>
      lines
        .sort((a, b) => b.words - a.words || a.number - b.number)
        .slice(0, maxSnippets)
        .map((line) => makeSnippet(textOf(bytes, line), line.number, any)),
    matchCount,
    more: lines.length >= MAX_SNIPPETS_PER_FILE,
    complete: seen === allWords,
  }
}

/** The pattern has seen a `\r` at the end of the line, the person does not. */
function textOf(bytes: Buffer, { start, end }: Line): string {
  const hasCr = end > start && bytes[end - 1] === CR
  return bytes.toString('utf8', start, hasCr ? end - 1 : end)
}

function bitCount(mask: number): number {
  let n = 0
  for (let m = mask; m !== 0; m &= m - 1) n += 1
  return n
}

/** `text` is one line without its end. */
export function makeSnippet(text: string, line: number, any: Matcher): Snippet {
  const found = any.ranges(text, MAX_RANGES_PER_LINE)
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
