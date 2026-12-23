/* An open vault: its tree, and what is worked out from the tree only when
 * somebody asks (CONTRACT §4.2, §1.5). */

import { closeSync } from 'node:fs'
import { basename, join } from 'node:path'

import type { VaultInfo } from '../../src/ipc-types.ts'
import { openRegular } from './read.ts'
import { sweepTemps, walkVault } from './scan.ts'
import { readSecretVerdict } from './secret-head.ts'
import { recoverRenameTmps } from './temp-names.ts'
import type { Sort, VaultSnapshot, VaultTree } from './tree.ts'

export class Vault {
  /** Replaced as a whole when the vault is read again. */
  tree: VaultTree
  #snapshot: VaultSnapshot | undefined
  /** Verdicts by path, each with the note's time when it was read, so that only
   *  a note that changed is opened again. */
  #secrets = new Map<string, { mtimeMs: number; secret: boolean }>()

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
   *  in the tree: the viewer and search look for themselves. */
  secretNotes(): string[] {
    const { root, files } = this.snapshot()
    /* A new map each time, so the paths that are gone fall out. */
    const next = new Map<string, { mtimeMs: number; secret: boolean }>()
    for (const { rel, mtimeMs } of files) {
      const known = this.#secrets.get(rel)
      const secret = known?.mtimeMs === mtimeMs ? known.secret : isSecretFile(join(root, rel))
      /* Not remembered when it could not be read, so the next call tries again. */
      if (secret !== undefined) next.set(rel, { mtimeMs, secret })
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
    closeSync(fd)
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
