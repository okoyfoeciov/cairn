/* What crosses between the main process (`client.ts`) and the core's thread
 * (`worker.ts`). */

import type { DirProbe } from './disk-probe.ts'
import type { VaultErrorWire } from './error.ts'
import type { ThreadSource } from './thread-source.ts'

export interface Call {
  id: number
  method: string
  args: readonly unknown[]
}

export type Reply =
  | { id: number; ok: true; value: unknown }
  /** `vault` is a CONTRACT §1.5 condition. Without it this is a fault in a
   *  program: the caller's (`InvalidArg`) or ours. */
  | { id: number; ok: false; vault?: VaultErrorWire; code?: 'InvalidArg'; message: string }

export interface CoreEvent {
  event: string
  payload: unknown
}

/** Move one entry to the trash. The core's thread sleeps on `signal` until the
 *  answer is on the trash port. */
export interface TrashRequest {
  trash: string
  /** Comes back in the answer, so that one that arrives after its delete gave
   *  up is not taken for the next delete's. */
  request: number
}

/** Is this a folder? Only the main process can ask that of a disk that may be
 *  dead; see `disk-probe.ts`. */
export interface ProbeRequest {
  probe: string
  request: number
  /** It gave no answer before, and may take longer now. */
  again: boolean
}

export type FromCore = Reply | CoreEvent | TrashRequest | ProbeRequest

export interface ProbeReply {
  request: number
  found: DirProbe
}

export type ToCore = Call | ProbeReply

export interface TrashReply {
  request: number
  /** `null` when it worked. */
  error: string | null
}

export interface CoreInit {
  prefsPath: string | null
  /** The number of the last vault or tree that the page was told about. */
  epoch: number
  /** Int32Array indices below. */
  shared: SharedArrayBuffer
  trashPort: import('node:worker_threads').MessagePort
  /** What its search threads run. */
  searchThread: ThreadSource
  /** How long one delete may wait for the system trash. */
  trashLimitMs: number
}

/** 1 while a vault open is in progress. */
export const LOADING = 0
/** Goes up with every answer on the trash port. */
export const TRASH_SIGNAL = 1
/** The id of the call that the core's thread is busy with, or 0. */
export const AT_WORK = 2
/** 1 while a thread that was given up still waits for its disk. */
export const NO_PROGRAMS = 3
/** What Linux calls the core's thread; 0 on macOS. */
export const OS_THREAD = 4
export const SHARED_BYTES = 20
