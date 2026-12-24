/* The search panel's engine (CONTRACT §4). A search answers in steps: the names
 * that match at once, then, after a short wait for the next key, the notes whose
 * text matches in batches, and one closing message with the order and the counts.
 *
 * The page owns the generation number. This side never makes one up: it notes
 * the newest it has seen, and every other search is out of date. */

import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises'

import type { FileGroup, SearchMsg, Snippet } from '../../src/ipc-types.ts'
import { errorText } from './error.ts'
import { asciiLower, baseName, displayName } from './path.ts'
import { compileQuery, needleLength, parseQuery, smartCaseEngaged, trimQuery } from './query.ts'
import {
  COUNTS_BYTES,
  FILES_HIT,
  LEFT,
  MATCHES,
  MAX_FILES,
  MAX_SNIPPETS_IPC,
  MAX_TOTAL_MATCHES,
  SCANNED,
  SKIPPED,
} from './search-job.ts'
import type { NoteHit, ScanRequest } from './search-job.ts'
import { HELD_MS, SearchThread } from './search-thread.ts'
import type { Held } from './search-thread.ts'
import { threadSource } from './thread-source.ts'
import type { ThreadSource } from './thread-source.ts'
import type { VaultSnapshot } from './tree.ts'

export const SEARCH_THREADS = 4
/** A shorter query searches the names only. */
export const MIN_CONTENT_QUERY_CHARS = 2
export const CONTENT_DEBOUNCE_MS = 90
export const MAX_FILENAME_HITS = 20
export const BATCH_FLUSH_MS = 16
export const BATCH_MAX_GROUPS = 8
export const BATCH_MAX_BYTES = 6000
/** How long the threads wait for the next search before new ones replace them. */
const IDLE_MS = 30_000
/** From the opening of a vault to the start of the threads: the page draws it
 *  first. */
const WARM_MS = 1_000

type Emit = (message: SearchMsg) => void
type Rank = FileGroup['rank']
const MAX_U32 = 0xffff_ffff

/* ── the names ────────────────────────────────────────────────────────────── */

/** Where `needle` is in `text`. Only the case of ASCII letters is ignored, because
 *  the offsets have to stay right. */
export function nameSpans(text: string, needle: string): [number, number][] {
  const hay = asciiLower(text)
  const wanted = asciiLower(needle)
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
function filenameHits(snapshot: VaultSnapshot, rawQuery: string): FileGroup[] {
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
  readonly counts = new SharedArrayBuffer(COUNTS_BYTES)
  /** Superseded or cancelled. */
  cancelled = false
  /** Why the search could not be done. */
  failure: string | undefined
  readonly #over = new AbortController()
  readonly #emit: Emit
  readonly #nameHits = new Set<number>()
  readonly #ranks: Rank[] = []
  #waiting: FileGroup[] = []

  constructor(gen: number, query: string, snapshot: VaultSnapshot, emit: Emit) {
    this.gen = gen
    this.query = query
    this.snapshot = snapshot
    this.#emit = emit
  }

  /** Aborts when nobody waits for the results any more. */
  get over(): AbortSignal {
    return this.#over.signal
  }

  cancel(): void {
    this.cancelled = true
    this.#over.abort()
  }

  fail(reason: string): void {
    this.failure ??= reason
    this.#over.abort()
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
    const cells = new Int32Array(this.counts)
    const count = (cell: number): number => Atomics.load(cells, cell)
    const filesHit = count(FILES_HIT)
    const totalMatches = count(MATCHES)
    this.#emit({
      kind: 'complete',
      gen: this.gen,
      order: this.#ranks.sort(compareRanks).map(([, , id]) => id),
      totalMatches,
      totalFiles: Math.min(filesHit, MAX_FILES),
      scanned: count(SCANNED),
      skipped: count(SKIPPED),
      truncated: filesHit >= MAX_FILES || totalMatches >= MAX_TOTAL_MATCHES,
      smartCase,
      cancelled: this.cancelled,
      elapsedMs: performance.now() - since,
    })
  }
}

/* ── the engine ───────────────────────────────────────────────────────────── */

