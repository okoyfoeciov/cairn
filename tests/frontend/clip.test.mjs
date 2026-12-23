// Owner: 03.  `node --test tests/frontend/clip.test.mjs`.
//
// `src/clip.ts`: the browser's clipboard and the shell's, in one order.  Its
// callers' half — which menu, which error text — is `memoir-page.test.mjs` for
// the journal and `electron-shell/image-copy.test.mjs` for the note.

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'

/** @type {any} */ let C
let clipboard

before(async () => {
  C = await importBundle("export * from './src/clip.ts'")
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get clipboard() { return clipboard } } })
})

const settle = () => new Promise((r) => setImmediate(r))

/** One Copy: what reached each clipboard, and what was reported. */
async function copy(writeText, ipcWrite) {
  const log = []
  clipboard = writeText && { writeText: (t) => { log.push('browser ' + t); return writeText() } }
  const answer = C.writeClipboard('x', ipcWrite && ((t) => { log.push('shell ' + t); return ipcWrite() }),
    (e) => { log.push(e === null ? 'no writer' : 'error ' + e.message) })
  const inClick = [...log]
  await settle()
  return { answer, inClick, log }
}
const ok = async () => {}
const no = (why) => async () => { throw new Error(why) }

test('writeClipboard: the browser is written to before the function returns, and that is all', async () => {
  assert.deepEqual(await copy(ok, ok), { answer: undefined, inClick: ['browser x'], log: ['browser x'] })
})

test('writeClipboard: a rejection goes to the shell', async () => {
  assert.deepEqual((await copy(no('Document is not focused'), ok)).log, ['browser x', 'shell x'])
})

test('writeClipboard: a throw goes to the shell inside the same call', async () => {
  const thrown = await copy(() => { throw new Error('sync') }, ok)
  assert.deepEqual(thrown.inClick, ['browser x', 'shell x'])
  assert.deepEqual((await copy(null, ok)).log, ['shell x'], 'no async clipboard at all')
})

test("writeClipboard: the shell's failure, or its absence, is reported once", async () => {
  assert.deepEqual((await copy(no('focus'), no('too long'))).log, ['browser x', 'shell x', 'error too long'])
  assert.deepEqual((await copy(no('focus'), undefined)).log, ['browser x', 'no writer'])
  assert.deepEqual((await copy(null, undefined)).log, ['no writer'])
})

test('probeClipboard: the reader it is given, else the browser, else nothing', async () => {
  clipboard = { readText: async () => 'browser' }
  assert.equal(await C.probeClipboard(async () => 'shell'), 'shell')
  assert.equal(await C.probeClipboard(), 'browser')
  assert.equal(await C.probeClipboard(no('refused')), '', 'a refusing shell does not fall through to the browser')
  clipboard = { readText: no('NotAllowedError') }
  assert.equal(await C.probeClipboard(), '')
  clipboard = undefined
  assert.equal(await C.probeClipboard(), '')
})
