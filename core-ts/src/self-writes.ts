/* Which changes on disk are this app's own (CONTRACT §3.5). The watcher drops an
 * event whose file still carries a fingerprint recorded here. */

import { lstatSync } from 'node:fs'
import type { BigIntStats } from 'node:fs'

/** How many are held; the oldest goes first. Events are only read between
 *  commands, so this must hold everything a burst of commands records. */
export const SELF_WRITE_CAP = 64
export const SELF_WRITE_TTL_MS = 5_000

/** Nanoseconds, so a genuine edit in the same second as our own write is still
 *  seen. 0 for a pre-1970 file. */
export function mtimeNs(st: BigIntStats): bigint {
  return st.mtimeNs < 0n ? 0n : st.mtimeNs
}

/** Whole milliseconds since 1970, truncated toward zero; negative before it. */
export function mtimeMs(st: BigIntStats): number {
  return Number(st.mtimeNs / 1_000_000n)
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

interface Fingerprint {
  mtimeNs: bigint
  size: bigint
}

/** `undefined` when nothing is there. */
function fingerprint(st: BigIntStats | undefined): Fingerprint | undefined {
  return st === undefined ? undefined : { mtimeNs: mtimeNs(st), size: st.size }
}

const equal = (a: Fingerprint | undefined, b: Fingerprint | undefined): boolean =>
  a?.mtimeNs === b?.mtimeNs && a?.size === b?.size

/** What one path was just after we changed it. */
interface SelfWrite {
  abs: string
  left: Fingerprint | undefined
  deadline: number
}

export class SelfWrites {
  #entries: SelfWrite[] = []
  readonly #now: () => number

  constructor(now: () => number = () => performance.now()) {
    this.#now = now
  }

  get size(): number {
    return this.#entries.length
  }

  /** From the metadata AFTER the operation. */
  recordExisting(abs: string, st: BigIntStats): void {
    this.#record(abs, st)
  }

  recordRemoved(abs: string): void {
    this.#record(abs, undefined)
  }

  /** An expired entry goes only once the disk has moved on from it: a sync
   *  client's attribute change can arrive long after the save. */
  #record(abs: string, st: BigIntStats | undefined): void {
    const now = this.#now()
    const left = fingerprint(st)
    this.#entries = this.#entries.filter(
      (e) => !(e.abs === abs && equal(e.left, left)) && (e.deadline > now || stillOnDisk(e))
    )
    while (this.#entries.length >= SELF_WRITE_CAP) this.#entries.shift()
    this.#entries.push({ abs, left, deadline: now + SELF_WRITE_TTL_MS })
  }

  /** Is this what we made of `abs` ourselves? `st` is how it is NOW.
   *
   *  The entry stays after a match: one save raises several events, all with the
   *  same fingerprint. But a path that went away or came back since is out of our
   *  hands, and what was recorded before that is dropped: a move out of the vault
   *  and back keeps the time and the size, and would pass for our old save. */
  matches(abs: string, st: BigIntStats | undefined): boolean {
    const now = fingerprint(st)
    this.#entries = this.#entries.filter(
      (e) => e.abs !== abs || (e.left === undefined) === (now === undefined)
    )
    return this.#entries.some((e) => e.abs === abs && equal(e.left, now))
  }
}

function stillOnDisk(e: SelfWrite): boolean {
  return equal(e.left, fingerprint(lstatOrUndefined(e.abs)))
}
