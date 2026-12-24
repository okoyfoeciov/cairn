/* Which changes on disk are this app's own (CONTRACT §3.5). The watcher drops an
 * event whose file still carries a fingerprint recorded here. */

import type { BigIntStats } from 'node:fs'

import { lstatOrUndefined } from './stat.ts'

/** How many are held; the oldest goes first. Events are only read between
 *  commands, so this must hold everything a burst of commands records. */
export const SELF_WRITE_CAP = 64
export const SELF_WRITE_TTL_MS = 5_000

interface Fingerprint {
  /** Nanoseconds, so a genuine edit in the same second as our own write is still
   *  seen. 0 for a pre-1970 file. */
  mtimeNs: bigint
  size: bigint
}

/** `undefined` when nothing is there. */
function fingerprint(st: BigIntStats | undefined): Fingerprint | undefined {
  if (st === undefined) return undefined
  return { mtimeNs: st.mtimeNs < 0n ? 0n : st.mtimeNs, size: st.size }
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
   *  client's attribute change can arrive long after the save. An older entry of
   *  the same path goes then, too, whatever its age: that version may come back,
   *  and then somebody else brought it. */
  #record(abs: string, st: BigIntStats | undefined): void {
    const now = this.#now()
    const left = fingerprint(st)
    this.#entries = this.#entries.filter((e) =>
      e.abs === abs ? !equal(e.left, left) && stillOnDisk(e) : e.deadline > now || stillOnDisk(e)
    )
    while (this.#entries.length >= SELF_WRITE_CAP) this.#entries.shift()
    this.#entries.push({ abs, left, deadline: now + SELF_WRITE_TTL_MS })
  }

  /** Is this what we made of `abs` ourselves? `st` is how it is NOW.
   *
   *  The entry stays after a match: one save raises several events, all with the
   *  same fingerprint. But once a path was seen in another state it is out of our
   *  hands, and what was recorded for it is dropped: a move out of the vault and
   *  back, or a backup, keeps the time and the size, and would pass for our save. */
  matches(abs: string, st: BigIntStats | undefined): boolean {
    const now = fingerprint(st)
    this.#entries = this.#entries.filter((e) => e.abs !== abs || equal(e.left, now))
    return this.#entries.some((e) => e.abs === abs)
  }
}

function stillOnDisk(e: SelfWrite): boolean {
  return equal(e.left, fingerprint(lstatOrUndefined(e.abs)))
}
