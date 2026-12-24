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

/** The dialogs, answered by `ask` of the test. */
let ask
const dialogs = {
  name: 'dialogs',
  setup(build) {
    build.onResolve({ filter: /^\.\/modal$/ }, () => ({ path: 'modal', namespace: 'dialogs' }))
    build.onLoad({ filter: /.*/, namespace: 'dialogs' }, () => ({ contents: 'export const openModal = (spec) => globalThis.__ask(spec)' }))
  },
}
globalThis.__ask = async (spec) => ask(spec)

before(async () => {
  const bundle = await buildBundle(`
    export * from './src/editor.ts'
    export { vaultApplied, vaultReleased } from './src/session.ts'
    export { runScopeHandlers } from '@codemirror/view'
  `, { plugins: [shim, dialogs] })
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
afterEach(() => { ask = undefined; ED.setEditorHooks({}); if (mounted) ED.showEmpty() })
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

test('Save as or Keep mine, clicked while Reload still reads: the words stay on the screen and in the file', async () => {
  for (const [click, path] of [[() => ED.saveAs('mine.md'), 'mine.md'], [() => ED.keepMine(), 'a.md']]) {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    await open(ipc)
    type('mine')
    ipc.touch('a.md', 'theirs\n')
    await assert.rejects(ED.flushNow('idle'), { kind: 'conflict' })
    const readNote = hold(ipc, 'readNote')
    const reloading = ED.reloadFromDisk()
    const write = hold(ipc, 'writeNote')
    const saving = click()
    readNote()
    await settle()
    write()
    await Promise.all([reloading, saving])
    assert.deepEqual([shown(), ED.currentPath(), ED.isDirty()], ['alpha\nmine', path, false])
    type('more ')
    await ED.flushNow('idle')
    assert.equal(ipc.disk.get(path).text, 'alpha\nminemore ')
  }
})

test('Reload from disk drops the words that were there at the click, and none that came after it', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  type('mine')
  ipc.touch('a.md', 'theirs\n')
  await assert.rejects(ED.flushNow('idle'), { kind: 'conflict' })
  const go = hold(ipc, 'readNote')
  const reloading = ED.reloadFromDisk()
  type(' later')
  go()
  await reloading
  assert.deepEqual([shown(), ED.currentNoteState()], ['alpha\nmine later', 'conflict'])
  await ED.reloadFromDisk()
  assert.deepEqual([shown(), ED.currentNoteState(), ED.isDirty()], ['theirs\n', 'live', false])
})

/** `ipc.refuse = err` refuses every write, `null` stops that. */
function refusable(ipc) {
  const { writeNote } = ipc
  ipc.tried = []
  ipc.refuse = null
  ipc.writeNote = async (path, ...rest) => {
    ipc.tried.push(path)
    if (ipc.refuse) throw ipc.refuse
    return writeNote(path, ...rest)
  }
  return ipc
}
const FULL = { kind: 'io', message: 'ENOSPC: no space left on device' }

/** Moves the time in steps in which a save can end. */
async function wait(t, ms) {
  for (let i = 0; i < ms; i += 100) { t.mock.timers.tick(100); await settle() }
}

test('a save that the disk refuses is told, and tried again every five seconds until it works', async (t) => {
  fakeTime(t)
  const problems = []
  const states = []
  const logged = []
  const ipc = refusable(makeDisk({ 'a.md': 'alpha\n' }))
  await open(ipc, 'a.md', {
    onSaveProblem: (err) => problems.push(err),
    onNoteStateChanged: (s) => states.push(s),
    onFlushError: (_reason, err) => logged.push(err),
  })
  states.length = 0
  ipc.refuse = FULL
  type('one')
  await wait(t, 1000)
  assert.deepEqual(problems, [FULL])
  assert.deepEqual([ED.currentNoteState(), ED.isDirty(), view().state.readOnly], ['live', true, false], 'a full disk is no conflict')
  await wait(t, 11_000)
  assert.equal(ipc.tried.length, 3)
  assert.deepEqual(logged, [FULL, FULL, FULL])
  ipc.refuse = null
  await wait(t, 5000)
  assert.equal(ipc.disk.get('a.md').text, 'alpha\none')
  assert.deepEqual([problems, states], [[FULL, null], []])
  await wait(t, 20_000)
  assert.equal(ipc.tried.length, 4)
})

test('a note that is too large is tried again only when it changes', async (t) => {
  fakeTime(t)
  const problems = []
  const ipc = refusable(makeDisk({ 'a.md': 'alpha\n' }))
  await open(ipc, 'a.md', { onSaveProblem: (err) => problems.push(err?.kind) })
  ipc.refuse = { kind: 'tooLarge', path: 'a.md', bytes: 9_000_000 }
  type('one')
  await wait(t, 20_000)
  assert.deepEqual([ipc.tried.length, problems], [1, ['tooLarge']])
  ipc.refuse = null
  view().dispatch({ changes: { from: 0, to: 1 } })
  await wait(t, 1000)
  assert.deepEqual([ipc.disk.get('a.md').text, problems], ['lpha\none', ['tooLarge', undefined]])
})

test('a file that is away for a moment is no lost note: nothing is shown, and the text is saved', async (t) => {
  fakeTime(t)
  const told = []
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc, 'a.md', { onSaveProblem: (e) => told.push(e), onNoteStateChanged: (s) => told.push(s) })
  told.length = 0
  const file = ipc.disk.get('a.md')
  ipc.disk.delete('a.md')
  type('one')
  await wait(t, 1000)
  ipc.disk.set('a.md', file)
  await wait(t, 1000)
  assert.deepEqual([told, ipc.disk.get('a.md').text], [[], 'alpha\none'])
})

