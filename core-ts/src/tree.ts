/* The scanned vault: what exists, in what order, and the blob the page decodes
 * (CONTRACT §3.2; `src/treeblob.ts` is the decoder). */

import {
  baseName,
  compareUtf8,
  displayName,
  epubExtCase,
  fileStem,
  isEpub,
  isMd,
  mdExtCase,
  parentRel,
} from './path.ts'

/** The numbers are the wire's and `state.json`'s. */
export const SORT_NAME_ASC = 0
export const SORT_NAME_DESC = 1
export const SORT_MTIME_DESC = 2
export const SORT_MTIME_ASC = 3
export type Sort = 0 | 1 | 2 | 3

export function sortFrom(v: unknown): Sort | undefined {
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined
}

export type NodeKind = 'dir' | 'note' | 'book' | 'attachment'

export interface TreeNode {
  /** The real file name, never the display name. */
  readonly name: string
  readonly kind: NodeKind
  /** What it sorts by: a folder's whole name, a file's without its extension. */
  readonly sortName: string
  readonly parent: TreeNode | null
  /** The root is 0. */
  readonly depth: number
  /** Unix seconds; 0 when the stat failed. */
  mtime: number
  children: TreeNode[]
}

/** One directory entry as the walk reads it. */
export interface Entry {
  name: string
  isDir: boolean
  mtime: number
}

function kindOf(name: string, isDir: boolean): NodeKind {
  if (isDir) return 'dir'
  if (isMd(name)) return 'note'
  return isEpub(name) ? 'book' : 'attachment'
}

const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39

/** Natural order: runs of digits compare as numbers, everything else by its
 *  lower-case letter, and the exact name breaks a tie. */
export function natCmp(a: string, b: string): number {
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const x = a.charCodeAt(i)
    const y = b.charCodeAt(j)
    if (isDigit(x) && isDigit(y)) {
      const si = i
      const sj = j
      while (i < a.length && isDigit(a.charCodeAt(i))) i += 1
      while (j < b.length && isDigit(b.charCodeAt(j))) j += 1
      const da = stripZeros(a.slice(si, i))
      const db = stripZeros(b.slice(sj, j))
      if (da.length !== db.length) return da.length < db.length ? -1 : 1
      if (da !== db) return da < db ? -1 : 1
      continue
    }
    const ca = a.codePointAt(i) as number
    const cb = b.codePointAt(j) as number
    i += ca > 0xffff ? 2 : 1
    j += cb > 0xffff ? 2 : 1
    if (ca === cb) continue
    const fa = foldChar(ca)
    const fb = foldChar(cb)
    if (fa !== fb) return fa < fb ? -1 : 1
  }
  if (i < a.length) return 1
  if (j < b.length) return -1
  return compareUtf8(a, b)
}

/** Keeps one digit of an all-zero run. */
function stripZeros(run: string): string {
  let k = 0
  while (k + 1 < run.length && run.charCodeAt(k) === 0x30) k += 1
  return run.slice(k)
}

/** The first code point of the lower-case form. */
function foldChar(c: number): number {
  if (c < 0x80) return c >= 0x41 && c <= 0x5a ? c + 0x20 : c
  return String.fromCodePoint(c).toLowerCase().codePointAt(0) as number
}

/** Folders first in every mode. */
function compareNodes(mode: Sort, a: TreeNode, b: TreeNode): number {
  const aDir = a.kind === 'dir'
  if (aDir !== (b.kind === 'dir')) return aDir ? -1 : 1
  const byName = (): number => natCmp(a.sortName, b.sortName) || compareUtf8(a.name, b.name)
  switch (mode) {
    case SORT_NAME_ASC:
      return byName()
    case SORT_NAME_DESC:
      return -byName()
    case SORT_MTIME_DESC:
      return b.mtime - a.mtime || byName()
    case SORT_MTIME_ASC:
      return a.mtime - b.mtime || byName()
  }
}

/** One note as search and the secret-file check see it. */
export interface NoteEntry {
  rel: string
  mtimeMs: number
}

export interface VaultSnapshot {
  root: string
  files: NoteEntry[]
  epoch: number
}

export class VaultTree {
  readonly rootPath: string
  readonly root: TreeNode
  sort: Sort
  epoch: number
  nNotes = 0
  nDirs = 0
  /** Everything but the root. */
  nodeCount = 0
  truncatedNodes = false
  truncatedDepth = false

  constructor(rootPath: string, sort: Sort, epoch: number) {
    this.rootPath = rootPath
    this.sort = sort
    this.epoch = epoch
    this.root = {
      name: '',
      kind: 'dir',
      sortName: '',
      parent: null,
      depth: 0,
      mtime: 0,
      children: [],
    }
  }

  /** Sorted here, once, as each directory is read. */
  addChildren(parent: TreeNode, entries: readonly Entry[]): TreeNode[] {
    const nodes = entries.map((e): TreeNode => {
      const kind = kindOf(e.name, e.isDir)
      if (kind === 'dir') this.nDirs += 1
      else if (kind === 'note') this.nNotes += 1
      return {
        name: e.name,
        kind,
        sortName: e.isDir ? e.name : fileStem(e.name),
        parent,
        depth: parent.depth + 1,
        mtime: e.mtime,
        children: [],
      }
    })
    nodes.sort((a, b) => compareNodes(this.sort, a, b))
    this.nodeCount += nodes.length
    parent.children = nodes
    return nodes
  }

