// `node --test tests/frontend/*.test.mjs`.
//
// The shipped `src/editor.ts` (with `_editor-shim.mjs`'s view) at the moments
// where a save, a reload or a quit could drop one of the two texts: a disk that
// refuses once, a note changed outside, Keep mine, Save as, and a slow read that
// ends after the user has moved on.

import { test, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { buildBundle } from './_bundle.mjs'
import { fakeTime } from './_clock.mjs'
import { installSafariNavigator, viewShim } from './_editor-shim.mjs'

/** @type {any} */ let ED
let onScroll

/** `viewShim`, but the editor's scroll listener can be called. */
const shim = {
  name: 'scroll-shim',
  setup(build) {
    viewShim.setup({
      onResolve: (o, f) => build.onResolve(o, f),
      onLoad: (o, f) => build.onLoad(o, (args) => {
        const r = f(args)
        const contents = r.contents.replace('addEventListener() {}', 'addEventListener(_, f) { globalThis.__onScroll = f }')
        assert.notEqual(contents, r.contents, 'fixture: the shim has changed')
        return { ...r, contents }
      }),
    })
  },
}

before(async () => {
  const bundle = await buildBundle("export * from './src/editor.ts'", { plugins: [shim] })
  installSafariNavigator()
  globalThis.window = { __PIXELTEST__: true, addEventListener() {} }
  globalThis.document = { hidden: false, documentElement: { style: {} }, addEventListener() {} }
  ED = await import(bundle)
})

/** Refuses a write as the core does: another base time, or no file. */
function makeDisk(files) {
  let clock = 1000
  const disk = new Map(Object.entries(files).map(([path, text]) => [path, { text, flags: 0, mtime: clock }]))
  return {
    disk,
    touch(path, text, flags = 0) { disk.set(path, { text, flags, mtime: (clock += 7) }) },
    async readNote(path) {
      const f = disk.get(path)
      if (!f) throw { kind: 'notFound' }
      return { text: f.text, mtimeMs: f.mtime, flags: f.flags }
    },
    async writeNote(path, text, flags, base, create) {
      const f = disk.get(path)
      if (create && f) throw { kind: 'alreadyExists' }
      if (!create && !f) throw { kind: 'notFound' }
      if (base !== null && f.mtime !== base) throw { kind: 'conflict' }
      disk.set(path, { text, flags, mtime: (clock += 1) })
      return { mtimeMs: clock }
    },
    async createNote(parent, name) {
      const path = (parent ? parent + '/' : '') + name + '.md'
      if (disk.has(path)) throw { kind: 'alreadyExists' }
      disk.set(path, { text: '', flags: 0, mtime: (clock += 1) })
      return { path }
    },
  }
}


let mounted = false
/* While the fake time of the test still runs: node loses timers when a fake one of
 * an earlier test is cleared in a later one. */
afterEach(() => { ED.setEditorHooks({}); if (mounted) ED.showEmpty() })
async function open(ipc, path = 'a.md', hooks = {}) {
  if (mounted) { ED.setEditorHooks({}); ED.showEmpty() }
  ED.configureEditor(ipc)
  ED.setEditorHooks(hooks)
  if (!mounted) { ED.mountEditor({}); mounted = true; onScroll = globalThis.__onScroll }
  assert.equal((await ED.openNote(path)).ok, true)
}
const view = () => globalThis.window.__CM_VIEW__
const type = (text) => view().dispatch({ changes: { from: view().state.doc.length, insert: text } })
const shown = () => view().state.doc.toString()
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }

/** Holds the next call of `name`; the returned function lets it go. */
function hold(ipc, name) {
  const real = ipc[name]
  let go
  const held = new Promise((r) => { go = r })
  ipc[name] = async (...args) => { ipc[name] = real; await held; return real(...args) }
  return go
}

test('a quit never leaves with text that is not saved', async () => {
  const quit = async (before) => {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    await open(ipc)
    await before(ipc)
    return ED.onFlushAndClose()
  }
  assert.deepEqual(await quit(async () => {}), { ok: true })
  assert.deepEqual(await quit(async () => type('x')), { ok: true })
  assert.deepEqual(await quit(async () => { type('x'); ED.markDetached() }), { ok: false, kind: 'notFound' })
  assert.deepEqual(await quit(async () => { type('x'); ED.markVaultLost() }), { ok: false, kind: 'vaultLost' })
  assert.deepEqual(await quit(async (ipc) => {
    type('x')
    ipc.touch('a.md', 'theirs\n')
    await ED.flushNow('idle').catch(() => {})
  }), { ok: false, kind: 'conflict' })
  assert.deepEqual(await quit(async (ipc) => {
    type('x')
    ipc.writeNote = async () => { throw { kind: 'io' } }
  }), { ok: false, kind: 'io' })
})

