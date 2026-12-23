/* The search panel's engine (CONTRACT §4). A search answers in steps: the names
 * that match at once, then, after a short wait for the next key, the notes whose
 * text matches in batches, and one closing message with the order and the counts.
 *
 * The page owns the generation number. This side never makes one up: it notes
 * the newest it has seen, and every other search is out of date. */

import { setImmediate as nextTurn } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'

import type { FileGroup, SearchMsg, Snippet } from '../../src/ipc.d'
import { baseName, displayName } from './path.ts'
import { siblingUrl } from './protocol.ts'
import {
  buildMatchers,
  needleLength,
  parseQuery,
  smartCaseEngaged,
  trimQuery,
} from './query.ts'
import type { Matchers } from './query.ts'
import { loadNote, searchNote } from './search-file.ts'
import {
  FILES_HIT,
  MATCHES,
  MATCH_MS,
  MAX_FILES,
  MAX_SNIPPETS_IPC,
  MAX_TOTAL_MATCHES,
  SCANNED,
  SKIPPED,
  STOP,
  controlBytes,
  errorText,
} from './search-job.ts'
import type { NoteHit } from './search-job.ts'
import { SearchThread } from './search-thread.ts'
import type { VaultSnapshot } from './tree.ts'

export const SEARCH_THREADS = 4
/** A shorter query searches the names only. */
export const MIN_CONTENT_QUERY_CHARS = 2
export const CONTENT_DEBOUNCE_MS = 90
export const MAX_FILENAME_HITS = 20
export const BATCH_FLUSH_MS = 16
export const BATCH_MAX_GROUPS = 8
export const BATCH_MAX_BYTES = 6000
/** Thread time that one search may spend in its pattern. Notes in the thousands
 *  need a few milliseconds; only a regular expression that backtracks without
 *  end gets here, and then the results so far are reported as cut short. */
export const MAX_MATCH_MS = 8000
/** The same for the one note of `expand`, which runs on the calling thread. */
const EXPAND_MATCH_MS = 500

type Emit = (message: SearchMsg) => void
type Rank = FileGroup['rank']
const MAX_U32 = 0xffff_ffff

/* ── the names ────────────────────────────────────────────────────────────── */

const lowerAscii = (s: string): string => s.replace(/[A-Z]+/g, (upper) => upper.toLowerCase())

/** Where `needle` is in `text`, both ignoring the case of ASCII letters only:
 *  every other lower-casing can change the length, and with it the offsets. */
export function nameSpans(text: string, needle: string): [number, number][] {
  const hay = lowerAscii(text)
  const wanted = lowerAscii(needle)
  const spans: [number, number][] = []
  if (wanted === '') return spans
  for (let at = hay.indexOf(wanted); at >= 0; ) {
    const end = at + wanted.length
    spans.push([at, end])
    at = hay.indexOf(wanted, end)
  }
  return spans
}

/** Names that contain the query, most occurrences first. The whole path counts
 *  only when the query has a `/`: with it, deep vaults match everything. */
export function filenameHits(snapshot: VaultSnapshot, rawQuery: string): FileGroup[] {
  const needle = trimQuery(rawQuery)
  const usePath = needle.includes('/')
  const hits: { count: number; group: FileGroup }[] = []
  for (const [id, { rel }] of snapshot.files.entries()) {
    const name = displayName(baseName(rel), false)
    const spans = nameSpans(usePath ? rel : name, needle)
    if (spans.length === 0) continue
    /* The row shows the name, where offsets into the path mean nothing. */
    const nameRanges = usePath ? [] : spans
    const rank: Rank = [0, MAX_U32, id]
    hits.push({
      count: spans.length,
      group: { id, rel, name, nameRanges, snippets: [], matchCount: 0, more: false, rank },
    })
  }
  /* Stable, so the vault's order decides between equals. */
  hits.sort((a, b) => b.count - a.count)
  return hits.slice(0, MAX_FILENAME_HITS).map((h) => h.group)
}

/* ── batches ──────────────────────────────────────────────────────────────── */

/** About the size of the message, which is a guide and not a limit. */
function groupBytes(g: FileGroup): number {
  let n = 90 + Buffer.byteLength(g.rel) + Buffer.byteLength(g.name) + 12 * g.nameRanges.length
  for (const s of g.snippets) n += 60 + Buffer.byteLength(s.text) + 12 * s.ranges.length
  return n
}

