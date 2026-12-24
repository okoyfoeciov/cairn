/* What a save hands to the shell, and what the page makes of the answer.  The
 * base is the whole conflict check: `null` means "save over whatever is there". */

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

import { importBundle } from './_bundle.mjs'

let IPC
before(async () => { IPC = await importBundle("export * from './src/ipc.ts'") })
after(() => { delete globalThis.cairn })

/** Answers every command with `reply` and keeps what was asked. */
function shell(reply) {
  const asked = []
  globalThis.cairn = { invoke: async (command, args) => { asked.push([command, args]); return reply } }
  return asked
}

test('a save carries the base it was given; only "save anyway" carries none', async () => {
  const asked = shell({ ok: true, value: { mtimeMs: 7 } })
  assert.deepEqual(await IPC.writeNote('a.md', 'día\n', 3, 1234, false), { mtimeMs: 7 })
  await IPC.writeNote('b.md', '', 0, null, true)
  const [first, second] = asked.map(([command, a]) => [command, { ...a, text: new TextDecoder().decode(a.text) }])
  assert.deepEqual(first, ['write_note', { path: 'a.md', text: 'día\n', flags: 3, baseMtimeMs: 1234, create: false }])
  assert.deepEqual(second, ['write_note', { path: 'b.md', text: '', flags: 0, baseMtimeMs: null, create: true }])
})

test('a base that got lost stays missing, so the core can refuse the save', async () => {
  const asked = shell({ ok: true, value: { mtimeMs: 7 } })
  await IPC.writeNote('a.md', 'x', 0, undefined, false)
  assert.equal(asked[0][1].baseMtimeMs, undefined, 'null here would save over whatever is there')
})

test('a refusal of the core is an error for the page, as the core said it', async () => {
  const error = { kind: 'conflict', path: 'a.md' }
  shell({ ok: false, error })
  await assert.rejects(IPC.writeNote('a.md', 'x', 0, 1, false), (e) => { assert.deepEqual(e, error); return true })
  await assert.rejects(IPC.deleteEntry('a.md', false), (e) => { assert.deepEqual(e, error); return true })
})