test('a Properties field that is being typed in is saved by a quit, and not lost to a reload', async () => {
  const typing = async (then) => {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    await open(ipc)
    const saved = globalThis.document
    globalThis.HTMLElement = class {}
    const field = Object.assign(new globalThis.HTMLElement(), { blur() { type('field') } })
    view().contentDOM.contains = (el) => el === field
    globalThis.document = { activeElement: field }
    try {
      await then(ipc)
    } finally {
      globalThis.document = saved
      delete globalThis.HTMLElement
    }
    return ipc
  }
  const ipc = await typing(async () => assert.deepEqual(await ED.onFlushAndClose(), { ok: true }))
  assert.equal(ipc.disk.get('a.md').text, 'alpha\nfield')
  await typing(async (d) => {
    d.touch('a.md', 'theirs\n')
    await ED.noteExternalChange('a.md', 1007, 7)
  })
  assert.equal(shown(), 'alpha\nfield')
})

test('a note changed outside is shown, and the next save goes on top of it with its line endings', async () => {
  for (const reload of [() => ED.noteExternalChange('a.md', 1007, 7), () => ED.reloadFromDisk()]) {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    await open(ipc)
    ipc.touch('a.md', 'theirs\n', 2)
    await reload()
    assert.equal(shown(), 'theirs\n')
    type('mine')
    await ED.flushNow('idle')
    assert.equal(ED.currentNoteState(), 'live')
    const { text, flags } = ipc.disk.get('a.md')
    assert.deepEqual([text, flags], ['theirs\nmine', 2])
  }
})

test('what is typed while a changed note is read again stays', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  ipc.touch('a.md', 'theirs\n')
  const go = hold(ipc, 'readNote')
  const reloading = ED.noteExternalChange('a.md', 1007, 7)
  type('mine')
  go()
  await reloading
  assert.deepEqual([shown(), ED.isDirty()], ['alpha\nmine', true])
  await assert.rejects(ED.flushNow('idle'), { kind: 'conflict' })
  assert.equal(ipc.disk.get('a.md').text, 'theirs\n')
})

test('a reload that ends after another note was opened does not touch that note', async () => {
  for (const reload of [() => ED.noteExternalChange('a.md', 1007, 7), () => ED.reloadFromDisk()]) {
    const ipc = makeDisk({ 'a.md': 'alpha\n', 'b.md': 'beta\n' })
    await open(ipc)
    ipc.touch('a.md', 'theirs\n')
    const go = hold(ipc, 'readNote')
    const reloading = reload()
    assert.equal((await ED.openNote('b.md')).ok, true)
    go()
    await reloading
    assert.deepEqual([shown(), ED.currentPath()], ['beta\n', 'b.md'])
    type('x')
    await ED.flushNow('idle')
    assert.equal(ipc.disk.get('b.md').text, 'beta\nx')
  }
})

test('one save that the disk refuses is told, and the next one is tried by itself', async (t) => {
  fakeTime(t)
  const told = []
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc, 'a.md', { onFlushError: (reason, err) => told.push(err.kind) })
  const { writeNote } = ipc
  ipc.writeNote = async () => { throw { kind: 'io', message: 'disk full' } }
  type('one')
  t.mock.timers.tick(1000)
  await settle()
  assert.deepEqual(told, ['io'])
  assert.deepEqual([ED.currentNoteState(), ED.isDirty()], ['live', true], 'a full disk is no conflict')
  ipc.writeNote = writeNote
  type(' two')
  t.mock.timers.tick(1000)
  await settle()
  assert.equal(ipc.disk.get('a.md').text, 'alpha\none two')
})

