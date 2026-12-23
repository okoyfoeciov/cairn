/* Writes the frames that `tests/frontend/note_frame.test.mjs` decodes. That
 * suite may not know the layout, so the encoder has to supply its valid frames.
 *
 * Every case is also checked here: a generator that only wrote what the encoder
 * does today would turn a regression into a new fixture. */

import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  FLAG_BOM,
  FLAG_CRLF,
  NOTE_HEADER,
  denormalise,
  encodeNote,
  normalise,
} from '../src/note-frame.ts'
import { decodeNote } from './decode-note.ts'

const OUT =
  process.env['CAIRN_FRAME_FIXTURE_OUT'] ??
  fileURLToPath(new URL('../../tests/fixtures/frames', import.meta.url))

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

/** Renamed into place: `npm test` runs the suite that reads these files at the
 *  same time, and it must never see half of one. */
function put(name: string, content: string | Uint8Array): void {
  const part = join(OUT, `${name}.${process.pid}`)
  writeFileSync(part, content)
  renameSync(part, join(OUT, name))
}

/** `unit` repeated while a whole one still fits, then filled to exactly `bytes`
 *  with a one-byte character and a final newline, so no character is split. */
function sized(unit: string, bytes: number, fill: string): Buffer {
  const body = Buffer.from(unit.repeat(Math.floor(bytes / Buffer.byteLength(unit))))
  const out = Buffer.alloc(bytes, fill)
  body.copy(out)
  if (body.length < bytes) out.write('\n', bytes - 1)
  assert.equal(out.length, bytes)
  return out
}

/** CONTRACT §2.4's seven cases: the name, and the file as it is on disk. */
function cases(): [string, Buffer][] {
  return [
    ['01-lf', Buffer.from('# Meeting notes\n\n- ship it\n- then ship it again\n')],
    ['02-crlf', Buffer.from('# Meeting notes\r\n\r\n- ship it\r\n- then ship it again\r\n')],
    ['03-bom-lf', Buffer.concat([BOM, Buffer.from('# BOM then LF\n\nplain ascii body\n')])],
    [
      '04-bom-crlf',
      Buffer.concat([BOM, Buffer.from('# BOM then CRLF\r\n\r\nplain ascii body\r\n')]),
    ],
    [
      '05-bom-crlf-cjk-emoji',
      Buffer.concat([
        BOM,
        Buffer.from('# 会議のメモ 🚀\r\n\r\n- 出荷する ✅\r\n- 日本語とemoji😀が混ざる\r\n'),
      ]),
    ],
    ['06-cjk-200kib', sized('日本語のテキスト', 200 * 1024, '.')],
    [
      '07-ascii-1mib',
      sized('the quick brown fox jumps over the lazy dog 0123456789\n', 1024 * 1024, 'x'),
    ],
  ]
}

test('emit frame fixtures', () => {
  mkdirSync(OUT, { recursive: true })
  /* Fixed, so a second run writes the same bytes. */
  const mtimeMs = Date.UTC(2024, 5, 1, 12)
  assert.equal(mtimeMs, 1_717_243_200_000)

  const all = cases()
  assert.equal(all.length, 7, 'the contract names seven cases')

  for (const [name, raw] of all) {
    const { text, flags } = normalise(raw)
    const seen = Buffer.from(text)

    assert.ok(raw.equals(denormalise(text, flags)), `${name}: round trip is not byte-identical`)
    assert.ok(!seen.subarray(0, 3).equals(BOM), `${name}: a BOM survived into the editor text`)
    assert.ok(!seen.includes('\r'), `${name}: a CR survived into the editor text`)

    /* Two wrong halves can still round-trip, so the flags are checked against
     * the file. */
    assert.equal((flags & FLAG_BOM) !== 0, raw.subarray(0, 3).equals(BOM), `${name}: FLAG_BOM`)
    assert.equal((flags & FLAG_CRLF) !== 0, raw.includes('\r\n'), `${name}: FLAG_CRLF`)

    const frame = encodeNote(mtimeMs, flags, text)
    assert.equal(frame.length, NOTE_HEADER + text.length, `${name}: frame length`)
    const got = decodeNote(frame)
    assert.equal(got.mtimeMs, mtimeMs, `${name}: mtime`)
    assert.equal(got.flags, flags, `${name}: flags`)
    assert.equal(got.text, seen.toString(), `${name}: content`)

    put(`${name}.frame`, frame)
    put(`${name}.src`, raw)
    put(`${name}.flags`, String(flags))
  }

  const written = readdirSync(OUT).filter((f) => f.endsWith('.frame'))
  assert.equal(written.length, 7, 'the page suite needs all seven on disk')
})

/* Otherwise "the flags survive the frame" is tested against a constant. */
test('fixtures cover all four flag combinations', () => {
  const seen = new Set(cases().map(([, raw]) => normalise(raw).flags))
  assert.deepEqual([...seen].sort(), [0, FLAG_CRLF, FLAG_BOM, FLAG_BOM | FLAG_CRLF])
})
