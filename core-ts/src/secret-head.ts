/* Which notes are credentials files: `cairn-type: secrets` in the frontmatter.
 * The tree's mark, the search exclusion and the page's secrets viewer
 * (`src/secrets.ts`) must always agree, so this follows the viewer exactly:
 *
 *  - it sees the EDITOR's text: one leading BOM stripped, each CRLF made LF,
 *    then lines split as CodeMirror splits them, at `\r\n`, `\r` or `\n`;
 *  - line 1 is exactly `---`, the marker is a line of its own, and the closing
 *    `---` is required. Nothing is trimmed: an indented marker is a nested key;
 *  - the walk stops after 64 lines. The viewer caps lines, not bytes, and this
 *    side must never be less inclusive than it, so the head is read further
 *    while the walk is undecided. */

import { readSync } from 'node:fs'

import { MAX_NOTE_BYTES, normalise } from './note-frame.ts'

const FIRST_READ = 4096
const MAX_LINES = 64
/** A larger file can be neither opened nor searched. */
const MAX_HEAD = MAX_NOTE_BYTES

const LF = 0x0a
const CR = 0x0d
const BOM = [0xef, 0xbb, 0xbf]
const FENCE = Buffer.from('---')
const MARKER = Buffer.from('cairn-type: secrets')

const startsWith = (bytes: Uint8Array, prefix: ArrayLike<number>, at = 0): boolean => {
  for (let i = 0; i < prefix.length; i++) if (bytes[at + i] !== prefix[i]) return false
  return true
}
const equals = (bytes: Uint8Array, want: Uint8Array): boolean =>
  bytes.length === want.length && startsWith(bytes, want)

/** The text after the last break is a line only when the text is `whole`: it
 *  may have been cut short. */
function* editorLines(text: Uint8Array, whole: boolean): Generator<Uint8Array> {
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const b = text[i]
    if (b !== LF && b !== CR) continue
    yield text.subarray(start, i)
    if (b === CR && text[i + 1] === LF) i += 1
    start = i + 1
  }
  if (whole) yield text.subarray(start)
}

/** The text of a file that starts with the mark of UTF-16, as UTF-8. The page opens
 *  no such note, but another app does, and the search reads it. */
export function fromUtf16(bytes: Uint8Array): Buffer | undefined {
  const little = bytes[0] === 0xff && bytes[1] === 0xfe
  const big = bytes[0] === 0xfe && bytes[1] === 0xff
  if (!little && !big) return undefined
  return Buffer.from(new TextDecoder(little ? 'utf-16le' : 'utf-16be').decode(bytes))
}

/** The verdict on a file that starts with `head`, or `undefined` when the head
 *  ends before the walk can decide. `eof`: `head` is the whole file. */
export function classifyHead(head: Uint8Array, eof: boolean): boolean | undefined {
  /* Half a character at the end of a part would be decoded as another one. */
  const decoded = fromUtf16(eof ? head : head.subarray(0, head.length & ~1))
  if (decoded !== undefined) {
    const verdict = startsWith(decoded, FENCE.subarray(0, decoded.length))
      ? classifyText(normalise(decoded).text, eof)
      : false
    decoded.fill(0)
    return verdict
  }
  /* Most notes stop here, before anything is copied. */
  if (!startsWith(head, FENCE, startsWith(head, BOM) ? BOM.length : 0)) {
    /* Under 6 bytes a BOM and the fence may both still be arriving. */
    return eof || head.length >= BOM.length + FENCE.length ? false : undefined
  }
  const { text } = normalise(head)
  const verdict = classifyText(text, eof)
  /* A copy, in a thread that lives long. */
  if (text.buffer !== head.buffer) text.fill(0)
  return verdict
}

function classifyText(whole: Uint8Array, eof: boolean): boolean | undefined {
  let text = whole
  if (!eof) {
    /* A trailing `\r` may yet pair with a `\n`, so it does not end a line. */
    while (text.at(-1) === CR) text = text.subarray(0, -1)
  }
  const lines = editorLines(text, eof)
  const first = lines.next()
  if (first.done === true) return undefined
  if (!equals(first.value, FENCE)) return false
  let marked = false
  let walked = 0
  for (const line of lines) {
    if (equals(line, FENCE)) return marked
    if (equals(line, MARKER)) marked = true
    walked += 1
    if (walked === MAX_LINES) return false
  }
  return eof ? false : undefined
}

/** The same for bytes that are in memory already. */
export function isSecretHead(head: Uint8Array): boolean {
  const verdict = classifyHead(head.subarray(0, FIRST_READ), head.length <= FIRST_READ)
  return verdict ?? classifyHead(head, true) === true
}

/** The verdict through `read`, which gives the file's next bytes into the given
 *  space and says how many; 0 is the end. */
export function secretVerdict(read: (into: Uint8Array) => number): boolean {
  let buf = new Uint8Array(FIRST_READ)
  let have = 0
  try {
    for (;;) {
      let eof = false
      while (have < buf.length) {
        const got = read(buf.subarray(have))
        if (got === 0) {
          eof = true
          break
        }
        have += got
      }
      const verdict = classifyHead(buf.subarray(0, have), eof)
      if (verdict !== undefined) return verdict
      if (eof || buf.length > MAX_HEAD) return false
      /* One byte past the cap, so a file of exactly that size reaches its end. */
      const grown = new Uint8Array(Math.min(buf.length * 2, MAX_HEAD + 1))
      grown.set(buf)
      buf.fill(0)
      buf = grown
    }
  } finally {
    /* The core's thread, which asks this about every note, never ends. */
    buf.fill(0)
  }
}

/** Reads from the start of the file whatever its position is, and leaves the
 *  position alone. `undefined` when the file cannot be read. */
export function readSecretVerdict(fd: number): boolean | undefined {
  let at = 0
  try {
    return secretVerdict((into) => {
      const got = readSync(fd, into, 0, into.length, at)
      at += got
      return got
    })
  } catch {
    return undefined
  }
}
