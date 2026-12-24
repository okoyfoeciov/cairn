// Owner: 03.  `node --test tests/frontend/title-rename.test.mjs`.
// Spec: CONTRACT.md §5.4.2 (the inline title and its rename), §7.3 case 11.
//
// The SHIPPED `src/editor.ts` and title widget over `_editor-shim.mjs`'s
// `EditorView`: a title is clicked, a name is typed, the field loses the focus,
// and what reaches the transport is what is asserted.  Real clicks, the caret
// and the focus itself are `electron-shell/ime-composition.test.mjs`.

import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { buildBundle } from './_bundle.mjs'
import { viewShim } from './_editor-shim.mjs'
import { ADocument } from './_minidom.mjs'

/** @type {any} */ let ED
/** @type {any} */ let doc

before(async () => {
  const bundle = await buildBundle(`
    export * from './src/editor.ts'
    export { titleField } from './src/livepreview.ts'
    export { vaultApplied, vaultReleased } from './src/session.ts'
  `, { plugins: [viewShim] })
  doc = new ADocument()
  doc.documentElement.style = {}
  doc.addEventListener = () => {}
  const createElement = doc.createElement.bind(doc)
  doc.createElement = (tag) => {
    const el = createElement(tag)
    return Object.assign(el, { appendChild: (kid) => (el.append(kid), kid), setSelectionRange() {} })
  }
  globalThis.document = doc
  globalThis.window = { __PIXELTEST__: true, addEventListener() {} }
  ED = await import(bundle)
  ED.mountEditor({})
})

beforeEach(() => { ED.showEmpty() })

/** Longer than the one task the field waits before it closes. */
const settle = () => new Promise((r) => setTimeout(r, 5))

/** A transport that writes down when each call starts and ends. */
function makeIpc(files) {
  const ipc = {
    files: { ...files }, log: [], held: [], holdWrites: false, failRenameWith: null,
    async readNote(path) {
      if (ipc.files[path] === undefined) throw { kind: 'notFound' }
      return { text: ipc.files[path], mtimeMs: 1, flags: 0 }
    },
    async writeNote(path, text) {
      ipc.log.push('write ' + path)
      if (ipc.holdWrites) await new Promise((r) => ipc.held.push(r))
      ipc.files[path] = text
      ipc.log.push('written ' + path)
      return { mtimeMs: 1 }
    },
    async renameEntry(path, name) {
      ipc.log.push('rename ' + path + ' -> ' + name)
      const err = ipc.failRenameWith
      if (err) { ipc.failRenameWith = null; throw err }
      const to = path.replace(/[^/]+$/, name)
      ipc.files[to] = ipc.files[path]
      delete ipc.files[path]
      return { path: to }
    },
  }
  return ipc
}

/** A held write blocks the one write chain, so a failed assertion must still
 *  let it go or every later test waits for ever. */
function release(ipc) {
  ipc.holdWrites = false
  ipc.held.splice(0).forEach((r) => r())
}

async function open(ipc, path) {
  ED.configureEditor(ipc)
  const r = await ED.openNote(path)
  assert.equal(r.ok, true, JSON.stringify(r.err))
}

/** The title widget the current state draws. */
function titleWidget() {
  let widget = null
  globalThis.window.__CM_VIEW__.state.field(ED.titleField).between(0, 0, (_f, _t, d) => { widget = d.spec.widget })
  return widget
}

/** Click the title: the element, and the field that opened in it. */
function clickTitle() {
  const el = titleWidget().toDOM().children[0]
  el.dispatch('click', { detail: 1, clientX: 0, clientY: 0 })
  const input = el.querySelector('.nc-title-edit')
  assert.ok(input, 'the click opened no field')
  return { el, input, error: el.querySelector('.nc-title-error') }
}

const enter = (input) => input.dispatch('keydown', { key: 'Enter', preventDefault() {} })
const leave = (input) => input.dispatch('blur', {})
const isOpen = (el) => el.querySelector('.nc-title-edit') !== null

test('Foo.MD: the title reads Foo, and a click followed by a click away renames nothing', async () => {
  const ipc = makeIpc({ 'Foo.MD': 'x' })
  await open(ipc, 'Foo.MD')
  assert.equal(titleWidget().base, 'Foo')
  const { el, input } = clickTitle()
  assert.equal(input.value, 'Foo')
  leave(input)
  await settle()
  assert.deepEqual(ipc.log, [], 'looking at a title renamed the file')
  assert.equal(isOpen(el), false)
  assert.equal(el.textContent, 'Foo')
})

