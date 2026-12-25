// `node --test tests/frontend/*.test.mjs`.
//
// src/main.ts's half of five repairs, run for real on `_main-harness.mjs`: the
// closures `boot()` hands to its stubbed siblings are driven directly.
//
//   - the quit prompt, refused because another dialog is up, keeps the window;
//   - a refused open puts the tree's active row back on the note actually
//     open, and only THAT note's disappearance detaches it;
//   - every note state that stops autosave reaches the note bar, the bar's
//     buttons reach the editor, and Re-open of the same vault resumes a note
//     that went read-only with it;
//   - renames and moves run on the editor's write chain and hand the editor
//     the rename itself, not a path computed from a stale `currentPath()`;
//   - a delete confirmed after the vault changed underneath it deletes nothing.

import test from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'
import { drainTurns, importMain, vaultInfo } from './_main-harness.mjs'
import { AElement, ADocument } from './_minidom.mjs'

/* ═══ the harness ═════════════════════════════════════════════════════════ */

const drain = () => drainTurns(10)

async function bootMain(extra = {}, { pane = false } = {}) {
  const el = () => ({ addEventListener() {}, appendChild() {}, style: {}, classList: { add() {}, remove() {} } })
  // `pane`: `#ed` gets a parent, so boot mounts the Memoir page and the reader
  // beside it; the caller stubs both (`./memoir:mountMemoir`, `./reader:mountReader`).
  const host = pane ? el() : null
  const { calls, got } = await importMain({
    returns: {
      './ipc:confirmClose': () => Promise.resolve(),
      './editor:currentPath': () => null,
      ...extra,
    },
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => (host ? { ...el(), parentElement: host } : el()), querySelector: () => el() },
  })
  await drain()
  calls.clear()
  return {
    calls, got,
    apply: async (info) => { got.applyVault(info); await drain() },
  }
}

/** Silence main.ts's `reportError` (console.error) for the length of `fn`. */
async function quietly(fn) {
  const real = console.error
  console.error = () => {}
  try { return await fn() } finally { console.error = real }
}

/* ═══ §1.6 — a refused quit prompt keeps the window ═══════════════════════ */

test('the quit prompt answered with anything but `quit` keeps the window open', async () => {
  for (const answer of ['cancel', 'keep', undefined]) {
    const { calls, got } = await bootMain({
      './editor:onFlushAndClose': () => Promise.resolve({ ok: false, kind: 'conflict' }),
      './modal:openModal': () => Promise.resolve(answer),
    })
    got.flushAndClose()
    await drain()
    assert.deepEqual(calls.argsOf('confirmClose'), [[false, 'conflict']],
      `the answer ${JSON.stringify(answer)} discarded the buffer and quit`)
  }
})

test('the quit prompt answered `quit` still quits, and a refused prompt leaves focus with the open dialog', async () => {
  {
    const { calls, got } = await bootMain({
      './editor:onFlushAndClose': () => Promise.resolve({ ok: false, kind: 'conflict' }),
      './modal:openModal': () => Promise.resolve('quit'),
    })
    got.flushAndClose()
    await drain()
    assert.deepEqual(calls.argsOf('confirmClose'), [[false, 'conflict'], [true]])
  }
  {
    const { calls, got } = await bootMain({
      './editor:onFlushAndClose': () => Promise.resolve({ ok: false, kind: 'conflict' }),
      './modal:openModal': () => Promise.resolve('keep'),
      './modal:modalIsOpen': () => true,
    })
    got.flushAndClose()
    await drain()
    assert.equal(calls.countOf('focusEditor'), 0, 'focus was pulled out from under the open dialog')
  }
})

/* ═══ the tree's active row follows the note actually open ════════════════ */

test('a vanished row detaches the open note only when it IS the open note', async () => {
  const { calls, got } = await bootMain({ './editor:currentPath': () => 'X.md' })
  got.treeHost.onActiveVanished('P.md')
  assert.equal(calls.countOf('markDetached'), 0, 'a healthy open note was detached because ANOTHER row vanished')
  got.treeHost.onActiveVanished('X.md')
  assert.equal(calls.countOf('markDetached'), 1)
})

test('a refused open puts the tree\'s active row back on the note that is open', async () => {
  const { calls, got, apply } = await bootMain({
    './editor:currentPath': () => 'X.md',
    './editor:openNote': (a) => Promise.resolve({ ok: false, path: a[0], err: { kind: 'notUtf8', path: a[0] } }),
  })
  await apply(vaultInfo())
  await quietly(async () => { got.treeHost.openNote('P.md'); await drain() })
  assert.deepEqual(calls.argsOf('openNote'), [['P.md']])
  assert.deepEqual(calls.argsOf('setActivePath').at(-1), ['X.md'], 'nothing resynced the tree after the refused open')
})

/* ═══ §7.2 / §7.3 cases 5, 7, 8 — the note bar ════════════════════════════ */
// NOTE: the state→bar mapping and the Keep mine / Reload / Discard wiring
// live in `conflict-bars.test.mjs` and the bar's own rendering in
// `chrome-ui.test.mjs` (F66). This file keeps the Save as… flow, which is
// main.ts's own prompt logic.

test('Save as… writes a NEW note in the old folder, and says so when that folder is gone', async () => {
  let editor = null
  const saves = []
  let refuse = null
  const { calls, got } = await bootMain({
    './editor:currentPath': () => 'Inbox/Misc.md',
    './inline-edit:parentOf': (a) => a[0].slice(0, Math.max(0, a[0].lastIndexOf('/'))),
    './inline-edit:displayName': () => 'Misc',
    './inline-edit:attachNameEditor': (a) => { editor = a[1]; return { focus() {} } },
    './editor:saveAs': (a) => {
      saves.push(a[0])
      if (refuse) { const e = refuse; refuse = null; return Promise.reject(e) }
      return Promise.resolve()
    },
  })
  const g = globalThis
  const saved = g.document
  const doc = new ADocument()
  doc.body = doc.createElement('body')
  AElement.prototype.appendChild ??= function (n) { this.append(n); return n }
  g.document = doc
  try {
    got.chromeDeps.saveAsPrompt()
    assert.ok(editor, 'Save as… opened no name field')
    assert.equal(editor.initial, 'Misc')
    assert.equal(editor.suffix, '.md')

    await editor.onCommit('Kept.md')
    assert.deepEqual(saves, ['Inbox/Kept.md'], 'Save as… did not write into the old folder')
    assert.ok(calls.countOf('treeSnapshot') >= 1, 'the tree was not refreshed after the new file')

    // The old folder has gone too: the field says so, and the NEXT commit
    // saves at the top of the vault — never silently.
    refuse = { kind: 'notFound' }
    await assert.rejects(() => editor.onCommit('Again.md'), /no longer exists/)
    await editor.onCommit('Again.md')
    assert.deepEqual(saves, ['Inbox/Kept.md', 'Inbox/Again.md', 'Again.md'])

    // alreadyExists is not a missing folder: the error stands and nothing moves.
    refuse = { kind: 'alreadyExists' }
    await assert.rejects(() => editor.onCommit('Taken.md'), (e) => e.kind === 'alreadyExists')
  } finally {
    g.document = saved
  }
})

test('Re-open of the SAME vault resumes a note that went read-only with it, after the refresh', async () => {
  let state = 'live'
  const { calls, apply } = await bootMain({ './editor:currentNoteState': () => state, './editor:currentPath': () => 'a.md' })
  await apply(vaultInfo())
  assert.equal(calls.countOf('resumeAfterVaultRestored'), 0, 'a healthy open resumed something')

  calls.clear()
  state = 'vault-lost'
  await apply(vaultInfo())
  assert.equal(calls.countOf('resumeAfterVaultRestored'), 1, 'Re-open left the note read-only with autosave off')
  assert.deepEqual(calls.order('applySnapshot', 'resumeAfterVaultRestored'), ['applySnapshot', 'resumeAfterVaultRestored'],
    'resumed before the refresh could detach a note that vanished while the vault was away')

  // A different vault is a switch, not a restore: `releaseVault` already emptied the pane.
  calls.clear()
  await apply(vaultInfo({ root: '/tmp/B' }))
  assert.equal(calls.countOf('resumeAfterVaultRestored'), 0)
})

/* ═══ §0.64 E117 — a crashed page's text ═══════════════════════════════ */

const heldNote = (over = {}) => ({
  kind: 'note', path: 'Draft.md', text: 'mine', baseMtimeMs: 1, flags: 0, state: 'live', root: vaultInfo().root, ...over,
})

/** The vault is still opening, which is what a reloaded page finds. */
const opening = { './ipc:currentVault': () => Promise.resolve({ state: 'loading' }) }

test('E117 — recovered text goes in before the tree loads, and no other note is opened over it', async () => {
  const { calls, apply } = await bootMain({
    ...opening,
    './ipc:crashDrafts': () => [heldNote()],
    './editor:restoreDraft': () => true,
    './editor:currentPath': () => 'Draft.md',
  })
  await apply(vaultInfo({ lastNote: 'Older.md' }))
  assert.equal(calls.countOf('restoreDraft'), 1)
  assert.equal(calls.countOf('openNote'), 0, 'lastNote was opened over the recovered text')
  assert.deepEqual(calls.order('restoreDraft', 'applySnapshot'), ['restoreDraft', 'applySnapshot'],
    'the first snapshot could not mark a note whose file has gone')
  await apply(vaultInfo({ lastNote: 'Draft.md' }))
  assert.equal(calls.countOf('restoreDraft'), 1, 'a second apply put the old text back again')
})

test('E117 — text that went read-only with its vault is live again once the vault is open', async () => {
  const { calls, apply } = await bootMain({
    ...opening,
    './ipc:crashDrafts': () => [heldNote({ state: 'vault-lost' })],
    './editor:restoreDraft': () => true,
    './editor:currentNoteState': () => 'vault-lost',
    './editor:currentPath': () => 'Draft.md',
  })
  await apply(vaultInfo())
  assert.equal(calls.countOf('resumeAfterVaultRestored'), 1)
})

test('E117 — text that cannot be put back is offered, and never goes into another vault', async () => {
  for (const [draft, restored] of [[heldNote(), false], [heldNote({ root: '/tmp/other' }), true]]) {
    const modals = []
    const copied = []
    const { calls, apply } = await bootMain({
    ...opening,
      './ipc:crashDrafts': () => [draft],
      './editor:restoreDraft': () => restored,
      './modal:openModal': (a) => { modals.push(a[0]); return Promise.resolve('keep') },
      './ipc:copyText': (a) => { copied.push(a[0]); return Promise.resolve() },
    })
    await apply(vaultInfo())
    assert.equal(calls.countOf('restoreDraft'), draft.root === '/tmp/other' ? 0 : 1)
    assert.equal(modals.length, 1)
    assert.match(modals[0].detail, /Draft\.md/)
    assert.equal(modals[0].defaultId, 'keep', 'Escape must not discard')
    assert.deepEqual(copied, ['mine'])
  }
})

test('E117 — `Copy the text` takes a text of any length, and asks again when nothing was copied', async () => {
  const long = 'x'.repeat(5000)
  const run = async ({ clipboard, picks, open = () => false }) => {
    const modals = []
    const command = []
    const own = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
    try {
      const { apply } = await bootMain({
        ...opening,
        './ipc:crashDrafts': () => [heldNote({ text: long })],
        './editor:restoreDraft': () => false,
        './modal:openModal': (a) => { modals.push(a[0]); return Promise.resolve(picks.shift() ?? 'discard') },
        './modal:modalIsOpen': open,
        // As the real command 23 does.
        './ipc:copyText': (a) => { command.push(a[0]); return a[0].length > 4096 ? Promise.reject({ kind: 'invalidPath' }) : Promise.resolve() },
      })
      await quietly(async () => {
        await apply(vaultInfo())
        for (let i = 0; i < 50 && modals.length === 0; i++) await new Promise((r) => setTimeout(r, 20))
        await drain()
      })
    } finally {
      if (own) Object.defineProperty(globalThis.navigator, 'clipboard', own)
      else delete globalThis.navigator.clipboard
    }
    return { modals, command }
  }
  const taken = []
  const easy = await run({ clipboard: async (t) => { taken.push(t) }, picks: ['keep'] })
  assert.deepEqual([taken, easy.command, easy.modals.length], [[long], [], 1])

  let busy = 2
  const waited = await run({ clipboard: async () => {}, picks: ['keep'], open: () => busy-- > 0 })
  assert.equal(waited.modals.length, 1)
  assert.ok(busy < 0, 'the dialog was asked for while another one was open')

  let tries = 0
  const hard = await run({ clipboard: async () => { if (++tries === 1) throw new Error('not focused') }, picks: ['keep', 'keep'] })
  assert.equal(hard.command.length, 1, 'the command was not tried')
  assert.equal(hard.modals.length, 2, 'the text is gone and nobody was told')
  assert.match(hard.modals[1].detail, /could not be copied/i)
  assert.equal(tries, 2)
})

