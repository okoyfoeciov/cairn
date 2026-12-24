/**
 * tests/frontend/conflict-bars.test.mjs — F66's `main.ts` half.
 *
 * The note bar (owner 01) is drawn, but until this change nothing fed it:
 * `onNoteStateChanged` only reached `console.error`, and `keepMine` /
 * `reloadFromDisk` / `saveAs` had no caller. These rows prove the wiring —
 * state to bar, bar buttons to the editor's resolvers, Save as… to a prompt
 * that writes, and the vault-lost resume on re-open — against the REAL
 * `src/main.ts` with recording stubs (`_main-harness.mjs`).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { drainTurns, importMain, makeCalls, vaultInfo } from './_main-harness.mjs'

async function bootMain(over = {}) {
  const calls = makeCalls()
  const chromeHandle = {
    noteState: (...a) => calls.log.push({ mod: 'chromeHandle', name: 'noteState', args: a }),
    vaultLost: () => {},
    vaultRestored: () => {},
    destroy: () => {},
  }

  const el = () => ({
    addEventListener() {},
    appendChild() {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    parentElement: null,
  })
  const ed = el()
  ed.parentElement = el()

  // `promptForName`'s inline editor, captured so the test can commit it.
  let nameEditor = null
  const returns = {
    './editor:onFlushAndClose': () => Promise.resolve({ ok: true }),
    './ipc:secretNotes': () => Promise.resolve([]),
    './ipc:saveUiState': () => Promise.resolve(),
    './ipc:confirmClose': () => Promise.resolve(),
    './modal:openModal': () => Promise.resolve('keep'),
    './editor:currentPath': () => over.currentPath ?? 'a.md',
    './editor:currentNoteState': () => over.noteState ?? 'live',
    './editor:flushNow': () => Promise.resolve(),
    './editor:noteExternalChange': () => Promise.resolve(),
    './editor:keepMine': () => Promise.resolve(),
    './editor:reloadFromDisk': () => Promise.resolve(),
    './editor:saveAs': () => Promise.resolve(),
    './chrome:wireChrome': () => chromeHandle,
    './memoir:mountMemoir': () => ({
      show: () => {}, hide: () => {}, visible: () => false,
      flush: () => Promise.resolve(), isDirty: () => false,
      reset: () => {}, externalChange: () => {},
    }),
    './inline-edit:attachNameEditor': (a) => {
      nameEditor = a[1]
      return { focus() {} }
    },
    // `saveAsPrompt` reads these for real; the stubs would hand it `undefined`.
    './inline-edit:parentOf': (a) => {
      const i = a[0].lastIndexOf('/')
      return i < 0 ? '' : a[0].slice(0, i)
    },
    './inline-edit:displayName': (a) => a[0].slice(a[0].lastIndexOf('/') + 1).replace(/\.md$/i, ''),
  }

  const { got } = await importMain({
    calls,
    returns,
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById: (id) => (id === 'ed' ? ed : el()),
      querySelector: () => el(),
      createElement: () => el(),
      body: el(),
    },
  })
  calls.clear()
  return {
    calls,
    editorHooks: got.hooks,
    chromeDeps: got.chromeDeps,
    nameEditor: () => nameEditor,
    vaultOpened: async (info) => {
      got.applyVault(info)
      await drainTurns(12)
    },
  }
}

test('F66 wiring: conflict and detached draw the bar, live removes it', async () => {
  const h = await bootMain()
  h.editorHooks.onNoteStateChanged('conflict', { kind: 'conflict' })
  h.editorHooks.onNoteStateChanged('detached', { kind: 'notFound' })
  h.editorHooks.onNoteStateChanged('live', null)
  const states = h.calls.argsOf('noteState')
  assert.deepEqual(
    states.map((a) => a[0]),
    ['conflict', 'detached', null],
  )
})

test('a refused save draws its bar only while no other state says what is wrong', async () => {
  const h = await bootMain()
  const full = { kind: 'io', message: 'disk full' }
  const drawn = (fire) => { h.calls.clear(); fire(); return h.calls.argsOf('noteState').at(-1) }
  assert.deepEqual(drawn(() => h.editorHooks.onSaveProblem(full)), ['unsaved', full])
  assert.deepEqual(drawn(() => h.editorHooks.onNoteStateChanged('conflict', { kind: 'conflict' })), ['conflict'])
  h.editorHooks.onSaveProblem(null)
  assert.deepEqual(drawn(() => h.editorHooks.onNoteStateChanged('live', null)), [null])
})

test('F66 wiring: the bar buttons reach keepMine / reload / Save as / discard', async () => {
  const h = await bootMain({ currentPath: 'sub/a.md' })
  await h.chromeDeps.keepMine()
  await h.chromeDeps.reloadFromDisk()
  assert.equal(h.calls.countOf('keepMine'), 1)
  assert.equal(h.calls.countOf('reloadFromDisk'), 1)
  // Save as… opens the prompt on the old stem; committing writes beside it.
  // `promptForName` needs a bare document: `createElement` + a body.
  const g = globalThis
  const savedDoc = g.document
  const made = []
  g.document = {
    createElement: () => {
      const e = {
        setAttribute() {}, append() {}, appendChild() {}, remove() {},
        classList: { add() {}, remove() {} }, style: {}, textContent: '',
        type: '', addEventListener() {}, focus() {},
      }
      made.push(e)
      return e
    },
    body: { appendChild() {} },
  }
  try {
    h.chromeDeps.saveAsPrompt()
  } finally {
    g.document = savedDoc
  }
  assert.ok(h.nameEditor(), 'Save as… never opened the name prompt')
  assert.equal(h.nameEditor().initial, 'a', 'the prompt opens on the old stem')
  await h.nameEditor().onCommit('copy.md')
  const saves = h.calls.argsOf('saveAs')
  assert.deepEqual(
    saves.map((a) => a[0]),
    ['sub/copy.md'],
    'Save as… writes beside the detached note, got ' + JSON.stringify(saves),
  )
  h.chromeDeps.discardNote()
  assert.equal(h.calls.countOf('showEmpty'), 1)
})

test('F66 wiring: re-opening the vault resumes a vault-lost note', async () => {
  const h = await bootMain({ noteState: 'vault-lost' })
  await h.vaultOpened(vaultInfo({ lastNote: 'a.md' }))
  await h.vaultOpened(vaultInfo({ lastNote: 'a.md' }))
  assert.equal(h.calls.countOf('resumeAfterVaultRestored'), 1)
})