test('Foo.MD typed over with Bar becomes Bar.md, as it does from the tree', async () => {
  const ipc = makeIpc({ 'Foo.MD': 'x' })
  await open(ipc, 'Foo.MD')
  const { input } = clickTitle()
  input.value = 'Bar'
  enter(input)
  await settle()
  assert.deepEqual(ipc.log, ['rename Foo.MD -> Bar.md'])
  assert.equal(ED.currentPath(), 'Bar.md')
  assert.equal(titleWidget().base, 'Bar')
})

test('an unchanged name closes the field, also when the name itself would be refused', async () => {
  const ipc = makeIpc({ 'CON.md': 'x' })
  await open(ipc, 'CON.md')
  for (const done of [enter, leave]) {
    const { el, input, error } = clickTitle()
    done(input)
    await settle()
    assert.equal(isOpen(el), false, 'the field stayed open over a name nobody typed')
    assert.equal(el.textContent, 'CON')
    assert.equal(error.textContent, '')
  }
  assert.deepEqual(ipc.log, [])
})

/* CodeMirror keeps the title's DOM while the name is the same, so every click of
 * the user lands on the element the first widget drew.  `clickTitle` draws a new
 * one each time and cannot show this. */
test('the title opens on every click, however often it was closed with its name unchanged', async () => {
  await open(makeIpc({ 'a.md': 'x' }), 'a.md')
  const el = titleWidget().toDOM().children[0]
  for (let i = 1; i <= 4; i++) {
    el.dispatch('click', { detail: 1, clientX: 0, clientY: 0 })
    assert.equal(isOpen(el), true, `click ${i} opened no field`)
    assert.equal(titleWidget().ignoreEvent(), true, `opening ${i}: CodeMirror would take the clicks meant for the field`)
    el.querySelector('.nc-title-edit').dispatch('keydown', { key: 'Escape', preventDefault() {} })
    assert.equal(isOpen(el), false)
    assert.equal(titleWidget().ignoreEvent(), false)
  }
})

/* A write that is already running renames its temp file over the OLD path, so a
 * rename beside it leaves the note in two places. */
test('Enter and then a click away send ONE rename, after the write in flight', async (t) => {
  const ipc = makeIpc({ 'a.md': 'x' })
  t.after(() => release(ipc))
  await open(ipc, 'a.md')
  const view = globalThis.window.__CM_VIEW__
  view.dispatch({ changes: { from: 0, insert: 'edited ' } })
  ipc.holdWrites = true
  const flush = ED.flushNow('manual')
  await settle()

  const { input } = clickTitle()
  input.value = 'b'
  enter(input)
  leave(input)
  await settle()
  assert.deepEqual(ipc.log, ['write a.md'], 'the rename ran across the write')

  release(ipc)
  await flush
  await settle()
  assert.deepEqual(ipc.log, ['write a.md', 'written a.md', 'rename a.md -> b.md'])
  assert.equal(ED.currentPath(), 'b.md')
  assert.deepEqual(Object.keys(ipc.files), ['b.md'])
})

/* The switch itself can be what takes the focus: `open` is then already the new
 * note when the field commits. */
test('a note switch while the field is open never renames the new note', async () => {
  const ipc = makeIpc({ 'a.md': 'x', 'b.md': 'y' })
  await open(ipc, 'a.md')
  const untouched = clickTitle()
  await ED.openNote('b.md')
  leave(untouched.input)
  await settle()
  assert.deepEqual(ipc.log, [])

  await ED.openNote('a.md')
  const typed = clickTitle()
  typed.input.value = 'c'
  await ED.openNote('b.md')
  leave(typed.input)
  await settle()
  assert.deepEqual(ipc.log, ['rename a.md -> c.md'], 'the name belongs to the note it was typed over')
  assert.equal(ED.currentPath(), 'b.md')
  assert.equal(titleWidget().base, 'b')
})

