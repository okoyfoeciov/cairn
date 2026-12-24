// `node --test tests/frontend/*.test.mjs`.
//
// What main.ts and note-tab.ts do with a note or a journal that is not saved: which
// bar is on the screen, what a new tree and a vault that is back mean for the open
// note, who is the core's open note, and when a quit is refused.  Both files run for
// real on `_main-harness.mjs`; the note and the journal are fakes with a state.

import test from 'node:test'
import assert from 'node:assert/strict'
import { drainTurns, importMain, vaultInfo } from './_main-harness.mjs'

const drain = () => drainTurns(12)
const quietly = async (fn) => {
  const real = console.error
  console.error = () => {}
  try { return await fn() } finally { console.error = real }
}

/** The app.  Its note, its journal and the files of its tree can be changed at any
 *  time; `lit` is the tab that is lit, `row` the active row, `bar` the bar on the
 *  screen, and `told` whom the core was given as its open note, the last one last. */
async function boot({ note = {}, journal = {}, files = null, returns = {} } = {}) {
  const el = () => ({ addEventListener() {}, appendChild() {}, style: {}, classList: { add() {}, remove() {} } })
  const host = el()
  const app = {
    note: { path: null, state: 'live', dirty: false, open: async () => ({ ok: true }), flush: async () => ({ ok: true }), ...note },
    journal: { front: false, dirty: false, flush: async () => {}, ...journal },
    files, asked: [], told: [], lit: 'note', row: null, bar: null, tab: null,
    /** How the user answers a dialog; the default when it says nothing. */
    answer: () => undefined,
  }
  const { note: n, journal: j } = app
  const did = (name, f) => (...args) => { app.calls.log.push({ mod: 'app', name, args }); return f?.(...args) }
  const surface = (own) => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : own[p] ?? (() => undefined)) })
  const listen = (name) => (a) => { app[name] = a[0]; return Promise.resolve() }
  let queued = null
  const { calls, got } = await importMain({
    pinMemoirPath: true,
    returns: {
      './ipc:confirmClose': () => Promise.resolve(),
      './ipc:onTreeChanged': listen('treeChanged'),
      './state:patchUi': (a) => { if ('lastNote' in a[0]) queued = a[0].lastNote },
      './state:flushUi': async () => {
        if (queued !== null) app.told.push(queued)
        queued = null
        app.duringStateWrite?.()
      },
      './editor:currentPath': () => n.path,
      './editor:currentNoteState': () => n.state,
      './editor:isDirty': () => n.dirty,
      './editor:flushNow': () => Promise.resolve(),
      './editor:onFlushAndClose': () => n.flush(),
      './editor:markDetached': () => { n.state = 'detached' },
      './editor:returnFromDetached': async () => { n.state = 'live' },
      './editor:resumeAfterVaultRestored': async () => { if (n.state === 'vault-lost') n.state = 'live' },
      './editor:showEmpty': () => { n.path = null; n.state = 'live'; app.got.hooks.onEmpty() },
      './editor:openNote': async (a) => {
        const r = await n.open(a[0])
        if (r.ok) { n.path = a[0]; n.state = 'live'; app.told.push(a[0]); app.got.hooks.onPathChanged(a[0]) }
        return r
      },
      './memoir:mountMemoir': (a) => {
        app.saveState = a.find((x) => typeof x?.onSaveState === 'function')?.onSaveState
        return surface({
          visible: () => j.front, isDirty: () => j.dirty, unsaved: () => j.dirty,
          show: did('show', () => { j.front = true; app.told.push('Memoir.md') }),
          hide: () => { j.front = false }, reset: did('reset', () => { j.front = false }),
          flush: did('flushJournal', () => j.flush()),
          reclaim: did('reclaim', () => app.told.push('Memoir.md')), retry: did('retry', async () => {}),
          restoreDraft: () => false,
        })
      },
      './reader:mountReader': () => surface({ visible: () => false, path: () => null }),
      './preview:mountPreview': () => surface({ visible: () => false, path: () => null }),
      './modal:openModal': (a) => { app.asked.push(a[0]); return Promise.resolve(app.answer(a[0]) ?? a[0].defaultId) },
      './tabstrip:createTabStrip': () => ({
        get path() { return app.tab }, setNote: (p) => { app.tab = p }, setActive: (t) => { app.lit = t },
        setMemoirVisible() {}, setDirty() {},
      }),
      './vaultbar:createVaultBar': (a) => { app.release = () => a[0].releaseVault('switch'); return surface({}) },
      'chrome:noteState': (a) => { app.bar = a[0] === null ? null : a.filter((x) => x !== undefined) },
      'tree:expanded': () => [],
      'tree:setActivePath': (a) => { app.row = a[0] },
      'tree:blob': () => (app.files === null ? null : { hasFile: (p) => app.files.includes(p) }),
      ...returns,
    },
    document: { readyState: 'complete', addEventListener() {}, querySelector: el, getElementById: () => ({ ...el(), parentElement: host }) },
  })
  const step = (f) => async (...a) => { await quietly(async () => { f(...a); await drain() }) }
  Object.assign(app, {
    calls, got,
    apply: step((over) => got.applyVault(vaultInfo({ lastNote: null, ...over }))),
    newTree: step((now) => { app.files = now; app.treeChanged({ reason: 'watch' }) }),
    loseVault: () => { n.state = 'vault-lost'; got.chromeDeps.onVaultLost('/tmp/A') },
    openNote: step((path) => got.treeHost.openNote(path)),
    select: step((which) => got.chromeDeps.selectTab(which)),
    quit: async () => {
      calls.clear()
      await step(() => got.flushAndClose({ deadlineMs: 2000 }))()
      return calls.argsOf('confirmClose')
    },
  })
  await app.apply()
  calls.clear()
  return app
}
const titles = (app) => app.asked.map((spec) => spec.title)

