/* A thread that searches notes. It is there before it is needed, because its start
 * takes longer than a search. But lines of the notes stay in its memory as strings,
 * and nothing can wipe those: after a while without a request it is ended, and a
 * new one takes its place. */

import type { Worker } from 'node:worker_threads'

import type { Snippet } from '../../src/ipc-types.ts'
import { LEFT, SIGNALS_BYTES, STOP } from './search-job.ts'
import type { NoteHit, SearchReply, SearchRequest, Task } from './search-job.ts'
import { startThread } from './thread-source.ts'
import type { ThreadSource } from './thread-source.ts'

/** A thread looks every few ms whether it should stop. One that has not done so
 *  by then waits for a disk, and that can take for ever. */
export const STOP_GRACE_MS = 500
/** How long a disk that is alive may hold it after that sign. The next request does
 *  not wait for it, but a save does. */
export const HELD_MS = 5_000

/** A thread that was left behind because it did not stop in time. */
interface Held {
  worker: Worker
  signals: Int32Array
  /** From then on nobody waits for it. */
  until: number
}

export class SearchThread {
  readonly #source: ThreadSource
  readonly #idleMs: number
  readonly #heldMs: number
  #worker: Worker | undefined
  #idle: NodeJS.Timeout | undefined
  /** Settles when the requests so far are done. */
  #free: Promise<void> = Promise.resolve()
  readonly #held = new Set<Held>()
  #isOver = false

  constructor(source: ThreadSource, idleMs: number, heldMs: number) {
    this.#source = source
    this.#idleMs = idleMs
    this.#heldMs = heldMs
  }

  /** A slow or dead disk still holds a thread, and maybe a file that it has open. */
  get isHeld(): boolean {
    return [...this.#held].some(({ signals }) => Atomics.load(signals, LEFT) === 0)
  }

  /** Sleeps while a disk holds a thread, so nothing else runs meanwhile. The time
   *  counts from when the thread was told to stop: a dead disk is waited for once. */
  sleepWhileHeld(): void {
    for (const { signals, until } of this.#held) {
      Atomics.wait(signals, LEFT, 0, Math.max(until - performance.now(), 0))
    }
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
    for (const { worker } of this.#held) endUnawaited(worker)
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
    const task: Task = { request, signals: new SharedArrayBuffer(SIGNALS_BYTES) }
    const signals = new Int32Array(task.signals)
    let grace: NodeJS.Timeout | undefined
    const onOver = (): void => {
      Atomics.store(signals, STOP, 1)
      const until = performance.now() + this.#heldMs
      grace = setTimeout(() => {
        this.#leaveBehind({ worker, signals, until })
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

  /** It is ended when it says that it is done, and not before: a thread that was
   *  ended says nothing any more, and `sleepWhileHeld` could not see it leave. */
  #leaveBehind(held: Held): void {
    const { worker } = held
    this.#worker = undefined
    this.#held.add(held)
    worker.on('exit', () => this.#held.delete(held))
    worker.on('message', (reply: SearchReply) => {
      if (reply.kind === 'done') endUnawaited(worker)
    })
    worker.unref()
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

function endUnawaited(worker: Worker): void {
  void worker.terminate()
  /* `terminate` makes the process wait for the thread again. */
  worker.unref()
}
