/**
 * `quietly` (src/livepreview.ts) uses CodeMirror's internal `observer.ignore`.
 *
 * Whatever a version of CodeMirror offers, the change must be made, once; and it
 * must not go through `ignore` while the observer holds something typed that was
 * not read yet, because `ignore` throws that away.  The installed version must
 * still have both parts, or the page is as slow as without them.
 */

import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { importBundle } from './_bundle.mjs'

const { quietly } = await importBundle("export { quietly } from './src/livepreview.ts'")

const run = (observer) => {
  const log = []
  const view = { observer: observer?.(log) }
  quietly(view, () => log.push('change'))
  return log
}
const ignore = (log) => (f) => { log.push('off'); f(); log.push('on') }

test('with nothing pending the change is made with the observer off', () => {
  assert.deepEqual(run((log) => ({ ignore: ignore(log), pendingRecords: () => [] })), ['off', 'change', 'on'])
})

test('with something typed and not read yet it is made in the open', () => {
  assert.deepEqual(run((log) => ({ ignore: ignore(log), pendingRecords: () => [{}] })), ['change'])
})

test('a version without one of the parts, or without the observer, still gets the change', () => {
  assert.deepEqual(run(() => ({ pendingRecords: () => [] })), ['change'])
  assert.deepEqual(run((log) => ({ ignore: ignore(log) })), ['change'])
  assert.deepEqual(run(() => undefined), ['change'])
})

test('the installed CodeMirror has both parts', () => {
  const source = readFileSync(new URL('../../node_modules/@codemirror/view/dist/index.js', import.meta.url), 'utf8')
  const observer = source.slice(source.indexOf('class DOMObserver {'))
  assert.match(observer, /^ {4}ignore\(f\) \{/m)
  assert.match(observer, /^ {4}pendingRecords\(\) \{/m)
})
