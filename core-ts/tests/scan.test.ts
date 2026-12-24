import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { VaultError } from '../src/error.ts'
import { MAX_DEPTH, MAX_NODES, readNames, sweepTemps, walkVault } from '../src/scan.ts'
import {
  BLOB_TRUNCATED_DEPTH,
  BLOB_TRUNCATED_NODES,
  SORT_MTIME_ASC,
  SORT_MTIME_DESC,
  SORT_NAME_ASC,
} from '../src/tree.ts'
import type { Sort, VaultTree } from '../src/tree.ts'

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-scan-')))
  t.after(() => {
    /* Some tests take permissions away. */
    execFileSync('chmod', ['-R', 'u+rwX', dir])
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

const walk = (root: string): VaultTree => walkVault(root, SORT_NAME_ASC, 1).tree
const rels = (tree: VaultTree): string[] => [...tree.preorder()].map((n) => tree.relPath(n))
const blobFlags = (tree: VaultTree): number => Buffer.from(tree.encodeBlob()).readUInt32LE(20)

/** The pid of a process that has ended, so nothing has it now. */
function deadPid(): number {
  const { pid } = spawnSync(process.execPath, ['--version'])
  assert.ok(pid > 0)
  return pid
}

const isRoot = process.getuid?.() === 0
const onlyOnMac = process.platform === 'linux' && 'needs a case-insensitive APFS volume'

/* ── what the tree contains ───────────────────────────────────────────────── */

test('the tree contains folders and every regular file', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Folder/Nested'), { recursive: true })
  mkdirSync(join(root, 'Empty'))
  mkdirSync(join(root, '.obsidian'))
  for (const rel of [
    '.obsidian/app.json',
    '.DS_Store',
    'note.md',
    'UPPER.MD',
    'image.png',
    'book.epub',
    'UPPER.EPUB',
    'README',
    'a.mdx',
    'x.tar.gz',
    'Folder/Nested/deep.md',
    `.half.md.tmp-${process.pid}-0`,
  ]) {
    writeFileSync(join(root, rel), 'x')
  }
  symlinkSync('..', join(root, 'loop'))
  symlinkSync(join(root, 'note.md'), join(root, 'alias.md'))
  symlinkSync(join(root, 'image.png'), join(root, 'img.png'))

  const tree = walk(root)
  assert.deepEqual(rels(tree).sort(), [
    'Empty',
    'Folder',
    'Folder/Nested',
    'Folder/Nested/deep.md',
    'README',
    'UPPER.EPUB',
    'UPPER.MD',
    'a.mdx',
    'book.epub',
    'image.png',
    'note.md',
    'x.tar.gz',
  ])
  const count = (kind: string): number => [...tree.preorder()].filter((n) => n.kind === kind).length
  assert.deepEqual(
    [tree.nNotes, count('note'), count('book'), count('attachment'), tree.nDirs, count('dir')],
    [3, 3, 2, 4, 3, 3],
    'an attachment is never counted as a note'
  )
  assert.equal(tree.nodeCount, 12)
})

test('a symlink never leads out of the vault, and a loop ends the walk', (t) => {
  const base = tempDir(t)
  const root = join(base, 'vault')
  mkdirSync(join(root, 'Notes'), { recursive: true })
  mkdirSync(join(base, 'outside'))
  writeFileSync(join(base, 'outside/secret.md'), 'not in the vault\n')
  symlinkSync('..', join(root, 'loop'))
  symlinkSync(root, join(root, 'self'))
  symlinkSync(join(base, 'outside'), join(root, 'escape'))
  symlinkSync('../../outside/secret.md', join(root, 'Notes/link.md'))

  const tree = walk(root)
  assert.deepEqual(rels(tree), ['Notes'])
  for (const hostile of ['../../etc/passwd', '/etc/passwd', 'loop/..', 'escape/secret.md', '..']) {
    assert.equal(tree.resolve(hostile), undefined, hostile)
  }
})

/* The lookup is exact, so it cannot tell a rename that the other spelling is
 * the same file. */
test('one file with two spellings is one entry, found by its own', { skip: onlyOnMac }, (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'notes.md'), 'the user’s note\n')
  assert.ok(existsSync(join(root, 'NOTES.md')), 'this volume ignores case')
  let tree = walk(root)
  assert.deepEqual(rels(tree), ['notes.md'])
  assert.ok(tree.resolve('notes.md'))
  assert.equal(tree.resolve('NOTES.md'), undefined)

  writeFileSync(join(root, 'NOTES.md'), 'clobbered\n')
  tree = walk(root)
  assert.deepEqual(rels(tree), ['notes.md'], 'still one, with its first spelling')
})

