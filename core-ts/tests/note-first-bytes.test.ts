/* The first bytes of a note: only a whole byte order mark is taken off, and the
 * first line break is a line break like the others. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FLAG_CRLF, denormalise, normalise } from '../src/note-frame.ts'

/** The text the page gets, and the bytes a save without an edit writes. */
function opened(raw: string | Buffer): { text: string; flags: number; saved: string } {
  const bytes = Buffer.from(raw)
  const { text, flags } = normalise(bytes)
  return {
    text: Buffer.from(text).toString('latin1'),
    flags,
    saved: Buffer.from(denormalise(text, flags)).toString('latin1'),
  }
}
const latin1 = (s: string): string => Buffer.from(s).toString('latin1')

test('a first letter that shares bytes with the byte order mark is kept', () => {
  /* EF BB 80, EF BC 81, EF AC 81, E4 BB A5, E3 80 BF: one or two bytes of EF BB BF. */
  for (const first of ['\uFEC0', '\uFF01', '\uFB01', '\u4EE5', '\u303F', '\u00BF']) {
    const note = `${first} first line\n`
    assert.deepEqual(opened(note), { text: latin1(note), flags: 0, saved: latin1(note) }, first)
  }
})

test('a line break in the very first place is kept, and tells the line endings', () => {
  assert.deepEqual(opened('\r\n'), { text: '\n', flags: FLAG_CRLF, saved: '\r\n' })
  assert.deepEqual(opened('\r\nword'), { text: '\nword', flags: FLAG_CRLF, saved: '\r\nword' })
  /* A mixed file is unified on CRLF, by the contract; nothing goes missing. */
  assert.deepEqual(opened('\nword\r\n'), { text: '\nword\n', flags: FLAG_CRLF, saved: '\r\nword\r\n' })
})