/* ── the note's file is gone, or there again (§7.3 case 5) ──────────────── */

test('every new tree says whether the open note still has its file, also behind the journal', async () => {
  for (const front of [false, true]) {
    const app = await boot({ note: { path: 'N.md' }, journal: { front }, files: ['N.md'] })
    const after = async (files) => { app.calls.clear(); await app.newTree(files); return [app.note.state, app.calls.countOf('returnFromDetached')] }
    assert.deepEqual(await after(['N.md']), ['live', 0])
    assert.deepEqual(await after([]), ['detached', 0], 'it looks like a note that is saved')
    assert.deepEqual(await after(null), ['detached', 0], 'no tree says nothing')
    assert.deepEqual(await after(['N.md']), ['live', 1], 'locked for good')
    app.note.path = null
    assert.deepEqual(await after([]), ['live', 0])
  }
})


test('the note that is still open and cannot be opened again is gone, and its tab is lit', async () => {
  for (const [kind, path, state] of [['notFound', 'N.md', 'detached'], ['io', 'N.md', 'live'], ['notFound', 'Other.md', 'live']]) {
    const app = await boot({ note: { path: 'N.md', open: async () => ({ ok: false, err: { kind } }) }, journal: { front: true } })
    app.lit = 'memoir'
    await app.openNote(path)
    assert.deepEqual([app.note.state, app.lit, app.row], [state, 'note', 'N.md'], `${kind} ${path}`)
  }
})

test('a click on the note tab lights it, also when its note cannot be read again', async () => {
  for (const kind of ['notFound', 'io']) {
    const app = await boot()
    await app.openNote('N.md')
    await app.select('memoir')
    app.note.open = async () => ({ ok: false, err: { kind } })
    await app.select('note')
    assert.deepEqual([app.journal.front, app.lit, app.row], [false, 'note', 'N.md'], kind)
  }
})

/* ── the vault is there again (§7.3 case 8) ─────────────────────────────── */