test('E117 — a quit before the text is back asks, and only `quit` quits', async () => {
  for (const pick of ['keep', 'quit']) {
    const { calls, got } = await bootMain({
    ...opening,
      './ipc:crashDrafts': () => [heldNote()],
      './modal:openModal': () => Promise.resolve(pick),
    })
    calls.clear()
    await got.flushAndClose()
    await new Promise((r) => setTimeout(r, 0))
    const answers = calls.argsOf('confirmClose').map((a) => a[0])
    assert.deepEqual(answers, pick === 'quit' ? [false, true] : [false])
  }
})

/* ═══ §1.6 — Escape on any of the three quit dialogs keeps the window ═════ */

test('Escape on a quit dialog keeps the window, and each one goes back to its own text', async () => {
  const memoir = (over) => {
    const log = []
    const impl = { visible: () => false, isDirty: () => false, flush: () => Promise.resolve(), show: () => { log.push('show') }, ...over }
    return { log, page: new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : impl[p] ?? (() => undefined)) }) }
  }
  const legs = {
    'held text': { m: memoir(), extra: { ...opening, './ipc:crashDrafts': () => [heldNote()] } },
    journal: { m: memoir({ flush: () => Promise.reject({ kind: 'conflict' }) }), extra: { './editor:onFlushAndClose': () => Promise.resolve({ ok: true }) } },
    note: { m: memoir(), extra: { './editor:onFlushAndClose': () => Promise.resolve({ ok: false, kind: 'conflict' }) } },
  }
  const seen = {}
  for (const [leg, { m, extra }] of Object.entries(legs)) {
    const { calls, got, apply } = await bootPreview({
      // `openModal` answers Escape with the dialog's own default.
      './modal:openModal': (a) => Promise.resolve(a[0].defaultId),
      './memoir:mountMemoir': () => m.page,
      ...extra,
    })
    if (leg !== 'held text') await apply(vaultInfo())
    calls.clear()
    got.flushAndClose()
    await drain()
    const [spec] = calls.argsOf('openModal')[0]
    assert.deepEqual(calls.argsOf('confirmClose'), [[false, 'conflict']], `${leg}: Escape quit`)
    assert.equal(spec.defaultId, 'keep', leg)
    assert.deepEqual(spec.buttons[1], { id: 'quit', label: 'Discard changes and quit', destructive: true }, leg)
    seen[leg] = [spec.buttons[0].label, m.log.includes('show'), calls.countOf('focusEditor')]
  }
  // The label of the safe button, whether the journal was shown, and whether
  // the editor took the focus.
  assert.deepEqual(seen, {
    'held text': ['Keep Cairn open', false, 0],
    journal: ['Keep editing', true, 0],
    note: ['Keep editing', false, 1],
  })
})

/* ═══ §7.3 case 4 — renames and moves go through the write chain ═════════ */

test('a tree rename runs on the write chain and hands the editor the rename itself', async () => {
  const { calls, got, apply } = await bootMain({
    './editor:runOnWriteChain': (a) => a[0](),
    './editor:currentPath': () => 'Other.md',
    './ipc:renameEntry': () => Promise.resolve({ path: 'Notes/renamed.md', epoch: 2 }),
    'tree:beginRename': () => ({ closed: false }),
    'tree:expanded': () => [],
  })
  await apply(vaultInfo())
  calls.clear()
  got.treeHost.onRenameRequest('Notes/test.md', false)
  const opts = calls.argsOf('beginRename')[0][1]
  calls.clear()
  await opts.onCommit('renamed.md')
  assert.deepEqual(calls.order('runOnWriteChain', 'renameEntry', 'adoptRenamedPath'),
    ['runOnWriteChain', 'renameEntry', 'adoptRenamedPath'],
    'the rename did not run inside the write chain')
  // Whatever note is open, the editor decides whether the rename is its.
  assert.deepEqual(calls.argsOf('adoptRenamedPath'), [['Notes/test.md', 'Notes/renamed.md']])
})

test('a drag-move runs on the write chain, one entry at a time', async () => {
  const { calls, got, apply } = await bootMain({
    './editor:runOnWriteChain': (a) => a[0](),
    './ipc:moveEntry': (a) => Promise.resolve({ path: a[1] + '/' + a[0], epoch: 2 }),
    'tree:expanded': () => [],
  })
  await apply(vaultInfo())
  calls.clear()
  got.treeHost.onMoveRequest([{ path: 'a.md', isDir: false }, { path: 'Dir', isDir: true }], 'Dest')
  await drain()
  assert.deepEqual(calls.order('runOnWriteChain', 'moveEntry', 'adoptRenamedPath'), [
    'runOnWriteChain', 'moveEntry', 'adoptRenamedPath',
    'runOnWriteChain', 'moveEntry', 'adoptRenamedPath',
  ])
  assert.deepEqual(calls.argsOf('adoptRenamedPath'), [['a.md', 'Dest/a.md'], ['Dir', 'Dest/Dir']])
})

test('a rename or a move that lands after a vault switch touches nothing of the open vault', async () => {
  for (const gesture of ['rename', 'move']) {
    let land
    const slow = () => new Promise((r) => { land = () => r({ path: 'Dest/a.md', epoch: 2 }) })
    const { calls, got, apply } = await bootMain({
      './editor:runOnWriteChain': (a) => a[0](),
      './ipc:renameEntry': slow,
      './ipc:moveEntry': slow,
      'tree:beginRename': () => ({ closed: false }),
      'tree:expanded': () => ['a.md'],
    })
    await apply(vaultInfo({ root: '/tmp/A' }))
    if (gesture === 'move') got.treeHost.onMoveRequest([{ path: 'a.md', isDir: true }], 'Dest')
    else {
      got.treeHost.onRenameRequest('a.md', true)
      void calls.argsOf('beginRename')[0][1].onCommit('b.md')
    }
    await drain()
    assert.equal(typeof land, 'function', `fixture: the ${gesture} never reached the core`)
    await apply(vaultInfo({ root: '/tmp/B', name: 'B', bookmarks: { 'a.md/x.epub': { chapter: 1 } } }))
    calls.clear()
    land()
    await drain()
    assert.deepEqual(['adoptRenamedPath', 'setExpanded', 'patchUi'].map(calls.countOf), [0, 0, 0],
      `the ${gesture} was applied to the vault opened meanwhile`)
    // The control: with no switch it is applied.
    if (gesture === 'move') got.treeHost.onMoveRequest([{ path: 'a.md', isDir: true }], 'Dest')
    else {
      got.treeHost.onRenameRequest('a.md', true)
      void calls.argsOf('beginRename')[0][1].onCommit('b.md')
    }
    await drain()
    land()
    await drain()
    assert.deepEqual(['adoptRenamedPath', 'setExpanded'].map(calls.countOf), [1, 1], gesture)
  }
})

test('a drop of several rows stops when its vault is switched or lost, and never goes on in the next one', async () => {
  const rows = [{ path: 'a.md', isDir: false }, { path: 'b.md', isDir: false }, { path: 'c.md', isDir: false }]
  // WHERE the vault goes: while the first move runs, or while the second waits
  // its turn on the write chain.
  for (const at of ['move', 'chain']) {
    for (const how of ['switch', 'loss', 'nothing']) {
      let go = null
      const hold = (value) => new Promise((r) => { go = () => r(value) })
      let turns = 0
      const { calls, got, apply } = await bootMain({
        './editor:runOnWriteChain': async (a) => {
          if (at === 'chain' && ++turns === 2) await hold()
          return a[0]()
        },
        './ipc:moveEntry': (a) => {
          const moved = { path: a[1] + '/' + a[0], epoch: 2 }
          return at === 'move' && a[0] === 'a.md' ? hold(moved) : Promise.resolve(moved)
        },
        'tree:expanded': () => [],
      })
      await apply(vaultInfo({ root: '/tmp/A' }))
      calls.clear()
      got.treeHost.onMoveRequest(rows, 'Dest')
      await drain()
      assert.equal(typeof go, 'function', `fixture: nothing waited (${at})`)
      if (how === 'switch') await apply(vaultInfo({ root: '/tmp/B', name: 'B' }))
      if (how === 'loss') got.chromeDeps.onVaultLost('/tmp/A')
      go()
      await drain()
      assert.deepEqual(calls.argsOf('moveEntry').map((a) => a[0]), how === 'nothing' ? ['a.md', 'b.md', 'c.md'] : ['a.md'],
        `${how} during the ${at}: the rows still waiting`)
    }
  }
})

/* ═══ a delete confirmed after the vault changed deletes nothing ══════════ */

test('a Delete confirmed after a vault switch under the dialog deletes nothing', async () => {
  let answer
  const { calls, got, apply } = await bootMain({
    './modal:openModal': () => new Promise((r) => { answer = r }),
    './inline-edit:basename': (a) => a[0],
    'tree:getSelection': () => [],
  })
  await apply(vaultInfo({ root: '/tmp/A' }))
  calls.clear()
  got.treeHost.onDeleteRequest('Inbox.md', false)
  await drain()
  assert.equal(typeof answer, 'function', 'the delete confirm never opened')

  await apply(vaultInfo({ root: '/tmp/B', name: 'B' }))
  answer('delete')
  await drain()
  assert.equal(calls.countOf('deleteEntry'), 0, 'the other vault\'s Inbox.md was deleted')

  // Control: the same gesture with no switch deletes.
  answer = undefined
  got.treeHost.onDeleteRequest('Inbox.md', false)
  await drain()
  answer('delete')
  await drain()
  assert.deepEqual(calls.argsOf('deleteEntry'), [['Inbox.md', false]])
})

/* ═══ §0.55 E108 — a note takes the pane back from the reader ═════════════ */

/** A reader stub: `st` is what it reports, `log` what main.ts asked of it. */
function fakeReader(st, open = () => Promise.resolve(true)) {
  const log = []
  const impl = {
    path: () => st.path,
    visible: () => st.visible,
    close: () => { log.push('close'); st.visible = false; st.path = null },
    cancelOpen: () => { log.push('cancelOpen') },
    open: (path) => { log.push('open ' + path); return open(path) },
  }
  const reader = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : impl[p] ?? (() => undefined)) })
  return { log, reader, closes: () => log.filter((x) => x === 'close').length }
}

test('a note replaces a reader that is up without a path: a book still loading, or a failed book\'s error page', async () => {
  const got = {}
  for (const [label, st] of [
    ['up, no path yet', { path: null, visible: true }],
    ['an open book', { path: 'B.epub', visible: true }],
    ['hidden, no path', { path: null, visible: false }],
  ]) {
    const f = fakeReader({ ...st })
    const { got: g, apply } = await bootMain({
      './reader:mountReader': () => f.reader,
      './memoir:mountMemoir': () => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => false) }),
      './editor:openNote': (a) => Promise.resolve({ ok: true, path: a[0] }),
    }, { pane: true })
    await apply(vaultInfo())
    g.treeHost.openNote('N.md')
    await drain()
    got[label] = f.closes()
  }
  assert.deepEqual(got, { 'up, no path yet': 1, 'an open book': 1, 'hidden, no path': 0 },
    'the note opened under a reader that stayed up, or a hidden reader was closed for nothing')
})

test('a note whose read ends after a book was clicked: a book still loading keeps the pane; a reader holding a book is closed, as before', async () => {
  const got = {}
  for (const leg of ['still loading', 'opened', 'old book up, newer one failed']) {
    const old = leg === 'old book up, newer one failed'
    const st = old ? { path: 'A.epub', visible: true } : { path: null, visible: false }
    const f = fakeReader(st, (path) => {
      if (old) return Promise.resolve(false) // a replacement whose read fails keeps A up
      st.visible = true // the book takes the pane at once
      if (leg === 'still loading') return new Promise(() => {})
      st.path = path
      return Promise.resolve(true)
    })
    let release
    const { got: g, apply } = await bootMain({
      './reader:mountReader': () => f.reader,
      './memoir:mountMemoir': () => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => false) }),
      './editor:openNote': (a) => new Promise((r) => { release = () => r({ ok: true, path: a[0] }) }),
    }, { pane: true })
    await apply(vaultInfo())
    g.treeHost.openNote('N.md')
    await drain()
    g.treeHost.openNote('B.epub')
    await drain()
    assert.ok(f.log.includes('open B.epub'), 'fixture: the book click never reached the reader')
    release()
    await drain()
    got[leg] = f.closes()
  }
  // The late note has been applied and holds the tab (the editor applies a
  // superseded read), so a reader holding a book is closed to match it; only a
  // path-less one, a newer book still loading, is left to finish.
  assert.deepEqual(got, { 'still loading': 0, opened: 1, 'old book up, newer one failed': 1 },
    'a late note closed a book still loading, or left a book up under the note\'s tab')
})

