/* A search thread. It answers one request after the other, and only ever reads
 * files, so it may be ended at any moment. */

import { parentPort } from 'node:worker_threads'

import type { Snippet } from '../../src/ipc-types.ts'
import { buildMatchers, parseQuery } from './query.ts'
import type { ForQuery } from './query.ts'
import { Stopped } from './regex-machine.ts'
import type { Matcher } from './regex-match.ts'
import { PatternError } from './regex.ts'
import { MAX_SNIPPETS_PER_FILE, searchNote, withNote } from './search-file.ts'
import type { LoadedNote } from './search-file.ts'
import {
  CHUNK,
  CURSOR,
  FILES_HIT,
  LEFT,
  MATCHES,
  MAX_FILES,
  MAX_SNIPPETS_IPC,
  MAX_TOTAL_MATCHES,
  SCANNED,
  SKIPPED,
  STOP,
} from './search-job.ts'
import type { ExpandRequest, ScanRequest, SearchReply, SearchRequest, Task } from './search-job.ts'

/* Electron makes a `.asar` file look like a folder to `fs`. */
;(process as { noAsar?: boolean }).noAsar = true

const port = parentPort
if (port === null) throw new Error('cairn: this file only runs as a worker thread')

const post = (reply: SearchReply): void => port.postMessage(reply)

port.on('message', ({ request, signals }: Task) => {
  const cells = new Int32Array(signals)
  try {
    post({ kind: 'done', snippets: answer(request, () => Atomics.load(cells, STOP) !== 0) })
  } finally {
    Atomics.store(cells, LEFT, 1)
    Atomics.notify(cells, LEFT)
  }
})

function answer(request: SearchRequest, stopped: () => boolean): Snippet[] {
  try {
    const matchers = buildMatchers(parseQuery(request.query), stopped)
    if (request.kind === 'expand') return expand(request, matchers, stopped)
    scan(request, matchers, stopped)
    return []
  } catch (e) {
    /* What is wrong with an expression has been said before any thread is asked. */
    if (e instanceof Stopped || e instanceof PatternError) return []
    throw e
  }
}

function expand(
  { abs }: ExpandRequest,
  matchers: ForQuery<Matcher>,
  stopped: () => boolean
): Snippet[] {
  const linesOf = (note: LoadedNote): Snippet[] => {
    if (typeof note === 'string') return []
    return searchNote(note, matchers, MAX_SNIPPETS_PER_FILE)?.snippets() ?? []
  }
  return withNote(abs, linesOf, stopped)
}

/** The hits are posted on the way. */
function scan(
  { counts, root, rels }: ScanRequest,
  matchers: ForQuery<Matcher>,
  stopped: () => boolean
): void {
  const cells = new Int32Array(counts)
  const count = (cell: number): number => Atomics.load(cells, cell)
  const add = (cell: number, n: number): number => Atomics.add(cells, cell, n)
  const paths = rels === '' ? [] : rels.split('\0')

  function scanNote(id: number, note: LoadedNote): void {
    if (note !== 'skipped') add(SCANNED, 1)
    const found = typeof note === 'string' ? undefined : searchNote(note, matchers, MAX_SNIPPETS_IPC)
    if (found === undefined) {
      add(SKIPPED, 1)
      return
    }
    const { matchCount, more, complete } = found
    if (matchCount === 0 || !complete) return
    add(MATCHES, matchCount)
    if (add(FILES_HIT, 1) >= MAX_FILES) return
    post({ kind: 'hit', hit: { id, snippets: found.snippets(), matchCount, more } })
  }

  while (count(FILES_HIT) < MAX_FILES && count(MATCHES) < MAX_TOTAL_MATCHES) {
    const from = add(CURSOR, CHUNK)
    const to = Math.min(from + CHUNK, paths.length)
    if (from >= to) return
    for (let id = from; id < to && count(FILES_HIT) < MAX_FILES; id++) {
      if (stopped()) throw new Stopped()
      withNote(`${root}/${paths[id]}`, (note) => scanNote(id, note), stopped)
    }
  }
}
