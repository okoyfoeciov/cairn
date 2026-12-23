// tests/frontend/newest-asar.test.mjs -- which Obsidian tools/obsidian-live.mjs
// asks.  The wrong one answers for a build that nobody runs.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newestAsar } from '../../tools/newest-asar.mjs'

const asar = (v) => `obsidian-${v}.asar`

test('versions are compared as numbers, part by part', () => {
  for (const [older, newer] of [['1.13.7', '1.13.10'], ['1.9.0', '1.10.0'], ['1.99.99', '2.0.0'], ['1.13.7', '1.13.8']]) {
    assert.equal(newestAsar([asar(older), asar(newer)]), asar(newer))
    assert.equal(newestAsar([asar(newer), asar(older)]), asar(newer), 'the order of the folder decided')
  }
})

test('any other file is ignored', () => {
  assert.equal(newestAsar(['obsidian.json', 'obsidian-1.14.asar', 'obsidian-9.9.9.asar.part', 'x-obsidian-9.9.9.asar', asar('1.13.7')]),
    asar('1.13.7'))
  assert.equal(newestAsar(['obsidian.json']), null)
  assert.equal(newestAsar([]), null)
})