test('what the old field does after a note switch leaves the new note its focus and its open title', async () => {
  const ipc = makeIpc({ 'a.md': 'x', 'b.md': 'y' })
  const view = globalThis.window.__CM_VIEW__
  for (const [name, log] of [['a', []], ['c', ['rename a.md -> c.md']]]) {
    await open(ipc, 'a.md')
    const old = clickTitle()
    old.input.value = name
    await ED.openNote('b.md')
    const next = clickTitle()
    view.hasFocus = false
    leave(old.input)
    await settle()
    assert.deepEqual(ipc.log, log)
    assert.equal(view.hasFocus, false, 'the focus was taken from the field that has it now')
    assert.equal(isOpen(next.el), true)
    assert.equal(titleWidget().ignoreEvent(), true, 'CodeMirror would take the clicks in the open field')
  }
})

/* A `setState` that drops the field blurs it while CodeMirror is updating, and
 * a dispatch from there throws. */
test('the blur itself touches nothing: the field closes in a later task', async () => {
  const ipc = makeIpc({ 'a.md': 'x' })
  await open(ipc, 'a.md')
  const view = globalThis.window.__CM_VIEW__
  const { el, input } = clickTitle()
  view.hasFocus = false
  const { state } = view
  leave(input)
  await Promise.resolve()
  assert.equal(view.state, state, 'dispatched inside the blur')
  assert.equal(view.hasFocus, false, 'took the focus inside the blur')
  await settle()
  assert.equal(isOpen(el), false)
  assert.equal(view.hasFocus, true)
})

test('a field left behind by an emptied pane renames nothing', async () => {
  const ipc = makeIpc({ 'a.md': 'x' })
  await open(ipc, 'a.md')
  const { input } = clickTitle()
  input.value = 'b'
  ED.showEmpty()
  leave(input)
  await settle()
  assert.deepEqual(ipc.log, [])
})

test('the rename uses the path the note has when its turn comes', async () => {
  const ipc = makeIpc({ 'a.md': 'x' })
  await open(ipc, 'a.md')
  const moved = ED.runOnWriteChain(async () => {
    await settle()
    ipc.files['Sub/a.md'] = ipc.files['a.md']
    delete ipc.files['a.md']
    ED.adoptRenamedPath('a.md', 'Sub/a.md')
  })
  const { input } = clickTitle()
  input.value = 'b'
  enter(input)
  await moved
  await settle()
  assert.deepEqual(ipc.log, ['rename Sub/a.md -> b.md'])
  assert.equal(ED.currentPath(), 'Sub/b.md')
})

test('a refused rename keeps the field open with its message, and can be tried again', async () => {
  const ipc = makeIpc({ 'a.md': 'x' })
  await open(ipc, 'a.md')
  const { el, input, error } = clickTitle()
  input.value = 'taken'
  ipc.failRenameWith = { kind: 'alreadyExists' }
  enter(input)
  await settle()
  assert.equal(isOpen(el), true)
  assert.equal(input.value, 'taken')
  assert.equal(error.hidden, false)
  assert.equal(error.textContent, 'That name is already taken')
  assert.equal(ED.currentPath(), 'a.md')

  input.value = 'free'
  enter(input)
  await settle()
  assert.deepEqual(ipc.log, ['rename a.md -> taken.md', 'rename a.md -> free.md'])
  assert.equal(ED.currentPath(), 'free.md')
})

test('a refused character never lands in the title, and the field flashes', async () => {
  const ipc = makeIpc({ 'a.md': 'x' })
  await open(ipc, 'a.md')
  const { input } = clickTitle()
  const insert = (data) => {
    let kept = true
    input.dispatch('beforeinput', { data, preventDefault() { kept = false } })
    return kept
  }
  assert.equal(insert('b'), true, "a legal character is the platform's to insert")
  assert.equal(input.classList.contains('bad'), false)

  input.value = 'a'
  assert.equal(insert('My: \tNotes?'), false)
  assert.equal(input.value, 'aMy Notes', 'the rest of the paste is kept')
  assert.equal(input.classList.contains('bad'), true)
  await new Promise((r) => setTimeout(r, 260))
  assert.equal(input.classList.contains('bad'), false, 'the flash lasts 200 ms')
})

