/**
 * §0.64 E117 — keeps the main process's copy of the unsaved text current.
 *
 * The main process outlives a crashed page, so the text it was last sent is what
 * the reloaded page starts from.  A send copies the whole document, so sends are
 * spaced by what the last one cost: a normal note goes out every 200 ms, and a
 * note holding megabytes of pasted images cannot make typing stutter.
 */

import type { NoteState } from './editor'

export interface DraftBody {
  path: string
  text: string
  baseMtimeMs: number | null
  flags: number
  state: NoteState
}

export type DraftKind = 'note' | 'memoir'

/** What crosses to the main process and back.  `root` names the vault. */
export interface Draft extends DraftBody {
  root: string | null
}

export type HeldDraft = Draft & { kind: DraftKind }

const MIN_GAP_MS = 200
/** Sending takes at most 1/25 of the time while the user types. */
const COST_SHARE = 25
const BUSY_RETRY_MS = 120

export interface DraftSender {
  /** The unsaved text changed, or what it is measured against did. */
  touch(): void
  /** The text is on disk, or the user discarded it. */
  clear(): void
}

export function createDraftSender(deps: {
  /** The unsaved text as it stands now, or null when there is none. */
  snapshot(): DraftBody | null
  send(d: DraftBody | null): void
  /** True while a scroll is in flight: the copy waits for a quiet frame. */
  busy?(): boolean
}): DraftSender {
  let timer: ReturnType<typeof setTimeout> | null = null
  /** By `performance.now()`: with the clock set back, no copy would be sent for hours. */
  let nextAt = 0
  let sent = false

  function cancel(): void {
    if (timer !== null) { clearTimeout(timer); timer = null }
  }

  function run(): void {
    timer = null
    if (deps.busy?.()) {
      timer = setTimeout(run, BUSY_RETRY_MS)
      return
    }
    const d = deps.snapshot()
    if (d === null) return
    const t0 = performance.now()
    deps.send(d)
    sent = true
    const t1 = performance.now()
    nextAt = t1 + Math.max(MIN_GAP_MS, (t1 - t0) * COST_SHARE)
  }

  return {
    touch(): void {
      if (timer !== null) return
      timer = setTimeout(run, Math.max(0, nextAt - performance.now()))
    },
    clear(): void {
      cancel()
      if (!sent) return
      sent = false
      deps.send(null)
    },
  }
}