/** Few messages, none of them large: each one costs the page a turn. */
export function flushBatches(emit: Emit, gen: number, groups: readonly FileGroup[]): void {
  let batch: FileGroup[] = []
  let bytes = 0
  for (const whole of groups) {
    const group = { ...whole, snippets: whole.snippets.slice(0, MAX_SNIPPETS_IPC) }
    const size = groupBytes(group)
    if (batch.length > 0 && (batch.length >= BATCH_MAX_GROUPS || bytes + size > BATCH_MAX_BYTES)) {
      emit({ kind: 'batch', gen, groups: batch })
      batch = []
      bytes = 0
    }
    batch.push(group)
    bytes += size
  }
  if (batch.length > 0) emit({ kind: 'batch', gen, groups: batch })
}

export const compareRanks = (a: Rank, b: Rank): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/* ── one search ───────────────────────────────────────────────────────────── */

export class Job {
  readonly gen: number
  readonly query: string
  readonly snapshot: VaultSnapshot
  readonly control = new SharedArrayBuffer(controlBytes(SEARCH_THREADS))
  /** Superseded or cancelled. */
  cancelled = false
  /** Settles when nobody waits for the results any more. */
  readonly over: Promise<void>
  /** Why the search could not be done. */
  failure: string | undefined
  readonly #cells = new Int32Array(this.control)
  readonly #emit: Emit
  readonly #end: () => void
  readonly #nameHits = new Set<number>()
  readonly #ranks: Rank[] = []
  #waiting: FileGroup[] = []
  #rels: string | undefined

  constructor(gen: number, query: string, snapshot: VaultSnapshot, emit: Emit) {
    this.gen = gen
    this.query = query
    this.snapshot = snapshot
    this.#emit = emit
    const { promise, resolve } = Promise.withResolvers<void>()
    this.over = promise
    this.#end = resolve
  }

  get stopped(): boolean {
    return this.count(STOP) !== 0
  }

