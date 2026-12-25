// The three helpers the probes share (electron-shell/harness/page.mjs), with a
// fake window and a stand-in for `electron`.

import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const calls = []
let copied = null
globalThis.__electron = {
  app: { exit: (code) => calls.push('exit ' + code) },
  clipboard: {
    readText: async () => { if (copied === null) throw new Error('no clipboard here'); return copied },
    // Done only a moment later, so a restore that nobody waited for comes after the print.
    writeText: async (t) => { await null; await null; copied = t; calls.push('copy ' + t) },
  },
}
registerHooks({
  resolve: (name, context, next) => name === 'electron'
    ? { url: 'data:text/javascript,export const { app, clipboard } = globalThis.__electron', shortCircuit: true }
    : next(name, context),
})
const { FONT_REFERENCE, keepClipboard, reportAfter } = await import('../../electron-shell/harness/page.mjs')

beforeEach(() => { calls.length = 0; copied = null })

/** Runs one report to its exit and gives back what happened, in order. */
async function report(t, answer, options) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'log', (line) => calls.push(line))
  const win = { webContents: { executeJavaScript: async (script) => { calls.push('run ' + script); return answer() } } }
  reportAfter(win, 'TAG', 2600, 'the script', options)
  t.mock.timers.tick(2599)
  assert.deepEqual(calls, [], 'it did not wait')
  t.mock.timers.tick(1)
  for (let i = 0; i < 20 && !calls.some((c) => c.startsWith('exit')); i++) await Promise.resolve()
  return calls
}

test('reportAfter waits, runs the script, prints one tagged line and exits 0', async (t) => {
  assert.deepEqual(await report(t, () => ({ a: 1 })), ['run the script', 'TAG {"a":1}', 'exit 0'])
})

test('a script that fails is still reported, under its tag', async (t) => {
  const got = await report(t, () => { throw new Error('no row') })
  assert.deepEqual(got, ['run the script', 'TAG {"error":"no row"}', 'exit 0'])
})

for (const [how, answer, rest] of [
  ['answered', () => ({ a: 1 }), '"a":1'],
  ['failed', () => { throw new Error('no row') }, '"error":"no row"'],
]) {
  test(`finish adds to the report and gives the clipboard back before the print: a script that ${how}`, async (t) => {
    copied = 'the user\'s'
    const putBack = keepClipboard()
    copied = 'the probe\'s'
    const got = await report(t, answer, {
      async finish(out) { out.clipboard = copied; await putBack() },
    })
    assert.deepEqual(got, ['run the script', 'copy the user\'s', `TAG {${rest},"clipboard":"the probe's"}`, 'exit 0'])
  })
}

test('a clipboard that cannot be read is left alone', async () => {
  const putBack = keepClipboard()
  copied = 'something newer'
  await putBack()
  assert.deepEqual(calls, [])
})

test('FONT_REFERENCE is page source that declares refBox and leaves nothing behind', () => {
  const body = []
  const el = () => ({ style: {}, children: [], appendChild(c) { this.children.push(c) }, remove() { body.splice(body.indexOf(this), 1) },
    getBoundingClientRect() { return { width: this.textContent.length * 4 } } })
  const document = { createElement: el, body: { appendChild: (e) => body.push(e) } }
  const getComputedStyle = (e) => ({ letterSpacing: e.spacing ?? '0px', minWidth: /min-width:1ch$/.test(e.style?.cssText) ? '8px' : '0px' })
  const refBox = new Function('document', 'getComputedStyle', FONT_REFERENCE + '; return refBox')(document, getComputedStyle)
  assert.deepEqual(refBox({ spacing: '1px' }, '', '    '), { w: 16, minWidth: '0px' })
  assert.deepEqual(refBox({}, 'min-width:1ch', ''), { w: 0, minWidth: '8px' })
  assert.deepEqual(body, [])
})