test('a file that is still away two seconds later is gone: the note is locked and never made again', async (t) => {
  fakeTime(t)
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  ipc.disk.delete('a.md')
  type('one')
  await wait(t, 2000)
  assert.equal(ED.currentNoteState(), 'live')
  await wait(t, 1500)
  assert.deepEqual([ED.currentNoteState(), ED.lastNoteError().kind], ['detached', 'notFound'])
  await wait(t, 20_000)
  assert.deepEqual([[...ipc.disk], shown(), ED.isDirty()], [[], 'alpha\none', true])
})

test('no try comes after Discard, in a conflict, in a lost vault or for another note', async (t) => {
  fakeTime(t)
  for (const then of [
    () => ED.showEmpty(),
    async (ipc) => { ED.showEmpty(); assert.equal((await ED.openNote('b.md')).ok, true) },
    () => ED.markVaultLost(),
    () => ED.markDetached(),
    async (ipc) => {
      ipc.refuse = null
      ipc.touch('a.md', 'theirs\n')
      await ED.flushNow('manual').catch(() => {})
      assert.equal(ED.currentNoteState(), 'conflict')
    },
  ]) {
    let problem = null
    const ipc = refusable(makeDisk({ 'a.md': 'alpha\n', 'b.md': 'beta\n' }))
    await open(ipc, 'a.md', { onSaveProblem: (err) => { problem = err } })
    ipc.refuse = FULL
    type('one')
    await wait(t, 1000)
    assert.equal(problem, FULL)
    await then(ipc)
    assert.equal(problem, null, 'two bars at once')
    ipc.refuse = null
    ipc.tried.length = 0
    await wait(t, 20_000)
    assert.deepEqual(ipc.tried, [], String(then))
  }
})

