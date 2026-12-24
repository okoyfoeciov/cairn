/* Which version of a note the page was given last, by a reading or a save. The page
 * knows it by whole milliseconds, and another program can save a second time within
 * one: a program that formats each note as soon as it is saved does. */

import type { BigIntStats } from 'node:fs'

import { mtimeMs } from './stat.ts'

/** The oldest goes first. A note without an entry is compared by milliseconds. */
export const HANDED_OUT_CAP = 16

interface Version {
  mtimeMs: number
  /** Not the nanoseconds: some disks round those later, and then nobody has changed
   *  the note. */
  mtimeUs: bigint
  size: bigint
}

export class HandedOut {
  readonly #notes = new Map<string, Version>()

  record(abs: string, st: BigIntStats): void {
    this.#notes.delete(abs)
    this.#notes.set(abs, { mtimeMs: mtimeMs(st), mtimeUs: st.mtimeNs / 1_000n, size: st.size })
    if (this.#notes.size <= HANDED_OUT_CAP) return
    for (const oldest of this.#notes.keys()) {
      this.#notes.delete(oldest)
      return
    }
  }

  /** Whether `now` is what the page has: the version that it knows by `baseMtimeMs`. */
  isStill(abs: string, baseMtimeMs: number, now: BigIntStats): boolean {
    if (mtimeMs(now) !== baseMtimeMs) return false
    const had = this.#notes.get(abs)
    if (had?.mtimeMs !== baseMtimeMs) return true
    return had.size === now.size && had.mtimeUs === now.mtimeNs / 1_000n
  }

  /** The paths may mean other notes now. */
  clear(): void {
    this.#notes.clear()
  }
}
