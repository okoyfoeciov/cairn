import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { VaultError } from '../src/error.ts'
import { applyPatch, MAX_EXPANDED, PrefsStore } from '../src/prefs.ts'
import { walkVault } from '../src/scan.ts'
import { SORT_MTIME_DESC, SORT_NAME_ASC } from '../src/tree.ts'
import { openAt, Vault, vaultInfo } from '../src/vault.ts'

const SECRET = '---\ncairn-type: secrets\n---\n'
const NO_VIEW = { lastNote: null, watching: true, expanded: [], scrollTop: 0, bookmarks: {} }

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-vault-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const open = (root: string): Vault => openAt(root, SORT_NAME_ASC, 1).vault
const noteRels = (vault: Vault): string[] => vault.snapshot().files.map((f) => f.rel)

function readAgain(vault: Vault): void {
  const epoch = vault.tree.epoch + 1
  vault.tree = walkVault(vault.root, vault.tree.sort, epoch).tree
}

/* ── opening ──────────────────────────────────────────────────────────────── */

test('openAt walks, then sweeps', (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'Ideas.md'), '# Ideas\n')
  const { pid } = spawnSync(process.execPath, ['--version'])
  assert.ok(pid > 0)
  writeFileSync(join(root, `.Ideas.md.tmp-${pid}-0`), 'half')

  const { vault, swept } = openAt(root, SORT_NAME_ASC, 1)
  assert.equal(swept, 1)
  assert.deepEqual(readdirSync(root), ['Ideas.md'])
  assert.equal(vault.root, root)
  const info = vaultInfo(vault, NO_VIEW)
  assert.deepEqual([info.nNotes, info.nDirs, info.sort, info.epoch], [1, 0, 0, 1])
  assert.deepEqual([info.truncated, info.truncatedDepth], [false, false])

  const kindOf = (path: string): string => {
    try {
      openAt(path, SORT_NAME_ASC, 1)
    } catch (e) {
      if (e instanceof VaultError) return e.kind
      throw e
    }
    return assert.fail(`${path} must not open as a vault`)
  }
  assert.equal(kindOf(join(root, 'Ideas.md')), 'notADirectory')
  assert.equal(kindOf(join(root, 'nope')), 'notFound')
})

test('a rename that a crash interrupted is finished before the walk', (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, '.notes.md.rn-4000000000-0'), 'the only copy\n')
  mkdirSync(join(root, '.Work.rn-4000000000-1'))
  writeFileSync(join(root, '.Work.rn-4000000000-1/inner.md'), 'inside\n')

  const { vault, swept } = openAt(root, SORT_NAME_ASC, 1)
  assert.equal(swept, 0, 'it is not debris')
  assert.deepEqual(noteRels(vault), ['Work/inner.md', 'notes.md'])
  assert.ok(existsSync(join(root, 'notes.md')))
})

/* ── VaultInfo ────────────────────────────────────────────────────────────── */

test('the info is notes and folders, and what the caller knows', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Sub'))
  for (const name of ['photo.png', 'README', 'v1.', 'Sub/clip.MP4', 'note.md', 'Book.EPUB']) {
    writeFileSync(join(root, name), 'x')
  }
  const { vault } = openAt(root, SORT_MTIME_DESC, 7)
  const bookmarks = { 'Book.EPUB': { chapter: 2, href: 'c2.xhtml', offset: 7, progress: 0.5 } }
  assert.deepEqual(
    vaultInfo(vault, {
      lastNote: 'note.md',
      watching: false,
      expanded: ['Sub'],
      scrollTop: 432,
      bookmarks,
    }),
    {
      root,
      name: root.slice(root.lastIndexOf('/') + 1),
      nNotes: 1,
      nDirs: 1,
      sort: 2,
      epoch: 7,
      lastNote: 'note.md',
      expanded: ['Sub'],
      scrollTop: 432,
      bookmarks,
      watching: false,
      truncated: false,
      truncatedDepth: false,
    }
  )
  assert.deepEqual(noteRels(vault), ['note.md'], 'search never reads a book or an attachment')

  vault.tree.truncatedNodes = true
  assert.equal(vaultInfo(vault, NO_VIEW).truncated, true)
  assert.equal(vaultInfo(vault, NO_VIEW).truncatedDepth, false)
  vault.tree.truncatedDepth = true
  assert.equal(vaultInfo(vault, NO_VIEW).truncatedDepth, true)
})

test('the info’s root is the key the view state is kept under', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Projects'))
  writeFileSync(join(root, 'Projects/a.md'), 'a')
  const vault = open(root)
  const store = PrefsStore.load(join(tempDir(t), 'state.json'))
  store.edit((s) => applyPatch(s, vault.root, { expanded: ['Projects'], scrollTop: 432 }))

  const key = vaultInfo(vault, NO_VIEW).root
  assert.equal(key, vault.root)
  const info = vaultInfo(vault, { ...NO_VIEW, ...store.viewState(key) })
  assert.deepEqual([info.expanded, info.scrollTop], [['Projects'], 432])
})

test('the view state reaches the info already truncated and clamped', (t) => {
  const root = tempDir(t)
  const vault = open(root)
  const store = PrefsStore.load(join(tempDir(t), 'state.json'))
  assert.deepEqual(store.viewState('/nowhere/at/all'), { expanded: [], scrollTop: 0 })

  const many = Array.from({ length: MAX_EXPANDED + 500 }, (_, i) => `d${i}`)
  store.edit((s) => {
    applyPatch(s, vault.root, { expanded: many, scrollTop: 90 })
    applyPatch(s, vault.root, { scrollTop: Number.NaN })
    applyPatch(s, vault.root, { scrollTop: -5 })
  })
  const info = vaultInfo(vault, { ...NO_VIEW, ...store.viewState(vault.root) })
  assert.equal(info.expanded.length, MAX_EXPANDED)
  assert.equal(info.scrollTop, 90)
})