test('a renamed note is tried again under its new name', async (t) => {
  fakeTime(t)
  const ipc = refusable(makeDisk({ 'a.md': 'alpha\n' }))
  await open(ipc)
  ipc.refuse = FULL
  type('one')
  await wait(t, 1000)
  ipc.disk.set('b.md', ipc.disk.get('a.md'))
  ipc.disk.delete('a.md')
  ED.adoptRenamedPath('a.md', 'b.md')
  ipc.refuse = null
  await wait(t, 6000)
  assert.deepEqual([...ipc.disk].map(([p, f]) => [p, f.text]), [['b.md', 'alpha\none']])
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

/** `a.md` with `mine` typed over a version of another program. */
async function inConflict(files = { 'a.md': 'alpha\n' }) {
  const ipc = makeDisk(files)
  await open(ipc)
  type('mine')
  ipc.touch('a.md', 'theirs\n')
  await assert.rejects(ED.flushNow('idle'), { kind: 'conflict' })
  return ipc
}
const copies = (ipc) => [...ipc.disk].filter(([path]) => path.includes('.conflict-')).map(([, f]) => f.text)

test('Keep mine overwrites only the version it has copied: a newer one brings the bar back', async () => {
  const ipc = await inConflict()
  const { createNote } = ipc
  ipc.createNote = async (...args) => { ipc.touch('a.md', 'theirs again\n'); return createNote(...args) }
  await assert.rejects(ED.keepMine(), { kind: 'conflict' })
  assert.deepEqual([ipc.disk.get('a.md').text, copies(ipc)], ['theirs again\n', ['theirs\n']])
  assert.deepEqual([ED.currentNoteState(), ED.isDirty()], ['conflict', true])

  ipc.createNote = createNote
  await ED.keepMine()
  assert.deepEqual([ipc.disk.get('a.md').text, copies(ipc).sort()], ['alpha\nmine', ['theirs\n', 'theirs again\n']])
  assert.deepEqual([ED.currentNoteState(), ED.isDirty()], ['live', false])
})

test('words typed while Keep mine saves are saved without another key', async (t) => {
  fakeTime(t)
  const ipc = await inConflict()
  const { writeNote } = ipc
  let go
  const held = new Promise((r) => { go = r })
  // The copy goes through, the note itself has to wait.
  ipc.writeNote = async (path, ...rest) => {
    if (path === 'a.md') await held
    return writeNote(path, ...rest)
  }
  const keeping = ED.keepMine()
  await settle()
  type(' more')
  go()
  await keeping
  assert.deepEqual([ipc.disk.get('a.md').text, ED.currentNoteState(), ED.isDirty()], ['alpha\nmine', 'live', true])
  await wait(t, 1000)
  assert.deepEqual([ipc.disk.get('a.md').text, ED.isDirty()], ['alpha\nmine more', false])
})

test('Keep mine without a copy overwrites nothing before the user has said so', async () => {
  for (const breakIt of [
    (ipc) => { ipc.createNote = async () => { throw { kind: 'io' } } },
    (ipc) => { ipc.readNote = async () => { throw { kind: 'notUtf8' } } },
  ]) {
    for (const answer of ['cancel', undefined, 'overwrite']) {
      const ipc = await inConflict()
      breakIt(ipc)
      const asked = []
      ask = (spec) => { asked.push([spec.title, spec.defaultId, ipc.disk.get('a.md').text]); return answer }
      await ED.keepMine()
      assert.deepEqual(asked, [['The other version could not be kept.', 'cancel', 'theirs\n']])
      const yes = answer === 'overwrite'
      assert.equal(ipc.disk.get('a.md').text, yes ? 'alpha\nmine' : 'theirs\n')
      assert.deepEqual([ED.isDirty(), ED.currentNoteState()], yes ? [false, 'live'] : [true, 'conflict'])
    }
  }
})

test('a quit does not wait for the question of Keep mine', async () => {
  const ipc = await inConflict()
  ipc.createNote = async () => { throw { kind: 'io' } }
  let answer
  ask = () => new Promise((r) => { answer = r })
  const keeping = ED.keepMine()
  await settle()
  assert.deepEqual(await ED.onFlushAndClose(), { ok: false, kind: 'conflict' })
  answer('cancel')
  await keeping
})

test('Keep mine never makes a note again that is gone', async () => {
  const ipc = await inConflict()
  ipc.disk.delete('a.md')
  await assert.rejects(ED.keepMine(), { kind: 'notFound' })
  assert.deepEqual([[...ipc.disk], ED.currentNoteState(), ED.isDirty()], [[], 'detached', true])
})

test('Keep mine writes nothing for a note, or in a vault, that has gone from the screen', async () => {
  const vault = (root) => ED.vaultApplied({ root })
  for (const [step, leave] of [
    ['createNote', async () => { ED.showEmpty(); await ED.openNote('b.md') }],
    ['createNote', async () => { ED.showEmpty(); ED.vaultReleased(); vault('/w'); await ED.openNote('a.md') }],
    ['question', async () => { ED.showEmpty(); ED.vaultReleased(); vault('/w'); await ED.openNote('a.md') }],
  ]) {
    vault('/v')
    const ipc = await inConflict({ 'a.md': 'alpha\n', 'b.md': 'beta\n' })
    const { createNote } = ipc
    ipc.createNote = async (...args) => {
      if (step === 'question') throw { kind: 'io' }
      await leave()
      return createNote(...args)
    }
    ask = async () => { await leave(); return 'overwrite' }
    await ED.keepMine()
    assert.equal(ipc.disk.get('a.md').text, 'theirs\n')
    assert.deepEqual(copies(ipc).filter((x) => x), [], 'a copy was written into the next vault')
  }
  ED.vaultReleased()
})

/* ── what no save could take ─────────────────────────────────────────────── */

test('a pasted picture that would make the note too big is not taken, and that is said', async () => {
  const MB = 1024 * 1024
  for (const [note, flags, picture, fits] of [
    ['a\n', 0, 7 * MB, true],
    ['a\n', 0, 8 * MB, false],
    ['\u1ec7'.repeat(2 * MB), 0, 2.1 * MB, false],  // one letter, three bytes
    ['\n'.repeat(2 * MB), 1, 4.1 * MB, false],      // two bytes on the disk each: CRLF
    ['\n'.repeat(2 * MB), 0, 4.1 * MB, true],
  ]) {
    const ipc = makeDisk({ 'a.md': note })
    ipc.disk.get('a.md').flags = flags
    await open(ipc)
    const asked = []
    ask = (spec) => { asked.push([spec.title, spec.buttons.map((b) => b.label)]); return spec.defaultId }
    await ED.pastePicture('data:image/png;base64,' + 'A'.repeat(picture))
    assert.deepEqual(asked, fits ? [] : [['This picture is too big for the note.', ['OK']]])
    assert.deepEqual([shown().length > note.length, ED.isDirty()], [fits, fits])
  }
})

/* The keys that take the line end behind the properties away. */
test('Backspace stops below the properties, and only there', async () => {
  const back = (mods = {}) => ED.runScopeHandlers(view(), {
    key: 'Backspace', keyCode: 8, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
    preventDefault() {}, stopPropagation() {}, ...mods,
  }, 'editor')
  const head = '---\ntitle: One\n---\n'
  for (const [text, caret, left] of [
    [head, head.length, head],
    [head + 'abc', head.length, head + 'abc'],
    [head + ' \nabc', head.length, head + ' \nabc'],
    [head + '\nabc', head.length, head + 'abc'],
    [head + '\n', head.length, head],
    [head + 'abc', head.length + 1, head + 'bc'],
    [head + '\nabc', head.length + 1, head + 'abc'],
    ['---\n- no properties\n---\nabc', 24, '---\n- no properties\n---abc'],
    ['one\ntwo', 4, 'onetwo'],
  ]) {
    await open(makeDisk({ 'a.md': text }))
    view().dispatch({ selection: { anchor: caret } })
    back()
    assert.equal(shown(), left, JSON.stringify([text, caret]))
  }
  // A whole word, a whole line: the page of this test is on a Mac.
  for (const mods of [{ shiftKey: true }, { altKey: true }, { metaKey: true }]) {
    await open(makeDisk({ 'a.md': head }))
    view().dispatch({ selection: { anchor: head.length } })
    back(mods)
    assert.equal(shown(), head, JSON.stringify(mods))
  }
})

/* ── the note, or its vault, is there again ──────────────────────────────── */

const LOSSES = [['markDetached', 'returnFromDetached'], ['markVaultLost', 'resumeAfterVaultRestored']]

test('back again, nothing unsaved: the note is read again and can be typed in', async () => {
  for (const [lose, back] of LOSSES) {
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    await open(ipc)
    ED[lose]()
    ipc.touch('a.md', 'theirs\n')
    await ED[back]()
    assert.deepEqual([shown(), ED.currentNoteState(), ED.isDirty(), view().state.readOnly], ['theirs\n', 'live', false, false])
    type('mine')
    await ED.flushNow('idle')
    assert.equal(ipc.disk.get('a.md').text, 'theirs\nmine')
  }
})

test('back again with unsaved text: it is saved by itself, or the conflict bar comes', async (t) => {
  fakeTime(t)
  for (const [lose, back] of LOSSES) {
    for (const changed of [false, true]) {
      const ipc = makeDisk({ 'a.md': 'alpha\n' })
      await open(ipc)
      type('mine')
      ED[lose]()
      if (changed) ipc.touch('a.md', 'theirs\n')
      await ED[back]()
      await wait(t, 1000)
      assert.equal(shown(), 'alpha\nmine')
      assert.equal(ipc.disk.get('a.md').text, changed ? 'theirs\n' : 'alpha\nmine')
      assert.equal(ED.currentNoteState(), changed ? 'conflict' : 'live')
    }
  }
})

test('the event about a note that was gone brings it back, also with its old time', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  ED.markDetached()
  await ED.noteExternalChange('a.md', 1000, 6)
  assert.equal(ED.currentNoteState(), 'live')
})

test('coming back ends nothing else: not a conflict, and one loss does not end the other', async () => {
  await inConflict()
  for (const [, back] of LOSSES) await ED[back]()
  assert.equal(ED.currentNoteState(), 'conflict')
  ED.markDetached()
  await ED.resumeAfterVaultRestored()
  assert.equal(ED.currentNoteState(), 'detached')
  ED.markVaultLost()
  await ED.returnFromDetached()
  assert.equal(ED.currentNoteState(), 'vault-lost')
})

/* ── a slow read ─────────────────────────────────────────────────────────── */

test('the open note is asked for again, and typed in while it is read: the words stay', async () => {
  for (const save of [false, true]) {
    const paths = []
    const ipc = makeDisk({ 'a.md': 'alpha\n' })
    await open(ipc, 'a.md', { onPathChanged: (p) => paths.push(p) })
    paths.length = 0
    const go = hold(ipc, 'readNote')
    const opening = ED.openNote('a.md')
    type('mine')
    if (save) await ED.flushNow('idle')
    go()
    assert.deepEqual(await opening, { ok: true, path: 'a.md', bytes: save ? 10 : 6 })
    assert.deepEqual([shown(), paths], ['alpha\nmine', ['a.md']])
    type(' more')
    await ED.flushNow('idle')
    assert.equal(ipc.disk.get('a.md').text, 'alpha\nmine more', 'a conflict with nobody')
  }
})

test('away and back while the first note was saved: the read from before that save is not shown', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n', 'b.md': 'beta\n' })
  await open(ipc)
  /* Slow from the disk to the page: what it answers is already old. */
  const { readNote } = ipc
  const slow = []
  ipc.readNote = async (path) => {
    const r = await readNote(path)
    await new Promise((go) => slow.push([path, go]))
    return r
  }
  const toB = ED.openNote('b.md')
  const back = ED.openNote('a.md')
  await settle()
  type('mine')
  slow.shift()[1]()
  assert.equal((await toB).ok, true)
  assert.equal(ipc.disk.get('a.md').text, 'alpha\nmine')
  slow.shift()[1]()
  await settle()
  slow.shift()?.[1]()
  assert.equal((await back).ok, true)
  assert.equal(shown(), 'alpha\nmine')
})

