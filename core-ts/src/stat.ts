/* What the disk says about one path, in the forms the rest of the core asks for. */

import { lstatSync, statSync } from 'node:fs'
import type { BigIntStats } from 'node:fs'

/** Whole milliseconds since 1970, truncated toward zero; negative before it. */
export function mtimeMs(st: BigIntStats): number {
  return Number(st.mtimeNs / 1_000_000n)
}

const MAX_U32 = 0xffff_ffff

/** The time that the tree keeps of a file: 0 before 1970, and never more than
 *  32 bits. */
export function unixSeconds(ms: number): number {
  return Math.min(Math.max(Math.floor(ms / 1000), 0), MAX_U32)
}

/** `undefined` when nothing is there, or when the disk cannot say. */
export function lstatOrUndefined(abs: string): BigIntStats | undefined {
  try {
    return lstatSync(abs, { bigint: true })
  } catch {
    return undefined
  }
}

/** `undefined` only when nothing is there. For a name that is about to be used: a
 *  rename replaces what has it, so a disk that cannot say is an error. */
export function lstatIfAny(abs: string): BigIntStats | undefined {
  return lstatSync(abs, { bigint: true, throwIfNoEntry: false })
}

/** Follows a symlink. Whatever else is wrong with it, it is no folder to work in. */
export function isFolder(abs: string): boolean {
  try {
    return statSync(abs).isDirectory()
  } catch {
    return false
  }
}

/** Which file it is, whatever its path. */
export type FileId = Pick<BigIntStats, 'dev' | 'ino'>

export function sameFile(a: FileId, b: FileId): boolean {
  return a.dev === b.dev && a.ino === b.ino
}
