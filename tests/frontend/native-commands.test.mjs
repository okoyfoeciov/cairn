/* The shell hands the page's arguments to the core as they are: which folder a
 * move goes to, what a new entry is called, and whether a read opens the note. */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { coreCommands } from '../../electron-shell/native.mjs'

function shell() {
  const calls = []
  const addon = new Proxy({}, {
    get: (_, name) => (...args) => {
      calls.push([name, ...args])
      return name === 'readNote' ? Buffer.from(new ArrayBuffer(4)) : undefined
    },
  })
  return { calls, commands: coreCommands(addon) }
}

test('a move goes to the folder that was asked for', async () => {
  const { calls, commands } = shell()
  await commands.move_entry({ path: 'a.md', dest_parent: 'Folder/Sub' })
  await commands.move_entry({ path: 'a.md' })
  assert.deepEqual(calls, [['moveEntry', 'a.md', 'Folder/Sub'], ['moveEntry', 'a.md', '']])
})

test('a read to copy a note does not make it the open note', async () => {
  const { calls, commands } = shell()
  await commands.read_note({ path: 'a.md', claim_open: false })
  await commands.read_note({ path: 'a.md', claim_open: true })
  await commands.read_note({ path: 'a.md' })
  assert.deepEqual(calls.map((c) => c[2]), [false, true, true])
})

test('a new entry gets the name and the text that were given, or null', async () => {
  const { calls, commands } = shell()
  await commands.create_note({ parent: 'P', name: 'N' })
  await commands.create_note({ parent: 'P' })
  await commands.create_note({ parent: 'P', name: 'N', text: 'T' })
  await commands.create_folder({ parent: 'P', name: 'F' })
  await commands.create_folder({ parent: 'P' })
  assert.deepEqual(calls, [
    ['createNote', 'P', 'N', null], ['createNote', 'P', null, null], ['createNote', 'P', 'N', 'T'],
    ['createFolder', 'P', 'F'], ['createFolder', 'P', null],
  ])
})