/* ═══ E112 — a file that is neither a note nor a book opens in the preview ═ */

/** `inline-edit.ts`'s two pure helpers, for the stubs: the harness replaces the
 *  module wholesale, and the rename flow reads both. */
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1)
function splitExtOf(name) {
  const i = name.lastIndexOf('.')
  if (i <= 0 || i === name.length - 1) return { stem: name, ext: '' }
  return { stem: name.slice(0, i), ext: name.slice(i + 1) }
}

/** A preview stub: `st` is what it reports, `log` what main.ts asked of it. */
function fakePreview(open = () => Promise.resolve(true)) {
  const st = { path: null, visible: false }
  const log = []
  const impl = {
    path: () => st.path,
    visible: () => st.visible,
    open: (p) => {
      log.push('open ' + p)
      return open(p).then((ok) => { if (ok) { st.path = p; st.visible = true } return ok })
    },
    close: () => { log.push('close'); st.path = null; st.visible = false },
    reset: () => { log.push('reset'); st.path = null; st.visible = false },
    hide: () => { log.push('hide'); st.visible = false },
    show: () => { log.push('show'); st.visible = true },
    cancelOpen: () => { log.push('cancelOpen') },
    adoptPath: (p) => { log.push('adopt ' + p); st.path = p },
    lost: () => { log.push('lost') },
  }
  const preview = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : impl[p] ?? (() => undefined)) })
  return { st, log, preview, has: (x) => log.includes(x) }
}

/** A Memoir page that is visible exactly between `show()` and `hide()`. */
function fakeMemoir() {
  let shown = false
  const impl = {
    visible: () => shown,
    show: () => { shown = true },
    hide: () => { shown = false },
    flush: () => Promise.resolve(),
    isDirty: () => false,
  }
  return new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : impl[p] ?? (() => undefined)) })
}

/** A tab strip whose `path` is the note tab's real document, so a switch back
 *  from Memoir reopens a string and not the recorder's function. */
function fakeTabs() {
  const st = { path: null, active: 'note', log: [] }
  return {
    st,
    tabs: {
      setNote: (p) => { st.path = p; st.log.push(['setNote', p]) },
      setActive: (w) => { st.active = w },
      setMemoirVisible() {},
      setDirty() {},
      destroy() {},
      get path() { return st.path },
      get active() { return st.active },
    },
  }
}

async function bootPreview(extra = {}, preview = fakePreview()) {
  const t = fakeTabs()
  const reader = fakeReader({ path: null, visible: false })
  const booted = await bootMain({
    './reader:mountReader': () => reader.reader,
    './memoir:mountMemoir': () => fakeMemoir(),
    './preview:mountPreview': () => preview.preview,
    './tabstrip:createTabStrip': () => t.tabs,
    './editor:openNote': (a) => Promise.resolve({ ok: true, path: a[0] }),
    './editor:runOnWriteChain': (a) => a[0](),
    './inline-edit:basename': (a) => baseOf(a[0]),
    './inline-edit:splitExt': (a) => splitExtOf(a[0]),
    'tree:expanded': () => [],
    'tree:getSelection': () => [],
    ...extra,
  }, { pane: true })
  return { ...booted, preview, tabs: t, reader }
}

test('E112 — a path that is neither a note nor a book opens in the preview and never reaches the editor', async () => {
  for (const path of ['pics/photo.png', 'LICENSE', 'a/notes.txt', 'Doc.mdx', 'x.md.bak', 'Shout.PDF']) {
    const { calls, got, preview, tabs, apply } = await bootPreview()
    await apply(vaultInfo())
    got.treeHost.openNote(path)
    await drain()
    assert.equal(calls.countOf('openNote'), 0, `${path} reached the editor`)
    assert.deepEqual(preview.log.filter((x) => x.startsWith('open ')), ['open ' + path])
    assert.equal(tabs.st.path, path, `${path}: the note tab does not hold the file`)
    assert.equal(tabs.st.active, 'note')
    assert.deepEqual(calls.argsOf('setActivePath').at(-1), [path])
    assert.deepEqual(calls.argsOf('patchUi').at(-1), [{ lastNote: path }], 'lastNote does not restore the file')
  }
  // A note, in either case, still goes to the editor and never to the preview.
  for (const path of ['N.md', 'Shout.MD']) {
    const { calls, got, preview, apply } = await bootPreview()
    await apply(vaultInfo())
    got.treeHost.openNote(path)
    await drain()
    assert.deepEqual(calls.argsOf('openNote'), [[path]])
    assert.equal(preview.log.some((x) => x.startsWith('open ')), false, `${path} was previewed`)
  }
})

test('E112 — a search hit or a restore routes through the same gate', async () => {
  const { calls, got, preview, apply } = await bootPreview()
  await apply(vaultInfo({ lastNote: 'pics/a.png' }))
  assert.ok(preview.has('open pics/a.png'), 'lastNote did not reopen the file in the preview')
  assert.equal(calls.countOf('openNote'), 0)
  // Already showing: a re-applied vault does not read it again.
  const opens = preview.log.length
  await apply(vaultInfo({ lastNote: 'pics/a.png' }))
  assert.equal(preview.log.filter((x) => x.startsWith('open ')).length, 1, 'the shown file was reopened')
  assert.ok(preview.log.length >= opens)
  void got
})

test('E112 — a preview whose read fails keeps the current note and its row', async () => {
  const { calls, got, preview, apply } = await bootPreview(
    { './editor:currentPath': () => 'X.md' },
    fakePreview(() => Promise.resolve(false)),
  )
  await apply(vaultInfo())
  got.treeHost.openNote('pics/a.png')
  await drain()
  assert.ok(preview.has('open pics/a.png'))
  assert.equal(calls.countOf('showEmpty'), 0, 'the note was dropped for a file that did not open')
  assert.deepEqual(calls.argsOf('setActivePath').at(-1), ['X.md'])
})

test('E112 — a note, a book and Memoir each take the pane back from the preview', async () => {
  {
    const { got, preview, apply } = await bootPreview()
    await apply(vaultInfo())
    got.treeHost.openNote('pics/a.png')
    await drain()
    got.treeHost.openNote('N.md')
    await drain()
    assert.ok(preview.has('cancelOpen'), 'the note did not cancel an in-flight preview')
    assert.equal(preview.log.at(-1), 'close', 'the note opened under a preview that stayed up')
  }
  {
    const { got, preview, reader, apply } = await bootPreview()
    await apply(vaultInfo())
    got.treeHost.openNote('pics/a.png')
    await drain()
    got.treeHost.openNote('B.epub')
    await drain()
    assert.ok(reader.log.includes('open B.epub'))
    assert.equal(preview.log.at(-1), 'close', 'the book opened under a preview that stayed up')
  }
  {
    const { got, preview, apply, tabs } = await bootPreview()
    await apply(vaultInfo())
    got.treeHost.openNote('pics/a.mp4')
    await drain()
    got.chromeDeps.selectTab('memoir')
    await drain()
    assert.ok(preview.has('hide'), 'Memoir left the preview playing behind it')
    assert.equal(preview.st.path, 'pics/a.mp4', 'Memoir forgot what the note tab holds')
    // Back to the note tab: the file reopens through the one route.
    preview.log.length = 0
    got.chromeDeps.selectTab('note')
    await drain()
    assert.deepEqual(preview.log.filter((x) => x.startsWith('open ')), ['open pics/a.mp4'])
    assert.equal(tabs.st.path, 'pics/a.mp4')
  }
})

test('E112 — rename keeps an attachment\'s extension in its on-disk case', async () => {
  const { calls, got } = await bootPreview({
    'tree:beginRename': () => ({ closed: false }),
    './inline-edit:displayName': (a) => baseOf(a[0]).replace(/\.md$/i, ''),
  })
  const opened = (path) => {
    calls.clear()
    got.treeHost.onRenameRequest(path, false)
    const o = calls.argsOf('beginRename')[0][1]
    return [o.initial, o.suffix]
  }
  assert.deepEqual(opened('pics/Photo.PNG'), ['Photo', '.PNG'])
  assert.deepEqual(opened('a.b.tar.gz'), ['a.b.tar', '.gz'])
  assert.deepEqual(opened('LICENSE'), ['LICENSE', ''])
  assert.deepEqual(opened('.hidden'), ['.hidden', ''])
  // Notes and folders are as they were.
  assert.deepEqual(opened('N.md'), ['N', '.md'])
})

test('E112 — with no row to host it, an attachment\'s rename falls back to a "Rename file" prompt', async () => {
  let editor = null
  const { got } = await bootPreview({
    'tree:beginRename': () => null,
    './inline-edit:attachNameEditor': (a) => { editor = a[1]; return { focus() {} } },
  })
  const g = globalThis
  const saved = g.document
  const doc = new ADocument()
  doc.body = doc.createElement('body')
  AElement.prototype.appendChild ??= function (n) { this.append(n); return n }
  g.document = doc
  try {
    got.treeHost.onRenameRequest('pics/Photo.PNG', false)
    assert.ok(editor, 'no name field opened')
    assert.equal(editor.initial, 'Photo')
    assert.equal(editor.suffix, '.PNG')
    assert.ok(doc.body.descendants().some((e) => e.textContent === 'Rename file'), 'the prompt does not say "Rename file"')
  } finally {
    g.document = saved
  }
})

test('E112 — a renamed or moved attachment, or its folder, keeps the preview on it', async () => {
  const { got, preview, tabs, calls, apply } = await bootPreview({
    './ipc:renameEntry': (a) => Promise.resolve({ path: a[0].replace(/[^/]*$/, a[1]), epoch: 2 }),
    './ipc:moveEntry': (a) => Promise.resolve({ path: a[1] + '/' + baseOf(a[0]), epoch: 2 }),
    'tree:beginRename': () => ({ closed: false }),
  })
  await apply(vaultInfo())
  got.treeHost.openNote('pics/a.png')
  await drain()

  calls.clear()
  got.treeHost.onRenameRequest('pics/a.png', false)
  await calls.argsOf('beginRename')[0][1].onCommit('b.png')
  assert.ok(preview.has('adopt pics/b.png'), 'the preview lost the renamed file')
  assert.equal(tabs.st.path, 'pics/b.png')
  assert.deepEqual(calls.argsOf('patchUi').filter((a) => 'lastNote' in a[0]).at(-1), [{ lastNote: 'pics/b.png' }])

  calls.clear()
  got.treeHost.onRenameRequest('pics', true)
  await calls.argsOf('beginRename')[0][1].onCommit('img')
  assert.ok(preview.has('adopt img/b.png'), 'the preview lost a file inside the renamed folder')

  got.treeHost.onMoveRequest([{ path: 'img/b.png', isDir: false }], 'Dest')
  await drain()
  assert.ok(preview.has('adopt Dest/b.png'), 'the preview lost the moved file')
  assert.equal(tabs.st.path, 'Dest/b.png')
})

test('E112 — deleting the previewed file, or its folder, closes the preview and empties the tab', async () => {
  for (const [target, isDir] of [['pics/a.png', false], ['pics', true]]) {
    const { got, preview, tabs, calls, apply } = await bootPreview({
      './modal:openModal': () => Promise.resolve('delete'),
      './ipc:deleteEntry': () => Promise.resolve({ epoch: 2 }),
    })
    await apply(vaultInfo())
    got.treeHost.openNote('pics/a.png')
    await drain()
    calls.clear()
    got.treeHost.onDeleteRequest(target, isDir)
    await drain()
    assert.deepEqual(calls.argsOf('deleteEntry'), [[target, false]])
    assert.ok(preview.has('close'), `deleting ${target} left the preview up`)
    assert.equal(tabs.st.path, null, `deleting ${target} left its name on the tab`)
    assert.deepEqual(calls.argsOf('patchUi').filter((a) => 'lastNote' in a[0]).at(-1), [{ lastNote: null }])
  }
  // Another file's delete leaves it alone.
  const { got, preview, apply } = await bootPreview({
    './modal:openModal': () => Promise.resolve('delete'),
    './ipc:deleteEntry': () => Promise.resolve({ epoch: 2 }),
  })
  await apply(vaultInfo())
  got.treeHost.openNote('pics/a.png')
  await drain()
  got.treeHost.onDeleteRequest('pics/ab.png', false)
  await drain()
  assert.equal(preview.has('close'), false, 'a sibling\'s delete closed the preview')
})

