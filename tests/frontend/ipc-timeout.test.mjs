/**
 * tests/frontend/ipc-timeout.test.mjs — F91's renderer half.
 *
 * A write that outlives the 30 s IPC timeout keeps running in the core; rejecting
 * early would release the write chain, and the next autosave would go out
 * with the same base mtime while the first can still land after it. So
 * `write_note` (like the user-paced `pick_vault`) is never raced. Nor are the
 * rename and the move, which the core also does late: the page would go on with a
 * path that no longer exists. Every other command still rejects after 30 s.
 * Timer-mocked: the 30 s timeout is
 * advanced instantly instead of waited out.
 *
 * And one row on the raw replies: bytes that did not arrive as an ArrayBuffer
 * are refused by name.
 */

import { test, before, mock } from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'

/** @type {any} */ let IPC

before(async () => {
  IPC = await importBundle("export * from './src/ipc.ts'")
})

test('F91: write_note waits past the 30 s timeout; other commands reject', async () => {
  mock.timers.enable({ apis: ['setTimeout'], now: 0 })
  try {
    const hanging = () => new Promise(() => {})
    globalThis.cairn = { invoke: hanging }

    let writeSettled = 'pending'
    const w = IPC.writeNote('a.md', 'x\n', 0, 1000, false).then(
      () => { writeSettled = 'resolved' },
      () => { writeSettled = 'rejected' },
    )
    let readSettled = 'pending'
    const r = IPC.readNote('a.md').then(
      () => { readSettled = 'resolved' },
      (e) => { readSettled = 'rejected:' + (e && e.kind) },
    )
    await Promise.resolve()
    mock.timers.tick(31_000)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    assert.equal(writeSettled, 'pending', 'write_note raced the timeout: ' + writeSettled)
    assert.match(readSettled, /^rejected:io/, 'other commands must still time out: ' + readSettled)
    void w
    void r
  } finally {
    mock.timers.reset()
    delete globalThis.cairn
  }
})

test('a rename and a move wait for the disk as a save does; a delete does not', async () => {
  mock.timers.enable({ apis: ['setTimeout'], now: 0 })
  try {
    globalThis.cairn = { invoke: () => new Promise(() => {}) }
    const state = { rename: 'waits', move: 'waits', delete: 'waits' }
    const watch = (name, p) => p.then(() => { state[name] = 'resolved' }, (e) => { state[name] = e.kind })
    void watch('rename', IPC.renameEntry('a.md', 'b'))
    void watch('move', IPC.moveEntry('a.md', 'F'))
    void watch('delete', IPC.deleteEntry('a.md', false))
    await Promise.resolve()
    mock.timers.tick(31_000)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    assert.deepEqual(state, { rename: 'waits', move: 'waits', delete: 'io' })
  } finally {
    mock.timers.reset()
    delete globalThis.cairn
  }
})

test('a raw reply that is not an ArrayBuffer is refused, and the message names the command', async () => {
  globalThis.cairn = { invoke: async () => ({ ok: true, value: new Uint8Array(30) }) }
  try {
    for (const [ask, command] of [[() => IPC.treeSnapshot(), 'tree_snapshot'], [() => IPC.readEpub('B.epub'), 'read_epub']]) {
      await assert.rejects(ask, {
        message: command + ' did not return an ArrayBuffer (got [object Uint8Array]) - the IPC transport has degraded',
      })
    }
    const whole = new ArrayBuffer(8)
    globalThis.cairn = { invoke: async () => ({ ok: true, value: whole }) }
    assert.equal(await IPC.treeSnapshot(), whole)
    assert.equal(await IPC.readEpub('B.epub'), whole)
  } finally {
    delete globalThis.cairn
  }
})