test('a negative scroll offset on disk is zero by the time it reaches the info', (t) => {
  const root = tempDir(t)
  const path = join(tempDir(t), 'state.json')
  const ui = { expanded: ['A'], scroll_top: -17.5 }
  writeFileSync(path, JSON.stringify({ v: 1, vault: root, vaults: { [root]: ui } }))
  const info = vaultInfo(open(root), { ...NO_VIEW, ...PrefsStore.load(path).viewState(root) })
  assert.deepEqual([info.expanded, info.scrollTop], [['A'], 0])
})

/* ── the snapshot ─────────────────────────────────────────────────────────── */

test('the snapshot is lazy, cached and renewed by the epoch', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A'))
  writeFileSync(join(root, 'A/deep.md'), 'd')
  writeFileSync(join(root, 'top.md'), 't')

  const vault = open(root)
  const first = vault.snapshot()
  assert.equal(vault.snapshot(), first, 'the same epoch gives the same object')
  assert.deepEqual(noteRels(vault), ['A/deep.md', 'top.md'], 'notes only, in display order')
  assert.deepEqual([first.root, first.epoch], [root, 1])

  vault.tree.epoch = 2
  const second = vault.snapshot()
  assert.notEqual(second, first)
  assert.equal(second.epoch, 2)

  writeFileSync(join(root, 'late.md'), 'l')
  readAgain(vault)
  assert.deepEqual(noteRels(vault), ['A/deep.md', 'late.md', 'top.md'])
  assert.deepEqual(
    first.files.map((f) => f.rel),
    ['A/deep.md', 'top.md'],
    'a search may still be reading the old one'
  )
})

/* ── the secret notes ─────────────────────────────────────────────────────── */

test('a verdict can be made again after a write in the same second', async (t) => {
  const root = tempDir(t)
  const abs = join(root, 'Creds.md')
  writeFileSync(abs, '')
  const { atime, mtime } = statSync(abs)
  const vault = open(root)
  assert.deepEqual(await vault.secretNotes(), [])

  writeFileSync(abs, SECRET)
  utimesSync(abs, atime, mtime)
  assert.deepEqual(await vault.secretNotes(), [], 'the verdict is remembered while the time stands')
  vault.invalidateSecret('Creds.md')
  assert.deepEqual(await vault.secretNotes(), ['Creds.md'])
})

test('the secret notes follow edits, renames and deletes', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Z'))
  const put = (rel: string, text: string, seconds: number): void => {
    writeFileSync(join(root, rel), text)
    utimesSync(join(root, rel), seconds, seconds)
  }
  put('b.md', SECRET, 1_000)
  put('a.md', 'plain\n', 1_000)
  put('Z/c.md', SECRET, 1_000)
  put('d.txt', SECRET, 1_000)
  const vault = open(root)
  assert.deepEqual(await vault.secretNotes(), ['Z/c.md', 'b.md'], 'in display order, notes only')

  put('a.md', SECRET, 2_000)
  put('b.md', 'plain\n', 2_000)
  renameSync(join(root, 'Z/c.md'), join(root, 'c2.md'))
  readAgain(vault)
  assert.deepEqual(await vault.secretNotes(), ['a.md', 'c2.md'])

  unlinkSync(join(root, 'a.md'))
  readAgain(vault)
  assert.deepEqual(await vault.secretNotes(), ['c2.md'])
})

test('a note that cannot be read is not marked, and is tried again', async (t) => {
  const root = tempDir(t)
  const abs = join(root, 'a.md')
  writeFileSync(abs, SECRET)
  const vault = open(root)
  renameSync(abs, join(root, 'away'))
  assert.deepEqual(await vault.secretNotes(), [])
  renameSync(join(root, 'away'), abs)
  assert.deepEqual(await vault.secretNotes(), ['a.md'], 'a passing failure must not stick')
})

/* A read that blocked would stop this process, so it runs in one of its own with
 * a time limit. */
test('a FIFO in a note’s place blocks nothing', async (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'a.md'), SECRET)
  writeFileSync(join(root, 'pipe.md'), 'plain\n')
  const script = `
    import { execFileSync } from 'node:child_process'
    import { unlinkSync } from 'node:fs'
    import { openAt } from ${JSON.stringify(new URL('../src/vault.ts', import.meta.url).href)}
    const [root] = process.argv.slice(1)
    const { vault } = openAt(root, 0, 1)
    const before = vault.snapshot().files.map((f) => f.rel)
    unlinkSync(root + '/pipe.md')
    execFileSync('mkfifo', [root + '/pipe.md'])
    const stale = await vault.secretNotes()
    const again = openAt(root, 0, 2).vault
    const files = again.snapshot().files.map((f) => f.rel)
    process.stdout.write(JSON.stringify([before, stale, files, await again.secretNotes()]))`
  const args = ['--input-type=module-typescript', '--no-warnings', '-e', script, root]
  const out = execFileSync(process.execPath, args, { timeout: 5_000, encoding: 'utf8' })
  assert.deepEqual(JSON.parse(out), [['a.md', 'pipe.md'], ['a.md'], ['a.md'], ['a.md']])
})

test('a note swapped for a symlink says nothing about the file outside', async (t) => {
  const base = tempDir(t)
  const root = join(base, 'vault')
  mkdirSync(root)
  writeFileSync(join(base, 'outside.md'), SECRET)
  writeFileSync(join(root, 'a.md'), 'plain\n')
  const vault = open(root)
  unlinkSync(join(root, 'a.md'))
  symlinkSync(join(base, 'outside.md'), join(root, 'a.md'))
  assert.deepEqual(await vault.secretNotes(), [])
})
