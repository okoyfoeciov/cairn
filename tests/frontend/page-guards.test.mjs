// `node --test tests/frontend/*.test.mjs`.
//
// Guards of the page's own flows that no other fast test would miss: where the
// crash text goes and which vault it names, and what a failed open, move or
// delete does next.  main.ts runs for real on `_main-harness.mjs`.

import test from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'
import { drainTurns, importMain, vaultInfo } from './_main-harness.mjs'
import { createCrashLoop } from '../../electron-shell/drafts.mjs'

const NAMES = await importBundle("export { basename, displayName, splitExt } from './src/inline-edit.ts'")

const drain = () => drainTurns(10)
const page = (over) => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : over[p] ?? (() => undefined)) })

async function bootMain(returns = {}) {
  const el = () => ({ addEventListener() {}, appendChild() {}, dispatchEvent() {}, style: {}, classList: { add() {}, remove() {} } })
  const host = el()
  const { calls, got } = await importMain({
    returns: {
      './ipc:confirmClose': () => Promise.resolve(),
      './editor:currentPath': () => null,
      './editor:runOnWriteChain': (a) => a[0](),
      './editor:flush': () => Promise.resolve(),
      './editor:openNote': (a) => Promise.resolve({ ok: true, path: a[0] }),
      './memoir:mountMemoir': () => page({ visible: () => false, isDirty: () => false, flush: () => Promise.resolve() }),
      './reader:mountReader': () => page({ visible: () => false, path: () => null }),
      './preview:mountPreview': () => page({ visible: () => false, path: () => null }),
      'tree:expanded': () => [],
      ...Object.fromEntries(Object.entries(NAMES).map(([name, f]) => [`./inline-edit:${name}`, (a) => f(...a)])),
      ...returns,
    },
    document: {
      readyState: 'complete', addEventListener() {}, querySelector: el,
      getElementById: () => ({ ...el(), parentElement: host }),
    },
  })
  await drain()
  return { calls, got, apply: async (over) => { got.applyVault(vaultInfo(over)); await drain() } }
}

async function quietly(fn) {
  const real = console.error
  console.error = () => {}
  try { return await fn() } finally { console.error = real }
}

test('the crash text names its vault, also one that is lost, and null stays null', async () => {
  const lost = []
  let memoirHost
  const { calls, got, apply } = await bootMain({
    './ipc:onVaultLost': (a) => { lost.push(a[0]); return Promise.resolve() },
    './memoir:mountMemoir': (a) => { memoirHost = a.find((x) => typeof x?.onDraft === 'function'); return page({}) },
  })
  await apply({ root: '/tmp/A' })
  const body = { path: 'N.md', text: 'mine', baseMtimeMs: 1, flags: 0, state: 'live' }
  const sent = (from, d) => { calls.clear(); from.onDraft(d); return calls.argsOf('emitDraft') }
  assert.deepEqual(sent(got.hooks, body), [['note', { ...body, root: '/tmp/A' }]])
  assert.deepEqual(sent(got.hooks, null), [['note', null]])
  assert.ok(memoirHost, 'fixture: the journal page was not mounted')
  assert.deepEqual(sent(memoirHost, body), [['memoir', { ...body, root: '/tmp/A' }]])
  await quietly(async () => { lost[0]({ root: '/tmp/A', reason: 'gone' }); await drain() })
  assert.deepEqual(sent(got.hooks, body), [['note', { ...body, root: '/tmp/A' }]])
})

test('the main process hears at once that there is unsaved text, and that it is saved', async () => {
  let memoirHost
  const { calls, got, apply } = await bootMain({
    './memoir:mountMemoir': (a) => { memoirHost = a.find((x) => typeof x?.onDirtyChanged === 'function'); return page({}) },
  })
  await apply()
  calls.clear()
  got.hooks.onDirtyChanged(true)
  memoirHost.onDirtyChanged(true)
  got.hooks.onDirtyChanged(false)
  assert.deepEqual(calls.argsOf('emitUnsaved'), [['note', true], ['memoir', true], ['note', false]])
})

test('a held journal text goes to the journal, and does not keep the last note from opening', async () => {
  const back = []
  const { calls, apply } = await bootMain({
    './ipc:currentVault': () => Promise.resolve({ state: 'loading' }),
    './ipc:crashDrafts': () => [{ kind: 'memoir', path: 'Memoir.md', text: 'today', baseMtimeMs: 1, flags: 0, state: 'live', root: '/tmp/A' }],
    './editor:restoreDraft': () => { throw new Error('the journal went into the note editor') },
    './memoir:mountMemoir': () => page({ visible: () => false, isDirty: () => false, restoreDraft: (d) => { back.push(d.text); return true } }),
  })
  calls.clear()
  await apply({ root: '/tmp/A', lastNote: 'Last.md' })
  assert.deepEqual(back, ['today'])
  assert.equal(calls.countOf('openModal'), 0, 'it was offered as text that could not be put back')
  assert.deepEqual(calls.argsOf('openNote').map((a) => a[0]), ['Last.md'])
})