test('E108 — deleting the open book, or its folder, closes the reader, empties the tab and leaves no bookmark', async () => {
  for (const [target, isDir] of [['books/B.epub', false], ['books', true]]) {
    // `close()` saves the position, as the real reader's does.
    const st = { path: null, visible: false }
    let saved
    const r = fakeReader(st, (p) => { st.path = p; st.visible = true; return Promise.resolve(true) })
    const reader = new Proxy(r.reader, {
      get: (t, p) => (p === 'close' ? () => { if (st.path) saved(st.path, { chapter: 3 }); t.close() } : t[p]),
    })
    const { got, tabs, calls, apply } = await bootPreview({
      './reader:mountReader': (a) => { saved = a[1].onProgress; return reader },
      './modal:openModal': () => Promise.resolve('delete'),
      './ipc:deleteEntry': () => Promise.resolve({ epoch: 2 }),
    })
    await apply(vaultInfo({ bookmarks: { 'books/B.epub': { chapter: 1 }, 'other.epub': { chapter: 2 } } }))
    got.treeHost.openNote('books/B.epub')
    await drain()
    assert.equal(tabs.st.path, 'books/B.epub', 'fixture: the book did not take the tab')
    calls.clear()
    got.treeHost.onDeleteRequest(target, isDir)
    await drain()
    assert.equal(r.closes(), 1, `deleting ${target} left the book up`)
    assert.equal(tabs.st.path, null, `deleting ${target} left its name on the tab`)
    assert.deepEqual(calls.argsOf('setActivePath').at(-1), [null])
    const patches = calls.argsOf('patchUi').map((a) => a[0])
    assert.deepEqual(patches.filter((x) => 'lastNote' in x).at(-1), { lastNote: null },
      'the next launch would open the deleted book')
    assert.deepEqual(patches.filter((x) => 'bookmarks' in x).at(-1), { bookmarks: { 'other.epub': { chapter: 2 } } },
      'the position saved on the way out outlived the book')
  }
})

test('E112 — the previewed file vanishing from the tree marks it lost, and nothing else does', async () => {
  const { got, preview, calls, apply } = await bootPreview()
  await apply(vaultInfo())
  got.treeHost.openNote('pics/a.png')
  await drain()
  calls.clear()
  got.treeHost.onActiveVanished('other.png')
  assert.equal(preview.has('lost'), false)
  got.treeHost.onActiveVanished('pics')
  assert.ok(preview.has('lost'))
  assert.deepEqual(calls.argsOf('patchUi').at(-1), [{ lastNote: null }])
  assert.equal(calls.countOf('markDetached'), 0)
})

test('E112 — a vault switch resets the preview', async () => {
  let barDeps = null
  const { preview, got, apply } = await bootPreview({
    './vaultbar:createVaultBar': (a) => { barDeps = a[0]; return new Proxy({}, { get: () => () => undefined }) },
  })
  await apply(vaultInfo())
  got.treeHost.openNote('pics/a.png')
  await drain()
  await barDeps.releaseVault('switch')
  assert.ok(preview.has('reset'), 'the outgoing vault\'s file stayed in the preview')
})

/* ═══ E112 — an abandoned read gives the open document its claim back ═════ */

/** The note `a.md` is open in the editor, and `onPathChanged` patches its
 *  `lastNote` as the real editor does.  Commands 28 and 30 claim the core's open
 *  note when their read lands, so every open that is then abandoned must re-send
 *  the page's own `lastNote` and flush it. */
async function bootWithNote(extra = {}, preview, reader) {
  let cur = null
  let g = null
  const booted = await bootPreview({
    './editor:currentPath': () => cur,
    './editor:openNote': (a) => { cur = a[0]; g.hooks.onPathChanged(a[0]); return Promise.resolve({ ok: true, path: a[0] }) },
    './editor:showEmpty': () => { cur = null; g.hooks.onEmpty() },
    ...(reader ? { './reader:mountReader': () => reader.reader } : {}),
    ...extra,
  }, preview)
  g = booted.got
  await booted.apply(vaultInfo())
  g.treeHost.openNote('a.md')
  await drain()
  booted.calls.clear()
  return booted
}

/** What reached the core after the abandoned open: the `lastNote` patches, and
 *  whether a flush followed the last of them. */
function reasserted(calls) {
  const seq = calls.log.filter((c) => c.name === 'flushUi' || (c.name === 'patchUi' && 'lastNote' in c.args[0]))
  const last = seq.findLastIndex((c) => c.name === 'patchUi')
  return { lastNote: last < 0 ? 'none' : seq[last].args[0].lastNote, flushed: seq.slice(last + 1).some((c) => c.name === 'flushUi') }
}

test('E112 — a preview read abandoned for a note, or one that fails, re-sends the open note as lastNote and flushes it', async () => {
  const quiet = console.error
  console.error = () => {}
  try {
    // A whole-file read in flight, then a click back on the note: the read
    // lands late (stale) after the note opened.
    {
      let land
      const { got, calls } = await bootWithNote({}, fakePreview(() => new Promise((r) => { land = r })))
      got.treeHost.openNote('clip.mp4')
      await drain()
      got.treeHost.openNote('a.md')
      await drain()
      calls.clear()
      land(false)
      await drain()
      assert.deepEqual(reasserted(calls), { lastNote: 'a.md', flushed: true },
        'a cancelled preview read kept the claim it took when it landed')
    }
    // The head read claimed and the whole read failed: the note stays.
    {
      const { got, calls } = await bootWithNote({}, fakePreview(() => Promise.resolve(false)))
      got.treeHost.openNote('big.zip')
      await drain()
      assert.deepEqual(reasserted(calls), { lastNote: 'a.md', flushed: true },
        'a failed preview left the claim on the file while the editor holds a.md')
    }
    // The read succeeded but the note could not be written before the swap.
    {
      let dirty = false
      const p = fakePreview(() => { dirty = true; return Promise.resolve(true) })
      const { got, calls } = await bootWithNote({ './editor:isDirty': () => dirty }, p)
      got.treeHost.openNote('pics/a.png')
      await drain()
      assert.ok(p.has('close'), 'fixture: the refused flush did not close the preview')
      assert.deepEqual(reasserted(calls), { lastNote: 'a.md', flushed: true },
        'a preview closed for a refused flush left the claim on the file')
    }
    // A vault switch under the read: nothing is filed under the next vault.
    {
      let land
      let barDeps = null
      const { got, calls } = await bootWithNote({
        './vaultbar:createVaultBar': (a) => { barDeps = a[0]; return new Proxy({}, { get: () => () => undefined }) },
      }, fakePreview(() => new Promise((r) => { land = r })))
      got.treeHost.openNote('clip.mp4')
      await drain()
      await barDeps.releaseVault('switch')
      calls.clear()
      land(false)
      await drain()
      assert.equal(reasserted(calls).lastNote, 'none', 'an open abandoned by a vault switch patched lastNote')
    }
  } finally {
    console.error = quiet
  }
})

test('E108 — a book read that is abandoned or fails re-sends the open note as lastNote, the same way', async () => {
  const quiet = console.error
  console.error = () => {}
  try {
    {
      let land
      const r = fakeReader({ path: null, visible: false }, () => new Promise((res) => { land = res }))
      const { got, calls } = await bootWithNote({}, undefined, r)
      got.treeHost.openNote('B.epub')
      await drain()
      got.treeHost.openNote('a.md')
      await drain()
      calls.clear()
      land(false)
      await drain()
      assert.deepEqual(reasserted(calls), { lastNote: 'a.md', flushed: true },
        'a cancelled book read kept the claim it took when it landed')
    }
    {
      // read_epub succeeded (and claimed), the EPUB did not parse.
      const r = fakeReader({ path: null, visible: false }, () => Promise.resolve(false))
      const { got, calls } = await bootWithNote({}, undefined, r)
      got.treeHost.openNote('B.epub')
      await drain()
      assert.deepEqual(reasserted(calls), { lastNote: 'a.md', flushed: true },
        'a book that failed to open left the claim on it while the editor holds a.md')
    }
  } finally {
    console.error = quiet
  }
})

/* ═══ a note that cannot be written keeps the pane ════════════════════════ */

test('a note that cannot be saved stays open: a book or a file never replaces it, before or after its read', async () => {
  const real = console.error
  try {
    for (const [path, context] of [['B.epub', 'open-book'], ['pics/a.png', 'open-file']]) {
      for (const when of ['before the read', 'after the read']) {
        for (const how of ['the write fails', 'the note is still dirty']) {
          const leg = `${path}, ${when}, ${how}`
          let refusing = when === 'before the read'
          const st = { path: null, visible: false }
          const view = (p) => { refusing = true; st.path = p; st.visible = true; return Promise.resolve(true) }
          const r = fakeReader(st, view)
          const preview = fakePreview((p) => { refusing = true; return Promise.resolve(p === path) })
          const { got, calls, tabs } = await bootWithNote({
            './editor:flushNow': () => (refusing && how === 'the write fails' ? Promise.reject({ kind: 'io' }) : Promise.resolve()),
            './editor:isDirty': () => refusing && how !== 'the write fails',
          }, preview, r)
          const reports = []
          console.error = (at) => { reports.push(at) }
          got.treeHost.openNote(path)
          await drain()
          console.error = real

          const log = context === 'open-book' ? r.log : preview.log
          const opened = log.includes('open ' + path)
          assert.equal(opened, when === 'after the read', `${leg}: fixture`)
          assert.equal(log.includes('close'), opened, `${leg}: the view it opened stayed up`)
          assert.equal(calls.countOf('showEmpty'), 0, `${leg}: the note was dropped`)
          assert.equal(tabs.st.path, 'a.md', `${leg}: the tab moved off the note`)
          assert.deepEqual(calls.argsOf('setActivePath').at(-1), ['a.md'], `${leg}: the row stayed on the clicked file`)
          assert.deepEqual(reasserted(calls), opened ? { lastNote: 'a.md', flushed: true } : { lastNote: 'none', flushed: false },
            `${leg}: the claim of a read that landed`)
          assert.deepEqual(reports, [`cairn[${context}${how === 'the write fails' ? '-flush' : ''}]:`], leg)
        }
      }
    }
  } finally {
    console.error = real
  }
})

/* ═══ E112 — the note tab's hidden preview across a Memoir visit ══════════ */

test('E112 — a previewed file gone while on Memoir: back on the note tab, the tab empties and is the active one', async () => {
  let gone = false
  const p = fakePreview((path) => Promise.resolve(!(gone && path === 'notes.txt')))
  const { got, apply, tabs, calls, preview } = await bootPreview({}, p)
  await apply(vaultInfo())
  got.treeHost.openNote('notes.txt')
  await drain()
  got.chromeDeps.selectTab('memoir')
  await drain()
  assert.equal(tabs.st.active, 'memoir')
  gone = true
  calls.clear()
  got.chromeDeps.selectTab('note')
  await drain()
  assert.deepEqual({ active: tabs.st.active, path: tabs.st.path, previewPath: preview.st.path },
    { active: 'note', path: null, previewPath: null },
    'the note tab came back blank under a lit Memoir tab, still naming the deleted file')
  assert.deepEqual(calls.argsOf('patchUi').filter((a) => 'lastNote' in a[0]).at(-1), [{ lastNote: null }],
    'the deleted file would be restored at the next launch')
})

test('E112 — a vault re-apply while on Memoir keeps the hidden preview (or book) on the note tab', async () => {
  {
    const { got, apply, tabs, preview } = await bootPreview()
    await apply(vaultInfo())
    got.treeHost.openNote('pics/a.png.txt')
    await drain()
    got.chromeDeps.selectTab('memoir')
    await drain()
    await apply(vaultInfo({ lastNote: 'pics/a.png.txt' }))
    assert.equal(tabs.st.path, 'pics/a.png.txt', 'a rescan dropped the hidden preview from the note tab')
    preview.log.length = 0
    got.chromeDeps.selectTab('note')
    await drain()
    assert.deepEqual(preview.log.filter((x) => x.startsWith('open ')), ['open pics/a.png.txt'])
    assert.equal(tabs.st.active, 'note')
  }
  {
    const r = fakeReader({ path: 'B.epub', visible: false })
    const { apply, tabs } = await bootPreview({ './reader:mountReader': () => r.reader })
    tabs.tabs.setNote('B.epub')
    await apply(vaultInfo({ lastNote: 'B.epub' }))
    assert.equal(tabs.st.path, 'B.epub', 'a rescan dropped the hidden book from the note tab')
  }
})

/* ═══ §0.55 E108 — a refused import says why ══════════════════════════════ */

