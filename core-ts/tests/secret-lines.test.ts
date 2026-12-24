/* A line that only has the length of the closer or of the marker is neither. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isSecretHead } from '../src/secret-head.ts'

const secret = (...lines: string[]): boolean => isSecretHead(Buffer.from(lines.join('\n')))

test('a short line before the marker does not hide a secret file', () => {
  assert.equal('- a'.length, '---'.length)
  assert.equal(secret('---', 'tags:', '- a', 'cairn-type: secrets', '---', ''), true)
  assert.equal(secret('---', 'tags:', '- a', '---', ''), false)
})

test('another line of the length of the marker does not make a note a secret file', () => {
  const line = 'cairn-type: journals'.slice(0, 'cairn-type: secrets'.length)
  assert.equal(line.length, 'cairn-type: secrets'.length)
  assert.equal(secret('---', line, '---', ''), false)
})
