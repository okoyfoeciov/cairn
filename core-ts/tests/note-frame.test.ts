import assert from 'node:assert/strict'
import { isUtf8 } from 'node:buffer'
import { test } from 'node:test'

import { VaultError } from '../src/error.ts'
import {
  FLAG_BOM,
  FLAG_CRLF,
  MAX_NOTE_BYTES,
  NOTE_HEADER,
  decodeNote,
  denormalise,
  encodeNote,
  normalise,
} from '../src/note-frame.ts'

const BOM = Buffer.from([0xef, 0xbb, 0xbf])
const b = (s: string): Buffer => Buffer.from(s)
const bom = (s: string): Buffer => Buffer.concat([BOM, b(s)])

/** Byte for byte, whatever kind of view each side is. */
function sameBytes(got: Uint8Array, want: Uint8Array, message?: string): void {
  assert.ok(Buffer.from(got).equals(want), message ?? `${Buffer.from(got)} != ${Buffer.from(want)}`)
}

function refused(frame: Uint8Array, reason: string): void {
  assert.throws(
    () => decodeNote(frame),
    (e: unknown) => {
      assert.ok(e instanceof VaultError)
      assert.deepEqual(e.wire, { kind: 'invalidPath', path: '', reason })
      return true
    }
  )
}

/* The page's decoder is written against these offsets. */
test('frame layout is contract 2.1', () => {
  const f = encodeNote(-1, FLAG_CRLF | FLAG_BOM, b('hi'))
  assert.equal(f.length, NOTE_HEADER + 2)
  const dv = new DataView(f.buffer, f.byteOffset, f.byteLength)
  assert.equal(dv.getUint32(0, true), 0x4e4f_5445)
  /* Little-endian, so a hex dump shows "ETON". */
  sameBytes(f.subarray(0, 4), b('ETON'))
  assert.equal(dv.getUint32(4, true), 1)
  assert.equal(dv.getBigInt64(8, true), -1n)
  assert.equal(dv.getUint32(16, true), 2)
  assert.equal(dv.getUint32(20, true), 3)
  sameBytes(f.subarray(NOTE_HEADER), b('hi'))
  assert.equal(NOTE_HEADER, 24)
  assert.equal(MAX_NOTE_BYTES, 8_388_608)
})

test('a frame owns its whole buffer', () => {
  /* A small Buffer is a slice of a shared pool; its bytes must be copied out. */
  const f = encodeNote(1, 0, b('pooled'))
  assert.equal(f.byteOffset, 0)
  assert.equal(f.byteLength, f.buffer.byteLength)
})

/* The header is often valid UTF-8, so only the magic catches a decoder that
 * reads the text from a wrong offset. The last count shows how often. */
test('t2.5: realistic mtimes never decode as content', () => {
  const START = 1_577_836_800_000 // 2020-01-01
  const END = 1_893_456_000_000 // 2030-01-01
  const N = 200_000
  const step = (END - START) / N
  assert.ok(Number.isInteger(step))
  const content = b('# note\nbody\n')
  let headerIsValidUtf8 = 0
  let wrongOffsetCaught = 0
  for (let i = 0; i < N; i++) {
    const mtime = START + i * step
    const f = encodeNote(mtime, FLAG_CRLF, content)

    const got = decodeNote(f)
    assert.equal(got.mtimeMs, mtime)
    assert.equal(got.flags, FLAG_CRLF)
    assert.ok(content.equals(got.text))

    try {
      decodeNote(f.subarray(8))
    } catch {
      wrongOffsetCaught += 1
    }
    if (isUtf8(f.subarray(0, NOTE_HEADER))) headerIsValidUtf8 += 1
  }
  assert.equal(wrongOffsetCaught, N, 'a wrong offset was silently accepted')
  assert.equal(headerIsValidUtf8, 7_162)
})

test('t2.2 and t2.4: decoder guards', () => {
  refused(b('# just a markdown file, long enough\n'), 'note frame magic mismatch')
  refused(b('# just a markdown file\n'), 'note frame too short')
  refused(b('ETON'), 'note frame too short')
  refused(new Uint8Array(0), 'note frame too short')

  const patched = (at: number, value: number): Uint8Array => {
    const f = encodeNote(0, 0, b('hi'))
    new DataView(f.buffer).setUint32(at, value, true)
    return f
  }
  refused(patched(4, 2), 'note frame version mismatch')
  refused(patched(16, 99), 'note frame size disagrees with the body')
  refused(
    Buffer.concat([encodeNote(0, 0, b('hi')), b('!')]),
    'note frame size disagrees with the body'
  )
  refused(encodeNote(0, 0, b('hi')).subarray(0, -1), 'note frame size disagrees with the body')
})