test('the note of a vault that is back is taken up again, and no other is opened over it', async () => {
  const app = await boot({ note: { path: 'N.md', dirty: true }, files: ['N.md'] })
  app.loseVault()
  app.told.length = 0
  app.calls.clear()
  await app.apply({ lastNote: 'Old.md' })
  assert.equal(app.calls.countOf('openNote'), 0)
  assert.deepEqual([app.note.state, app.told, app.tab], ['live', ['N.md'], 'N.md'])
  const steps = ['applySnapshot', 'flushUi', 'resumeAfterVaultRestored', 'secretNotes']
  assert.deepEqual(app.calls.order(...steps).slice(0, 4), steps)
})

test('a note whose file is not in the vault that is back stays locked, and keeps its text', async () => {
  const app = await boot({ note: { path: 'N.md', dirty: true }, files: ['N.md'] })
  app.loseVault()
  app.files = ['Old.md']
  app.calls.clear()
  await app.apply({ lastNote: 'Old.md' })
  assert.deepEqual([app.note.path, app.note.state, app.calls.countOf('openNote')], ['N.md', 'detached', 0])
})

test('a vault that is back without an open note opens its last one', async () => {
  const app = await boot()
  app.loseVault()
  app.told.length = 0
  await app.apply({ lastNote: 'Old.md' })
  assert.deepEqual([app.note.path, app.told], ['Old.md', ['Old.md']])
})

test('the journal of a vault that is back is saved, or is told of changes again', async () => {
  for (const [dirty, front, calls] of [[true, true, ['retry']], [true, false, ['retry']], [false, true, ['reclaim']], [false, false, []]]) {
    const app = await boot({ journal: { dirty, front } })
    app.loseVault()
    app.calls.clear()
    await app.apply()
    assert.deepEqual(app.calls.order('retry', 'reclaim'), calls)
  }
})

/* ── one open note in the core, and one lit tab ─────────────────────────── */

test('the journal that comes to the front is the open note of the core', async () => {
  const app = await boot()
  await app.openNote('N.md')
  await app.select('memoir')
  assert.deepEqual([app.told.at(-1), app.lit, app.row], ['Memoir.md', 'memoir', null])
  assert.ok(app.told.lastIndexOf('N.md') < app.told.length - 1)
  // The second of `patchUi` is over.
  app.calls.clear()
  await app.newTree([])
  assert.equal(app.told.at(-1), 'Memoir.md')
  await app.select('note')
  assert.deepEqual([app.told.at(-1), app.lit, app.row], ['N.md', 'note', 'N.md'])
})

test('a note that arrives after the journal was opened takes neither its tab nor its place in the core', async () => {
  let land
  const app = await boot({ note: { open: () => new Promise((r) => { land = r }) } })
  await app.openNote('N.md')
  await app.select('memoir')
  land({ ok: true })
  await drain()
  assert.deepEqual([app.lit, app.row, app.tab], ['memoir', null, 'N.md'])
  assert.equal(app.told.at(-1), 'Memoir.md', 'the journal hears of no outside change any more')
  await app.newTree([])
  assert.equal(app.told.at(-1), 'Memoir.md')
})

test('a note that is read again behind the journal does not take its place in the core', async () => {
  let transport
  const app = await boot({ returns: { './editor:configureEditor': (a) => { transport = a[0] } } })
  const claims = () => { app.calls.clear(); transport.readNote('N.md'); return app.calls.argsOf('readNote') }
  assert.deepEqual(claims(), [['N.md', true]])
  await app.select('memoir')
  assert.deepEqual(claims(), [['N.md', false]], 'the journal hears of no outside change any more')
  await app.select('note')
  assert.deepEqual(claims(), [['N.md', true]])
})

/* ── one bar, for the one that is in front ──────────────────────────────── */

test('the bar speaks of what is in front', async () => {
  const app = await boot({ note: { path: 'N.md' } })
  const io = { kind: 'io', message: 'no space' }
  app.saveState('conflict')
  assert.equal(app.bar, null, 'the note is saved')
  app.got.hooks.onSaveProblem(io)
  assert.deepEqual(app.bar, ['unsaved', io])
  await app.select('memoir')
  assert.deepEqual(app.bar, ['journal-conflict'])
  for (const [state, err, bar] of [
    ['gone', undefined, ['journal-gone']], ['failed', io, ['journal-unsaved', io]],
    ['failed', { kind: 'vaultLost' }, null], ['ok', undefined, null],
  ]) {
    app.saveState(state, err)
    assert.deepEqual(app.bar, bar, state)
  }
  app.got.hooks.onNoteStateChanged('detached')
  assert.equal(app.bar, null, 'the bar of the note is over the journal')
  await app.select('note')
  assert.equal(app.bar[0], 'detached')
})