test('a refused EPUB import shows the reason, whatever the kind of the error', async () => {
  const { messageOf } = await importBundle(`export { messageOf } from './src/inline-edit.ts'`)
  for (const [err, reason] of [
    [{ kind: 'invalidPath', reason: 'symlinks are not imported' }, /^symlinks are not imported$/],
    [{ kind: 'tooLarge', bytes: 300 * 1024 * 1024, limit: 256 * 1024 * 1024 }, /300 MB .*limit is 256 MB/],
    [{ kind: 'io', message: 'Permission denied' }, /^Permission denied$/],
  ]) {
    const { calls, got } = await bootMain({
      './ipc:importEpub': () => Promise.reject(err),
      './modal:openModal': () => Promise.resolve('cancel'),
      './inline-edit:messageOf': (a) => messageOf(a[0]),
      './menu:emptySpaceMenu': (a) => a[0],
    })
    got.treeHost.onContextMenu({ clientX: 1, clientY: 1 }, null, false)
    await quietly(async () => { calls.argsOf('emptySpaceMenu')[0][0].importEpub(); await drain() })
    const [spec] = calls.argsOf('openModal')[0]
    assert.equal(spec.title, 'EPUB import failed')
    assert.match(spec.detail, reason, err.kind)
  }
})

/* ═══ a new file is opened in the vault it was made in, or not at all ══════ */

test('a vault switch while a note, a secret file or a book is being made opens nothing in the new vault', async () => {
  for (const what of ['newNote', 'newSecret', 'importEpub']) {
    const made = { path: what === 'importEpub' ? 'New.epub' : 'New.md' }
    for (const wait of ['make', 'refresh', null]) {
      let land
      const held = (value) => new Promise((r) => { land = () => r(value) })
      let making = false
      let release
      const make = () => (wait === 'make' ? held(made) : Promise.resolve(made))
      const { calls, got, apply, reader } = await bootPreview({
        './ipc:createNote': make,
        './ipc:importEpub': make,
        './ipc:treeSnapshot': () => (making && wait === 'refresh' ? held('tree') : Promise.resolve('tree')),
        './menu:emptySpaceMenu': (a) => a[0],
        'tree:beginCreate': () => ({}),
        './vaultbar:createVaultBar': (a) => { release = a[0].releaseVault; return new Proxy({}, { get: () => () => undefined }) },
      })
      await apply(vaultInfo())
      got.treeHost.onContextMenu({ clientX: 1, clientY: 1 }, null, false)
      const opened = () => calls.countOf('openNote') + reader.log.filter((x) => x.startsWith('open ')).length
      await quietly(async () => {
        making = true
        calls.argsOf('emptySpaceMenu')[0][0][what]()
        // The secret file takes its name from the tree's row first.
        if (what === 'newSecret') void calls.argsOf('beginCreate')[0][1].onCommit('New.md')
        await drain()
        if (wait !== null) {
          assert.equal(opened(), 0, `fixture: ${what} did not wait for the ${wait}`)
          making = false
          await release('switch')
          await apply(vaultInfo({ root: '/tmp/B', name: 'B' }))
          land()
          await drain()
        }
      })
      assert.equal(opened(), wait === null ? 1 : 0, `${what}, switched during: ${wait}`)
    }
  }
})

/* ═══ a delete still running — what is on screen when it lands is asked again ═ */

/** `X.md` is open and its delete is confirmed and still running: `land(err)`
 *  ends it.  The guard ends after `guarded`, if a test holds it, and drops the
 *  note it was called for, as the real one does: never one opened meanwhile. */
async function deletingOpenNote(extra = {}, guarded = null) {
  const st = { cur: null, dirty: false, land: null, switchTo: null }
  let hooks
  let release
  const booted = await bootPreview({
    './editor:currentPath': () => st.cur,
    './editor:isDirty': () => st.dirty,
    './editor:openNote': (a) => { st.cur = a[0]; hooks.onPathChanged(a[0]); return Promise.resolve({ ok: true, path: a[0] }) },
    './editor:showEmpty': () => { st.cur = null; st.dirty = false; hooks.onEmpty() },
    './editor:guardDeleteOfOpenNote': async () => {
      await guarded
      if (st.cur === 'X.md') { st.cur = null; st.dirty = false }
      return 'proceed'
    },
    './modal:openModal': (a) => Promise.resolve(a[0].title.startsWith('Delete ') ? 'delete' : 'keep'),
    './ipc:deleteEntry': () => new Promise((res, rej) => { st.land = (err) => (err ? rej(err) : res({})) }),
    './vaultbar:createVaultBar': (a) => { release = a[0].releaseVault; return new Proxy({}, { get: () => () => undefined }) },
    ...extra,
  })
  hooks = booted.got.hooks
  st.switchTo = async (over) => { await release('switch'); await booted.apply(vaultInfo({ root: '/tmp/B', name: 'B', ...over })) }
  await booted.apply(vaultInfo())
  booted.got.treeHost.openNote('X.md')
  await drain()
  booted.got.treeHost.onDeleteRequest('X.md', false)
  await drain()
  assert.equal(typeof st.land, guarded === null ? 'function' : 'object', 'fixture: the delete never started, or did not wait')
  assert.equal(st.cur, guarded === null ? null : 'X.md', 'fixture: the guard did not run, or did not wait')
  return { ...booted, st }
}

const lastNotes = (calls) => calls.argsOf('patchUi').filter((a) => 'lastNote' in a[0]).map((a) => a[0].lastNote)

test('a note, a book or a file opened while a delete runs keeps the pane when the delete lands or fails', async () => {
  for (const other of ['B.md', 'B.epub', 'pics/b.png']) {
    for (const err of [null, { kind: 'trashUnavailable' }]) {
      const { calls, got, tabs, st } = await deletingOpenNote({
        './reader:mountReader': () => {
          const rs = { path: null, visible: false }
          return fakeReader(rs, (p) => { rs.path = p; rs.visible = true; return Promise.resolve(true) }).reader
        },
      })
      got.treeHost.openNote(other)
      await drain()
      calls.clear()
      await quietly(async () => { st.land(err); await drain() })
      const leg = `${other}, delete ${err ? 'refused' : 'done'}`
      assert.equal(calls.countOf('showEmpty'), 0, `${leg}: the document opened meanwhile was dropped`)
      assert.equal(tabs.st.path, other, `${leg}: the tab lost it`)
      assert.deepEqual(lastNotes(calls), [], `${leg}: lastNote no longer names it`)
    }
  }
})

test('the pane of the deleted note is emptied on every exit, a lost vault included', async () => {
  for (const [leg, err, lost] of [['done', null, false], ['refused', { kind: 'io' }, false], ['vault lost', { kind: 'vaultLost' }, true]]) {
    const { calls, got, tabs, st } = await deletingOpenNote()
    if (lost) got.chromeDeps.onVaultLost('/tmp/A')
    calls.clear()
    await quietly(async () => { st.land(err); await drain() })
    assert.equal(calls.countOf('showEmpty'), 1, `${leg}: text the editor can no longer save stayed on screen`)
    assert.equal(tabs.st.path, null, leg)
  }
})

test('the same note opened again while its delete runs: kept if the delete fails, or if it holds new text', async () => {
  for (const [leg, err, dirty, dropped] of [
    ['refused', { kind: 'trashUnavailable' }, false, 0],
    ['done, new text', null, true, 0],
    ['done, clean', null, false, 1],
  ]) {
    const { calls, got, st } = await deletingOpenNote()
    got.treeHost.openNote('X.md')
    await drain()
    st.dirty = dirty
    calls.clear()
    await quietly(async () => { st.land(err); await drain() })
    assert.equal(calls.countOf('showEmpty'), dropped, leg)
    assert.equal(st.cur, dropped ? null : 'X.md', leg)
  }
})

test('a delete the guard stops deletes nothing, keeps the note on screen and ends the sequence', async () => {
  const { calls, got } = await bootWithNote({
    './modal:openModal': () => Promise.resolve('delete'),
    './editor:guardDeleteOfOpenNote': () => Promise.resolve('abort'),
    'tree:getSelection': () => [{ path: 'a.md', isDir: false }, { path: 'b.md', isDir: false }],
  })
  got.treeHost.onDeleteRequest('a.md', false)
  await drain()
  assert.equal(calls.countOf('guardDeleteOfOpenNote'), 1, 'fixture: the open note was never guarded')
  assert.deepEqual(['deleteEntry', 'showEmpty', 'forgetCursor'].map(calls.countOf), [0, 0, 0])
  assert.equal(calls.countOf('openModal'), 1, 'the next file was asked about after a stop')
})

test('a vault switch while a delete runs ends the sequence and leaves the new vault alone', async () => {
  for (const err of [null, { kind: 'notFound' }]) {
    const { calls, st } = await deletingOpenNote({
      'tree:getSelection': () => [{ path: 'X.md', isDir: false }, { path: 'Y.md', isDir: false }],
    })
    await st.switchTo({ lastNote: 'N.md', bookmarks: { 'X.md/b.epub': { chapter: 1 } } })
    assert.equal(st.cur, 'N.md', 'fixture: the new vault did not open its note')
    calls.clear()
    await quietly(async () => { st.land(err); await drain() })
    const leg = err ? 'refused' : 'done'
    assert.equal(st.cur, 'N.md', `${leg}: the new vault's note was dropped`)
    assert.equal(calls.countOf('forgetCursor'), 0, `${leg}: the new vault forgot a cursor`)
    assert.equal(calls.argsOf('patchUi').some((a) => 'bookmarks' in a[0]), false, `${leg}: the new vault forgot a bookmark`)
    assert.equal(calls.argsOf('openModal').some((a) => a[0].title === 'Delete file'), false,
      `${leg}: the old vault's next file was asked about in the new one`)
  }
})

test('Show in Finder on a failed delete never looks for the path in another vault', async () => {
  for (const [when, offered, revealed] of [['never', true, [['X.md']]], ['under the dialog', true, []], ['while the delete ran', false, []]]) {
    let answer = null
    const { calls, st } = await deletingOpenNote({
      './modal:openModal': (a) => (a[0].title.startsWith('Delete ')
        ? Promise.resolve('delete')
        : new Promise((r) => { answer = r })),
      './ipc:revealInOs': () => Promise.resolve(),
    })
    if (when === 'while the delete ran') await st.switchTo()
    await quietly(async () => { st.land({ kind: 'io' }); await drain() })
    assert.equal(typeof answer, 'function', 'fixture: the failure was not reported')
    const { buttons } = calls.argsOf('openModal').at(-1)[0]
    assert.equal(buttons.some((b) => b.id === 'reveal'), offered, `switched ${when}: a button that cannot find the file`)
    if (when === 'under the dialog') await st.switchTo()
    answer('reveal')
    await drain()
    assert.deepEqual(calls.argsOf('revealInOs'), revealed, `switched ${when}`)
  }
})

test('a failed delete says where the entry is now: in the vault, or in the Trash as well', async () => {
  const { messageOf } = await importBundle(`export { messageOf } from './src/inline-edit.ts'`)
  const reason = 'Permission denied (os error 13)'
  const copied = `A full copy is in the Trash, but the original could not be deleted: ${reason}.`
  for (const [kind, path, isDir, text] of [
    ['originalLeft', 'X.md', false, `${copied} The note is still in your vault.`],
    ['originalLeft', 'Old', true, `${copied} What is left of the folder is still in your vault.`],
    ['trashUnavailable', 'X.md', false,
      'The Trash is not available for this location. The note was not moved to the Trash and is still in your vault.'],
    ['notFound', 'X.md', false, 'That file no longer exists. The note was not moved to the Trash.'],
  ]) {
    const { calls, got } = await bootWithNote({
      './inline-edit:messageOf': (a) => messageOf(a[0]),
      './modal:openModal': (a) => Promise.resolve(a[0].title.startsWith('Delete ') ? 'delete' : 'keep'),
      './ipc:deleteEntry': () => Promise.reject({ kind, path, message: reason }),
    })
    await quietly(async () => { got.treeHost.onDeleteRequest(path, isDir); await drain() })
    assert.equal(calls.argsOf('openModal').at(-1)[0].detail, text)
  }
})

test('a vault switch while the guard still writes the open note deletes nothing in the new vault', async () => {
  let proceed
  const { calls, tabs, st } = await deletingOpenNote({
    'tree:getSelection': () => [{ path: 'X.md', isDir: false }, { path: 'Y.md', isDir: false }],
  }, new Promise((r) => { proceed = r }))
  await st.switchTo({ lastNote: 'N.md' })
  assert.equal(tabs.st.path, 'N.md', 'fixture: the new vault did not open its note')
  calls.clear()
  proceed()
  await drain()
  assert.equal(calls.countOf('deleteEntry'), 0, 'X.md of the new vault was deleted')
  assert.equal(calls.countOf('openModal'), 0, 'Y.md of the new vault was asked about')
  assert.equal(calls.countOf('showEmpty'), 0, 'the note of the new vault was closed')
  assert.equal(tabs.st.path, 'N.md')
})