/* ── the caret and a new text ────────────────────────────────────────────── */

test('a note that changes on the disk: the caret and the selection stay with their words', async () => {
  const was = 'one\ntwo\nthree words here\nfour\n\nfive\n'
  const at = (text, word) => text.indexOf(word)
  for (const [now, from, to] of [
    ['new\n' + was, 'words', 'here'],
    [was + 'new\n', 'words', 'here'],
    ['new\n' + was + 'new\n', 'words', 'here'],
    [was.replace('three', 'more than three'), 'words', 'here'],
    [was.replace('here', 'here and there'), 'words', 'here'],
    [was.replace('one\ntwo\n', '').replace('four', 'FOUR'), 'words', 'here'],
  ]) {
    const ipc = makeDisk({ 'a.md': was })
    await open(ipc)
    view().dispatch({ selection: { anchor: at(was, from), head: at(was, to) } })
    ipc.touch('a.md', now)
    await ED.noteExternalChange('a.md', 1007, 0)
    assert.equal(shown(), now)
    const { anchor, head } = view().state.selection.main
    assert.deepEqual([anchor, head], [at(now, from), at(now, to)], JSON.stringify(now))
  }
})

test('the line of the caret is gone or empty: the caret stays near, and never inside an emoji', async () => {
  for (const [was, caret, now, want] of [
    ['a\nb\nc\n', 2, 'a\nc\n', 2],
    ['a\nb', 3, '', 0],
    ['a\n\nc\n', 2, 'x\n\ny\n', 2],
    ['\u{1F600}!', 2, '\u{1F601}?', 0],
  ]) {
    const ipc = makeDisk({ 'a.md': was })
    await open(ipc)
    view().dispatch({ selection: { anchor: caret } })
    ipc.touch('a.md', now)
    await ED.noteExternalChange('a.md', 1007, 0)
    assert.equal(view().state.selection.main.head, want, JSON.stringify([was, now]))
  }
})

