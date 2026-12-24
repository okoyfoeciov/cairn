// `node --test tests/frontend/*.test.mjs`.
//
// The shipped `src/editor.ts` (with `_editor-shim.mjs`'s view) on what only the
// real app tested: which text goes to the main process for a crash, how it comes
// back, and that no open drops text that could not be saved.

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { buildBundle } from './_bundle.mjs'
import { fakeTime } from './_clock.mjs'
import { installSafariNavigator, viewShim } from './_editor-shim.mjs'

/** @type {any} */ let ED

before(async () => {
  const bundle = await buildBundle("export * from './src/editor.ts'", { plugins: [viewShim] })
  installSafariNavigator()
  globalThis.window = { __PIXELTEST__: true, addEventListener() {} }
  globalThis.document = { hidden: false, documentElement: { style: {} }, addEventListener() {} }
  ED = await import(bundle)
})

/** Refuses a write as the core does: another base time, or no file. */
function makeDisk(files) {
  let clock = 1000
  const disk = new Map(Object.entries(files).map(([path, text]) => [path, { text, mtime: clock }]))
  return {
    disk,
    touch(path, text) { disk.set(path, { text, mtime: (clock += 7) }) },
    async readNote(path) {
      const f = disk.get(path)
      if (!f) throw { kind: 'notFound' }
      return { text: f.text, mtimeMs: f.mtime, flags: 2 }
    },
    async writeNote(path, text, flags, base) {
      const f = disk.get(path)
      if (!f) throw { kind: 'notFound' }
      if (base !== null && f.mtime !== base) throw { kind: 'conflict' }
      disk.set(path, { text, flags, mtime: (clock += 1) })
      return { mtimeMs: clock }
    },
  }
}


let mounted = false
function mount(ipc) {
  const drafts = []
  const states = []
  if (mounted) { ED.setEditorHooks({}); ED.showEmpty() }
  ED.configureEditor(ipc)
  ED.setEditorHooks({ onDraft: (d) => drafts.push(d), onNoteStateChanged: (s) => states.push(s) })
  if (!mounted) { ED.mountEditor({}); mounted = true }
  return { drafts, states }
}
const view = () => globalThis.window.__CM_VIEW__
const type = (text) => view().dispatch({ changes: { from: view().state.doc.length, insert: text } })
const shown = () => view().state.doc.toString()
const settle = () => new Promise((r) => setImmediate(r))

test('unsaved text goes to the main process with its path, base and state, and null follows the save', async (t) => {
  fakeTime(t)
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  const { drafts } = mount(ipc)
  await ED.openNote('a.md')
  t.mock.timers.tick(5000)
  assert.deepEqual(drafts, [], 'there is nothing unsaved in a note that was only read')

  type('one')
  t.mock.timers.tick(0)
  assert.deepEqual(drafts, [{ path: 'a.md', text: 'alpha\none', baseMtimeMs: 1000, flags: 2, state: 'live' }])
  ED.adoptRenamedPath('a.md', 'b.md')
  t.mock.timers.tick(300)
  assert.equal(drafts.at(-1).path, 'b.md', 'after a crash the text would go to a name that is gone')

  ipc.disk.set('b.md', ipc.disk.get('a.md'))
  await ED.flushNow('manual')
  assert.equal(drafts.at(-1), null, 'saved text would come back after a crash, over what is newer')

  type(' two')
  t.mock.timers.tick(300)
  assert.equal(drafts.at(-1).state, 'live')
  ipc.touch('b.md', 'theirs\n')
  await ED.flushNow('manual').catch(() => {})
  t.mock.timers.tick(300)
  assert.equal(drafts.at(-1).text, 'alpha\none two')
  assert.equal(drafts.at(-1).state, 'conflict')
  ED.showEmpty()
  assert.equal(drafts.at(-1), null)
})