test('a vault lost while the guard still writes the open note has its pane emptied', async () => {
  let proceed
  const { calls, got, tabs, st } = await deletingOpenNote({}, new Promise((r) => { proceed = r }))
  got.chromeDeps.onVaultLost('/tmp/A')
  calls.clear()
  proceed()
  await drain()
  await quietly(async () => { st.land({ kind: 'vaultLost' }); await drain() })
  assert.equal(calls.countOf('showEmpty'), 1)
  assert.equal(tabs.st.path, null)
})

test('a vault switch while the tree is read again after a delete ends the sequence too', async () => {
  for (const switched of [true, false]) {
    let held = null
    const { calls, st } = await deletingOpenNote({
      'tree:getSelection': () => [{ path: 'X.md', isDir: false }, { path: 'Y.md', isDir: false }],
      './ipc:treeSnapshot': () => (held === null ? Promise.resolve('tree') : new Promise((r) => { held.push(r) })),
    })
    held = []
    st.land(null)
    await drain()
    assert.equal(held.length, 1, 'fixture: the refresh after the delete never started')
    if (switched) await st.switchTo({})
    calls.clear()
    held[0]('tree')
    await drain()
    assert.equal(calls.countOf('openModal'), switched ? 0 : 1,
      switched ? 'Y.md of the new vault was asked about' : 'the control: with no switch Y.md is next')
  }
})

test('a note opened while the previewed file is being deleted keeps the tab', async () => {
  let land
  const { calls, got, preview, tabs } = await bootWithNote({
    './modal:openModal': () => Promise.resolve('delete'),
    './ipc:deleteEntry': () => new Promise((r) => { land = r }),
  })
  got.treeHost.openNote('pics/a.png')
  await drain()
  got.treeHost.onDeleteRequest('pics/a.png', false)
  await drain()
  got.treeHost.openNote('a.md')
  await drain()
  assert.equal(preview.st.path, null, 'fixture: the note did not take the tab')
  calls.clear()
  land({})
  await drain()
  assert.equal(tabs.st.path, 'a.md', 'the tab lost the note that is open')
  assert.deepEqual(lastNotes(calls), [], 'lastNote no longer names it')
})

/* ═══ a reply of the vault before touches nothing of the open one ═════════ */

/** Tree replies held by hand: `reply(i)` lets the i-th request through.  Each
 *  tree is a string, so a test reads WHICH one was applied. */
async function bootHeldTree(extra = {}) {
  const asked = []
  let release
  const booted = await bootPreview({
    './ipc:treeSnapshot': () => new Promise((r) => { asked.push(r) }),
    './ipc:secretNotes': () => Promise.resolve(['secret.md']),
    './vaultbar:createVaultBar': (a) => { release = a[0].releaseVault; return new Proxy({}, { get: () => () => undefined }) },
    ...extra,
  })
  return {
    ...booted,
    release: (reason) => release(reason),
    reply: async (i, tree) => { asked[i](tree); await drain() },
  }
}

const A = vaultInfo({ lastNote: 'only-in-A.md', scrollTop: 777, sort: 2 })
const B = vaultInfo({ root: '/tmp/B', name: 'B', scrollTop: 5, lastNote: 'in-B.md' })
/** What an apply does to the page after its first await. */
const applied = (calls) => calls.log
  .filter((c) => ['applySnapshot', 'setSecrets', 'setScrollTop', 'openNote', 'setSort'].includes(c.name))
  .map((c) => c.name + ' ' + c.args[0])

test('a tree reply of the vault before is dropped, with the scroll, the note and the sort that wait behind it', async () => {
  const { calls, apply, release, reply } = await bootHeldTree()
  await apply(A)
  await release('switch')
  await apply(B)
  calls.clear()
  await reply(0, 'tree A')
  assert.deepEqual(applied(calls), [], 'the closed vault wrote into the open one')
  await reply(1, 'tree B')
  assert.deepEqual(applied(calls),
    ['setSecrets ', 'applySnapshot tree B', 'setScrollTop 5', 'openNote in-B.md', 'setSecrets secret.md'])
})

test('a row clicked before the next vault has drawn its own tree opens nothing; the vault\'s own note still opens', async () => {
  const marks = []
  let treeChanged
  const { calls, got, apply, release, reply, tabs } = await bootHeldTree({
    './ipc:onTreeChanged': (a) => { treeChanged = a[0]; return Promise.resolve() },
    './ipc:secretNotes': () => new Promise((r) => { marks.push(r) }),
  })
  const click = async () => { calls.clear(); got.treeHost.openNote('X.md'); await drain(); return calls.argsOf('openNote') }
  await apply({ ...A, sort: 0 })
  await reply(0, 'tree A')
  await release('switch')
  // The watcher's last word on the closed vault: the tree is still the old one.
  treeChanged()
  await reply(1, 'tree A, again')
  assert.deepEqual(await click(), [], 'with no vault open')
  await apply(B)
  assert.deepEqual(await click(), [], 'the old tree opened a note of the next vault')
  assert.deepEqual(calls.argsOf('setActivePath'), [[null]], 'the row stays the active one')
  got.chromeDeps.selectTab('memoir')
  await drain()
  assert.equal(tabs.st.active, 'memoir', 'the journal is the next vault\'s own already')
  calls.clear()
  await reply(2, 'tree B')
  assert.ok(applied(calls).includes('openNote in-B.md'), 'the vault\'s own note waits for nothing but the tree')
  assert.deepEqual(await click(), [['X.md']], 'the new tree is up, and only its secret marks are still to come')
  marks.at(-1)([])
  await drain()
  assert.deepEqual(applied(calls), ['openNote X.md', 'setSecrets '], 'nothing opened over the row that was clicked')
})

test('a tree that cannot be read does not keep the vault\'s own note from opening', async () => {
  const { calls, apply, release } = await bootHeldTree({ './ipc:treeSnapshot': () => Promise.reject({ kind: 'io' }) })
  await quietly(async () => {
    await apply(A)
    await release('switch')
    calls.clear()
    await apply(B)
  })
  assert.ok(applied(calls).includes('openNote in-B.md'))
})

test('secret marks that arrive after a switch are dropped too', async () => {
  const marks = []
  const { calls, apply, release, reply } = await bootHeldTree({
    './ipc:secretNotes': () => new Promise((r) => { marks.push(r) }),
  })
  await apply(A)
  await reply(0, 'tree A')
  await release('switch')
  await apply(B)
  calls.clear()
  marks[0](['A.md'])
  await drain()
  assert.deepEqual(applied(calls), [])
})

test('a switch while the sort order is being corrected leaves the next vault\'s sort alone', async () => {
  let done
  const { calls, apply, release, reply } = await bootHeldTree({ './ipc:setSort': () => new Promise((r) => { done = r }) })
  await apply(A)
  await reply(0, 'tree A')
  assert.equal(typeof done, 'function', 'fixture: the sort was never corrected')
  await release('switch')
  await apply(B)
  calls.clear()
  done()
  await drain()
  assert.equal(calls.argsOf('patchUi').some((a) => 'sort' in a[0]), false)
  assert.equal(calls.countOf('treeSnapshot'), 0)
})

test('a rescan during the open, a refused release and a lost vault do not stop the open vault\'s own replies', async () => {
  {
    const { calls, apply, reply } = await bootHeldTree()
    await apply(A)
    await apply(A)
    calls.clear()
    await reply(1, 'rescan')
    await reply(0, 'first')
    assert.ok(applied(calls).includes('setScrollTop 777'), 'a rescan cancelled the restored scroll')
    assert.ok(applied(calls).includes('openNote only-in-A.md'), 'a rescan cancelled lastNote')
  }
  {
    let dirty = false
    const { calls, apply, release, reply } = await bootHeldTree({ './editor:isDirty': () => dirty })
    await apply(A)
    dirty = true
    await assert.rejects(() => release('switch'))
    dirty = false
    calls.clear()
    await reply(0, 'tree A')
    assert.deepEqual(applied(calls).slice(0, 4),
      ['applySnapshot tree A', 'setScrollTop 777', 'openNote only-in-A.md', 'setSecrets secret.md'])
  }
  {
    const { calls, got, apply, reply } = await bootHeldTree()
    await apply(A)
    got.chromeDeps.onVaultLost(A.root)
    calls.clear()
    await reply(0, 'tree A')
    assert.deepEqual(applied(calls).slice(0, 3), ['applySnapshot tree A', 'setScrollTop 777', 'setSecrets secret.md'],
      'a lost vault lost the tree it still shows')
  }
})

/* ═══ command 25 — the last note does not wait for the secret marks ═══════ */

test('the last note opens while the secret marks are still being looked for, and they come after it', async () => {
  const marks = []
  const { calls, apply } = await bootPreview({ './ipc:secretNotes': () => new Promise((r) => { marks.push(r) }) })
  await apply(vaultInfo({ lastNote: 'a.md' }))
  assert.deepEqual(calls.order('treeSnapshot', 'applySnapshot', 'openNote', 'secretNotes', 'setSecrets'),
    ['treeSnapshot', 'applySnapshot', 'openNote', 'secretNotes'])
  marks[0](['Creds.md'])
  await drain()
  assert.deepEqual(calls.argsOf('setSecrets'), [[['Creds.md']]])
  assert.equal(marks.length, 1, 'the core read the head of every note twice')
})

/** Every way to a new tree.  Each leaves the page as `boot` made it, runs the
 *  one path, and returns the calls of that path. */
const WAYS_TO_A_TREE = {
  'a start without a last note': { info: {} },
  'a start with a last note': { info: { lastNote: 'a.md' } },
  'a start with a last note that is refused': {
    info: { lastNote: 'a.md' },
    returns: { './editor:openNote': () => Promise.resolve({ ok: false, path: 'a.md', err: { kind: 'notUtf8' } }) },
  },
  'a start whose last note never answers': {
    info: { lastNote: 'a.md' }, returns: { './editor:openNote': () => new Promise(() => {}) },
  },
  'a start with the journal as the last note': { info: { lastNote: 'Memoir.md' } },
  'a start with a file as the last note': { info: { lastNote: 'pics/a.png' } },
  'a start with recovered text': {
    info: { lastNote: 'a.md' },
    returns: {
      './ipc:crashDrafts': () => [{ kind: 'note', path: 'b.md', text: 'x', baseMtimeMs: 1, flags: 0, state: 'live', root: '/tmp/A' }],
      './editor:restoreDraft': () => true,
    },
  },
  'a vault in another order': { info: { sort: 2, lastNote: 'a.md' } },
  'the answer to the question at the start': {
    returns: { './ipc:currentVault': () => Promise.resolve({ state: 'open', info: vaultInfo({ lastNote: 'a.md' }) }) },
    run: async () => {},
  },
  'a switch': { run: async ({ release, apply }) => { await release('switch'); await apply(B) } },
  'a refresh': { info: { lastNote: 'a.md' }, run: ({ apply }) => apply(vaultInfo({ lastNote: 'a.md', epoch: 2 })) },
  'a change from outside': { run: ({ got }) => got.treeChanged({ epoch: 2 }) },
  'a new note': {
    returns: { './ipc:createNote': () => Promise.resolve({ path: 'Untitled.md' }) },
    run: ({ got }) => got.chromeDeps.newNote(),
  },
  'a rename': {
    returns: { './ipc:renameEntry': () => Promise.resolve({ path: 'b.md' }), 'tree:beginRename': () => ({ closed: false }) },
    run: async ({ got, calls }) => {
      got.treeHost.onRenameRequest('a.md', false)
      await calls.argsOf('beginRename')[0][1].onCommit('b.md')
    },
  },
  'a move': {
    returns: { './ipc:moveEntry': () => Promise.resolve({ path: 'd/a.md' }) },
    run: ({ got }) => got.treeHost.onMoveRequest([{ path: 'a.md', isDir: false }], 'd'),
  },
  'a delete': {
    returns: { './modal:openModal': () => Promise.resolve('delete'), './ipc:deleteEntry': () => Promise.resolve() },
    run: ({ got }) => got.treeHost.onDeleteRequest('a.md', false),
  },
}