test('while a word is composed, news from the disk wait for it', async () => {
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  view().composing = true
  ipc.touch('a.md', 'theirs\n')
  await ED.noteExternalChange('a.md', 1007, 0)
  assert.equal(shown(), 'alpha\n')
  view().composing = false
  await ED.noteExternalChange('a.md', 1007, 0)
  assert.equal(shown(), 'theirs\n')
})

/* ── typed during a save ─────────────────────────────────────────────────── */

test('what is typed while Save as writes goes into the new file too', async (t) => {
  fakeTime(t)
  const ipc = makeDisk({ 'a.md': 'alpha\n' })
  await open(ipc)
  type('mine')
  ipc.disk.delete('a.md')
  const go = hold(ipc, 'writeNote')
  const saving = ED.saveAs('copy.md')
  await settle()
  type(' more')
  go()
  await saving
  assert.deepEqual([ED.currentPath(), ED.isDirty(), ED.currentNoteState()], ['copy.md', true, 'live'])
  await wait(t, 1000)
  assert.deepEqual([...ipc.disk].map(([p, f]) => [p, f.text]), [['copy.md', 'alpha\nmine more']])
})

test('a quit saves what is typed while it saves, and gives up only on a refusal', async () => {
  const typing = (ipc, times) => {
    const { writeNote } = ipc
    ipc.tried = 0
    ipc.writeNote = async (...args) => {
      const r = await writeNote(...args)
      if (++ipc.tried <= times) type('+')
      return r
    }
    return ipc
  }
  const some = typing(makeDisk({ 'a.md': '' }), 6)
  await open(some)
  type('x')
  assert.deepEqual(await ED.onFlushAndClose(), { ok: true })
  assert.equal(some.disk.get('a.md').text, 'x++++++')

  const endless = typing(makeDisk({ 'a.md': '' }), Infinity)
  await open(endless)
  type('x')
  assert.equal((await ED.onFlushAndClose()).ok, false)
  assert.equal(endless.tried, 10)
  assert.equal(ED.isDirty(), true)
})
