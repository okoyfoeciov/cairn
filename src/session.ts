/**
 * src/session.ts
 * Owner: 01.  Spec: CONTRACT.md §4.3, §7.3 case 8.
 *
 * Which vault is open, and whether it is lost.  Everything here is a cache of
 * what the core owns.  Only `main.ts` calls the three writers; no other module
 * keeps a copy of the root.
 */

import { messageOf } from './inline-edit'
import type { VaultInfo } from './ipc'

let vault: VaultInfo | null = null
/** §7.3 case 8.  Non-null while `nc://vault-lost` is outstanding: the tree is
 *  frozen, the buffer is read-only, and no mutation may be attempted. */
let lost: string | null = null

export const vaultInfo = (): VaultInfo | null => vault
export const vaultRoot = (): string | null => vault?.root ?? null
export const isLost = (): boolean => lost !== null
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
}

/** Take this before an `await` and ask it after: is the same vault still open?
 *  A vault that is merely LOST is the same vault; it still shows its tree. */
export function sameVault(): () => boolean {
  const root = vaultRoot()
  return () => vaultRoot() === root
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