test('a secret file is made with its template in it, by one command, and then opened', async () => {
  for (const ok of [true, false]) {
    const { calls, got, apply } = await bootMain({
      './ipc:createNote': () => Promise.resolve({ path: 'New.md' }),
      './editor:openNote': (a) => Promise.resolve(ok ? { ok, path: a[0] } : { ok, err: { kind: 'io', message: 'no' } }),
      './menu:emptySpaceMenu': (a) => a[0],
      'tree:beginCreate': () => ({}),
    })
    await apply()
    got.treeHost.onContextMenu({ clientX: 1, clientY: 1 }, null, false)
    calls.argsOf('emptySpaceMenu')[0][0].newSecret()
    await quietly(async () => { await calls.argsOf('beginCreate')[0][1].onCommit('New.md'); await drain() })
    const [[parent, name, text], ...more] = calls.argsOf('createNote')
    assert.deepEqual([parent, name, more.length], ['', 'New.md', 0])
    // The page's other modules are stand-ins here, with the names of the real ones.
    assert.equal(text?.name, 'SECRET_TEMPLATE')
    assert.deepEqual(calls.argsOf('openNote').map((a) => a[0]), ['New.md'])
    assert.equal(calls.countOf('writeNote') + calls.countOf('flushNow'), 0)
  }
})

test('the new note takes the caret into its title only when it is the note on the screen', async () => {
  for (const [ok, open, clicks] of [[true, 'Untitled.md', 1], [false, 'Old.md', 0], [true, 'Other.md', 0]]) {
    let clicked = 0
    const { got, apply } = await bootMain({
      './ipc:createNote': () => Promise.resolve({ path: 'Untitled.md' }),
      './editor:openNote': (a) => Promise.resolve(ok ? { ok, path: a[0] } : { ok, err: { kind: 'conflict' } }),
      './editor:currentPath': () => open,
    })
    await apply()
    const saved = [globalThis.document, globalThis.MouseEvent]
    globalThis.document = { querySelector: (s) => (s === '.nc-title' ? { dispatchEvent() { clicked++ } } : null) }
    globalThis.MouseEvent = class {}
    try {
      await quietly(async () => { got.chromeDeps.newNote(); await drain() })
    } finally {
      [globalThis.document, globalThis.MouseEvent] = saved
    }
    assert.equal(clicked, clicks, `${open}: the next words name the wrong note`)
  }
})

test('a rename that waits for its turn is dropped when the vault is switched', async () => {
  for (const [root, renames] of [['/tmp/A', 1], ['/tmp/B', 0]]) {
    let turn
    const { calls, got, apply } = await bootMain({
      './ipc:renameEntry': (a) => Promise.resolve({ path: a[1] }),
      './editor:runOnWriteChain': (a) => new Promise((r) => { turn = async () => r(await a[0]()) }),
      'tree:beginRename': () => ({}),
    })
    await apply({ root: '/tmp/A' })
    got.treeHost.onRenameRequest('N.md', false)
    void calls.argsOf('beginRename')[0][1].onCommit('M.md')
    if (root !== '/tmp/A') await apply({ root })
    await turn()
    await drain()
    assert.equal(calls.countOf('renameEntry'), renames)
    assert.equal(calls.countOf('adoptRenamedPath'), renames)
  }
})

test('one move that fails does not stop the others, and the tree is read again', async () => {
  const { calls, got, apply } = await bootMain({
    './ipc:moveEntry': (a) => (a[0] === 'b.md' ? Promise.reject({ kind: 'io', message: 'no' }) : Promise.resolve({ path: a[1] + '/' + a[0] })),
  })
  await apply()
  calls.clear()
  await quietly(async () => {
    got.treeHost.onMoveRequest(['a.md', 'b.md', 'c.md'].map((path) => ({ path, isDir: false })), 'D')
    await drain()
  })
  assert.deepEqual(calls.argsOf('moveEntry').map((a) => a[0]), ['a.md', 'b.md', 'c.md'])
  assert.deepEqual(calls.argsOf('adoptRenamedPath'), [['a.md', 'D/a.md'], ['c.md', 'D/c.md']])
  assert.equal(calls.countOf('treeSnapshot'), 1)
})

test('a book is renamed by its stem, and keeps .epub as it is on the disk', async () => {
  const { calls, got } = await bootMain({ 'tree:beginRename': () => ({ closed: false }) })
  calls.clear()
  for (const path of ['Books/Holes.epub', 'Holes.EPUB']) got.treeHost.onRenameRequest(path, false)
  got.treeHost.onRenameRequest('Books.epub', true)
  assert.deepEqual(calls.argsOf('beginRename').map(([, o]) => [o.initial, o.suffix]),
    [['Holes', '.epub'], ['Holes', '.EPUB'], ['Books.epub', '']])
})