for (const [name, way] of Object.entries(WAYS_TO_A_TREE)) {
  test(`the secret marks come after ${name}`, async () => {
    let release
    let treeChanged
    const log = []
    const booted = await quietly(() => bootPreview({
      './ipc:secretNotes': () => Promise.resolve(['Creds.md']),
      './ipc:onTreeChanged': (a) => { treeChanged = a[0]; return Promise.resolve() },
      './vaultbar:createVaultBar': (a) => { release = a[0].releaseVault; return new Proxy({}, { get: () => () => undefined }) },
      'tree:applySnapshot': () => { log.push('tree') },
      'tree:setSecrets': (a) => { log.push('marks ' + a[0]) },
      ...way.returns,
    }))
    booted.got.treeChanged = treeChanged
    await quietly(async () => {
      // A path that starts from an open vault gets one first.
      if (way.run === undefined || name !== 'the answer to the question at the start') {
        await booted.apply(vaultInfo(way.info))
        if (way.run) log.length = 0
      }
      await way.run?.({ ...booted, release })
      await drain()
    })
    assert.ok(log.includes('tree'), 'fixture: no tree was drawn')
    assert.equal(log.at(-1), 'marks Creds.md', log.join(', '))
  })
}

test('the marks of the vault before go with its tree, and a refresh keeps the ones that are there', async () => {
  const marks = []
  const { calls, apply, release, reply } = await bootHeldTree({
    './ipc:secretNotes': () => new Promise((r) => { marks.push(r) }),
  })
  await apply({ ...A, sort: 0 })
  await reply(0, 'tree A')
  marks[0](['same-name.md'])
  await drain()
  await release('switch')
  await apply(B)
  assert.equal(calls.argsOf('setSecrets').length, 1, 'the old tree is still on screen, and lost its marks')
  calls.clear()
  await reply(1, 'tree B')
  assert.deepEqual(applied(calls).slice(0, 2), ['setSecrets ', 'applySnapshot tree B'],
    'an ordinary note of B is drawn as a credentials note')
  calls.clear()
  await apply(B)
  await reply(2, 'tree B, again')
  assert.deepEqual(applied(calls).filter((x) => !x.startsWith('openNote')), ['applySnapshot tree B, again'],
    'a refresh drew the credentials notes as ordinary ones')
})

/* ═══ the start applies its vault once ════════════════════════════════════ */

test('a vault that was announced while the page asked for it is applied once', async () => {
  let answer
  const { calls, apply } = await bootPreview({ './ipc:currentVault': () => new Promise((r) => { answer = r }) })
  const info = vaultInfo({ lastNote: 'a.md' })
  await apply(info)
  answer({ state: 'open', info })
  await drain()
  assert.deepEqual(['treeSnapshot', 'openNote', 'secretNotes'].map(calls.countOf), [1, 1, 1])
})

test('§7.5: the window is asked for once, when the first note is in the page or there is none to wait for', async (t) => {
  const inert = globalThis.requestAnimationFrame
  t.after(() => { globalThis.requestAnimationFrame = inert })
  const boot = async (extra) => {
    const page = await bootPreview({ './ipc:currentVault': () => Promise.resolve({ state: 'loading' }), ...extra })
    globalThis.requestAnimationFrame = (f) => { f(); return 0 }
    return { ...page, asked: () => page.calls.countOf('showMainWindow') }
  }
  let read
  const page = await boot({ './editor:openNote': () => new Promise((r) => { read = r }) })
  await page.apply(vaultInfo({ lastNote: 'a.md' }))
  assert.equal(page.asked(), 0, 'the note is still being read')
  read({ ok: true, path: 'a.md' })
  await drain()
  assert.equal(page.asked(), 1)
  await page.apply(vaultInfo({ lastNote: 'a.md' }))
  assert.equal(page.asked(), 1, 'a refresh asks again')

  const empty = await boot()
  await empty.apply(vaultInfo({ lastNote: null }))
  assert.equal(empty.asked(), 1, 'no last note')

  let answer
  const none = await boot({ './ipc:currentVault': () => new Promise((r) => { answer = r }) })
  answer({ state: 'none' })
  await drain()
  assert.equal(none.asked(), 1, 'no vault')
})

/* ═══ §4.3 — what `releaseVault` lets go of, and when ═════════════════════ */

/** `bootWithNote` with the release handed out, and the three surfaces' own part
 *  of it recorded in the same log as every other call. */
async function bootRelease(extra = {}, { preview = fakePreview(), memoir = {} } = {}) {
  let release
  let reload
  let progress
  let log = null
  const note = (name) => (...args) => { log?.push({ mod: 'surface', name, args }) }
  const surface = (impl) => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : impl[p] ?? (() => undefined)) })
  const booted = await bootWithNote({
    './vaultbar:createVaultBar': (a) => { release = a[0].releaseVault; return new Proxy({}, { get: () => () => undefined }) },
    './memoir:mountMemoir': () => surface({
      visible: () => false, isDirty: () => false,
      flush: () => { note('memoir.flush')(); return Promise.resolve() }, reset: note('memoir.reset'), ...memoir,
    }),
    './reader:mountReader': (a) => {
      progress = a[1].onProgress
      return surface({
        path: () => null, visible: () => false, reset: note('reader.reset'),
        flushProgress: () => { note('reader.flushProgress')(); progress('B.epub', { chapter: 3 }) },
      })
    },
    './ipc:onFlushForReload': (a) => { reload = a[0]; return Promise.resolve() },
    ...extra,
  }, preview)
  log = booted.calls.log
  return { ...booted, release: () => release('switch'), reload: () => reload(), progress: (...a) => progress(...a) }
}

test('releaseVault: a read still in flight is dropped from its first moment, not from the end of the flush', async () => {
  let land
  let hold = null
  const { got, calls, release, tabs } = await bootRelease({
    './editor:flushNow': () => { const p = hold ?? Promise.resolve(); hold = null; return p },
  }, { preview: fakePreview(() => new Promise((r) => { land = r })) })
  got.treeHost.openNote('clip.mp4')
  await drain()
  let written
  hold = new Promise((r) => { written = r })
  const released = release()
  land(true)
  await drain()
  assert.equal(calls.countOf('showEmpty'), 0, 'the file took the pane from the note that is being written')
  assert.equal(tabs.st.path, 'a.md')
  written()
  await released
  assert.equal(tabs.st.path, null)
})

test('releaseVault: the note, the journal, the reading position, then state.json; the surfaces are empty before it is written', async () => {
  const { calls, release, progress } = await bootRelease()
  progress('A.epub', { chapter: 1 })
  calls.clear()
  await release()
  const drop = ['memoir.reset', 'reader.flushProgress', 'patchUi', 'reader.reset']
  const steps = ['flushNow', 'memoir.flush', ...drop, 'flushUi', ...drop, 'showEmpty']
  assert.deepEqual(calls.order(...steps).slice(0, steps.length), steps)
  assert.deepEqual(calls.argsOf('patchUi')[0], [{ bookmarks: { 'A.epub': { chapter: 1 }, 'B.epub': { chapter: 3 } } }],
    'the vault was closed without the position in its open book, or without those in its others')
})

/** Vault A with every surface of the pane held by `st`.  Each drops a read that was
 *  cancelled or reset under it, as the real ones do; a read lands when the test
 *  calls the function it left in `reads`. */
async function bootDocuments(extra = {}) {
  const st = { note: null, book: null, file: null, journal: false }
  const reads = []
  const read = () => new Promise((r) => { reads.push(r) })
  let bar
  let row = null
  let progress
  let wait = null
  let flush = null
  const slot = (key) => {
    let seq = 0
    const drop = () => {
      ++seq
      if (key === 'book' && st.book !== null) progress(st.book, { chapter: 9 })
      st[key] = null
    }
    return {
      path: () => st[key], visible: () => st[key] !== null, close: drop, reset: drop, cancelOpen: () => { ++seq },
      open: async (path) => {
        const mine = ++seq
        await read()
        if (mine !== seq) return false
        st[key] = path
        return true
      },
    }
  }
  const surface = (impl) => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : impl[p] ?? (() => undefined)) })
  const [note, book, file] = ['note', 'book', 'file'].map(slot)
  const booted = await bootPreview({
    './vaultbar:createVaultBar': (a) => { bar = a[0]; return surface({}) },
    './ipc:openVault': () => Promise.reject({ kind: 'notFound' }),
    'tree:setActivePath': (a) => { row = a[0] },
    './reader:mountReader': (a) => { progress = a[1].onProgress; return surface(book) },
    './memoir:mountMemoir': () => surface({
      visible: () => st.journal, show: () => { st.journal = true }, hide: () => { st.journal = false },
      reset: () => { st.journal = false }, flush: () => flush ?? Promise.resolve(), isDirty: () => false,
    }),
    './editor:currentPath': () => st.note,
    './editor:cancelOpen': note.cancelOpen,
    './editor:showEmpty': () => { st.note = null; booted.got.hooks.onEmpty() },
    './editor:openNote': async (a) => {
      if (!await note.open(a[0])) return { ok: false, path: a[0], err: { kind: 'io' } }
      booted.got.hooks.onPathChanged(a[0])
      return { ok: true, path: a[0] }
    },
    './editor:flushNow': () => flush ?? Promise.resolve(),
    './state:flushUi': () => wait ?? Promise.resolve(),
    ...extra,
  }, { preview: surface(file) })
  await booted.apply(vaultInfo({ root: '/tmp/A' }))
  return {
    ...booted, st, reads,
    release: () => bar.releaseVault('switch'),
    failSwitch: async () => { await bar.releaseVault('switch'); await assert.rejects(bar.openVault('/tmp/gone')) },
    /** As the real tree does it: the row is the active one before its note opens. */
    clickRow: async (path) => { row = path; booted.got.treeHost.openNote(path); await drain() },
    readAll: async () => { reads.splice(0).forEach((r) => r()); await drain() },
    activeRow: () => row,
    progress: (...a) => progress(...a),
    holdStateWrite: () => { let go; wait = new Promise((r) => { go = r }); return () => { wait = null; go() } },
    /** The note's writes and the journal's. */
    holdWrites: () => { let go; flush = new Promise((r) => { go = r }); return () => { flush = null; go() } },
  }
}

test('releaseVault: a document clicked at any moment of a switch never opens in the next vault', async () => {
  const MOMENTS = [
    'before the switch', 'while state.json is written', 'then, behind a slow write',
    'then, behind a write that ends before the next vault is open', 'before the next vault is open',
  ]
  const DOCS = [['a note', 'X.md'], ['a book', 'Book.epub'], ['a file', 'pic.png'], ['the journal', null], ['a note, from the journal', 'X.md']]
  const FROM = ['an open vault', 'one that a failed switch left on screen']
  for (const from of FROM) {
    // The journal's tab is hidden until a vault opens.
    for (const [doc, path] of from === FROM[0] ? DOCS : DOCS.slice(0, 3)) {
      for (const moment of MOMENTS) {
        for (const lands of ['at once', 'after the switch']) {
          const leg = `from ${from}: ${doc}, clicked ${moment}, read ${lands}`
          const { calls, got, apply, st, tabs, release, failSwitch, clickRow, readAll, activeRow, holdStateWrite, holdWrites } = await bootDocuments()
          const journal = async () => { got.chromeDeps.selectTab('memoir'); await drain() }
          let textWritten = () => {}
          const click = async () => {
            if (doc === 'a note, from the journal') await journal()
            if (moment === MOMENTS[2] || moment === MOMENTS[3]) textWritten = holdWrites()
            if (path === null) await journal()
            else await clickRow(path)
            if (lands === 'at once') await readAll()
          }
          await quietly(async () => {
            if (from === FROM[1]) await failSwitch()
            const stateWritten = holdStateWrite()
            if (moment === MOMENTS[0]) await click()
            const released = release()
            await drain()
            if (MOMENTS.slice(1, 4).includes(moment)) await click()
            stateWritten()
            await released
            if (moment === MOMENTS[3]) { textWritten(); await drain() }
            if (moment === MOMENTS[4]) await click()
            calls.clear()
            await apply(vaultInfo({ root: '/tmp/B', name: 'B' }))
            textWritten()
            await drain()
            await readAll()
            assert.deepEqual(st, { note: null, book: null, file: null, journal: false }, leg)
            assert.equal(tabs.st.path, null, leg)
            assert.equal(activeRow(), null, `${leg}: the next vault draws that row as the open one`)

            await clickRow('b.md')
            await readAll()
            assert.equal(st.note, 'b.md', `${leg}: the new vault opens nothing any more`)
          })
          assert.deepEqual(calls.argsOf('patchUi').filter((a) => 'bookmarks' in a[0]), [],
            `${leg}: the position in a book of A was saved in B`)
        }
      }
    }
  }
})

/* The old tree stays on screen until the next one is drawn, and the next vault
 * may have files of the same names. */