  relPath(node: TreeNode): string {
    const parts: string[] = []
    for (let n = node; n.parent !== null; n = n.parent) parts.push(n.name)
    return parts.reverse().join('/')
  }

  absPath(node: TreeNode): string {
    const rel = this.relPath(node)
    if (rel === '') return this.rootPath
    return this.rootPath.endsWith('/') ? this.rootPath + rel : `${this.rootPath}/${rel}`
  }

  /** The traversal guard: a path resolves only by matching scanned entries, so
   *  it cannot leave the vault. `''` is the root. */
  resolve(rel: string): TreeNode | undefined {
    let cur: TreeNode | undefined = this.root
    if (rel === '') return cur
    for (const comp of rel.split('/')) {
      if (cur?.kind !== 'dir') return undefined
      cur = cur.children.find((c) => c.name === comp)
    }
    return cur
  }

  /** The folder an entry would live in; the entry itself need not exist. */
  resolveParent(rel: string): { parent: TreeNode; name: string } | undefined {
    const parent = this.resolve(parentRel(rel))
    return parent?.kind === 'dir' ? { parent, name: baseName(rel) } : undefined
  }

  /** A no-op, epoch included, when the mode does not change. */
  setSort(mode: Sort, epoch: number): void {
    if (this.sort === mode) return
    this.sort = mode
    const queue = [this.root]
    for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
      dir.children.sort((a, b) => compareNodes(mode, a, b))
      for (const c of dir.children) if (c.kind === 'dir') queue.push(c)
    }
    this.epoch = epoch
  }

  /** Every entry but the root, parents before children, in display order. */
  *preorder(): Generator<TreeNode> {
    const stack = this.root.children.toReversed()
    for (let n = stack.pop(); n !== undefined; n = stack.pop()) {
      yield n
      for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i] as TreeNode)
    }
  }

  /** TreeBlob v1. Little-endian, in a buffer of its own. */
  encodeBlob(): Uint8Array {
    const order = [...this.preorder()]
    const n = order.length
    const indexOf = new Map<TreeNode, number>()
    order.forEach((node, i) => indexOf.set(node, i))
    const names = order.map((node) => displayName(node.name, node.kind === 'dir'))
    const text = Buffer.from(names.join(''))

    const out = new Uint8Array(BLOB_HEADER + 14 * n + text.length)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, BLOB_MAGIC, true)
    dv.setUint32(4, BLOB_VERSION, true)
    dv.setUint32(8, n, true)
    dv.setUint32(12, text.length, true)
    dv.setUint32(16, this.sort, true)
    const flags =
      (this.truncatedNodes ? BLOB_TRUNCATED_NODES : 0) |
      (this.truncatedDepth ? BLOB_TRUNCATED_DEPTH : 0)
    dv.setUint32(20, flags, true)
    dv.setBigUint64(24, BigInt(this.epoch), true)

    const subtreeAt = 32
    const parentAt = subtreeAt + 4 * n
    const nameOffAt = parentAt + 4 * n
    const depthAt = nameOffAt + 4 * (n + 1)
    const kindAt = depthAt + n
    const subtree = new Uint32Array(n)
    let nameOff = 0
    order.forEach((node, i) => {
      const parent = node.parent === this.root ? -1 : (indexOf.get(node.parent as TreeNode) as number)
      dv.setInt32(parentAt + 4 * i, parent, true)
      dv.setUint32(nameOffAt + 4 * i, nameOff, true)
      nameOff += Buffer.byteLength(names[i] as string)
      out[depthAt + i] = node.depth - 1
      out[kindAt + i] = blobKind(node)
    })
    dv.setUint32(nameOffAt + 4 * n, nameOff, true)
    /* Children come after their parent, so backwards adds up whole subtrees. */
    for (let i = n - 1; i >= 0; i--) {
      const parent = dv.getInt32(parentAt + 4 * i, true)
      const own = subtree[i] as number
      if (parent >= 0) subtree[parent] = (subtree[parent] as number) + own + 1
      dv.setUint32(subtreeAt + 4 * i, own, true)
    }
    out.set(text, kindAt + n)
    return out
  }

  /** The markdown notes, in display order. */
  buildSnapshot(): VaultSnapshot {
    const files: NoteEntry[] = []
    for (const node of this.preorder()) {
      if (node.kind === 'note') files.push({ rel: this.relPath(node), mtimeMs: node.mtime * 1000 })
    }
    return { root: this.rootPath, files, epoch: this.epoch }
  }
}

export const BLOB_MAGIC = 0x3142_544e
export const BLOB_VERSION = 1
/** Fixed fields plus the one extra name offset. */
export const BLOB_HEADER = 36
export const BLOB_TRUNCATED_NODES = 1
export const BLOB_TRUNCATED_DEPTH = 2
export const KIND_DIR = 1
export const KIND_BOOK = 1 << 3
export const KIND_ATTACHMENT = 1 << 7

function blobKind(node: TreeNode): number {
  switch (node.kind) {
    case 'dir':
      return KIND_DIR
    case 'book':
      return KIND_BOOK | (epubExtCase(node.name) << 4)
    case 'attachment':
      return KIND_ATTACHMENT
    case 'note':
      return mdExtCase(node.name) << 1
  }
}
