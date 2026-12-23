import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  BLOB_MAGIC,
  BLOB_TRUNCATED_DEPTH,
  BLOB_TRUNCATED_NODES,
  BLOB_VERSION,
  KIND_ATTACHMENT,
  KIND_BOOK,
  KIND_DIR,
  SORT_MTIME_ASC,
  SORT_MTIME_DESC,
  SORT_NAME_ASC,
  SORT_NAME_DESC,
  VaultTree,
  natCmp,
  sortFrom,
} from '../src/tree.ts'
import type { Entry, Sort, TreeNode } from '../src/tree.ts'

/* ── building trees ───────────────────────────────────────────────────────── */

/** `{ 'a.md': 5, Folder: { 'b.md': 7 } }`: a number is a file's mtime, an object
 *  a folder. */
interface Spec {
  [name: string]: number | Spec
}

function treeOf(spec: Spec, sort: Sort = SORT_NAME_ASC, epoch = 1): VaultTree {
  const tree = new VaultTree('/vault', sort, epoch)
  const add = (parent: TreeNode, s: Spec): void => {
    const entries = Object.entries(s).map(
      ([name, v]): Entry => ({
        name,
        isDir: typeof v !== 'number',
        mtime: typeof v === 'number' ? v : 0,
      })
    )
    for (const node of tree.addChildren(parent, entries)) {
      const v = s[node.name]
      if (typeof v === 'object') add(node, v)
    }
  }
  add(tree.root, spec)
  return tree
}

/** One flat folder of files, added in the order given. */
function flat(names: readonly string[], mtime = 7_000, sort: Sort = SORT_NAME_ASC): VaultTree {
  const tree = new VaultTree('/vault', sort, 1)
  tree.addChildren(
    tree.root,
    names.map((name) => ({ name, isDir: false, mtime }))
  )
  return tree
}

