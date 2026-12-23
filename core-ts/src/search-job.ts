/* What a search (`search.ts`) and its threads (`search-worker.ts`) share. */

import type { Snippet } from '../../src/ipc.d'

/** Notes that a thread takes at a time. */
export const CHUNK = 32
export const MAX_FILES = 200
export const MAX_TOTAL_MATCHES = 1000
/** What the result list shows of a note before it is expanded. */
export const MAX_SNIPPETS_IPC = 2

/* One search has one block of Int32 cells that all its threads count in. */

/** 1: every thread stops at the next line. */
export const STOP = 0
/** The first note that no thread has taken. */
export const CURSOR = 1
export const FILES_HIT = 2
export const MATCHES = 3
export const SCANNED = 4
export const SKIPPED = 5
/** Thread time spent in the pattern, in milliseconds. */
export const MATCH_MS = 6
const COUNTERS = 7

/* Then two cells for each thread. They say where to go on without it. */

/** `2 * note + 1` while the pattern runs over that note, `2 * (note + 1)` after. */
export const progressCell = (place: number): number => COUNTERS + 2 * place
/** The end of the notes it has taken. */
export const chunkEndCell = (place: number): number => COUNTERS + 2 * place + 1
export const controlBytes = (threads: number): number =>
  (COUNTERS + 2 * threads) * Int32Array.BYTES_PER_ELEMENT

export interface ScanRequest {
  scan: number
  control: SharedArrayBuffer
  place: number
  query: string
  root: string
  /** Vault paths with NUL between them: one string crosses faster than a list. */
  rels: string
  /** What is left of the notes that a lost thread had taken. */
  resume: { from: number; to: number } | undefined
}

export interface NoteHit {
  /** The index in the snapshot. */
  id: number
  snippets: Snippet[]
  matchCount: number
  /** `matchCount` is a floor. */
  more: boolean
}

/** Without a `hit` the thread is done with the scan. */
export interface ScanReply {
  scan: number
  hit?: NoteHit
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
