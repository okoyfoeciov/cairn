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

/** `undefined` when nothing is there. */
export function lstatOrUndefined(abs: string): BigIntStats | undefined {
  try {
    return lstatSync(abs, { bigint: true })
  } catch {
    return undefined
  }
}

interface SelfWrite {
  abs: string
  mtimeNs: bigint
  size: bigint
  deadline: number
}

/** A path that no longer exists is recorded as (0, 0). */
const GONE = { mtimeNs: 0n, size: 0n }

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
    this.#record(abs, mtimeNs(st), st.size)
  }

  recordRemoved(abs: string): void {
    this.#record(abs, GONE.mtimeNs, GONE.size)
  }

  /** An expired entry goes only once the disk has moved on from it: a sync
   *  client's attribute change can arrive long after the save. */
  #record(abs: string, ns: bigint, size: bigint): void {
    const now = this.#now()
    this.#entries = this.#entries.filter(
      (e) =>
        !(e.abs === abs && e.mtimeNs === ns && e.size === size) &&
        (e.deadline > now || stillOnDisk(e))
    )
    while (this.#entries.length >= SELF_WRITE_CAP) this.#entries.shift()
    this.#entries.push({ abs, mtimeNs: ns, size, deadline: now + SELF_WRITE_TTL_MS })
  }

  /** The entry stays after a match: one save raises several events, all with the
   *  same fingerprint. A later genuine write has another mtime, so it does not
   *  match. */
  matches(abs: string, st: BigIntStats | undefined): boolean {
    const want = fingerprint(st)
    return this.#entries.some(
      (e) => e.abs === abs && e.mtimeNs === want.mtimeNs && e.size === want.size
    )
  }

  /** `matches`, with a fresh look at the disk. */
  matchesOnDisk(abs: string): boolean {
    return this.matches(abs, lstatOrUndefined(abs))
  }
}

function fingerprint(st: BigIntStats | undefined): { mtimeNs: bigint; size: bigint } {
  return st === undefined ? GONE : { mtimeNs: mtimeNs(st), size: st.size }
}

function stillOnDisk(e: SelfWrite): boolean {
  const now = fingerprint(lstatOrUndefined(e.abs))
  return now.mtimeNs === e.mtimeNs && now.size === e.size
}