test('a save that a scroll puts off still comes', async (t) => {
  fakeTime(t)
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  type('one')
  t.mock.timers.tick(790)
  onScroll()
  t.mock.timers.tick(20)
  await settle()
  assert.equal(ipc.disk.get('a.md').text, 'alpha\n', 'fixture: the scroll did not put it off')
  t.mock.timers.tick(300)
  await settle()
  assert.equal(ipc.disk.get('a.md').text, 'alpha\none')
})

test('five words a second, and every line scrolls the page: no key waits longer than five seconds', async (t) => {
  fakeTime(t)
  const ipc = makeDisk({ 'a.md': '' })
  await open(ipc)
  let longest = 0
  for (const start = performance.now(), typedAt = []; typedAt.length < 600;) {
    type('x')
    if (typedAt.push(performance.now() - start) % 5 === 0) onScroll()
    t.mock.timers.tick(50)
    await settle()
    longest = Math.max(longest, performance.now() - start - (typedAt[ipc.disk.get('a.md').text.length] ?? Infinity))
  }
  assert.ok(longest > 4000 && longest <= 5200, `a key waited ${longest} ms`)
})

test('with the clock set back, a save after a scroll still comes', async (t) => {
  fakeTime(t)
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  onScroll()
  const now = Date.now() - 60_000
  t.mock.method(Date, 'now', () => now)
  type('one')
  t.mock.timers.tick(1000)
  await settle()
  assert.equal(ipc.disk.get('a.md').text, 'alpha\none')
})

test('Save as makes a new file, and from then on that one is saved', async () => {
  const paths = []
  const ipc = makeDisk({ 'a.md': 'alpha\n', 'taken.md': 'theirs\n' })
  await open(ipc, 'a.md', { onPathChanged: (p) => paths.push(p) })
  type('mine')
  ipc.disk.delete('a.md')
  ED.markDetached()
  await assert.rejects(ED.saveAs('taken.md'), { kind: 'alreadyExists' })
  assert.deepEqual([ED.currentPath(), ED.isDirty(), ED.currentNoteState()], ['a.md', true, 'detached'])
  assert.equal(ipc.disk.get('taken.md').text, 'theirs\n')

  await ED.saveAs('copy.md')
  assert.deepEqual([ED.currentPath(), ED.isDirty(), ED.currentNoteState()], ['copy.md', false, 'live'])
  assert.equal(paths.at(-1), 'copy.md')
  type(' more')
  await ED.flushNow('idle')
  assert.deepEqual([...ipc.disk].map(([path, f]) => [path, f.text]), [['taken.md', 'theirs\n'], ['copy.md', 'alpha\nmine more']])
})

test('Keep mine puts the other text away first, under a name that is free', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  type('mine')
  ipc.touch('a.md', 'theirs\n')
  await assert.rejects(ED.flushNow('idle'), { kind: 'conflict' })

  /* The first name is taken, whatever the second is. */
  const { createNote, writeNote } = ipc
  let asked = 0
  ipc.createNote = async (...args) => {
    if (asked++ === 0) throw { kind: 'alreadyExists' }
    return createNote(...args)
  }
  const steps = []
  ipc.writeNote = async (path, ...rest) => {
    if (path !== 'a.md') await settle()
    steps.push(path === 'a.md' ? 'note' : 'other text')
    return writeNote(path, ...rest)
  }
  const go = hold(ipc, 'readNote')
  const keeping = ED.keepMine()
  await settle()
  go()
  await keeping
  assert.deepEqual(steps, ['other text', 'note'])
  const texts = [...ipc.disk].map(([path, f]) => [path.replace(/\d{5,}/, 'N'), f.text])
  assert.deepEqual(texts, [['a.md', 'alpha\nmine'], ['a.conflict-N-1.md', 'theirs\n']])
})

test('Keep mine keeps mine, also when the other text is gone or cannot be put away', async () => {
  for (const breakIt of [
    (ipc) => { ipc.createNote = async () => { throw { kind: 'io' } } },
    (ipc) => { ipc.readNote = async () => { throw { kind: 'io' } } },
  ]) {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    await open(ipc)
    type('mine')
    ipc.touch('a.md', 'theirs\n')
    await assert.rejects(ED.flushNow('idle'), { kind: 'conflict' })
    breakIt(ipc)
    await ED.keepMine()
    assert.equal(ipc.disk.get('a.md').text, 'alpha\nmine')
    assert.deepEqual([ED.isDirty(), ED.currentNoteState()], [false, 'live'])
  }
})
