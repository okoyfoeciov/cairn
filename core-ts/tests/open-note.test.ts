/* What the core remembers of the text that the page has. It decides whether a
 * Refresh, or a flood of changes, makes the page read its open note again: a
 * false "it changed" costs the undo history or raises a conflict, and a missed one
 * lets the next save run into it. */

import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { Core } from '../src/core.ts'
import { SELF_WRITE_CAP } from '../src/self-writes.ts'
import { VaultWatcher, WatchStartError } from '../src/watcher.ts'

function open(t: TestContext): { core: Core; root: string; changes: () => unknown[]; muchElse: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-open-note-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ['Note.md', 'Else.md']) writeFileSync(join(root, name), 'old\n')
  /* Only a Refresh may find a change here. */
  t.mock.method(VaultWatcher, 'start', () => ({ close() {} }) as unknown as VaultWatcher)
  const told: { event: string; payload: unknown }[] = []
  const core = new Core(
    {
      emit: (event, payload) => told.push({ event, payload }),
      trash() {},
      setLoading() {},
      probeDir: async () => 'dir',
      mayStartPrograms: () => true,
    },
    null
  )
  t.after(() => core.dispose())
  core.openVault(root)
  core.readNote('Note.md', true)
  const changes = (): unknown[] => {
    told.length = 0
    core.rescanAll()
    return told.filter((e) => e.event === 'nc://note-external-change').map((e) => e.payload)
  }
  /* So much that the fingerprint of our own save, which could hide a mistake, is
   * pushed out. */
  const muchElse = (): void => {
    const args = { rel: 'Else.md', flags: 0, baseMtimeMs: null, create: false }
    for (let i = 0; i <= SELF_WRITE_CAP; i++) core.writeNote(args, Buffer.from('x'.repeat(i)))
  }
  return { core, root, changes, muchElse }
}

const save = (core: Core, rel: string, body: string, create = false): unknown =>
  core.writeNote({ rel, flags: 0, baseMtimeMs: null, create }, Buffer.from(body))

function editOutside(abs: string): void {
  writeFileSync(abs, 'theirs\n')
  utimesSync(abs, 1_500_000_000, 1_500_000_000)
}

test('our own save is not a change from outside, however much came after it', (t) => {
  const { core, root, changes, muchElse } = open(t)
  save(core, 'Note.md', 'mine\n')
  muchElse()
  assert.deepEqual(changes(), [])
  editOutside(join(root, 'Note.md'))
  assert.equal(changes().length, 1)
  assert.deepEqual(changes(), [], 'the same change is told once')
})

test('a note made by Save as is the one that is watched, and not the old one', (t) => {
  const { core, root, changes, muchElse } = open(t)
  save(core, 'Copy.md', 'mine\n', true)
  muchElse()
  editOutside(join(root, 'Note.md'))
  assert.deepEqual(changes(), [])
  editOutside(join(root, 'Copy.md'))
  assert.deepEqual(changes(), [{ path: 'Copy.md', mtimeMs: 1_500_000_000_000, size: 7 }])
})

test('a change to a renamed note is found under its new name', (t) => {
  const { core, root, changes, muchElse } = open(t)
  core.renameEntry('Note.md', 'Other')
  muchElse()
  assert.deepEqual(changes(), [])
  editOutside(join(root, 'Other.md'))
  assert.deepEqual(changes(), [{ path: 'Other.md', mtimeMs: 1_500_000_000_000, size: 7 }])
})

test('a save of another note does not move what the page has', (t) => {
  const { root, changes, muchElse } = open(t)
  muchElse()
  assert.deepEqual(changes(), [])
  editOutside(join(root, 'Note.md'))
  assert.deepEqual(changes(), [{ path: 'Note.md', mtimeMs: 1_500_000_000_000, size: 7 }])
})

test('a Refresh after which nothing is watched says so', (t) => {
  const { core } = open(t)
  assert.equal(core.rescanAll().watching, true)
  t.mock.method(VaultWatcher, 'start', () => {
    throw new WatchStartError('watch-limit')
  })
  assert.equal(core.rescanAll().watching, false)
})