test('the title closes: the caret goes into the note, but never away from another field', async () => {
  const view = globalThis.window.__CM_VIEW__
  const search = doc.createElement('input')
  for (const [finish, name] of [[leave, 'a'], [enter, 'b']]) {
    for (const elsewhere of [false, true]) {
      const ipc = makeIpc({ 'a.md': 'x' })
      ED.showEmpty()
      await open(ipc, 'a.md')
      const { el, input } = clickTitle()
      input.value = name
      view.hasFocus = false
      finish(input)
      doc.activeElement = elsewhere ? search : doc.body
      await settle()
      assert.equal(isOpen(el), false)
      assert.equal(ipc.files[name + '.md'], 'x')
      assert.equal(view.hasFocus, !elsewhere, `${name}: ${elsewhere ? 'the next words go into the note' : 'no caret anywhere'}`)
    }
  }
  doc.activeElement = doc.body
})

test('Tab does what Enter does, and does not go on to the first property', async () => {
  const view = globalThis.window.__CM_VIEW__
  for (const name of ['a', 'b']) {
    const ipc = makeIpc({ 'a.md': 'x' })
    ED.showEmpty()
    await open(ipc, 'a.md')
    const { el, input } = clickTitle()
    input.value = name
    view.hasFocus = false
    const press = (mods) => {
      let kept = false
      input.dispatch('keydown', { key: 'Tab', ...mods, preventDefault() { kept = true } })
      return kept
    }
    assert.deepEqual([press({ shiftKey: true }), press({ ctrlKey: true }), press({ isComposing: true }), press({})], [false, false, false, true])
    await settle()
    assert.deepEqual([isOpen(el), ipc.files[name + '.md'], view.hasFocus], [false, 'x', true], name)
  }
})

test('a name given before a vault switch renames nothing in the next vault', async (t) => {
  t.after(() => ED.vaultReleased())
  const ipc = makeIpc({ 'a.md': 'x' })
  ED.vaultApplied({ root: '/v' })
  await open(ipc, 'a.md')
  const before = ED.runOnWriteChain(settle)
  const { input } = clickTitle()
  input.value = 'b'
  enter(input)
  ED.showEmpty()
  ED.vaultReleased()
  ED.vaultApplied({ root: '/w' })
  await open(ipc, 'a.md')
  await before
  await settle()
  assert.deepEqual(ipc.log, [])
})

/* An `<input>` drops line ends, so its value is not the name it was given. */
test('a file name with a line end in it: looking at the title renames nothing', async () => {
  const ipc = makeIpc({ 'two\nlines.md': 'x' })
  await open(ipc, 'two\nlines.md')
  const createElement = doc.createElement
  doc.createElement = (tag) => {
    const el = createElement(tag)
    let value = ''
    return tag === 'input'
      ? Object.defineProperty(el, 'value', { get: () => value, set: (v) => { value = v.replaceAll('\n', '') } })
      : el
  }
  try {
    const { el, input } = clickTitle()
    assert.equal(input.value, 'twolines')
    leave(input)
    await settle()
    assert.deepEqual([ipc.log, isOpen(el)], [[], false])
  } finally {
    doc.createElement = createElement
  }
})

test('a note that changes on the disk while its title is open is shown when the title closes', async () => {
  const view = globalThis.window.__CM_VIEW__
  const text = () => view.state.doc.toString()
  for (const [finish, name] of [[leave, 'a'], [enter, 'b']]) {
    const ipc = makeIpc({ 'a.md': 'x' })
    ED.showEmpty()
    await open(ipc, 'a.md')
    const { input } = clickTitle()
    Object.defineProperty(input, 'isConnected', { get: () => input.parentNode !== null, configurable: true })
    ipc.files['a.md'] = 'theirs'
    input.value = 'half a na'
    // The field has the focus, as in the app: a program can take it away.
    const saved = [globalThis.HTMLElement, document.activeElement, view.contentDOM.contains]
    globalThis.HTMLElement = input.constructor
    document.activeElement = input
    view.contentDOM.contains = (el) => el === input
    input.blur = () => leave(input)
    try {
      await ED.noteExternalChange('a.md', 2, 6)
      await settle()
    } finally {
      [globalThis.HTMLElement, document.activeElement, view.contentDOM.contains] = saved
    }
    assert.deepEqual([text(), ED.currentPath()], ['x', 'a.md'], 'half a name is the name of the file')
    input.value = name
    finish(input)
    await settle()
    assert.deepEqual([text(), ED.currentPath()], ['theirs', name + '.md'])
  }
})
