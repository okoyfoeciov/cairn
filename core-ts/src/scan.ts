/* The vault walk (CONTRACT §3.3, §3.6; §7.3 cases 1 and 12). Breadth first and
 * never recursive, so a very deep tree cannot exhaust the stack. */

import { isUtf8 } from 'node:buffer'
import { lstatSync, readdirSync, statSync } from 'node:fs'
import type { BigIntStats, Dirent } from 'node:fs'
import { join } from 'node:path'

import { VaultError } from './error.ts'
import { lstatOrUndefined } from './self-writes.ts'
import { parseTempPid, sweepTemp } from './temp-names.ts'
import { VaultTree } from './tree.ts'
import type { Entry, Sort, TreeNode } from './tree.ts'

/** Past this the walk stops, and the tree already read is kept. */
export const MAX_NODES = 50_000
/** A folder this deep is listed, but not what is in it. The blob has one byte
 *  for the depth. */
export const MAX_DEPTH = 255

const MAX_U32 = 0xffff_ffff

/** `sweep` is every leftover temporary file seen on the way: looking for them
 *  separately would be a second walk. */
export function walkVault(
  root: string,
  sort: Sort,
  epoch: number
): { tree: VaultTree; sweep: string[] } {
  if (!statRoot(root).isDirectory()) throw VaultError.notADirectory(root)

  const tree = new VaultTree(root, sort, epoch)
  const sweep: string[] = []
  const queue: { node: TreeNode; abs: string }[] = [{ node: tree.root, abs: root }]
  /* The queue grows while it is read. */
  for (const { node, abs } of queue) {
    if (tree.nodeCount >= MAX_NODES) {
      tree.truncatedNodes = true
      break
    }
    let names: string[]
    try {
      names = readNames(abs)
    } catch (e) {
      /* One unreadable folder must not hide the rest of the vault. */
      if (node === tree.root) throw VaultError.fromIo(root, e)
      continue
    }
    const entries = readEntries(abs, names, sweep)
    if (entries.length === 0) continue

    /* Only now, so that an empty folder at the limit does not claim that
     * something is hidden. */
    if (node.depth === MAX_DEPTH) {
      tree.truncatedDepth = true
      continue
    }
    const room = MAX_NODES - tree.nodeCount
    if (entries.length > room) {
      entries.length = room
      tree.truncatedNodes = true
    }
    for (const child of tree.addChildren(node, entries)) {
      if (child.kind === 'dir') queue.push({ node: child, abs: join(abs, child.name) })
    }
  }
  return { tree, sweep }
}

/** Delete the leftovers the rule allows, and say how many went. */
export function sweepTemps(list: readonly string[]): number {
  return list.filter((abs) => sweepTemp(abs)).length
}

/** Follows a symlink: the vault itself may be one. */
function statRoot(root: string): BigIntStats {
  try {
    return statSync(root, { bigint: true })
  } catch (e) {
    throw VaultError.fromIo(root, e)
  }
}

/** The names in a folder, without the ones that are not UTF-8: no path could
 *  open those. Node turns their bad bytes into U+FFFD, which is also a character
 *  a real name may hold, so only the bytes can tell. */
export function readNames(dir: string): string[] {
  const names = readdirSync(dir)
  if (!names.some((name) => name.includes('\ufffd'))) return names
  return readdirSync(dir, { encoding: 'buffer' })
    .filter((raw) => isUtf8(raw))
    .map((raw) => raw.toString('utf8'))
}

/** §3.6: folders and regular files. Never a symlink, so the walk cannot loop or
 *  leave the vault; never a FIFO, socket or device, because opening a FIFO waits
 *  for a writer; never a dot-name, which covers `.obsidian`, `.git`, `.trash` and
 *  our own temporary files. */
function readEntries(dir: string, names: readonly string[], sweep: string[]): Entry[] {
  const entries: Entry[] = []
  let listing: Map<string, Dirent> | undefined
  for (const name of names) {
    const abs = join(dir, name)
    if (name.startsWith('.')) {
      if (parseTempPid(name) !== undefined && lstatOrUndefined(abs)?.isSymbolicLink() === false) {
        sweep.push(abs)
      }
      continue
    }
    let st: BigIntStats | undefined
    try {
      st = lstatSync(abs, { bigint: true, throwIfNoEntry: false })
      if (st === undefined) continue
    } catch {
      /* A folder that may be listed but not entered still shows what it holds. */
      listing ??= readListing(dir)
    }
    const type = st ?? listing?.get(name)
    if (type === undefined || !(type.isDirectory() || type.isFile())) continue
    entries.push({ name, isDir: type.isDirectory(), mtime: st === undefined ? 0 : unixSeconds(st) })
  }
  return entries
}

function readListing(dir: string): Map<string, Dirent> {
  try {
    return new Map(readdirSync(dir, { withFileTypes: true }).map((d) => [d.name, d]))
  } catch {
    return new Map()
  }
}

function unixSeconds(st: BigIntStats): number {
  return Math.min(Math.max(Number(st.mtimeNs / 1_000_000_000n), 0), MAX_U32)
}