  /** Every path of the snapshot, for the threads. */
  get rels(): string {
    return (this.#rels ??= this.snapshot.files.map((f) => f.rel).join('\0'))
  }

  count(cell: number): number {
    return Atomics.load(this.#cells, cell)
  }

  /** For threads that cannot count for themselves any more. */
  add(cell: number, n: number): void {
    Atomics.add(this.#cells, cell, n)
    if (this.count(MATCH_MS) >= MAX_MATCH_MS) this.stop()
  }

  /** The threads stop, and what they have found still counts. */
  stop(): void {
    Atomics.store(this.#cells, STOP, 1)
  }

  cancel(): void {
    this.cancelled = true
    this.stop()
    this.#end()
  }

  fail(reason: string): void {
    this.failure ??= reason
    this.stop()
    this.#end()
  }

  sendFiles(groups: FileGroup[]): void {
    for (const g of groups) this.#nameHits.add(g.id)
    this.#emit({ kind: 'files', gen: this.gen, groups })
  }

  addHit({ id, snippets, matchCount, more }: NoteHit): void {
    const rel = this.snapshot.files[id]?.rel
    if (rel === undefined) return
    const name = displayName(baseName(rel), false)
    const rank: Rank = [this.#nameHits.has(id) ? 0 : 1, MAX_U32 - matchCount, id]
    this.#ranks.push(rank)
    this.#waiting.push({ id, rel, name, nameRanges: [], snippets, matchCount, more, rank })
  }

  flush(): void {
    const groups = this.#waiting
    this.#waiting = []
    flushBatches(this.#emit, this.gen, groups)
  }

  sendError(message: string): void {
    this.#emit({ kind: 'error', gen: this.gen, message })
  }

  /** The counts are a floor when `truncated`: a note over the limit has added
   *  its lines, and is not shown. */
  sendComplete(smartCase: boolean, since: number): void {
    const filesHit = this.count(FILES_HIT)
    const totalMatches = this.count(MATCHES)
    this.#emit({
      kind: 'complete',
      gen: this.gen,
      order: this.#ranks.sort(compareRanks).map(([, , id]) => id),
      totalMatches,
      totalFiles: Math.min(filesHit, MAX_FILES),
      scanned: this.count(SCANNED),
      skipped: this.count(SKIPPED),
      truncated:
        filesHit >= MAX_FILES ||
        totalMatches >= MAX_TOTAL_MATCHES ||
        this.count(MATCH_MS) >= MAX_MATCH_MS,
      smartCase,
      cancelled: this.cancelled,
      elapsedMs: performance.now() - since,
    })
  }
}

/* ── the engine ───────────────────────────────────────────────────────────── */

export class Search {
  readonly #threads: readonly SearchThread[]
  readonly #live = new Set<Job>()
  #generation = 0
  #disposed = false

  constructor(opts: { workerUrl?: URL } = {}) {
    const url = opts.workerUrl ?? siblingUrl('search-worker', import.meta.url)
    this.#threads = Array.from({ length: SEARCH_THREADS }, (_, i) => new SearchThread(url, i))
  }

  /** The newest number the page has given. */
  get generation(): number {
    return this.#generation
  }

  /** Searches that have not sent their last message. */
  get liveJobs(): number {
    return this.#live.size
  }

  /** Settles before the first message: the search itself is not awaited. */
  start(
    snapshot: VaultSnapshot,
    query: string,
    generation: number,
    emit: Emit
  ): Promise<void> {
    this.#observe(generation)
    const job = new Job(generation, query, snapshot, emit)
    this.#live.add(job)
    if (this.#disposed) job.cancel()
    void nextTurn()
      .then(() => this.#run(job))
      .catch((e: unknown) => job.sendError(errorText(e)))
      .finally(() => this.#live.delete(job))
    return Promise.resolve()
  }

  cancel(generation: number): void {
    this.#observe(generation)
    for (const job of this.#live) if (job.gen === generation) job.cancel()
  }

  /** Before the vault changes. The number is the page's, so it stays. */
  cancelAll(): void {
    for (const job of this.#live) job.cancel()
  }

  /** The note as it is now, so a result that has changed shows its new lines. A
   *  note that is gone, or is a credentials note, has none. */
  expand(abs: string, query: string): Snippet[] {
    const parsed = parseQuery(query)
    let matchers: Matchers
    try {
      matchers = buildMatchers(parsed)
    } catch {
      return []
    }
    const note = loadNote(abs)
    if (typeof note === 'string') return []
    const run = (): Snippet[] => searchNote(note, matchers, () => false)?.snippets ?? []
    if (parsed.kind !== 'regex') return run()
    try {
      return runInNewContext('run()', { run }, { timeout: EXPAND_MATCH_MS }) as Snippet[]
    } catch {
      return []
    }
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    this.cancelAll()
    await Promise.all(this.#threads.map((t) => t.dispose()))
  }

  #observe(generation: number): void {
    this.#generation = generation
    for (const job of this.#live) if (job.gen !== generation) job.cancel()
  }

  async #run(job: Job): Promise<void> {
    const parsed = parseQuery(job.query)
    const smartCase = smartCaseEngaged(parsed)
    const t0 = performance.now()
    if (job.cancelled) return job.sendComplete(smartCase, t0)
    if (parsed.kind === 'empty') {
      job.sendFiles([])
      return job.sendComplete(smartCase, t0)
    }
    /* First of all, because an invalid expression is a state of the whole panel:
     * nothing may come before that message, or after it. */
    try {
      buildMatchers(parsed)
    } catch (e) {
      return job.sendError(errorText(e))
    }
    job.sendFiles(filenameHits(job.snapshot, job.query))
    if (needleLength(parsed) < MIN_CONTENT_QUERY_CHARS) return job.sendComplete(smartCase, t0)

    /* Their start is hidden in the wait. */
    for (const thread of this.#threads) thread.warm()
    await waitFor(job, CONTENT_DEBOUNCE_MS)
    if (job.cancelled) return job.sendComplete(smartCase, t0)

    const scanStart = performance.now()
    const flusher = setInterval(() => job.flush(), BATCH_FLUSH_MS)
    await Promise.race([job.over, Promise.all(this.#threads.map((t) => t.scan(job)))])
    clearInterval(flusher)
    job.stop()
    if (job.failure !== undefined && !job.cancelled) return job.sendError(job.failure)
    job.flush()
    job.sendComplete(smartCase, scanStart)
  }
}

async function waitFor(job: Job, ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(resolve, ms)
  await Promise.race([promise, job.over])
  clearTimeout(timer)
}