test('a vault that stays because of the journal shows the journal', async () => {
  for (const when of ['refused', 'typed while state.json is written']) {
    const app = await boot({ note: { path: 'N.md' } })
    if (when === 'refused') app.journal.flush = async () => { throw { kind: 'conflict' } }
    else app.duringStateWrite = () => { app.journal.dirty = true }
    await quietly(async () => { await assert.rejects(app.release()); await drain() })
    assert.deepEqual([app.journal.front, app.lit, app.note.path], [true, 'memoir', 'N.md'], when)
  }
})

/* ── a quit (§1.6) ──────────────────────────────────────────────────────── */

test('what is typed while a quit saves is saved too, or the quit is refused', async () => {
  for (const [what, title] of [['note', 'This note could not be saved.'], ['journal', 'This journal entry could not be saved.']]) {
    for (const [times, rounds, answer] of [[0, 1, true], [2, 3, true], [99, 3, false]]) {
      const app = await boot({ note: { path: 'N.md' } })
      let round = 0
      app.note.flush = async () => { round++; app.note.dirty = false; return { ok: true } }
      app.journal.flush = async () => { app.journal.dirty = false }
      app.duringStateWrite = () => { if (round <= times) app[what].dirty = true }
      const answers = await app.quit()
      assert.deepEqual([answers, round], [[answer ? [true] : [false, 'conflict']], rounds], `${what} ${times}`)
      assert.deepEqual(titles(app), answer ? [] : [title])
      if (!answer) assert.equal(app.journal.front, what === 'journal')
    }
  }
})

test('text that could not be put back holds a quit until its dialog is answered', async () => {
  let answer
  const body = { kind: 'note', path: 'N.md', text: 'mine', baseMtimeMs: 1, flags: 0, state: 'live', root: '/tmp/A' }
  const app = await boot({ returns: {
    './ipc:crashDrafts': () => [body],
    './editor:restoreDraft': () => false,
    './modal:openModal': (a) => (a[0].title.startsWith('Some unsaved') ? new Promise((r) => { answer = r }) : Promise.resolve('keep')),
  } })
  assert.deepEqual(await app.quit(), [[false, 'conflict']])
  await app.apply()
  assert.deepEqual(await app.quit(), [[false, 'conflict']], 'the vault was read again meanwhile')
  answer('discard')
  await drain()
  assert.deepEqual(await app.quit(), [[true]])
})

test('a credential that was typed and not sent is asked about, after the saves', async () => {
  let unsent = '\u201cKeys\u201d'
  const app = await boot({ note: { path: 'S.md' }, returns: { './editor:unsentCredentialPlaces': () => unsent } })
  assert.deepEqual(await app.quit(), [[false, 'conflict']])
  const steps = ['onFlushAndClose', 'flushJournal', 'confirmClose', 'openModal']
  assert.deepEqual(app.calls.order(...steps), steps)
  assert.deepEqual([app.asked[0].title, app.asked[0].detail, app.asked[0].buttons.map((b) => b.label), app.asked[0].defaultId],
    ['A credential is not saved.', 'It is still in the form in \u201cKeys\u201d. Quitting now discards it.', ['Keep editing', 'Discard changes and quit'], 'keep'])
  app.answer = () => 'quit'
  assert.deepEqual(await app.quit(), [[false, 'conflict'], [true]])
  unsent = null
  assert.deepEqual(await app.quit(), [[true]])
})

test('Discard on the bar lets the credential go that waits in a note that is gone', async () => {
  const app = await boot({ note: { path: 'S.md', state: 'detached' } })
  app.got.chromeDeps.discardNote()
  assert.deepEqual([app.calls.argsOf('forgetCursor'), app.note.path], [[['S.md']], null])
})