test('a frame inside a larger buffer is read from its own offset', () => {
  const frame = encodeNote(1234, FLAG_BOM, b('text'))
  const outer = Buffer.concat([b('xxxxx'), frame, b('yyy')])
  const got = decodeNote(outer.subarray(5, 5 + frame.length))
  assert.equal(got.mtimeMs, 1234)
  assert.equal(got.flags, FLAG_BOM)
  sameBytes(got.text, b('text'))
})

test('g-rt: normalise then denormalise is the identity', () => {
  const cjk = '\u4f60\u597d\u4e16\u754c \u{1f600}\u{1f1ef}\u{1f1f5}'
  const cases: [string, Buffer][] = [
    ['LF', b('one\ntwo\nthree\n')],
    ['CRLF', b('one\r\ntwo\r\nthree\r\n')],
    ['BOM+LF', bom('one\ntwo\n')],
    ['BOM+CRLF', bom('one\r\ntwo\r\n')],
    ['BOM+CRLF+CJK+emoji', bom(`${cjk}\r\n${cjk}\r\n`)],
    ['200KiB CJK', b(cjk.repeat(Math.floor((200 * 1024) / Buffer.byteLength(cjk))))],
    ['1MiB ASCII', b('the quick brown fox\n'.repeat(Math.floor((1024 * 1024) / 20)))],
  ]
  assert.equal(cases.length, 7)
  for (const [name, raw] of cases) {
    const before = Buffer.from(raw)
    const { text, flags } = normalise(raw)
    const seen = Buffer.from(text)
    assert.ok(!seen.subarray(0, 3).equals(BOM), `${name}: a BOM leaked into the editor text`)
    assert.ok(!seen.includes('\r\n'), `${name}: a CR leaked into the editor text`)
    assert.ok(isUtf8(seen), `${name}: not UTF-8 after normalise`)
    sameBytes(denormalise(text, flags), raw, `${name}: round trip is not byte-identical`)
    sameBytes(raw, before, `${name}: normalise changed the bytes it was given`)
  }
})

test('flags record what the file actually had', () => {
  assert.equal(normalise(b('a\nb')).flags, 0)
  assert.equal(normalise(b('a\r\nb')).flags, FLAG_CRLF)
  assert.equal(normalise(bom('a\nb')).flags, FLAG_BOM)
  assert.equal(normalise(bom('a\r\nb')).flags, FLAG_BOM | FLAG_CRLF)

  const empty = normalise(new Uint8Array(0))
  assert.equal(empty.text.length, 0)
  assert.equal(empty.flags, 0)
  const bomOnly = normalise(BOM)
  assert.equal(bomOnly.text.length, 0)
  assert.equal(bomOnly.flags, FLAG_BOM)
  sameBytes(denormalise(new Uint8Array(0), FLAG_BOM), BOM)
})

test('only the first BOM is a mark, the second is content', () => {
  const raw = Buffer.concat([BOM, bom('a')])
  const { text, flags } = normalise(raw)
  assert.equal(flags, FLAG_BOM)
  sameBytes(text, bom('a'))
  sameBytes(denormalise(text, flags), raw)
})

test('a lone CR survives untouched', () => {
  const raw = b('a\rb\r\nc\r')
  const { text, flags } = normalise(raw)
  assert.equal(flags, FLAG_CRLF)
  sameBytes(text, b('a\rb\nc\r'))
  sameBytes(denormalise(text, flags), raw)
})

test('CR CR LF loses one CR and gets it back', () => {
  const raw = b('a\r\r\nb')
  const { text, flags } = normalise(raw)
  assert.equal(flags, FLAG_CRLF)
  sameBytes(text, b('a\r\nb'))
  sameBytes(denormalise(text, flags), raw)
})

/* A limitation, not a feature: one flag cannot describe a mixed file. The save
 * may ADD a CR, and must never drop one. */
test('mixed eol is unified, not silently stripped', () => {
  const { text, flags } = normalise(b('crlf\r\nlf\ncrlf\r\n'))
  assert.equal(flags, FLAG_CRLF)
  sameBytes(text, b('crlf\nlf\ncrlf\n'))
  sameBytes(denormalise(text, flags), b('crlf\r\nlf\r\ncrlf\r\n'))
})
