/**
 * tests/frontend/memoir-wiring.test.mjs — F26/F47's `main.ts` half.
 *
 * F26: the quit handshake never flushed the journal page. `flushAndClose`
 * must flush the memoir AFTER the editor, and a refused journal write must
 * refuse the close (`confirm_close(false, kind)` + the modal) instead of
 * answering `true` over unsaved entries.
 *
 * F47: `nc://note-external-change` for `Memoir.md` must reach the page's
 * `externalChange()` — the editor's `noteExternalChange` cannot cover a
 * buffer the editor does not own.
 *
 * How it runs: the REAL `src/main.ts` on `_main-harness.mjs`. The tests drive
 * the genuine `nc://flush-and-close` and `nc://note-external-change`
 * subscriptions boot() registered.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { drainTurns, importMain } from './_main-harness.mjs'

async function bootMain(memoirFake) {
  const el = () => ({
    addEventListener() {},
    appendChild() {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    parentElement: null,
  })
  // `mountMemoir` only runs when `#ed` has a parent: give it one.
  const ed = el()
  ed.parentElement = el()

  const { calls, got } = await importMain({
    // Without it `p.path === MEMOIR_PATH` in the external-change route is always
    // false, and the F47 test would fail for the wrong reason.
    pinMemoirPath: true,
    returns: {
      // The SUBSCRIPTION lives in `./ipc`; the flush call in `./editor`.
      './editor:onFlushAndClose': () => Promise.resolve({ ok: true }),
      './ipc:saveUiState': () => Promise.resolve(),
      './ipc:confirmClose': () => Promise.resolve(),
      './modal:openModal': () => Promise.resolve('keep'),
      './editor:currentPath': () => null,
      './editor:flushNow': () => Promise.resolve(),
      './editor:noteExternalChange': () => Promise.resolve(),
      './memoir:mountMemoir': () => memoirFake,
    },
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById: (id) => (id === 'ed' ? ed : el()),
      querySelector: () => el(),
    },
  })
  calls.clear()
  return {
    calls,
    close: async () => {
      got.flushAndClose()
      await drainTurns(12)
    },
    external: async (path) => {
      got.noteExternalChange({ path })
      await drainTurns(12)
    },
  }
}

const memoirFake = (over = {}) => ({
  show: () => {},
  hide: () => {},
  visible: () => false,
  flush: () => Promise.resolve(),
  isDirty: () => false,
  unsaved: () => false,
  reset: () => {},
  externalChange: () => {},
  ...over,
})

test('F26 wiring: the quit handshake flushes the journal after the editor', async () => {
  let flushed = false
  const h = await bootMain(
    memoirFake({
      flush: () => {
        flushed = true
        return Promise.resolve()
      },
    }),
  )
  await h.close()
  assert.equal(flushed, true, 'flushAndClose never called memoir.flush()')
  const closes = h.calls.argsOf('confirmClose')
  assert.deepEqual(
    closes.at(-1),
    [true],
    'expected confirm_close(true) after both flushes, got ' + JSON.stringify(closes),
  )
})

test('F26 wiring: a refused journal write refuses the close and asks', async () => {
  const h = await bootMain(
    memoirFake({
      flush: () => Promise.reject({ kind: 'conflict', message: 'changed on disk' }),
      isDirty: () => true,
    }),
  )
  await h.close()
  const closes = h.calls.argsOf('confirmClose')
  assert.deepEqual(closes[0], [false, 'conflict'], 'expected confirm_close(false) first')
  assert.equal(h.calls.countOf('openModal'), 1, 'expected the discard/keep modal')
  assert.ok(!closes.slice(1).some((a) => a[0] === true), 'must not confirm_close(true) after refusal')
})

test('F47 wiring: an external change to Memoir.md reaches the page', async () => {
  let paged = 0
  let edited = 0
  const h = await bootMain(
    memoirFake({
      externalChange: () => {
        paged += 1
      },
    }),
  )
  const noteExternalCallsBefore = h.calls.countOf('noteExternalChange')
  await h.external('Memoir.md')
  assert.equal(paged, 1)
  assert.equal(h.calls.countOf('noteExternalChange'), noteExternalCallsBefore)
  await h.external('note.md')
  void edited
  assert.equal(paged, 1, 'other notes must not reach the page')
  assert.equal(h.calls.countOf('noteExternalChange'), noteExternalCallsBefore + 1)
})