test('a FIFO, socket or symlink is not a tree entry, whatever its name', async (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'real.png'), 'x')
  writeFileSync(join(root, 'real.md'), 'x')
  execFileSync('mkfifo', [join(root, 'pipe.png'), join(root, 'pipe.md')])
  symlinkSync(join(root, 'real.png'), join(root, 'img.png'))
  for (const name of ['sock.png', 'sock.md']) {
    const server = createServer()
    await new Promise<void>((done) => server.listen(join(root, name), done))
    t.after(() => server.close())
  }

  assert.deepEqual(rels(walk(root)), ['real.md', 'real.png'])
})

test('a name that is not UTF-8 is left out, and a real U+FFFD is not', (t) => {
  if (process.platform === 'darwin') return t.skip('APFS refuses such a name')
  const root = tempDir(t)
  /* Bytes, because no string can hold these names. The last two look the same
   * once decoded. */
  const at = (bytes: string): Buffer =>
    Buffer.concat([Buffer.from(`${root}/`), Buffer.from(bytes, 'latin1')])
  writeFileSync(at('bad\xff.md'), 'x')
  mkdirSync(at('folder\xfe'))
  writeFileSync(at('twin\xff.md'), 'x')
  writeFileSync(join(root, 'twin\ufffd.md'), 'the real one')
  writeFileSync(join(root, 'Good.md'), 'x')

  assert.deepEqual(readNames(root).sort(), ['Good.md', 'twin\ufffd.md'])
  assert.deepEqual(rels(walk(root)), ['Good.md', 'twin\ufffd.md'])
})

test('an unreadable folder hides only itself', (t) => {
  if (isRoot) return t.skip('root reads everything')
  const root = tempDir(t)
  for (const dir of ['Locked', 'ListOnly']) {
    mkdirSync(join(root, dir))
    writeFileSync(join(root, dir, 'in.md'), 'x')
    mkdirSync(join(root, dir, 'Sub'))
  }
  writeFileSync(join(root, 'note.md'), 'x')
  chmodSync(join(root, 'Locked'), 0o000)
  /* Its names can be read, but nothing about them. */
  chmodSync(join(root, 'ListOnly'), 0o444)

  const tree = walk(root)
  assert.deepEqual(rels(tree), [
    'ListOnly',
    'ListOnly/Sub',
    'ListOnly/in.md',
    'Locked',
    'note.md',
  ])
  assert.equal(tree.resolve('ListOnly/in.md')?.mtime, 0)
})

test('a root that is missing, unreadable or not a folder is an error', (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'file.md'), 'x')
  const kindOf = (path: string): string => {
    try {
      walkVault(path, SORT_NAME_ASC, 1)
    } catch (e) {
      assert.ok(e instanceof VaultError)
      assert.equal('path' in e.wire && e.wire.path, path)
      return e.kind
    }
    return assert.fail(`${path} must not open`)
  }
  assert.equal(kindOf(join(root, 'nope')), 'notFound')
  assert.equal(kindOf(join(root, 'file.md')), 'notADirectory')
  if (isRoot) return
  mkdirSync(join(root, 'locked'), 0o000)
  assert.equal(kindOf(join(root, 'locked')), 'io')
})

test('times are whole seconds, held between 0 and the 32-bit limit', (t) => {
  const root = tempDir(t)
  const at = (name: string, seconds: number): void => {
    writeFileSync(join(root, name), 'x')
    /* A Date, because Node reads a negative number as "now". */
    const time = new Date(seconds * 1000)
    utimesSync(join(root, name), time, time)
  }
  at('before 1970.md', -10)
  at('plain.md', 1_700_000_000.999)
  at('far.md', 5_000_000_000)

  const tree = walkVault(root, SORT_MTIME_ASC, 1).tree
  assert.deepEqual(
    tree.root.children.map((n) => [n.name, n.mtime]),
    [
      ['before 1970.md', 0],
      ['plain.md', 1_700_000_000],
      ['far.md', 0xffff_ffff],
    ]
  )
})

test('folders have times of their own, and are sorted by them', (t) => {
  const root = tempDir(t)
  for (const [name, seconds] of [['zeta', 4_000], ['Alpha', 5_000]] as const) {
    mkdirSync(join(root, name))
    utimesSync(join(root, name), seconds, seconds)
  }
  const sorted = (sort: Sort): [string, number][] =>
    walkVault(root, sort, 1).tree.root.children.map((n) => [n.name, n.mtime])
  assert.deepEqual(sorted(SORT_MTIME_DESC), [['Alpha', 5_000], ['zeta', 4_000]])
  assert.deepEqual(sorted(SORT_MTIME_ASC), [['zeta', 4_000], ['Alpha', 5_000]])
})

