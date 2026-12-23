/* One of the threads that a search is spread over. It is started when it is first
 * needed, kept for the next search, and replaced when a pattern does not come
 * back: JavaScript regular expressions can run for ever, and nothing short of
 * ending the thread stops one. */

import { Worker } from 'node:worker_threads'

import { MATCH_MS, SKIPPED, chunkEndCell, errorText, progressCell } from './search-job.ts'
import type { ScanReply, ScanRequest } from './search-job.ts'
import type { Job } from './search.ts'

/** The most a pattern may spend on one note. */
export const MAX_NOTE_MS = 1000
/** A search that is over is told so at every line; a thread that has not heard it
 *  by then is stuck inside one. Shorter than the wait before the next search. */
const STOP_GRACE_MS = 50
const WATCH_MS = 20

type Outcome = 'done' | 'lost'
type Resume = ScanRequest['resume']

export class SearchThread {
  readonly #url: URL
  readonly #place: number
  #worker: Worker | undefined
  #last: Promise<void> = Promise.resolve()
  #scans = 0

  /** `place` is its number among the threads of a search. */
  constructor(url: URL, place: number) {
    this.#url = url
    this.#place = place
  }

  warm(): void {
    this.#start()
  }

  /** Settles when the thread is free again. Never rejects. */
  scan(job: Job): Promise<void> {
    this.#last = this.#last.then(() => this.#scan(job))
    return this.#last
  }

  async dispose(): Promise<void> {
    await this.#worker?.terminate()
    await this.#last
  }

  #start(): Worker {
    if (this.#worker !== undefined) return this.#worker
    const worker = new Worker(this.#url, { name: 'cairn-search' })
    /* It must not keep the process alive, and its death must not end it. */
    worker.unref()
    worker.on('error', () => {})
    worker.on('exit', () => this.#forget(worker))
    this.#worker = worker
    return worker
  }

  #forget(worker: Worker): void {
    if (this.#worker === worker) this.#worker = undefined
  }

  async #scan(job: Job): Promise<void> {
    let resume: Resume
    while (!job.stopped) {
      if ((await this.#run(job, resume)) === 'done') return
      if (job.stopped) return
      job.add(MATCH_MS, MAX_NOTE_MS)
      resume = this.#afterLoss(job)
    }
  }

  /** The note it was lost in counts as skipped; the rest of its share goes on. */
  #afterLoss(job: Job): Resume {
    const progress = job.count(progressCell(this.#place))
    const stuck = progress % 2 === 1
    if (stuck) job.add(SKIPPED, 1)
    const from = Math.ceil(progress / 2)
    if (stuck) job.add(progressCell(this.#place), 1)
    const to = job.count(chunkEndCell(this.#place))
    return from < to ? { from, to } : undefined
  }

  #run(job: Job, resume: Resume): Promise<Outcome> {
    const { promise, resolve } = Promise.withResolvers<Outcome>()
    let worker: Worker
    try {
      worker = this.#start()
    } catch (e) {
      job.fail(errorText(e))
      return Promise.resolve('done')
    }
    const scan = ++this.#scans
    let killed = false

    let seen = -1
    let since = 0
    const watch = setInterval(() => {
      const now = performance.now()
      /* Reading may take long on a slow disk. Only the pattern is timed. */
      const at = job.stopped ? Infinity : job.count(progressCell(this.#place))
      if (at !== seen) {
        seen = at
        since = now
        return
      }
      if (killed) return
      if (at === Infinity ? now - since >= STOP_GRACE_MS : at % 2 === 1 && now - since >= MAX_NOTE_MS) {
        killed = true
        void worker.terminate()
        /* Nobody waits for the rest of a search that is over. */
        if (at === Infinity) finish('lost')
      }
    }, WATCH_MS)

    const onMessage = (reply: ScanReply): void => {
      if (reply.scan !== scan) return
      if (reply.hit === undefined) finish('done')
      else job.addHit(reply.hit)
    }
    const onError = (e: unknown): void => {
      if (!killed) job.fail(errorText(e))
    }
    /* Everything it sent has arrived by then. */
    const onExit = (code: number): void => {
      if (!killed) job.fail(`the search thread ended with code ${code}`)
      finish('lost')
    }
    const finish = (outcome: Outcome): void => {
      clearInterval(watch)
      worker.off('message', onMessage)
      worker.off('error', onError)
      worker.off('exit', onExit)
      if (killed) this.#forget(worker)
      else worker.unref()
      resolve(outcome)
    }
    worker.on('message', onMessage)
    worker.on('error', onError)
    worker.on('exit', onExit)
    worker.ref()
    const request: ScanRequest = {
      scan,
      control: job.control,
      place: this.#place,
      query: job.query,
      root: job.snapshot.root,
      rels: job.rels,
      resume,
    }
    worker.postMessage(request)
    return promise
  }
}