test('a menu, a name field or a dialog of the closing vault does nothing in the next one', async () => {
  const CHANGES = ['createNote', 'createFolder', 'importEpub', 'renameEntry', 'moveEntry', 'deleteEntry']
  const items = (a) => a[0]
  const boot = async (extra = {}) => {
    const b = await bootDocuments({
      './menu:fileRowMenu': items, './menu:folderRowMenu': items, './menu:emptySpaceMenu': items,
      './modal:openModal': () => Promise.resolve('delete'),
      './editor:runOnWriteChain': (a) => a[0](),
      'tree:beginRename': () => ({}), 'tree:beginCreate': () => ({}), 'tree:getSelection': () => [], 'tree:expanded': () => [],
      ...Object.fromEntries(CHANGES.map((c) => ['./ipc:' + c, () => Promise.resolve({ path: 'Made.md', epoch: 2 })])),
      ...extra,
    })
    const changes = () => CHANGES.filter((c) => b.calls.countOf(c) > 0)
    const menu = (path, isDir) => b.got.treeHost.onContextMenu({ clientX: 1, clientY: 1 }, path, isDir)
    const next = () => b.apply(vaultInfo({ root: '/tmp/B', name: 'B' }))
    return { ...b, changes, menu, next }
  }

  // What was open when the vault closed goes with it.
  {
    const b = await boot()
    b.calls.clear()
    await b.release()
    assert.equal(b.calls.countOf('closeMenu'), 1, 'the menu stays up')
    assert.equal(b.calls.countOf('releaseRowHost'), 1, 'the name field in the tree stays up')
  }

  // Nothing new starts from the old tree.
  const GESTURES = {
    'a menu on a note': (b) => b.menu('X.md', false),
    'a menu on a folder': (b) => b.menu('F', true),
    'a menu on empty space': (b) => b.menu(null, false),
    'F2': (b) => b.got.treeHost.onRenameRequest('X.md', false),
    'the Delete key': (b) => b.got.treeHost.onDeleteRequest('X.md', false),
    'a drop': (b) => b.got.treeHost.onMoveRequest([{ path: 'X.md', isDir: false }], 'F'),
    'New note': (b) => b.got.chromeDeps.newNote(),
  }
  for (const [name, gesture] of Object.entries(GESTURES)) {
    for (const closing of [true, false]) {
      const b = await boot()
      b.calls.clear()
      await quietly(async () => {
        if (closing) await b.release()
        gesture(b)
        await drain()
        if (closing) await b.next()
        await drain()
      })
      const started = [...b.changes(), ...['openMenu', 'beginRename'].filter((c) => b.calls.countOf(c) > 0)]
      assert.equal(started.length, closing ? 0 : 1, `${name}, ${closing ? 'while the vault closes' : 'in an open vault'}: ${started}`)
    }
  }

  // A dialog that asks for a name covers the tree, so it can outlive its vault.
  for (const [name, path, isDir, item] of [
    ['Rename', 'X.md', false, 'rename'], ['New folder', 'F', true, 'newFolder'], ['New secret file', 'F', true, 'newSecret'],
  ]) {
    for (const switched of [true, false]) {
      let field = null
      const b = await boot({
        'tree:beginRename': () => null, 'tree:beginCreate': () => null,
        './inline-edit:attachNameEditor': (a) => { field = a[1]; return { focus() {} } },
      })
      const { document } = globalThis
      const doc = new ADocument()
      doc.body = doc.createElement('body')
      AElement.prototype.appendChild ??= function (n) { this.append(n); return n }
      globalThis.document = doc
      try {
        b.menu(path, isDir)
        b.calls.argsOf('openMenu')[0][0][item]()
        assert.notEqual(field, null, `fixture: ${name} asked for no name`)
        if (switched) { await b.release(); await b.next() }
        let answer = null
        void field.onCommit('New').then((a) => { answer = a })
        await drain()
        await b.readAll()
        assert.deepEqual(answer, { ok: true }, `${name}: the dialog stays up`)
      } finally { globalThis.document = document }
      assert.equal(b.changes().length, switched ? 0 : 1, `${name}, ${switched ? 'after a switch' : 'in its own vault'}: ${b.changes()}`)
    }
  }
})

test('a switch that is stopped leaves the tree\'s row on what is open', async () => {
  // A note goes on being read; a book and a file are given up.
  for (const [path, open] of [['Y.md', 'Y.md'], ['Book.epub', 'X.md'], ['pic.png', 'X.md']]) {
    let dirty = false
    const b = await bootDocuments({ './editor:isDirty': () => dirty })
    await b.clickRow('X.md')
    await b.readAll()
    await b.clickRow(path)
    assert.equal(b.activeRow(), path, 'fixture: the row is marked before the read')
    dirty = true
    await quietly(async () => { await assert.rejects(b.release()); await b.readAll() })
    assert.deepEqual(b.st, { note: open, book: null, file: null, journal: false }, path)
    assert.equal(b.activeRow(), open, `${path} was clicked and ${open} is open`)
  }
})

/* The core gives the old vault up only once it has found the next one, so a
 * folder that is gone leaves the old vault open, and its tree on screen. */
test('a vault that does not open leaves the one before it usable, with its reading positions', async () => {
  const { calls, got, st, failSwitch, clickRow, readAll, activeRow, progress } = await bootDocuments({
    './ipc:createNote': () => Promise.resolve({ path: 'Untitled.md' }),
  })
  progress('A.epub', { chapter: 1 })
  await failSwitch()
  for (const [slot, path] of [['note', 'X.md'], ['book', 'Book.epub'], ['file', 'pic.png']]) {
    await clickRow(path)
    await readAll()
    assert.equal(st[slot], path, `${path} no longer opens`)
    assert.equal(activeRow(), path)
  }
  await quietly(async () => { got.chromeDeps.newNote(); await drain(); await readAll() })
  assert.equal(st.note, 'Untitled.md', 'a new note is made and not shown')
  // Every save sends the whole map, and the core replaces its own with it.
  progress('Book.epub', { chapter: 2 })
  assert.deepEqual(calls.argsOf('patchUi').filter((a) => 'bookmarks' in a[0]).at(-1)[0].bookmarks['A.epub'], { chapter: 1 },
    'the positions in the vault\'s other books were wiped')
})

test('a quit and a reload save the position in the open book with the state they wait for', async () => {
  const { got, calls, reload } = await bootRelease({ './editor:onFlushAndClose': () => Promise.resolve({ ok: true }) })
  got.flushAndClose()
  await drain()
  const steps = ['memoir.flush', 'reader.flushProgress', 'patchUi', 'flushUi']
  assert.deepEqual(calls.order(...steps, 'confirmClose'), [...steps, 'confirmClose'])
  calls.clear()
  reload()
  await drain()
  assert.deepEqual(calls.order(...steps, 'emitReloadReady'), [...steps, 'emitReloadReady'])
  assert.deepEqual(calls.argsOf('emitReloadReady'), [[true]])
})

test('releaseVault: a journal that cannot be written aborts, and the vault goes on working', async () => {
  for (const [label, memoir] of [
    ['refused', { flush: () => Promise.reject({ kind: 'conflict' }) }],
    ['resolved but still dirty', { unsaved: () => true }],
  ]) {
    const { got, calls, release, tabs, preview } = await bootRelease({}, { memoir })
    await quietly(() => assert.rejects(release, (e) => e.kind === 'conflict', label))
    for (const gone of ['memoir.reset', 'reader.reset', 'discardPendingUi', 'showEmpty', 'setExpanded']) {
      assert.equal(calls.countOf(gone), 0, `${label}: ${gone} ran for a vault that stays open`)
    }
    assert.equal(preview.has('reset'), false, label)
    assert.equal(tabs.st.path, 'a.md', label)
    // Still the open vault: its note is watched, and another one opens.
    calls.clear()
    got.treeHost.openNote('b.md')
    await drain()
    assert.equal(tabs.st.path, 'b.md', label)
    assert.deepEqual(reasserted(calls).lastNote, 'b.md', label)
  }
})

test('releaseVault: a journal entry that is still being saved after the wait for state.json is not emptied away', async () => {
  const { mountMemoir } = await importBundle(`export { mountMemoir } from './src/memoir.ts'`)
  const doc = new ADocument()
  doc.addEventListener = () => {}
  AElement.prototype.appendChild ??= function (n) { this.append(n); return n }
  const saved = { document: globalThis.document, window: globalThis.window }
  Object.assign(globalThis, { document: doc, window: { setTimeout, clearTimeout } })
  try {
    let refuse
    const pane = doc.createElement('div')
    const page = mountMemoir(pane, {
      path: 'Memoir.md',
      transport: {
        readNote: () => Promise.resolve({ text: 'today', mtimeMs: 1, flags: 0 }),
        writeNote: () => new Promise((_, rej) => { refuse = () => rej({ kind: 'conflict' }) }),
      },
      onDirtyChanged() {}, onFirstCreate() {}, onError() {},
    })
    const text = pane.descendants().find((e) => e.tagName === 'TEXTAREA')
    // The user opens the journal and types during the wait, and the autosave starts.
    const writeIn = async () => {
      page.show()
      await drain()
      text.value += ' I wrote'
      text.dispatch('input', {})
      page.flush().catch(() => {})
    }
    const { calls, release } = await bootRelease({ './state:flushUi': writeIn }, { memoir: page })
    await assert.rejects(release, (e) => e.kind === 'conflict')
    assert.equal(calls.countOf('showEmpty'), 0, 'the vault was closed all the same')
    refuse()
    await drain()
    assert.deepEqual([text.value, page.isDirty()], ['today I wrote', true], 'the entry is on no disk and on no page')
    page.reset()
  } finally { Object.assign(globalThis, saved) }
})

test('releaseVault: text typed while state.json is written aborts, and no reading position is lost with it', async () => {
  let dirty = false
  const { calls, release, progress } = await bootRelease({
    './editor:isDirty': () => dirty,
    './state:flushUi': () => { dirty = true; return Promise.resolve() },
  })
  const saved = () => calls.argsOf('patchUi').filter((a) => 'bookmarks' in a[0]).at(-1)[0].bookmarks
  progress('A.epub', { chapter: 1 })
  await assert.rejects(release, (e) => e.kind === 'conflict')
  assert.equal(calls.countOf('showEmpty'), 0, 'fixture: the release was not stopped')
  // Every save sends the whole map, and the core replaces its own with it.
  progress('C.epub', { chapter: 7 })
  assert.deepEqual(saved(), { 'A.epub': { chapter: 1 }, 'B.epub': { chapter: 3 }, 'C.epub': { chapter: 7 } },
    'the vault is still open, and the positions in its other books were wiped')
})

test('releaseVault: no `lastNote` is left to re-send, and the next vault sends its own, even for the same path', async () => {
  const { got, calls, apply, release } = await bootRelease({}, { preview: fakePreview(() => Promise.resolve(false)) })
  await release()
  calls.clear()
  // Between the two vaults a file is clicked and cannot be read.
  got.treeHost.openNote('pics/a.png')
  await drain()
  assert.equal(reasserted(calls).lastNote, 'none', 'the pane that was emptied was filed under the next vault')
  await apply(vaultInfo({ root: '/tmp/B', name: 'B' }))
  calls.clear()
  got.treeHost.openNote('a.md')
  await drain()
  assert.equal(reasserted(calls).lastNote, 'a.md')
  calls.clear()
  got.treeHost.openNote('pics/a.png')
  await drain()
  assert.deepEqual(reasserted(calls), { lastNote: 'a.md', flushed: true })
})

test('before anything has opened, what an abandoned read re-sends is the vault\'s own `lastNote`', async () => {
  const { got, calls, apply } = await bootPreview({
    './editor:openNote': (a) => Promise.resolve({ ok: false, path: a[0], err: { kind: 'io' } }),
  }, fakePreview(() => Promise.resolve(false)))
  await quietly(() => apply(vaultInfo({ lastNote: 'locked.md' })))
  calls.clear()
  got.treeHost.openNote('pics/a.png')
  await drain()
  assert.deepEqual(reasserted(calls), { lastNote: 'locked.md', flushed: true })
})

test('a rescan does not open again the note, the book or the file that is already up', async () => {
  for (const path of ['a.md', 'B.epub', 'pics/a.png']) {
    const st = { path: null, visible: false }
    const book = fakeReader(st, (p) => { st.path = p; st.visible = true; return Promise.resolve(true) })
    const { got, calls, apply, preview } = await bootWithNote({}, undefined, book)
    got.treeHost.openNote(path)
    await drain()
    calls.clear()
    const before = [book.log.length, preview.log.length]
    await apply(vaultInfo({ lastNote: path }))
    assert.deepEqual([calls.countOf('openNote'), book.log.length, preview.log.length], [0, ...before], path)
  }
})