/** A plain reader for the tests that need a real folder. */
function readTree(root: string): VaultTree {
  const tree = new VaultTree(root, SORT_NAME_ASC, 1)
  const queue = [tree.root]
  for (const dir of queue) {
    const abs = tree.absPath(dir)
    const entries = readdirSync(abs, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .map((e) => ({
        name: e.name,
        isDir: e.isDirectory(),
        mtime: Math.floor(lstatSync(join(abs, e.name)).mtimeMs / 1000),
      }))
    for (const node of tree.addChildren(dir, entries)) if (node.kind === 'dir') queue.push(node)
  }
  return tree
}

const NOTES = 5_000
const FOLDERS = 620
let fixtureDir: string | undefined

/** The generated vault, made once and only read. */
function fixture(): string {
  if (fixtureDir === undefined) {
    fixtureDir = join(realpathSync(mkdtempSync(join(tmpdir(), 'cairn-tree-'))), 'vault')
    const gen = fileURLToPath(new URL('../../tools/gen-vault.sh', import.meta.url))
    const size = ['--notes', String(NOTES), '--folders', String(FOLDERS), '--seed', '1']
    execFileSync(gen, [fixtureDir, ...size], { stdio: 'pipe' })
  }
  return fixtureDir
}

after(() => {
  if (fixtureDir !== undefined) rmSync(dirname(fixtureDir), { recursive: true, force: true })
})

const names = (t: VaultTree): string[] => t.root.children.map((c) => c.name)

/** Recursive on purpose: the tree's own walk is what it is compared with. */
function preorderRels(t: VaultTree, dir = t.root, out: string[] = []): string[] {
  for (const c of dir.children) {
    out.push(t.relPath(c))
    preorderRels(t, c, out)
  }
  return out
}

function found(t: VaultTree, rel: string): TreeNode {
  return t.resolve(rel) ?? assert.fail(`${rel} must resolve`)
}

/* ── a decoder written from the byte table, not from the encoder ──────────── */

class Blob {
  readonly n: number
  readonly m: number
  readonly #bytes: Buffer

  constructor(bytes: Uint8Array) {
    this.#bytes = Buffer.from(bytes)
    assert.ok(bytes.length >= 36, 'a blob is at least a header')
    assert.equal(this.u32(0), 0x3142_544e)
    assert.equal(this.#bytes.toString('latin1', 0, 4), 'NTB1')
    assert.equal(this.u32(4), 1)
    this.n = this.u32(8)
    this.m = this.u32(12)
    assert.equal(bytes.length, 36 + 14 * this.n + this.m, 'total = 36 + 14N + M')
  }
  u32(at: number): number {
    return this.#bytes.readUInt32LE(at)
  }
  get sort(): number {
    return this.u32(16)
  }
  get flags(): number {
    return this.u32(20)
  }
  get epoch(): bigint {
    return this.#bytes.readBigUInt64LE(24)
  }
  subtree(i: number): number {
    return this.u32(32 + 4 * i)
  }
  parent(i: number): number {
    return this.#bytes.readInt32LE(32 + 4 * this.n + 4 * i)
  }
  nameOff(i: number): number {
    return this.u32(32 + 8 * this.n + 4 * i)
  }
  depth(i: number): number {
    return this.#bytes.readUInt8(36 + 12 * this.n + i)
  }
  kind(i: number): number {
    return this.#bytes.readUInt8(36 + 13 * this.n + i)
  }
  nameBytes(i: number): Buffer {
    const base = 36 + 14 * this.n
    return this.#bytes.subarray(base + this.nameOff(i), base + this.nameOff(i + 1))
  }
  name(i: number): string {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(this.nameBytes(i))
  }
  /* The order matters: a book's `B` bit is an attachment's only bit. */
  isDir(i: number): boolean {
    return (this.kind(i) & 1) !== 0
  }
  isBook(i: number): boolean {
    return !this.isDir(i) && (this.kind(i) & 8) !== 0
  }
  isAttachment(i: number): boolean {
    return this.kind(i) === 0x80
  }
  /** The path of a row as the page rebuilds it: parents, display names, and the
   *  extension whose case is in `kind`. */
  rel(i: number): string {
    const parts: string[] = []
    for (let k = i; k >= 0; k = this.parent(k)) parts.push(this.fileName(k))
    return parts.reverse().join('/')
  }
  fileName(i: number): string {
    const kind = this.kind(i)
    if (this.isDir(i) || this.isAttachment(i)) return this.name(i)
    const cased = (ext: string, bits: number): string =>
      [...ext].map((c, at) => ((bits >> at) & 1 ? c.toUpperCase() : c)).join('')
    if (this.isBook(i)) return `${this.name(i)}.${cased('epub', kind >> 4)}`
    assert.equal(kind & 0xf8, 0, 'a note sets only bits 1..2; anything else is reserved')
    return `${this.name(i)}.${cased('md', kind >> 1)}`
  }
  rels(): string[] {
    return Array.from({ length: this.n }, (_, i) => this.rel(i))
  }
}

const blobOf = (t: VaultTree): Blob => new Blob(t.encodeBlob())

/* ── what each entry is ───────────────────────────────────────────────────── */

test('an attachment is a tree file with kind 0x80 and its full name', () => {
  const tree = treeOf({
    Sub: { 'clip.MP4': 1 },
    'photo.png': 1,
    'Scan.PNG': 1,
    README: 1,
    'x.tar.gz': 1,
    'a.mdx': 1,
    'v1.': 1,
    'note.md': 1,
    'Book.EPUB': 1,
  })
  assert.deepEqual([tree.nNotes, tree.nDirs, tree.nodeCount], [1, 1, 10], 'notes only in nNotes')
  for (const [rel, kind] of [
    ['photo.png', 'attachment'],
    ['README', 'attachment'],
    ['v1.', 'attachment'],
    ['Sub/clip.MP4', 'attachment'],
    ['note.md', 'note'],
    ['Book.EPUB', 'book'],
    ['Sub', 'dir'],
  ] as const) {
    assert.equal(found(tree, rel).kind, kind, rel)
  }

  const b = blobOf(tree)
  const seen: [string, string][] = []
  for (let i = 0; i < b.n; i++) if (b.isAttachment(i)) seen.push([b.name(i), b.rel(i)])
  assert.deepEqual(seen.sort(), [
    ['README', 'README'],
    ['Scan.PNG', 'Scan.PNG'],
    ['a.mdx', 'a.mdx'],
    ['clip.MP4', 'Sub/clip.MP4'],
    ['photo.png', 'photo.png'],
    ['v1.', 'v1.'],
    ['x.tar.gz', 'x.tar.gz'],
  ])
  assert.deepEqual(b.rels(), preorderRels(tree), 'every row rebuilds to its own node')
  assert.equal(KIND_ATTACHMENT, 0x80)

  assert.deepEqual(
    tree.buildSnapshot().files.map((f) => f.rel),
    ['note.md'],
    'search never sees an attachment or a book'
  )
})

test('an epub is a tree file with its own kind and display name', () => {
  const tree = treeOf({ 'Book.epub': 1, 'UPPER.EPUB': 1, 'Mixed.EpUb': 1, 'note.md': 1 })
  assert.deepEqual([tree.nNotes, tree.nDirs], [1, 0])
  const b = blobOf(tree)
  const seen: [string, string][] = []
  for (let i = 0; i < b.n; i++) {
    if (!b.isBook(i)) continue
    seen.push([b.name(i), b.rel(i)])
    assert.equal(b.kind(i) & 0x06, 0, 'a book has no note-extension bits')
    assert.equal(b.kind(i) & KIND_BOOK, KIND_BOOK)
  }
  assert.deepEqual(seen.sort(), [
    ['Book', 'Book.epub'],
    ['Mixed', 'Mixed.EpUb'],
    ['UPPER', 'UPPER.EPUB'],
  ])
})

/* ── the blob ─────────────────────────────────────────────────────────────── */

test('treeblob v1 round-trips the fixture', () => {
  const tree = readTree(fixture())
  const b = blobOf(tree)
  assert.equal(BLOB_MAGIC, b.u32(0))
  assert.equal(BLOB_VERSION, b.u32(4))
  assert.equal(b.n, NOTES + FOLDERS, 'the root is not in the blob')
  assert.equal(b.sort, SORT_NAME_ASC)
  assert.equal(b.flags, 0)
  assert.equal(b.epoch, 1n)

  let dirs = 0
  let nameBytes = 0
  for (let i = 0; i < b.n; i++) {
    /* The page skips a closed folder by its subtree count, so the range
     * [i+1, i+subtree] must hold the node's descendants and nothing else. */
    const sub = b.subtree(i)
    const parent = b.parent(i)
    assert.ok(i + sub < b.n)
    assert.ok(parent < i, 'the parent has a lower index')
    for (let k = i + 1; k <= i + sub; k++) {
      let cur = b.parent(k)
      while (cur > i) cur = b.parent(cur)
      if (cur !== i) assert.fail(`${k} is in the range of ${i} but not below it`)
    }
    if (i + sub + 1 < b.n) {
      assert.ok(b.parent(i + sub + 1) < i, `the range of ${i} ends too early`)
    }
    if (parent >= 0) {
      assert.ok(b.isDir(parent), 'a parent is always a folder')
      assert.equal(b.depth(i), b.depth(parent) + 1)
    } else {
      assert.equal(b.depth(i), 0)
    }
    if (b.isDir(i)) {
      dirs += 1
      assert.equal(b.kind(i), KIND_DIR)
    } else {
      assert.equal(sub, 0, 'a file has no descendants')
      assert.equal(b.kind(i), 0, 'the fixture holds only `.md` files')
      assert.ok(!b.name(i).endsWith('.md'), 'display names')
    }
    nameBytes += b.nameBytes(i).length
  }
  assert.equal(dirs, FOLDERS)
  assert.equal(nameBytes, b.m, 'the names tile exactly')

  const rels = preorderRels(tree)
  assert.deepEqual(b.rels(), rels)
  for (const rel of rels) assert.equal(tree.relPath(found(tree, rel)), rel)
})

test('names are measured in bytes, whatever they are written in', () => {
  const tree = treeOf({
    '日本語': { 'é😀.md': 1, 'cafe\u0301.md': 1 },
    'Ünïcode.png': 1,
    '\ue000.MD': 1,
    '\u{10400}.epub': 1,
    'z.md': 1,
  })
  const b = blobOf(tree)
  assert.equal(b.nameOff(b.n), b.m)
  assert.deepEqual(b.rels(), preorderRels(tree))
})

test('an empty vault is a header and nothing else', () => {
  const b = blobOf(treeOf({}))
  assert.deepEqual([b.n, b.m, b.nameOff(0)], [0, 0, 0])
})

test('each truncation has its own bit, and the epoch is 64 bits wide', () => {
  const tree = treeOf({ 'a.md': 1 }, SORT_MTIME_DESC, 2 ** 32 + 5)
  assert.equal(blobOf(tree).flags, 0)
  tree.truncatedDepth = true
  assert.equal(blobOf(tree).flags, BLOB_TRUNCATED_DEPTH)
  tree.truncatedDepth = false
  tree.truncatedNodes = true
  assert.equal(blobOf(tree).flags, BLOB_TRUNCATED_NODES)
  tree.truncatedDepth = true
  assert.equal(blobOf(tree).flags, 3)
  assert.deepEqual([BLOB_TRUNCATED_NODES, BLOB_TRUNCATED_DEPTH], [1, 2])
  assert.equal(blobOf(tree).epoch, 4_294_967_301n)
  assert.equal(blobOf(tree).sort, SORT_MTIME_DESC)
})

test('the blob owns its whole buffer', () => {
  const blob = treeOf({ 'a.md': 1 }).encodeBlob()
  assert.equal(blob.byteOffset, 0)
  assert.equal(blob.byteLength, blob.buffer.byteLength)
})

/* The arrow beside a folder is drawn from the subtree count, not from the kind. */
test('an empty folder is a dir with no subtree', () => {
  const b = blobOf(treeOf({ Full: { 'n.md': 1 }, Empty: {} }))
  const row = (i: number): unknown[] => [b.name(i), b.isDir(i), b.subtree(i), b.depth(i)]
  assert.equal(b.n, 3)
  assert.deepEqual(row(0), ['Empty', true, 0, 0])
  assert.deepEqual(row(1), ['Full', true, 1, 0])
  assert.deepEqual(row(2), ['n', false, 0, 1])
})

/* A FOLDER called `Archive.md` breaks anything that strips by extension. */
test('display names strip md for files and never for folders', () => {
  const tree = treeOf({ 'Archive.md': { 'inner.MD': 1 }, 'plain.md': 1, 'book.EPUB': 1 })
  const b = blobOf(tree)
  assert.equal(b.name(0), 'Archive.md')
  assert.ok(b.isDir(0))
  assert.deepEqual([b.name(1), b.name(2), b.name(3)], ['inner', 'book', 'plain'])
  assert.equal(found(tree, 'Archive.md/inner.MD').name, 'inner.MD', 'the tree keeps real names')
  assert.equal(found(tree, 'book.EPUB').name, 'book.EPUB')
})

/* Rebuilding `Foo.MD` as `Foo.md` names a different file, so deleting one row
 * would trash the other. */
test('every blob row rebuilds to its own node whatever the extension case', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-tree-case-')))
  try {
    mkdirSync(join(root, 'Sub'))
    writeFileSync(join(root, 'Foo.MD'), 'foo')
    writeFileSync(join(root, 'x.Md'), 'x')
    writeFileSync(join(root, 'Sub/inner.mD'), 'inner')
    writeFileSync(join(root, 'plain.md'), 'plain')
    /* One file or two, by the volume; the round trip must hold either way. */
    writeFileSync(join(root, 'Dup.md'), 'lower')
    writeFileSync(join(root, 'Dup.MD'), 'upper')

    const tree = readTree(root)
    const b = blobOf(tree)
    const rebuilt = b.rels()
    assert.deepEqual(rebuilt, preorderRels(tree))
    assert.equal(new Set(rebuilt).size, rebuilt.length, 'two rows rebuild to one path')
    for (const [i, rel] of rebuilt.entries()) {
      assert.equal(tree.relPath(found(tree, rel)), rel)
      if (!b.isDir(i)) assert.ok(statSync(join(root, rel)).isFile(), rel)
    }
    for (const want of ['Foo.MD', 'x.Md', 'Sub/inner.mD', 'plain.md']) {
      assert.ok(rebuilt.includes(want), want)
    }
    const shown = Array.from({ length: b.n }, (_, i) => b.name(i))
    for (const want of ['Foo', 'x', 'inner']) assert.ok(shown.includes(want), want)
  } finally {
    rmSync(root, { recursive: true })
  }
})

/* ── paths ────────────────────────────────────────────────────────────────── */

test('path reconstruction matches the file system', () => {
  const root = fixture()
  const tree = readTree(root)
  const rels = preorderRels(tree)
  assert.equal(rels.length, NOTES + FOLDERS)
  assert.deepEqual([tree.nNotes, tree.nDirs, tree.nodeCount], [NOTES, FOLDERS, NOTES + FOLDERS])

  assert.equal(tree.relPath(tree.root), '')
  assert.equal(tree.absPath(tree.root), root)
  assert.equal(tree.resolve(''), tree.root)

  for (const rel of rels) {
    const node = found(tree, rel)
    const abs = tree.absPath(node)
    assert.equal(abs, join(root, rel))
    const st = lstatSync(abs)
    assert.equal(st.isDirectory(), node.kind === 'dir', rel)
    assert.ok(!st.isSymbolicLink())
  }
})

/* Resolving by the scanned entries is what keeps every command in the vault. */
test('a path resolves only to a scanned entry', () => {
  const tree = treeOf({ A: { B: { 'n.md': 1 } }, 'top.md': 1 })
  assert.equal(tree.relPath(found(tree, 'A/B/n.md')), 'A/B/n.md')
  for (const rel of [
    'nope.md',
    'top.md/child.md',
    'A/B/n.md/x',
    'A/nope/n.md',
    'a/B/n.md',
    'A//B',
    'A/',
    '/A',
    '.',
    '..',
    '../vault/top.md',
    'A/../top.md',
    '/etc/passwd',
  ]) {
    assert.equal(tree.resolve(rel), undefined, rel)
  }
})

test('resolveParent admits a new leaf but not a new directory', () => {
  const tree = treeOf({ Projects: { 'Old.md': 1 }, 'top.md': 1 })
  const at = (rel: string): [string, string] | undefined => {
    const r = tree.resolveParent(rel)
    return r && [tree.relPath(r.parent), r.name]
  }
  assert.deepEqual(at('Projects/New.md'), ['Projects', 'New.md'])
  assert.deepEqual(at('Top2.md'), ['', 'Top2.md'])
  assert.equal(at('Nope/New.md'), undefined)
  assert.equal(at('../New.md'), undefined)
  assert.equal(at('top.md/New.md'), undefined, 'a file is not a parent')
})

test('a vault at the file system root has no doubled separator', () => {
  const tree = new VaultTree('/', SORT_NAME_ASC, 1)
  const [node] = tree.addChildren(tree.root, [{ name: 'a.md', isDir: false, mtime: 0 }])
  assert.ok(node)
  assert.equal(tree.absPath(node), '/a.md')
  assert.equal(tree.absPath(tree.root), '/')
})

/* No path is stored, so a search over the vault rebuilds every one of them. */
test('path reconstruction is cheap enough for the snapshot build', () => {
  const tree = readTree(fixture())
  const nodes = [...tree.preorder()]
  assert.equal(nodes.length, NOTES + FOLDERS)
  const t = performance.now()
  let units = 0
  for (const node of nodes) units += tree.relPath(node).length
  const perPath = (performance.now() - t) / nodes.length
  assert.ok(units > 0)
  assert.ok(perPath < 0.02, `${(perPath * 1000).toFixed(1)} us per path is not a walk up the parents`)
})

/* ── the four sort orders ─────────────────────────────────────────────────── */

test('natCmp is natural, case-insensitive and total', () => {
  const before = (a: string, b: string, why?: string): void => {
    assert.ok(natCmp(a, b) < 0, `${a} < ${b} ${why ?? ''}`)
    assert.ok(natCmp(b, a) > 0, `${b} > ${a} ${why ?? ''}`)
  }
  before('Note 2.md', 'Note 10.md')
  before('a9', 'a10')
  before('a9', 'a010', 'leading zeros do not count')
  before('README', 'readme', 'equal without case, so the exact bytes decide')
  before('a01', 'a1', 'equal as numbers, so the exact bytes decide')
  before('a0', 'a00')
  before('x000', 'x1')
  assert.equal(natCmp('x', 'x'), 0)
  assert.equal(natCmp('', ''), 0)
  before('', 'a')
  /* Compared by length and digits, so no number is too long. */
  before(`n${'9'.repeat(400)}1`, `n${'9'.repeat(400)}2`)
  before(`n${'9'.repeat(400)}`, `n1${'0'.repeat(400)}`)
  before('apple.md', 'Zebra.md')
  before('\u65e5\u672c', '\u65e5\u672c\u8a9e')
  before('\u00c9a', '\u00e9b', 'an accented letter folds too')
  before('\u0130a', 'ib', 'only the first letter of a longer lower-case form counts')
  before('\uffff', '\u{10000}', 'by code point, not by UTF-16 unit')
  before('\u{10428}a', '\u{10400}b', 'letters outside the first plane fold too')
  before('a٣', 'a٤', 'only ASCII digits are numbers')
  before('a١٠', 'a٢')
})

/* A space sorts before a dot, so comparing whole file names puts the longer one
 * first, inside the other's extension. */
test('a longer name that starts with a shorter one’s stem sorts after it', () => {
  const want = ['Note 0212.md', 'Note 0212 a very long filename.md', 'Note 0213.md']
  const t = flat(['Note 0213.md', 'Note 0212 a very long filename.md', 'Note 0212.md'])
  assert.deepEqual(names(t), want)
  t.setSort(SORT_NAME_DESC, 2)
  assert.deepEqual(names(t), want.toReversed())
})

test('files sort by their basename and a tied stem falls to the on-disk name', () => {
  const want = [
    'a.md',
    'a.png',
    'b.md',
    'b.png',
    'c.md',
    'c.txt',
    'c.zip',
    'Note 0212.png',
    'Note 0212 a very long filename.png',
    'photo.png',
    'photo 2.png',
  ]
  const created = [
    'Note 0212 a very long filename.png',
    'Note 0212.png',
    'a.md',
    'a.png',
    'b.png',
    'b.md',
    'c.zip',
    'c.md',
    'c.txt',
    'photo 2.png',
    'photo.png',
  ]
  /* Both directions, so that a missing tie-break shows whatever the disk's order. */
  for (const order of [created, created.toReversed()]) {
    const t = flat(order)
    assert.deepEqual(names(t), want)
    t.setSort(SORT_NAME_DESC, 2)
    assert.deepEqual(names(t), want.toReversed(), 'the exact mirror, the tie-break included')
    t.setSort(SORT_NAME_ASC, 3)
    assert.deepEqual(names(t), want)
    assert.deepEqual(names(flat(order, 7_000, SORT_MTIME_DESC)), want)
    assert.deepEqual(names(flat(order, 7_000, SORT_MTIME_ASC)), want)
  }
})

test('a folder has no extension, so it sorts by its whole name', () => {
  const entries = (isDir: boolean): Entry[] =>
    ['v1.10', 'v1.9'].map((name) => ({ name, isDir, mtime: 1 }))
  const tree = new VaultTree('/vault', SORT_NAME_ASC, 1)
  tree.addChildren(tree.root, entries(true))
  assert.deepEqual(names(tree), ['v1.9', 'v1.10'])
  tree.addChildren(tree.root, entries(false))
  assert.deepEqual(names(tree), ['v1.10', 'v1.9'], 'two files with one stem')
})

test('the four sort orders and their stability', () => {
  const read = (): VaultTree => {
    const tree = new VaultTree('/vault', SORT_NAME_ASC, 1)
    tree.addChildren(tree.root, [
      { name: 'zeta', isDir: true, mtime: 4_000 },
      { name: 'Note 10.md', isDir: false, mtime: 3_000 },
      { name: 'Alpha', isDir: true, mtime: 5_000 },
      { name: 'Note 2.md', isDir: false, mtime: 1_000 },
      { name: 'apple.md', isDir: false, mtime: 2_000 },
    ])
    return tree
  }
  const t = read()
  assert.deepEqual(names(t), ['Alpha', 'zeta', 'apple.md', 'Note 2.md', 'Note 10.md'])

  t.setSort(SORT_NAME_DESC, 2)
  assert.deepEqual(names(t), ['zeta', 'Alpha', 'Note 10.md', 'Note 2.md', 'apple.md'])
  assert.equal(t.epoch, 2)

  /* Folders stay first, in the order of their own times. */
  t.setSort(SORT_MTIME_DESC, 3)
  assert.deepEqual(names(t), ['Alpha', 'zeta', 'Note 10.md', 'apple.md', 'Note 2.md'])
  t.setSort(SORT_MTIME_ASC, 4)
  assert.deepEqual(names(t), ['zeta', 'Alpha', 'Note 2.md', 'apple.md', 'Note 10.md'])

  t.setSort(SORT_NAME_ASC, 5)
  assert.deepEqual(names(t), names(read()), 'a re-sort agrees with the first sort')

  /* A new epoch makes the page rebuild its whole tree. */
  t.setSort(SORT_NAME_ASC, 99)
  assert.equal(t.epoch, 5)

  for (const mode of [SORT_NAME_ASC, SORT_NAME_DESC, SORT_MTIME_DESC, SORT_MTIME_ASC] as const) {
    t.setSort(mode, t.epoch + 1)
    const b = blobOf(t)
    assert.equal(b.sort, mode)
    assert.deepEqual(b.rels(), names(t), `mode ${mode}`)
  }
})

test('setSort reaches every folder', () => {
  const t = treeOf({ A: { B: { '1.md': 1, '2.md': 2 }, 'x.md': 1, 'y.md': 2 }, 'z.md': 1 })
  t.setSort(SORT_NAME_DESC, 2)
  assert.deepEqual(preorderRels(t), [
    'A',
    'A/B',
    'A/B/2.md',
    'A/B/1.md',
    'A/y.md',
    'A/x.md',
    'z.md',
  ])
  assert.deepEqual(
    [...t.preorder()].map((n) => t.relPath(n)),
    preorderRels(t)
  )
})

/* A checkout or an unzip gives many notes one time; without a tie-break the tree
 * would change its order on every refresh. */
test('time modes are stable across rescans', () => {
  const sorted = Array.from({ length: 40 }, (_, i) => `n${String(i).padStart(2, '0')}.md`)
  const shuffled = sorted.map((_, i) => sorted[(i * 7) % 40] as string)
  assert.equal(new Set(shuffled).size, 40)
  assert.notDeepEqual(shuffled, sorted)
  for (const mode of [SORT_MTIME_DESC, SORT_MTIME_ASC] as const) {
    for (const order of [sorted, sorted.toReversed(), shuffled]) {
      const t = flat(order, 1_700_000_000)
      t.setSort(mode, 2)
      assert.deepEqual(names(t), sorted, 'the names decide, ascending in both time modes')
    }
  }
})

test('sort mode wire values are 0 to 3', () => {
  assert.deepEqual([SORT_NAME_ASC, SORT_NAME_DESC, SORT_MTIME_DESC, SORT_MTIME_ASC], [0, 1, 2, 3])
  for (const v of [0, 1, 2, 3]) assert.equal(sortFrom(v), v)
  /* Never a silent fallback to the first mode. */
  for (const v of [4, 255, -1, 1.5, Number.NaN, '1', true, null, undefined]) {
    assert.equal(sortFrom(v), undefined, String(v))
  }
})

/* ── a volume that folds case ─────────────────────────────────────────────── */

test(
  'apfs case collision produces one node and a byte-exact lookup',
  { skip: process.platform === 'linux' && 'needs a case-insensitive APFS volume' },
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-tree-apfs-')))
    try {
      writeFileSync(join(root, 'notes.md'), 'the user’s note\n')
      const lower = statSync(join(root, 'notes.md'), { bigint: true })
      const upper = statSync(join(root, 'NOTES.md'), { bigint: true })
      assert.deepEqual([lower.dev, lower.ino], [upper.dev, upper.ino])

      const tree = readTree(root)
      assert.deepEqual([tree.nNotes, tree.nodeCount], [1, 1])
      assert.ok(tree.resolve('notes.md'))
      /* So a rename cannot ask the tree whether the new name is taken. */
      assert.equal(tree.resolve('NOTES.md'), undefined)

      writeFileSync(join(root, 'NOTES.md'), 'clobbered\n')
      const again = readTree(root)
      assert.equal(again.nodeCount, 1)
      assert.equal(found(again, 'notes.md').name, 'notes.md', 'the spelling is kept')
      assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), 'clobbered\n')
    } finally {
      rmSync(root, { recursive: true })
    }
  }
)

/* ── the snapshot ─────────────────────────────────────────────────────────── */

test('the snapshot holds the notes only, in the blob’s order', () => {
  const tree = treeOf({
    A: { 'deep.md': 1_700_000_001, 'pic.png': 1 },
    'dir.md': {},
    'top.md': 2,
    'book.epub': 1,
  })
  assert.deepEqual(tree.buildSnapshot(), {
    root: '/vault',
    files: [
      { rel: 'A/deep.md', mtimeMs: 1_700_000_001_000 },
      { rel: 'top.md', mtimeMs: 2_000 },
    ],
    epoch: 1,
  })
  assert.equal(blobOf(tree).n, 6)

  const first = tree.buildSnapshot()
  tree.epoch = 2
  assert.equal(tree.buildSnapshot().epoch, 2)
  assert.equal(first.epoch, 1, 'a snapshot in use does not change')
})
