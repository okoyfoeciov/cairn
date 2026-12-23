/* The note read/write frame (CONTRACT §2). The only copy of the layout on this
 * side; `src/note_frame.js` is the page's decoder and must match it.
 *
 *   0 u32 magic | 4 u32 version | 8 i64 mtime_ms | 16 u32 size | 20 u32 flags | 24 text
 */

import { VaultError } from './error.ts'

export const NOTE_MAGIC = 0x4e4f_5445 // "NOTE"
export const NOTE_VERSION = 1
export const NOTE_HEADER = 24
/** The file had CRLF line endings. */
export const FLAG_CRLF = 1
/** The file started with a UTF-8 BOM. */
export const FLAG_BOM = 2

/** §7.3 case 15. */
export const MAX_NOTE_BYTES = 8 * 1024 * 1024

const CR = 0x0d
const LF = 0x0a
const BOM = Uint8Array.of(0xef, 0xbb, 0xbf)

/** `write_note`'s arguments. `baseMtimeMs: null` is the FORCE case ("Keep
 *  mine"), never "the value was missing". */
export interface WriteArgs {
  rel: string
  flags: number
  baseMtimeMs: number | null
  create: boolean
}

export interface DecodedNote {
  mtimeMs: number
  flags: number
  text: Uint8Array
}

/** Always a buffer of its own, never a slice of Node's pool: the bytes are
 *  handed to the page by their `ArrayBuffer`. */
export function encodeNote(mtimeMs: number, flags: number, content: Uint8Array): Uint8Array {
  const out = new Uint8Array(NOTE_HEADER + content.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, NOTE_MAGIC, true)
  dv.setUint32(4, NOTE_VERSION, true)
  dv.setBigInt64(8, BigInt(mtimeMs), true)
  dv.setUint32(16, content.length, true)
  dv.setUint32(20, flags, true)
  out.set(content, NOTE_HEADER)
  return out
}

/** The same four checks as the page's decoder, in the same order. */
export function decodeNote(buf: Uint8Array): DecodedNote {
  const bad = (reason: string): VaultError => VaultError.invalidPath('', reason)
  if (buf.length < NOTE_HEADER) throw bad('note frame too short')
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (dv.getUint32(0, true) !== NOTE_MAGIC) throw bad('note frame magic mismatch')
  if (dv.getUint32(4, true) !== NOTE_VERSION) throw bad('note frame version mismatch')
  const text = buf.subarray(NOTE_HEADER)
  if (text.length !== dv.getUint32(16, true)) {
    throw bad('note frame size disagrees with the body')
  }
  return { mtimeMs: Number(dv.getBigInt64(8, true)), flags: dv.getUint32(20, true), text }
}

/** Strip one leading BOM (a second one is content), turn `\r\n` into `\n`, and
 *  record both so `denormalise` can put them back.
 *
 *  ONE bit cannot describe a file that mixes `\r\n` and `\n`: the flag is set if
 *  there is ANY `\r\n`, so the first save unifies such a file on CRLF. Leaving
 *  `\r\n` in the text would be worse, because the editor would then drop every
 *  `\r` on save. A lone `\r` is left alone here and in `denormalise`. */
export function normalise(raw: Uint8Array): { text: Uint8Array; flags: number } {
  let flags = 0
  let text = raw
  if (text[0] === BOM[0] && text[1] === BOM[1] && text[2] === BOM[2]) {
    flags |= FLAG_BOM
    text = text.subarray(BOM.length)
  }
  if (Buffer.from(text.buffer, text.byteOffset, text.byteLength).includes('\r\n', 0, 'latin1')) {
    flags |= FLAG_CRLF
    const out = new Uint8Array(text.length)
    let w = 0
    let prevCr = false
    for (const b of text) {
      if (prevCr && b === LF) w -= 1
      out[w++] = b
      prevCr = b === CR
    }
    text = out.subarray(0, w)
  }
  return { text, flags }
}

/** Applied by the core, never by the page: the page sends LF text and flags. */
export function denormalise(text: Uint8Array, flags: number): Uint8Array {
  const bom = (flags & FLAG_BOM) !== 0
  if ((flags & FLAG_CRLF) === 0) {
    if (!bom) return text
    const out = new Uint8Array(BOM.length + text.length)
    out.set(BOM)
    out.set(text, BOM.length)
    return out
  }
  let lines = 0
  for (const b of text) if (b === LF) lines += 1
  const out = new Uint8Array((bom ? BOM.length : 0) + text.length + lines)
  let w = 0
  if (bom) {
    out.set(BOM)
    w = BOM.length
  }
  for (const b of text) {
    if (b === LF) out[w++] = CR
    out[w++] = b
  }
  return out
}
