/* An open vault: its tree, and what is worked out from the tree only when
 * somebody asks (CONTRACT §4.2, §1.5). */

import { basename, join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'

import type { VaultInfo } from '../../src/ipc-types.ts'
import { closeQuietly } from './error.ts'
import { openRegular } from './read.ts'
import { sweepTemps, walkVault } from './scan.ts'
import { readSecretVerdict } from './secret-head.ts'
import { dropLeftBehind, recoverRenameTmps } from './temp-names.ts'
import type { NoteEntry, Sort, VaultSnapshot, VaultTree } from './tree.ts'

/** How long the look for the secret notes keeps the thread at a time. */
const LOOK_MS = 20

interface Verdict {
  mtimeMs: number
  secret: boolean
}

export class Vault {
  /** Replaced as a whole when the vault is read again. */
  tree: VaultTree
  #snapshot: VaultSnapshot | undefined
  /** Verdicts by path, each with the note's time when it was read, so that only
   *  a note that changed is opened again. */
  #secrets = new Map<string, Verdict>()

  constructor(tree: VaultTree) {
    this.tree = tree
  }

  get root(): string {
    return this.tree.rootPath
  }

  /** Built on the first call after the epoch moved. The old one is never
   *  changed: a search may still be reading it. */
  snapshot(): VaultSnapshot {
    if (this.#snapshot?.epoch !== this.tree.epoch) this.#snapshot = this.tree.buildSnapshot()
    return this.#snapshot
  }

  /** The notes marked `cairn-type: secrets`, in display order. Only for the mark
   *  in the tree: the viewer and search look for themselves.
   *
   *  The first look opens every note, which takes minutes on a slow disk, and no
   *  save may wait for that. So this command, and no other, lets the next ones run
   *  in between. Whatever they change, the answer is right for the tree of the
   *  moment it is given: a verdict is read and kept in one go, and a note without
   *  one is looked at before the end. */
  async secretNotes(isOpen: () => boolean = () => true): Promise<string[]> {
    const unreadable = new Set<string>()
    const isDone = ({ rel, mtimeMs }: NoteEntry): boolean =>
      this.#secrets.get(rel)?.mtimeMs === mtimeMs || unreadable.has(rel)
    let since = performance.now()
    for (;;) {
      const { root, files } = this.snapshot()
      const left = isOpen() ? files.filter((note) => !isDone(note)) : []
      if (left.length === 0) return this.#marked(files)
      for (const note of left) {
        if (isDone(note)) continue // by another look, meanwhile
        const secret = isSecretFile(join(root, note.rel))
        if (secret === undefined) {
          this.#secrets.delete(note.rel)
          unreadable.add(note.rel)
        } else this.#secrets.set(note.rel, { mtimeMs: note.mtimeMs, secret })
        if (performance.now() - since < LOOK_MS) continue
        await nextTurn()
        if (!isOpen()) break
        since = performance.now()
      }
    }
  }

  /** And forgets the paths that are gone. */
  #marked(files: readonly NoteEntry[]): string[] {
    const next = new Map<string, Verdict>()
    for (const { rel } of files) {
      const verdict = this.#secrets.get(rel)
      if (verdict !== undefined) next.set(rel, verdict)
    }
    this.#secrets = next
    return [...next].filter(([, verdict]) => verdict.secret).map(([rel]) => rel)
  }

  /** After a save: the tree's time is in whole seconds, so a second write within
   *  one second would keep the old verdict. */
  invalidateSecret(rel: string): void {
    this.#secrets.delete(rel)
  }
}

function isSecretFile(abs: string): boolean | undefined {
  let fd: number
  try {
    fd = openRegular(abs).fd
  } catch {
    return undefined
  }
  try {
    return readSecretVerdict(fd)
  } finally {
    closeQuietly(fd)
  }
}

/** Interrupted renames are finished first, so the walk sees those notes under
 *  their own names. `swept` is how many leftovers were deleted. */
export function openAt(
  root: string,
  sort: Sort,
  epoch: number
): { vault: Vault; swept: number } {
  recoverRenameTmps(root)
  dropLeftBehind(root)
  const { tree, sweep } = walkVault(root, sort, epoch)
  return { vault: new Vault(tree), swept: sweepTemps(sweep) }
}

/** `root` here is also the vault's key in `state.json`. */
export function vaultInfo(
  vault: Vault,
  view: Pick<VaultInfo, 'lastNote' | 'watching' | 'expanded' | 'scrollTop' | 'bookmarks'>
): VaultInfo {
  const { tree } = vault
  return {
    root: tree.rootPath,
    name: basename(tree.rootPath) || tree.rootPath,
    nNotes: tree.nNotes,
    nDirs: tree.nDirs,
    sort: tree.sort,
    epoch: tree.epoch,
    lastNote: view.lastNote,
    expanded: view.expanded,
    scrollTop: view.scrollTop,
    bookmarks: view.bookmarks,
    watching: view.watching,
    truncated: tree.truncatedNodes,
    truncatedDepth: tree.truncatedDepth,
  }
}
