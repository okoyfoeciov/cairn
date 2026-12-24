import assert from 'node:assert/strict'
import type { BigIntStats } from 'node:fs'
import { test } from 'node:test'

import { HANDED_OUT_CAP, HandedOut } from '../src/handed-out.ts'

const file = (mtimeNs: bigint, size = 5n): BigIntStats => ({ mtimeNs, size }) as BigIntStats
const AT = 1_700_000_000_123_456_700n
const MS = 1_700_000_000_123

test('a version is told by its microseconds and its size', () => {
  const notes = new HandedOut()
  notes.record('/a', file(AT))
  assert.equal(notes.isStill('/a', MS, file(AT)), true)
  assert.equal(notes.isStill('/a', MS, file(AT + 200n)), true, 'a disk that rounds is no change')
  assert.equal(notes.isStill('/a', MS, file(AT + 1_000n)), false)
  assert.equal(notes.isStill('/a', MS, file(AT, 6n)), false)
  assert.equal(notes.isStill('/a', MS, file(AT + 1_000_000n)), false)
})

test('what the page has from elsewhere is told by its milliseconds', () => {
  const notes = new HandedOut()
  assert.equal(notes.isStill('/a', MS, file(AT, 6n)), true)
  assert.equal(notes.isStill('/a', MS, file(AT + 1_000_000n)), false)
  /* A later version was handed out than the one that this save is based on. */
  notes.record('/a', file(AT + 1_000_000n))
  assert.equal(notes.isStill('/a', MS, file(AT, 6n)), true)
  assert.equal(notes.isStill('/a', MS, file(AT + 1_000_000n)), false)
  notes.record('/a', file(AT))
  notes.clear()
  assert.equal(notes.isStill('/a', MS, file(AT, 6n)), true)
})

test('the notes that were handed out last are held', () => {
  const notes = new HandedOut()
  const isHeld = (abs: string): boolean => !notes.isStill(abs, MS, file(AT, 6n))
  for (let i = 0; i < HANDED_OUT_CAP; i++) notes.record(`/${i}`, file(AT))
  notes.record('/0', file(AT))
  notes.record('/one more', file(AT))
  assert.deepEqual(['/0', '/1', '/2', '/one more'].map(isHeld), [true, false, true, true])
})