test('a failed delete says the file is still in the vault only when it is', async () => {
  for (const [kind, there] of [['trashUnavailable', true], ['io', true], ['notFound', false]]) {
    const { calls, got, apply } = await bootMain({
      './ipc:deleteEntry': () => Promise.reject({ kind, message: 'No.' }),
      './modal:openModal': (a) => Promise.resolve(a[0].title.startsWith('Delete ') ? 'delete' : 'keep'),
    })
    await apply()
    calls.clear()
    await quietly(async () => { got.treeHost.onDeleteRequest('N.md', false); await drain() })
    const report = calls.argsOf('openModal')[1][0]
    assert.equal(/still in your vault/.test(report.detail), there, `${kind}: ${report.detail}`)
  }
})

test('a delete takes the selection only when its own row is in it', async () => {
  const asked = async (path) => {
    const { calls, got, apply } = await bootMain({
      'tree:getSelection': () => [{ path: 'a.md', isDir: false }, { path: 'b.md', isDir: false }],
      './modal:openModal': () => Promise.resolve('delete'),
    })
    await apply()
    calls.clear()
    got.treeHost.onDeleteRequest(path, false)
    await drain()
    return calls.argsOf('deleteEntry').map((a) => a[0])
  }
  assert.deepEqual(await asked('b.md'), ['a.md', 'b.md'])
  assert.deepEqual(await asked('c.md'), ['c.md'])
})

test('a deleted folder takes its own files along, and no others', async () => {
  const { calls, got, apply } = await bootMain({
    'tree:getSelection': () => [
      { path: 'D', isDir: true }, { path: 'D/in.md', isDir: false }, { path: 'Diary.md', isDir: false },
    ],
    './modal:openModal': () => Promise.resolve('delete'),
  })
  await apply()
  calls.clear()
  got.treeHost.onDeleteRequest('D', true)
  await drain()
  assert.deepEqual(calls.argsOf('deleteEntry').map((a) => a[0]), ['D', 'Diary.md'])
})

test('deleting one note leaves another, open and unsaved, alone', async () => {
  for (const [path, asks] of [['Other.md', 0], ['Open.md', 1], ['Folder', 0]]) {
    const { calls, got, apply } = await bootMain({
      './editor:currentPath': () => 'Open.md',
      './editor:isDirty': () => true,
      './editor:guardDeleteOfOpenNote': () => Promise.resolve('proceed'),
      './modal:openModal': () => Promise.resolve('delete'),
    })
    await apply()
    calls.clear()
    got.treeHost.onDeleteRequest(path, path === 'Folder')
    await drain()
    assert.equal(calls.countOf('guardDeleteOfOpenNote'), asks, `${path}: the guard drops the text of the open note`)
    assert.equal(calls.countOf('deleteEntry'), 1)
  }
})

test('only `delete` deletes a secret: Cancel, Escape and a refused dialog keep it', async () => {
  let answer
  const { calls } = await bootMain({ './modal:openModal': () => Promise.resolve(answer) })
  const { confirmDelete } = calls.log.flatMap((c) => c.args).find((a) => typeof a?.confirmDelete === 'function') ?? {}
  assert.ok(confirmDelete, 'fixture: nobody was given the confirm')
  for (answer of ['cancel', undefined, 'delete']) assert.equal(await confirmDelete('bank'), answer === 'delete', String(answer))
  const [spec] = calls.argsOf('openModal')[0]
  assert.equal(spec.defaultId, 'cancel', 'Return must not delete')
  assert.equal(spec.focusId, undefined)
})

// A conflict or a removed file: the flush ends well and has written nothing.
test('a quit stays open over a journal that is still unsaved after its flush', async () => {
  const quits = []
  for (const unsaved of [true, false]) {
    let quit
    const { calls, apply } = await bootMain({
      './ipc:onFlushAndClose': (a) => { quit = a[0]; return Promise.resolve() },
      './editor:onFlushAndClose': () => Promise.resolve({ ok: true }),
      './memoir:mountMemoir': () => page({ visible: () => false, isDirty: () => unsaved, flush: () => Promise.resolve() }),
      './modal:openModal': () => Promise.resolve('cancel'),
    })
    await apply()
    calls.clear()
    quit({ deadlineMs: 5000 })
    await drain()
    quits.push(calls.argsOf('confirmClose'))
  }
  assert.deepEqual(quits, [[[false, 'conflict']], [[true]]])
})

// Its other tests count from 0, where a wrong sign does not show.
test('at the real time of day, three crashes stop the reloads', () => {
  const loop = createCrashLoop()
  const now = Date.now()
  assert.deepEqual([0, 1000, 2000].map((ms) => loop.crashed(now + ms)), [false, false, true])
})
