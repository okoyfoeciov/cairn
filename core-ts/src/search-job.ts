/* What a search (`search.ts`) and its threads (`search-worker.ts`) share. */

import type { Snippet } from '../../src/ipc-types.ts'

/** Notes that a thread takes at a time. */
export const CHUNK = 32
export const MAX_FILES = 200
export const MAX_TOTAL_MATCHES = 1000
/** What the result list shows of a note before it is expanded. */
export const MAX_SNIPPETS_IPC = 2

/* One search has one block of Int32 cells that all its threads count in. */

/** The first note that no thread has taken. */
export const CURSOR = 0
export const FILES_HIT = 1
export const MATCHES = 2
export const SCANNED = 3
export const SKIPPED = 4
export const COUNTS_BYTES = 5 * Int32Array.BYTES_PER_ELEMENT

export interface ScanRequest {
  kind: 'scan'
  counts: SharedArrayBuffer
  query: string
  root: string
  /** Vault paths with NUL between them: one string crosses faster than a list. */
  rels: string
}

export interface ExpandRequest {
  kind: 'expand'
  query: string
  abs: string
}

export type SearchRequest = ScanRequest | ExpandRequest

/** What a thread is sent. */
export interface Task {
  request: SearchRequest
  /** One Int32, which is 1 when nobody waits for the answer any more. */
  stop: SharedArrayBuffer
}

export interface NoteHit {
  /** The index in the snapshot. */
  id: number
  snippets: Snippet[]
  matchCount: number
  /** `matchCount` is a floor. */
  more: boolean
}

/** Any number of hits, then one `done`, with the lines when they were asked for. */
export type SearchReply = { kind: 'hit'; hit: NoteHit } | { kind: 'done'; snippets: Snippet[] }

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
