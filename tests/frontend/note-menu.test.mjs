// Owner: 03.  `node --test tests/frontend/note-menu.test.mjs`.
//
// The note's own context menu: which rows it offers, what Copy and Paste do,
// and where a failed Copy reports.  The SHIPPED `src/editor.ts` and `menu.ts`
// over `_editor-shim.mjs`'s `EditorView`; the clipboards are stand-ins.  The
// image menu, and the race between the two, are
// `electron-shell/image-copy.test.mjs`.

import { test, before, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { buildBundle } from './_bundle.mjs'
import { viewShim } from './_editor-shim.mjs'
import { AElement, ADocument, installGlobals } from './_minidom.mjs'

/** @type {any} */ let ED
/** @type {any} */ let doc
/** @type {any} */ let viewDom
/** What `navigator.clipboard` is during a test. */
let clipboard

before(async () => {
  const bundle = await buildBundle(`
    export * from './src/editor.ts'
    export { closeMenu } from './src/menu.ts'
  `, { plugins: [viewShim] })
  installGlobals()
  // No `<img>` here: the image test in the handler has to answer no.
  globalThis.HTMLImageElement = class {}
  globalThis.HTMLElement = AElement
  doc = new ADocument()
  doc.documentElement.style = {}
  doc.addEventListener = doc.removeEventListener = () => {}
  const createElement = doc.createElement.bind(doc)
  doc.createElement = (tag) => {
    const el = createElement(tag)
    return Object.assign(el, { style: {}, appendChild: (kid) => (el.append(kid), kid) })
  }
  doc.body = doc.createElement('body')
  viewDom = doc.createElement('div')
  globalThis.document = doc
  globalThis.window = { __PIXELTEST__: true, addEventListener() {} }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get clipboard() { return clipboard } } })
  ED = await import(bundle)
  ED.mountEditor({ viewDom })
})

beforeEach(() => { clipboard = undefined })
afterEach(() => { ED.closeMenu(); ED.showEmpty() })

const settle = () => new Promise((r) => setImmediate(r))
const no = (why) => async () => { throw new Error(why) }
const view = () => globalThis.window.__CM_VIEW__
const rows = () => doc.body.querySelectorAll('.ctx-item').map((r) => r.textContent)

/** Open a note holding `text`, select `[from, to]` and right-click it. */
async function menuOver(text, [from, to], ipc) {
  ED.configureEditor({
    readNote: async () => ({ text, mtimeMs: 1, flags: 0 }),
    writeNote: async () => ({ mtimeMs: 1 }),
    ...ipc,
  })
  assert.equal((await ED.openNote('a.md')).ok, true)
  view().dispatch({ selection: { anchor: from, head: to } })
  await rightClick()
}

async function rightClick() {
  let prevented = false
  viewDom.dispatch('contextmenu', { target: viewDom, clientX: 5, clientY: 6, preventDefault() { prevented = true } })
  assert.equal(prevented, true, "the engine's own menu is always stopped")
  await settle()
}

async function pick(label) {
  const row = doc.body.querySelectorAll('.ctx-item').find((r) => r.textContent === label)
  row.dispatch('click', { preventDefault() {}, stopPropagation() {} })
  await settle()
}

/** Every line written to `console.error` from here to the end of the test. */
function errors(t) {
  const lines = []
  t.mock.method(console, 'error', (line) => { lines.push(line) })
  return lines
}

test('Copy needs a selection, Paste needs text and an editable note', async () => {
  const text = { readClipboardText: async () => 'clip' }
  const none = { readClipboardText: async () => '' }
  for (const [range, ipc, want] of [
    [[0, 3], text, ['Copy', 'Paste']],
    [[0, 3], none, ['Copy']],
    [[2, 2], text, ['Paste']],
    [[2, 2], none, []],
    [[2, 2], { readClipboardText: no('refused') }, []],
  ]) {
    await menuOver('hello', range, ipc)
    assert.deepEqual(rows(), want, JSON.stringify(range))
    ED.closeMenu()
  }

  await menuOver('hello', [0, 3], text)
  ED.markVaultLost()
  assert.equal(view().state.readOnly, true, 'precondition: a lost vault is read-only')
  await rightClick()
  assert.deepEqual(rows(), ['Copy'], 'a read-only note can still be copied out of')
})

test("Paste replaces the selection with the text the shell read", async () => {
  clipboard = { readText: async () => 'browser' }
  await menuOver('hello', [0, 4], { readClipboardText: async () => 'J' })
  await pick('Paste')
  assert.equal(view().state.doc.toString(), 'Jo')
  assert.equal(ED.isDirty(), true)
  await ED.flushNow('manual')
})

test('Copy writes the selected text through the browser, and the shell is not asked', async (t) => {
  const lines = errors(t)
  const wrote = []
  clipboard = { writeText: async (s) => { wrote.push(s) } }
  await menuOver('hello', [1, 3], {
    readClipboardText: async () => '', writeClipboardText: async (s) => { wrote.push('shell ' + s) },
  })
  await pick('Copy')
  assert.deepEqual([wrote, lines], [['el'], []])
})

test('a refused Copy goes to the shell, and only its failure is reported', async (t) => {
  const lines = errors(t)
  const wrote = []
  clipboard = { writeText: no('Document is not focused') }
  const readClipboardText = async () => ''
  await menuOver('hello', [1, 3], { readClipboardText, writeClipboardText: async (s) => { wrote.push(s) } })
  await pick('Copy')
  assert.deepEqual([wrote, lines], [['el'], []])

  await menuOver('hello', [1, 3], { readClipboardText, writeClipboardText: no('too long') })
  await pick('Copy')
  await menuOver('hello', [1, 3], { readClipboardText })
  await pick('Copy')
  assert.deepEqual(lines, [
    'cairn[editor-copy]: too long',
    'cairn[editor-copy]: clipboard write failed and no IPC fallback is configured',
  ])
})
