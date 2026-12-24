/* A thread that searches notes. It is there before it is needed, because its start
 * takes longer than a search. But lines of the notes stay in its memory as strings,
 * and nothing can wipe those: after a while without a request it is ended, and a
 * new one takes its place. */

import type { Worker } from 'node:worker_threads'

import type { Snippet } from '../../src/ipc-types.ts'
import type { NoteHit, SearchReply, SearchRequest, Task } from './search-job.ts'
import { startThread } from './thread-source.ts'
import type { ThreadSource } from './thread-source.ts'

/** A thread looks every few ms whether it should stop. One that has not done so
 *  by then waits for a disk, and that can take for ever. */
export const STOP_GRACE_MS = 500

export class SearchThread {
  readonly #source: ThreadSource
  readonly #idleMs: number
  #worker: Worker | undefined
  #idle: NodeJS.Timeout | undefined
  /** Settles when the requests so far are done. */
  #free: Promise<void> = Promise.resolve()
  /** How many threads were left behind and still wait for their disk. */
  #held = 0
  #isOver = false

  constructor(source: ThreadSource, idleMs: number) {
    this.#source = source
    this.#idleMs = idleMs
  }

  /** A dead disk still holds a thread, and maybe a file that it has open. */
  get isHeld(): boolean {
    return this.#held > 0
  }

  /** Starts it early, for a request that may come. */
  warm(): void {
    this.#start()
  }

  /** One request at a time: the next one waits. When `over` aborts, the answer is
   *  empty at once. Rejects when the thread dies. */
  ask(
    request: SearchRequest,
    over: AbortSignal,
    onHit: (hit: NoteHit) => void = () => {}
  ): Promise<Snippet[]> {
    const { promise, resolve, reject } = Promise.withResolvers<Snippet[]>()
    over.addEventListener('abort', () => resolve([]))
    this.#free = this.#free.then(() => this.#run(request, over, onHit)).then(resolve, reject)
    return promise
  }

  /** For good. Settles when the thread has ended, which a disk that does not
   *  answer can hold up. */
  async end(): Promise<void> {
    this.#isOver = true
    clearTimeout(this.#idle)
    await this.#leave()
  }

  /** The next request starts another one. */
  async #leave(): Promise<void> {
    const worker = this.#worker
    this.#worker = undefined
    await worker?.terminate()
  }

  async #run(
    request: SearchRequest,
    over: AbortSignal,
    onHit: (hit: NoteHit) => void
  ): Promise<Snippet[]> {
    if (over.aborted) return []
    clearTimeout(this.#idle)
    const worker = this.#start()
    const { promise, resolve, reject } = Promise.withResolvers<Snippet[]>()
    const onMessage = (reply: SearchReply): void => {
      if (reply.kind === 'hit') onHit(reply.hit)
      else resolve(reply.snippets)
    }
    const onExit = (code: number): void =>
      reject(new Error(`the search thread ended with code ${code}`))
    const task: Task = { request, stop: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT) }
    let grace: NodeJS.Timeout | undefined
    const onOver = (): void => {
      Atomics.store(new Int32Array(task.stop), 0, 1)
      grace = setTimeout(() => {
        this.#held += 1
        void this.#leave().finally(() => (this.#held -= 1))
        /* `terminate` makes the process wait for the thread again. */
        worker.unref()
        resolve([])
      }, STOP_GRACE_MS)
    }
    over.addEventListener('abort', onOver)
    worker.on('message', onMessage)
    worker.on('error', reject)
    worker.on('exit', onExit)
    worker.ref()
    worker.postMessage(task)
    try {
      return await promise
    } finally {
      clearTimeout(grace)
      over.removeEventListener('abort', onOver)
      worker.off('message', onMessage)
      worker.off('error', reject)
      worker.off('exit', onExit)
      /* Not one that is being ended: whoever ends it waits for that. */
      if (this.#worker === worker) worker.unref()
      this.#rest()
    }
  }

  #start(): Worker {
    if (this.#worker !== undefined) return this.#worker
    const worker = startThread(this.#source, { name: 'cairn-search' })
    const forget = (): void => {
      if (this.#worker === worker) this.#worker = undefined
    }
    /* It must not keep the process alive, and its death must not end it. */
    worker.unref()
    worker.on('error', forget)
    worker.on('exit', forget)
    this.#worker = worker
    return worker
  }

  #rest(): void {
    clearTimeout(this.#idle)
    if (this.#isOver) return
    this.#idle = setTimeout(() => {
      void this.#leave()
      this.#start()
    }, this.#idleMs).unref()
  }
}
