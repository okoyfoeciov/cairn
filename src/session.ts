/**
 * src/session.ts
 * Owner: 01.  Spec: CONTRACT.md §4.3, §7.3 case 8.
 *
 * Which vault is open, and whether it is lost.  Everything here is a cache of
 * what the core owns.  Only `main.ts` calls the four writers; no other module
 * keeps a copy of the root.
 */

import { messageOf } from './inline-edit'
import type { VaultInfo } from './ipc'

let vault: VaultInfo | null = null
/** §7.3 case 8.  Non-null while `nc://vault-lost` is outstanding: the tree is
 *  frozen, the buffer is read-only, and no mutation may be attempted. */
let lost: string | null = null
/** From the release of a vault until the tree of the next one is drawn, or until
 *  that one fails to open.  The old tree is still on screen, and a path in it must
 *  not open in the next vault. */
let switching = false
/** Before and after a release that follows a failed switch, the root is `null`. */
let releases = 0

export const vaultInfo = (): VaultInfo | null => vault
export const vaultRoot = (): string | null => vault?.root ?? null
export const isLost = (): boolean => lost !== null
export const isSwitching = (): boolean => switching
/** No change to a file may start from the tree on screen: its vault is lost, or it
 *  is the tree of a vault that has closed. */
export const isFrozen = (): boolean => lost !== null || switching
/** The root of the vault that is lost.  It outlives `vaultReleased()`: only the
 *  next vault that opens ends the loss. */
export const lostRoot = (): string | null => lost

export function vaultApplied(info: VaultInfo): void {
  vault = info
  lost = null
}

export function vaultLost(root: string): void {
  lost = root
}

export function vaultReleased(): void {
  vault = null
  switching = true
  ++releases
}

/** The next vault has its tree, or did not open.  After a failure the core may well
 *  still have the vault before it, so the old tree goes on opening documents. */
export function switchEnded(): void {
  switching = false
}

/** Take this before an `await` and ask it after: is the same vault still open?
 *  A vault that is merely LOST is the same vault; it still shows its tree. */
export function sameVault(): () => boolean {
  const root = vaultRoot()
  const seen = releases
  return () => vaultRoot() === root && releases === seen
}

/** `sameVault`, and not lost either: may a path from before the `await` still
 *  be acted on? */
export function stillIn(): () => boolean {
  const same = sameVault()
  return () => same() && lost === null
}

/** Where a failure with no place of its own on screen goes.  §7.3 gives every
 *  one the user must see its own bar, message or dialog; the shipped window has
 *  no error console, and this is not one. */
export function reportError(err: unknown, context: string): void {
  console.error('cairn[' + context + ']:', messageOf(err))
}