export class Search {
  readonly #threads: readonly SearchThread[]
  /** Not one of the others, so it never waits for a search. */
  readonly #expander: SearchThread
  readonly #live = new Set<Job>()
  /** Aborts the expands of results that the page does not show any more. */
  #results = new AbortController()
  #generation = 0
  #disposed = false
  #warming: NodeJS.Timeout | undefined

  constructor({
    source = threadSource('search-worker', import.meta.url),
    idleMs = IDLE_MS,
    heldMs = HELD_MS,
  }: { source?: ThreadSource; idleMs?: number; heldMs?: number } = {}) {
    const newThread = (): SearchThread => new SearchThread(source, idleMs, heldMs)
    this.#threads = Array.from({ length: SEARCH_THREADS }, newThread)
    this.#expander = newThread()
  }

  /** The newest number the page has given. */
  get generation(): number {
    return this.#generation
  }

  /** Searches that have not sent their last message. */
  get liveJobs(): number {
    return this.#live.size
  }

  /** Threads of earlier searches still wait for a slow or dead disk. */
  get isHeld(): boolean {
    return this.#held.length > 0
  }

  get #held(): Held[] {
    return [...this.#threads, this.#expander].flatMap((thread) => thread.held)
  }

  /** Sleeps until that is over, so nothing else runs meanwhile. The one that was ended
   *  first decides how long: when it is not back in time its disk is dead, and waiting
   *  for the others changes nothing. So a dead disk is waited for once. */
  sleepWhileHeld(): void {
    for (const { signals, until } of this.#held.sort((a, b) => a.until - b.until)) {
      const ms = Math.max(until - performance.now(), 0)
      if (Atomics.wait(signals, LEFT, 0, ms) === 'timed-out') return
    }
  }

  /** A vault was opened: the threads are started before the first search. On a busy
   *  computer that takes longer than the wait for the next key can hide. */
  warmSoon(): void {
    clearTimeout(this.#warming)
    this.#warming = setTimeout(() => this.#warm(), WARM_MS).unref()
  }

  #warm(): void {
    for (const thread of [...this.#threads, this.#expander]) thread.warm()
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
    this.#dropResults()
  }

  /** The note as it is now, so a result that has changed shows its new lines. A
   *  note that is gone, or is a credentials note, has none. */
  async expand(abs: string, query: string): Promise<Snippet[]> {
    if (this.#disposed) return []
    return this.#expander.ask({ kind: 'expand', query, abs }, this.#results.signal)
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    clearTimeout(this.#warming)
    this.cancelAll()
    await Promise.all([...this.#threads, this.#expander].map((t) => t.end()))
  }

  #dropResults(): void {
    this.#results.abort()
    this.#results = new AbortController()
  }

  #observe(generation: number): void {
    if (generation !== this.#generation) this.#dropResults()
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
      compileQuery(parsed)
    } catch (e) {
      return job.sendError(errorText(e))
    }
    job.sendFiles(filenameHits(job.snapshot, job.query))
    if (needleLength(parsed) < MIN_CONTENT_QUERY_CHARS) return job.sendComplete(smartCase, t0)

    /* There already, unless this comes very soon after the vault was opened. */
    this.#warm()
    await sleep(CONTENT_DEBOUNCE_MS, undefined, { signal: job.over }).catch(() => {})
    if (job.cancelled) return job.sendComplete(smartCase, t0)

    const scanStart = performance.now()
    const flusher = setInterval(() => job.flush(), BATCH_FLUSH_MS)
    await this.#scan(job)
    clearInterval(flusher)
    if (job.failure !== undefined && !job.cancelled) return job.sendError(job.failure)
    job.flush()
    job.sendComplete(smartCase, scanStart)
  }

  async #scan(job: Job): Promise<void> {
    const { counts, query, snapshot } = job
    const rels = snapshot.files.map((f) => f.rel).join('\0')
    const request: ScanRequest = { kind: 'scan', counts, query, root: snapshot.root, rels }
    const onHit = (hit: NoteHit): void => job.addHit(hit)
    try {
      await Promise.all(this.#threads.map((t) => t.ask(request, job.over, onHit)))
    } catch (e) {
      job.fail(errorText(e))
    }
  }
}
