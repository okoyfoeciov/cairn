/* A search thread. It lives as long as the app does and may be terminated at any
 * moment, so it only ever reads files, and it says in shared memory how far it
 * got. */

import { parentPort } from 'node:worker_threads'

import { buildMatchers, parseQuery } from './query.ts'
import type { Matchers } from './query.ts'
import { MAX_SNIPPETS_PER_FILE, loadNote, searchNote } from './search-file.ts'
import type { NoteMatches, NoteText } from './search-file.ts'
import {
  CHUNK,
  CURSOR,
  FILES_HIT,
  MATCHES,
  MATCH_MS,
  MAX_FILES,
  MAX_SNIPPETS_IPC,
  MAX_TOTAL_MATCHES,
  SCANNED,
  SKIPPED,
  STOP,
  chunkEndCell,
  progressCell,
} from './search-job.ts'
import type { ScanReply, ScanRequest } from './search-job.ts'

/* Electron makes a `.asar` file look like a folder to `fs`. */
;(process as { noAsar?: boolean }).noAsar = true

const port = parentPort
if (port === null) throw new Error('cairn: this file only runs as a worker thread')

const post = (reply: ScanReply): void => port.postMessage(reply)

port.on('message', (request: ScanRequest) => {
  scan(request)
  post({ scan: request.scan })
})

function scan({ scan, control, place, query, root, rels, resume }: ScanRequest): void {
  const cells = new Int32Array(control)
  const progress = progressCell(place)
  const matchers = buildMatchers(parseQuery(query))
  const paths = rels === '' ? [] : rels.split('\0')
  const stopped = (): boolean => Atomics.load(cells, STOP) !== 0

  let next = resume
  for (;;) {
    if (Atomics.load(cells, FILES_HIT) >= MAX_FILES) return
    if (Atomics.load(cells, MATCHES) >= MAX_TOTAL_MATCHES) return
    if (next === undefined) {
      const from = Atomics.add(cells, CURSOR, CHUNK)
      if (from >= paths.length) return
      next = { from, to: Math.min(from + CHUNK, paths.length) }
    }
    Atomics.store(cells, chunkEndCell(place), next.to)
    for (let id = next.from; id < next.to; id++) {
      Atomics.store(cells, progress, 2 * id)
      if (stopped()) return
      const note = loadNote(`${root}/${paths[id]}`)
      if (note === 'skipped') {
        Atomics.add(cells, SKIPPED, 1)
        continue
      }
      Atomics.add(cells, SCANNED, 1)
      if (note === 'unreadable') {
        Atomics.add(cells, SKIPPED, 1)
        continue
      }

      const t0 = performance.now()
      Atomics.store(cells, progress, 2 * id + 1)
      const found = matchNote(note, matchers, stopped)
      Atomics.store(cells, progress, 2 * id + 2)
      Atomics.add(cells, MATCH_MS, Math.round(performance.now() - t0))

      if (found === undefined) {
        Atomics.add(cells, SKIPPED, 1)
        continue
      }
      const { snippets, matchCount, complete } = found
      if (matchCount === 0 || !complete) continue
      Atomics.add(cells, MATCHES, matchCount)
      if (Atomics.add(cells, FILES_HIT, 1) >= MAX_FILES) return
      const more = snippets.length >= MAX_SNIPPETS_PER_FILE
      post({ scan, hit: { id, snippets: snippets.slice(0, MAX_SNIPPETS_IPC), matchCount, more } })
    }
    next = undefined
  }
}

/** V8 throws when a pattern needs too much memory for one text. */
function matchNote(
  note: NoteText,
  matchers: Matchers,
  stopped: () => boolean
): NoteMatches | undefined {
  try {
    return searchNote(note, matchers, stopped)
  } catch {
    return undefined
  }
}
