/* What crosses between the main process (`client.ts`) and the core's thread
 * (`worker.ts`). */

import type { VaultErrorWire } from './error.ts'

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

export type FromCore = Reply | CoreEvent | TrashRequest

export interface TrashReply {
  request: number
  /** `null` when it worked. */
  error: string | null
}

export interface CoreInit {
  prefsPath: string | null
  /** Int32Array indices below. */
  shared: SharedArrayBuffer
  trashPort: import('node:worker_threads').MessagePort
}

/** 1 while a vault open is in progress. */
export const LOADING = 0
/** Goes up with every answer on the trash port. */
export const TRASH_SIGNAL = 1
/** The id of the call that the core's thread is busy with, or 0. */
export const AT_WORK = 2
export const SHARED_BYTES = 12

/** The file of a sibling thread: TypeScript source under `node`, a bundle in the
 *  app. */
export function siblingUrl(name: string, from: string): URL {
  return new URL(`./${name}${from.endsWith('.ts') ? '.ts' : '.mjs'}`, from)
}