/* ── leftovers ────────────────────────────────────────────────────────────── */

test('the walk collects sweep candidates for free', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A'))
  const debris = `.Ideas.md.tmp-${deadPid()}-0`
  const live = `.Ideas.md.tmp-${process.pid}-7`
  for (const rel of [debris, live, `A/${debris}`, '.not-a-temp', 'Ideas.md']) {
    writeFileSync(join(root, rel), 'half')
  }
  symlinkSync(join(root, 'Ideas.md'), join(root, '.link.tmp-4000000000-1'))

  const { tree, sweep } = walkVault(root, SORT_NAME_ASC, 1)
  assert.deepEqual(
    sweep.map((p) => p.slice(root.length + 1)).sort(),
    [debris, live, `A/${debris}`].sort(),
    'only a temporary file of ours, and never a symlink'
  )
  assert.equal(tree.nNotes, 1)

  assert.equal(sweepTemps(sweep), 2, 'the files of the dead process, and only those')
  assert.equal(existsSync(join(root, debris)), false)
  assert.equal(existsSync(join(root, 'A', debris)), false)
  assert.ok(existsSync(join(root, live)), 'a live process may still be writing it')
  assert.ok(existsSync(join(root, '.not-a-temp')))
  assert.ok(existsSync(join(root, 'Ideas.md')))
})

/* ── the two limits ───────────────────────────────────────────────────────── */

/** One-letter names: macOS allows 1024 bytes for a whole path. */
const nested = (root: string, levels: number): string => join(root, ...Array(levels).fill('d'))

test('the depth limit truncates and sets only its own bit', (t) => {
  const root = tempDir(t)
  const deep = nested(root, MAX_DEPTH + 5)
  mkdirSync(deep, { recursive: true })
  writeFileSync(join(deep, 'too-deep.md'), 'x')
  writeFileSync(join(root, 'shallow.md'), 'x')

  const tree = walk(root)
  assert.equal(tree.truncatedDepth, true)
  assert.equal(tree.truncatedNodes, false)
  assert.ok(tree.resolve('shallow.md'), 'the rest of the tree is still there')
  assert.equal(Math.max(...[...tree.preorder()].map((n) => n.depth)), MAX_DEPTH)
  assert.equal(blobFlags(tree), BLOB_TRUNCATED_DEPTH)
})

test('an empty folder at the depth limit raises no banner', (t) => {
  const root = tempDir(t)
  mkdirSync(nested(root, MAX_DEPTH), { recursive: true })
  const tree = walk(root)
  assert.equal(tree.truncatedDepth, false, 'nothing is hidden, so nothing may say so')
  assert.equal(tree.nodeCount, MAX_DEPTH)
})

test('the node limit stops the walk', (t) => {
  const root = tempDir(t)
  for (let f = 0; f < 51; f++) {
    const dir = join(root, `f${String(f).padStart(3, '0')}`)
    mkdirSync(dir)
    for (let i = 0; i < 1_000; i++) writeFileSync(join(dir, `n${i}.md`), 'x')
  }
  const tree = walk(root)
  assert.equal(tree.truncatedNodes, true)
  assert.equal(tree.truncatedDepth, false)
  assert.equal(tree.nodeCount, MAX_NODES)
  assert.equal(blobFlags(tree), BLOB_TRUNCATED_NODES)
  assert.equal(Buffer.from(tree.encodeBlob()).readUInt32LE(8), MAX_NODES)
})

/* ── speed ────────────────────────────────────────────────────────────────── */

/* Gate G3. How fast a CI runner is, nobody knows, and a release waits for it: there
 * only a walk that is slower by an order of magnitude is refused. */
const G3_MS = process.env['CI'] === undefined ? 50 : 500

test(`5,000 notes are walked within ${G3_MS} ms`, (t) => {
  const root = join(tempDir(t), 'vault')
  const gen = fileURLToPath(new URL('../../tools/gen-vault.sh', import.meta.url))
  execFileSync(gen, [root, '--notes', '5000', '--folders', '620', '--seed', '1'], { stdio: 'pipe' })
  walk(root)
  const runs = Array.from({ length: 5 }, () => {
    const from = performance.now()
    const tree = walk(root)
    const ms = performance.now() - from
    assert.deepEqual([tree.nNotes, tree.nDirs], [5_000, 620])
    return ms
  }).sort((a, b) => a - b)
  t.diagnostic(`median of 5: ${runs[2]?.toFixed(1)} ms`)
  assert.ok((runs[2] ?? Infinity) <= G3_MS, `gate G3: ${runs.map((r) => r.toFixed(1)).join(', ')} ms`)
})