test('text typed during a save goes on top of that save, also after a crash', async (t) => {
  fakeTime(t)
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  const { drafts } = mount(ipc)
  await ED.openNote('a.md')
  type('one')
  const { writeNote } = ipc
  let land
  ipc.writeNote = (...args) => new Promise((r) => { land = () => r(writeNote(...args)) })
  const saving = ED.flushNow('manual')
  await settle()
  type(' two')
  t.mock.timers.tick(300)
  assert.deepEqual([drafts.at(-1).text, drafts.at(-1).baseMtimeMs], ['alpha\none two', 1000])
  land()
  await saving
  t.mock.timers.tick(300)
  assert.deepEqual([drafts.at(-1).text, drafts.at(-1).baseMtimeMs], ['alpha\none two', 1001])
})

test('text put back after a crash is saved on the base it was typed on', async (t) => {
  fakeTime(t)
  const draft = { path: 'a.md', text: 'mine\n', baseMtimeMs: 1000, flags: 2, state: 'live' }
  for (const outside of [false, true]) {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    if (outside) ipc.touch('a.md', 'theirs\n')
    mount(ipc)
    assert.equal(ED.restoreDraft(draft), true)
    assert.deepEqual([shown(), ED.isDirty(), ED.currentPath()], ['mine\n', true, 'a.md'])
    t.mock.timers.tick(5000)
    await settle()
    await settle()
    assert.equal(ipc.disk.get('a.md').text, outside ? 'theirs\n' : 'mine\n')
    assert.equal(ED.currentNoteState(), outside ? 'conflict' : 'live')
    assert.equal(ED.isDirty(), outside)
  }
})

test('text put back after a crash keeps the state that stopped its saves', async (t) => {
  fakeTime(t)
  for (const [state, kind] of [['conflict', 'conflict'], ['detached', 'notFound'], ['vault-lost', 'vaultLost']]) {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    const { states } = mount(ipc)
    assert.equal(ED.restoreDraft({ path: 'a.md', text: 'mine\n', baseMtimeMs: 1000, flags: 0, state }), true)
    assert.deepEqual([ED.currentNoteState(), states.at(-1), ED.lastNoteError()?.kind], [state, state, kind])
    t.mock.timers.tick(5000)
    await settle()
    assert.equal(ipc.disk.get('a.md').text, 'alpha\n', `${state}: it was saved by itself`)
  }
})

test('text from a crash never replaces unsaved text, and needs a base', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n', 'b.md': 'beta\n' })
  mount(ipc)
  const draft = { path: 'a.md', text: 'old\n', baseMtimeMs: 1000, flags: 0, state: 'live' }
  assert.equal(ED.restoreDraft({ ...draft, baseMtimeMs: null }), false)
  await ED.openNote('b.md')
  type('new')
  assert.equal(ED.restoreDraft(draft), false)
  assert.deepEqual([shown(), ED.currentPath()], ['beta\nnew', 'b.md'])
})

test('a note that stops saving while the next one is read stays open with its text', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n', 'b.md': 'beta\n' })
  mount(ipc)
  await ED.openNote('a.md')
  const { readNote } = ipc
  let release
  ipc.readNote = (path) => new Promise((r) => { release = () => r(readNote(path)) })
  const opening = ED.openNote('b.md')
  type('typed')
  ED.markDetached()
  release()
  const r = await opening
  assert.equal(r.ok, false)
  assert.deepEqual([shown(), ED.currentPath(), ED.isDirty()], ['alpha\ntyped', 'a.md', true])
})

test('the template of a secret file goes only into a note that is empty', async () => {
  const ipc = makeDisk({ 'full.md': 'x', 'empty.md': '' })
  mount(ipc)
  assert.equal(ED.fillEmptyNote('T\n'), false, 'no note is open')
  await ED.openNote('full.md')
  assert.equal(ED.fillEmptyNote('T\n'), false)
  assert.equal(shown(), 'x')
  await ED.openNote('empty.md')
  assert.equal(ED.fillEmptyNote('T\n'), true)
  assert.deepEqual([shown(), ED.isDirty()], ['T\n', true])
})
