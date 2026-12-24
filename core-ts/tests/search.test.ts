import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import { build } from 'esbuild'

import type { FileGroup, SearchMsg, Snippet } from '../../src/ipc-types.ts'
import { baseName, displayName } from '../src/path.ts'
import { MAX_TOKENS } from '../src/query.ts'
import {
  MAX_LINE_BYTES,
  MAX_RANGES_PER_LINE,
  MAX_SCAN_BYTES,
  MAX_SNIPPETS_PER_FILE,
  SNIPPET_WINDOW_CHARS,
} from '../src/search-file.ts'
import { CHUNK, MAX_FILES, MAX_SNIPPETS_IPC, MAX_TOTAL_MATCHES } from '../src/search-job.ts'
import {
  BATCH_FLUSH_MS,
  BATCH_MAX_BYTES,
  BATCH_MAX_GROUPS,
  CONTENT_DEBOUNCE_MS,
  MAX_FILENAME_HITS,
  MIN_CONTENT_QUERY_CHARS,
  SEARCH_THREADS,
  Search,
  compareRanks,
  flushBatches,
  nameSpans,
} from '../src/search.ts'
import { STOP_GRACE_MS } from '../src/search-thread.ts'
import { threadSource } from '../src/thread-source.ts'
import type { NoteEntry, VaultSnapshot } from '../src/tree.ts'

/* ── vaults ───────────────────────────────────────────────────────────────── */

const scratch = mkdtempSync(join(tmpdir(), 'cairn-search-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const write = (root: string, rel: string, body: string | Uint8Array): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), body)
}

/** In the vault's order. `nodes` has the folders too, as the tree blob does. */
function walk(root: string): { files: NoteEntry[]; nodes: string[] } {
  const files: NoteEntry[] = []
  const nodes: string[] = []
  const visit = (rel: string): void => {
    const entries = readdirSync(join(root, rel), { withFileTypes: true })
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || (a.name < b.name ? -1 : 1))
    for (const e of entries) {
      const child = rel === '' ? e.name : `${rel}/${e.name}`
      nodes.push(child)
      if (e.isDirectory()) visit(child)
      else files.push({ rel: child, mtimeMs: 0 })
    }
  }
  visit('')
  return { files, nodes }
}

interface Fixture {
  root: string
  snapshot: VaultSnapshot
  nodes: string[]
}

const snapshotOf = (root: string, epoch: number): VaultSnapshot => ({
  root,
  files: walk(root).files,
  epoch,
})

let vaults = 0
function fixture(notes: Record<string, string | Uint8Array>): Fixture {
  const root = join(scratch, `vault-${++vaults}`)
  mkdirSync(root)
  for (const [rel, body] of Object.entries(notes)) write(root, rel, body)
  return { root, snapshot: snapshotOf(root, 1), nodes: walk(root).nodes }
}

const many = (n: number, rel: (i: number) => string, body: (i: number) => string): Fixture =>
  fixture(Object.fromEntries(Array.from({ length: n }, (_, i) => [rel(i), body(i)])))

/** Folders between the files, so a file's number and its node's differ. */
const small = (): Fixture =>
  fixture({
    'aardvark.md': 'nothing to see\n',
    'Alpha/one.md': 'the needle is here\nand needle again\n',
    'Alpha/Deep/two.md': 'needle\nplus haystack on another line\n',
    'Beta/three.md': 'haystack only\n',
    'Beta/needle-in-the-name.md': 'no content match at all\n',
    'Gamma/four.md': 'Needle with a capital\n',
    'zulu.md': 'tail file\n',
  })

/** Lines of random letters, with one `#` after the first hundred. */
function noise(lines: number, length: number): string {
  const letters = randomBytes(lines * length).toString('latin1').replace(/[^a-z]/g, 'q')
  return Array.from({ length: lines }, (_, i) => {
    const line = letters.slice(i * length, (i + 1) * length)
    return `${line.slice(0, 100)}#${line.slice(100)}\n`
  }).join('')
}

/** As slow as a pattern can be: every line of `noise` could match but for the
 *  count, and nearly every letter brings the machine to somewhere new. A scan of
 *  `big` takes seconds, so the first batch always comes in the middle of it. */
const SLOW = '/zzqneedle|[a-m].{300}#/'
let big: Fixture
before(() => {
  big = many(
    600,
    (i) => `d${i % 60}/note_${i}.md`,
    (i) => (i % 16 === 0 ? 'zzqneedle here\n' : '') + noise(8, 1000)
  )
})

/* ── running one search ───────────────────────────────────────────────────── */

const engine = new Search()
after(() => engine.dispose())

type Complete = Extract<SearchMsg, { kind: 'complete' }>

class Run {
  readonly msgs: SearchMsg[]
  constructor(msgs: SearchMsg[]) {
    this.msgs = msgs
  }
  get kinds(): string[] {
    return this.msgs.map((m) => m.kind)
  }
  get files(): FileGroup[] {
    return this.msgs.flatMap((m) => (m.kind === 'files' ? m.groups : []))
  }
  get batches(): FileGroup[][] {
    return this.msgs.flatMap((m) => (m.kind === 'batch' ? [m.groups] : []))
  }
  get groups(): FileGroup[] {
    return this.batches.flat()
  }
  get rels(): string[] {
    return this.groups.map((g) => g.rel).sort()
  }
  get done(): Complete {
    const last = this.msgs.at(-1)
    assert.ok(last?.kind === 'complete', `the last message is ${JSON.stringify(last)}`)
    return last
  }
}

let generation = 0
function run(
  { snapshot }: Pick<Fixture, 'snapshot'>,
  query: string,
  opts: { on?: Search; gen?: number; hook?: (m: SearchMsg) => void } = {}
): Promise<Run> {
  const { promise, resolve } = Promise.withResolvers<Run>()
  const msgs: SearchMsg[] = []
  void (opts.on ?? engine).start(snapshot, query, opts.gen ?? ++generation, (m) => {
    msgs.push(m)
    opts.hook?.(m)
    /* A turn later, so that a message after the last one would be seen. */
    if (m.kind === 'complete' || m.kind === 'error') setTimeout(() => resolve(new Run(msgs)), 5)
  })
  return promise
}

/** Once, at the first batch: the scan is certainly running then. */
const atFirstBatch = (f: () => void): ((m: SearchMsg) => void) => {
  let fired = false
  return (m) => {
    if (m.kind !== 'batch' || fired) return
    fired = true
    f()
  }
}

/** The longest time, in ms, that this thread was not free while `f` ran. */
async function longestBlock(f: () => Promise<void>): Promise<number> {
  let max = 0
  let last = performance.now()
  const timer = setInterval(() => {
    max = Math.max(max, performance.now() - last)
    last = performance.now()
  }, 1)
  await f()
  clearInterval(timer)
  return max
}

/** Processor time of all the threads together, which shows one left running. */
async function busyMs(during: number): Promise<number> {
  const start = process.cpuUsage()
  await sleep(during)
  const { user, system } = process.cpuUsage(start)
  return (user + system) / 1000
}

/* ── the order of the messages ────────────────────────────────────────────── */

test('the constants are the ones in CONTRACT 4.5', () => {
  assert.deepEqual(
    {
      SEARCH_THREADS,
      MAX_TOKENS,
      MAX_FILES,
      MAX_TOTAL_MATCHES,
      MAX_SNIPPETS_PER_FILE,
      MAX_SNIPPETS_IPC,
      MAX_RANGES_PER_LINE,
      SNIPPET_WINDOW_CHARS,
      CHUNK,
      MAX_LINE_BYTES,
      BATCH_FLUSH_MS,
      BATCH_MAX_GROUPS,
      BATCH_MAX_BYTES,
      MIN_CONTENT_QUERY_CHARS,
      CONTENT_DEBOUNCE_MS,
      MAX_SCAN_BYTES,
      MAX_FILENAME_HITS,
    },
    {
      SEARCH_THREADS: 4,
      MAX_TOKENS: 8,
      MAX_FILES: 200,
      MAX_TOTAL_MATCHES: 1000,
      MAX_SNIPPETS_PER_FILE: 8,
      MAX_SNIPPETS_IPC: 2,
      MAX_RANGES_PER_LINE: 8,
      SNIPPET_WINDOW_CHARS: 260,
      CHUNK: 32,
      MAX_LINE_BYTES: 1 << 16,
      BATCH_FLUSH_MS: 16,
      BATCH_MAX_GROUPS: 8,
      BATCH_MAX_BYTES: 6000,
      MIN_CONTENT_QUERY_CHARS: 2,
      CONTENT_DEBOUNCE_MS: 90,
      MAX_SCAN_BYTES: 8 * 1024 * 1024,
      MAX_FILENAME_HITS: 20,
    }
  )
})

test('files comes first, then batches, then exactly one complete', async () => {
  const { kinds } = await run(small(), 'needle')
  assert.equal(kinds[0], 'files')
  assert.equal(kinds.at(-1), 'complete')
  assert.ok(kinds.length > 2)
  assert.ok(kinds.slice(1, -1).every((k) => k === 'batch'), kinds.join())
})

test('start settles before the first message', async () => {
  const seen: string[] = []
  const { promise, resolve } = Promise.withResolvers<void>()
  await engine.start(small().snapshot, 'n', ++generation, (m) => {
    seen.push(m.kind)
    if (m.kind === 'complete') resolve()
  })
  assert.deepEqual(seen, [])
  await promise
  assert.deepEqual(seen, ['files', 'complete'])
})

test('every message echoes the generation it was started with', async () => {
  const { msgs } = await run(small(), 'needle', { gen: 4242 })
  for (const m of msgs) assert.equal(m.gen, 4242)
  assert.equal(engine.generation, 4242)
})

test('an empty query is an empty files message and a complete, not an error', async () => {
  const r = await run(small(), '   ')
  assert.deepEqual(r.kinds, ['files', 'complete'])
  assert.deepEqual(r.files, [])
  assert.equal(r.done.scanned, 0)
  assert.equal(r.done.cancelled, false)
})

test('a one character query searches the names only', async () => {
  const r = await run(small(), 'n')
  assert.deepEqual(r.kinds, ['files', 'complete'])
  assert.ok(r.files.length > 0)
  assert.equal(r.done.scanned, 0)
})

test('a bad regex is terminal for its generation and no complete follows', async () => {
  const { msgs } = await run(small(), '/[/')
  assert.deepEqual(msgs, [{ kind: 'error', gen: generation, message: 'regex parse error:' }])
  assert.equal(engine.liveJobs, 0)
})

/* ── numbers and paths ────────────────────────────────────────────────────── */

test('a group id indexes the files, not the nodes of the tree', async () => {
  const { snapshot, nodes } = small()
  assert.ok(nodes.length > snapshot.files.length)
  const r = await run({ snapshot }, 'needle')
  const groups = [...r.groups, ...r.files]
  assert.ok(groups.length > 0)
  for (const g of groups) {
    assert.equal(snapshot.files[g.id]?.rel, g.rel)
    assert.equal(displayName(baseName(g.rel), false), g.name)
    if (nodes[g.id] === g.rel) {
      const folders = nodes.slice(0, g.id).filter((n) => !n.endsWith('.md'))
      assert.equal(folders.length, 0, 'the two may agree only before the first folder')
    }
  }
  assert.ok(groups.some((g) => nodes[g.id] !== g.rel))
})

test('a result is reached by its path', async () => {
  const fx = small()
  const { groups } = await run(fx, 'needle')
  assert.ok(groups.length > 0)
  for (const g of groups) assert.ok(statSync(join(fx.root, g.rel)).isFile())
})

/* ── what matches ─────────────────────────────────────────────────────────── */

test('words are AND across the file and OR on a line', async () => {
  assert.deepEqual((await run(small(), 'needle haystack')).rels, ['Alpha/Deep/two.md'])
})

test('smart case: an uppercase query finds strictly fewer, and is reported', async () => {
  const lower = await run(small(), 'needle')
  const upper = await run(small(), 'Needle')
  assert.ok(upper.groups.length < lower.groups.length)
  assert.deepEqual(upper.rels, ['Gamma/four.md'])
  assert.equal(lower.done.smartCase, false)
  assert.equal(upper.done.smartCase, true)
})

test('a literal query is never read as a regex, and /…/ is', async () => {
  const fx = fixture({ 'a.md': 'abc\n', 'b.md': 'a.c\n' })
  assert.deepEqual((await run(fx, 'a.c')).rels, ['b.md'])
  assert.deepEqual((await run(fx, '/a.c/')).rels, ['a.md', 'b.md'])
})

test('name matches rank first, then the most matching lines', async () => {
  const fx = small()
  write(fx.root, 'Beta/needle-in-the-name.md', 'needle\n')
  const r = await run(fx, 'needle')
  const byId = new Map(r.groups.map((g) => [g.id, g]))
  assert.equal(r.done.order.length, byId.size)
  const ordered = r.done.order.map((id) => byId.get(id) as FileGroup)
  assert.deepEqual(
    ordered.map((g) => g.rank),
    ordered.map((g) => g.rank).sort(compareRanks)
  )
  assert.equal(ordered[0]?.rel, 'Beta/needle-in-the-name.md')
  assert.equal(ordered.find((g) => g.rank[0] === 1)?.rel, 'Alpha/one.md')
})

test('ranks: a name first, then the number of lines, then the order of the vault', () => {
  const rank = (id: number, count: number, name: boolean): [number, number, number] => [
    name ? 0 : 1,
    0xffff_ffff - count,
    id,
  ]
  const ranks = [rank(9, 1, false), rank(3, 50, false), rank(7, 1, true), rank(1, 50, false)]
  assert.deepEqual(ranks.sort(compareRanks).map(([, , id]) => id), [7, 1, 3, 9])
})

/* ── snippets ─────────────────────────────────────────────────────────────── */

test('snippet offsets select exactly the match in a note with emoji and CJK', async () => {
  const line = '🎉 日本語のノート needle 続き'
  const { groups } = await run(fixture({ 'u.md': `filler\n${line}\n` }), 'needle')
  assert.equal(groups.length, 1)
  const s = groups[0]?.snippets[0] as Snippet
  assert.equal(s.line, 2)
  assert.deepEqual(s.ranges.map(([a, b]) => s.text.slice(a, b)), ['needle'])
  assert.equal(line.slice(s.col, s.col + s.len), 'needle')
})

test('at most two snippets are sent, and `more` marks the cap', async () => {
  const body = Array.from({ length: 40 }, (_, i) => `line ${i} needle\n`).join('')
  const fx = fixture({ 'many.md': body })
  const { groups } = await run(fx, 'needle')
  assert.equal(groups[0]?.snippets.length, MAX_SNIPPETS_IPC)
  assert.equal(groups[0]?.more, true)
  const all = await engine.expand(join(fx.root, 'many.md'), 'needle')
  assert.equal(all.length, MAX_SNIPPETS_PER_FILE)
})

/* ── names ────────────────────────────────────────────────────────────────── */

test('the filename phase matches names and has no content', async () => {
  const { files } = await run(small(), 'needle')
  assert.deepEqual(files.map((g) => g.rel), ['Beta/needle-in-the-name.md'])
  for (const g of files) {
    assert.deepEqual([g.snippets, g.matchCount, g.more], [[], 0, false])
    assert.deepEqual(g.rank, [0, 0xffff_ffff, g.id])
  }
})

test('names are highlighted in UTF-16 units, inside the name', async () => {
  const { files } = await run(fixture({ '🎉 party notes.md': 'x\n' }), 'party')
  assert.equal(files[0]?.name, '🎉 party notes')
  assert.deepEqual(files[0]?.nameRanges, [[3, 8]])
})

test('a query with a slash matches the path, and highlights nothing', async () => {
  const { files } = await run(small(), 'alpha/')
  assert.deepEqual(files.map((g) => g.rel), ['Alpha/Deep/two.md', 'Alpha/one.md'])
  assert.deepEqual(files.map((g) => g.nameRanges), [[], []])
})

test('the files section is capped, with the most occurrences first', async () => {
  const fx = many(80, (i) => `note_${String(i).padStart(3, '0')}.md`, () => 'x\n')
  assert.equal((await run(fx, 'note')).files.length, MAX_FILENAME_HITS)
  const twice = fixture({ 'a test.md': '', 'b test test.md': '', 'c test.md': '' })
  const { files } = await run(twice, 'test')
  assert.deepEqual(files.map((g) => g.name), ['b test test', 'a test', 'c test'])
})

test('letters in order are not a match', async () => {
  const fx = fixture({ 'alpha.md': 'x\n', 'feedback_clear_site_data_fresh_boot.md': 'x\n' })
  assert.deepEqual((await run(fx, 'zzq')).files, [])
  assert.deepEqual((await run(fx, 'test')).files, [])
})

test('name spans are UTF-16 and cover every occurrence', () => {
  assert.deepEqual(nameSpans('abcd', 'bc'), [[1, 3]])
  assert.deepEqual(nameSpans('ababa', 'ab'), [[0, 2], [2, 4]])
  assert.deepEqual(nameSpans('AbCd', 'bc'), [[1, 3]])
  assert.deepEqual(nameSpans('🎉ab', 'a'), [[2, 3]])
  assert.deepEqual(nameSpans('a🎉b', 'b'), [[3, 4]])
  assert.deepEqual(nameSpans('abc', 'zz'), [])
  assert.deepEqual(nameSpans('abc', ''), [])
  /* Only ASCII folds, or the offsets after an `İ` would be wrong. */
  assert.deepEqual(nameSpans('İab É', 'AB'), [[1, 3]])
  assert.deepEqual(nameSpans('É', 'é'), [])
})

test('a subsequence is not a substring match', () => {
  assert.deepEqual(nameSpans('feedback_clear_site_data_fresh_boot', 'test'), [])
  assert.deepEqual(nameSpans('my_test_notes', 'test'), [[3, 7]])
  assert.equal(nameSpans('my_configuration_note', 'conf').length, 1)
  assert.equal(nameSpans('clean_offline_notes_final', 'conf').length, 0)
})

test('occurrences are counted without overlap', () => {
  assert.equal(nameSpans('test_test_test', 'test').length, 3)
  assert.equal(nameSpans('a_test_note', 'test').length, 1)
  assert.equal(nameSpans('aaa', 'aa').length, 1)
  assert.equal(nameSpans('aaaa', 'aa').length, 2)
})

test('the name in a group is the file name without .md', async () => {
  const fx = fixture({
    'Projects/Deep/note_04.md': 'needle\n',
    'top.md': 'needle\n',
    'a/b.c.md': 'needle\n',
    'dir/UPPER.MD': 'needle\n',
  })
  const { groups } = await run(fx, 'needle')
  assert.deepEqual(new Map(groups.map((g) => [g.rel, g.name])), new Map([
    ['Projects/Deep/note_04.md', 'note_04'],
    ['a/b.c.md', 'b.c'],
    ['dir/UPPER.MD', 'UPPER'],
    ['top.md', 'top'],
  ].sort() as [string, string][]))
})

/* ── cancelling ───────────────────────────────────────────────────────────── */

test('the engine is empty at rest, and cancelAll leaves the number alone', async () => {
  const e = new Search()
  assert.equal(e.liveJobs, 0)
  assert.equal(e.generation, 0)
  const first = run(big, SLOW, { on: e, gen: 11 })
  const second = run(big, SLOW, { on: e, gen: 12 })
  assert.equal(e.liveJobs, 2)
  assert.equal(e.generation, 12)
  e.cancelAll()
  assert.equal(e.generation, 12)
  e.cancel(11)
  assert.equal(e.generation, 11)
  for (const r of [await first, await second]) {
    assert.deepEqual(r.kinds, ['complete'])
    assert.equal(r.done.cancelled, true)
  }
  assert.equal(e.liveJobs, 0)
  await e.dispose()
})

test('cancelling a number that is not running only records it', () => {
  const e = new Search()
  e.cancel(5)
  assert.equal(e.generation, 5)
  assert.equal(e.liveJobs, 0)
})

test('a superseded query dies in the wait, having opened no file', async () => {
  for (const wait of [0, 20]) {
    const t0 = performance.now()
    let tookMs = Infinity
    const old = run(big, 'zzqneedle', { hook: (m) => {
      if (m.kind === 'complete') tookMs = performance.now() - t0
    } })
    if (wait > 0) await sleep(wait)
    engine.cancel(++generation)
    const { done, groups } = await old
    assert.equal(done.gen, generation - 1)
    assert.equal(done.cancelled, true)
    assert.equal(done.scanned, 0)
    assert.deepEqual(groups, [])
    assert.ok(tookMs < CONTENT_DEBOUNCE_MS, `${tookMs} ms`)
    assert.equal(engine.liveJobs, 0)
  }
})

test('another key in the middle of a scan ends it, and no stale hit arrives', async () => {
  let next: Promise<Run> | undefined
  const old = await run(big, SLOW, {
    hook: atFirstBatch(() => { next = run(big, 'zzqneedle') }),
  })
  assert.equal(old.done.cancelled, true)
  assert.ok(old.done.scanned < big.snapshot.files.length, `scanned ${old.done.scanned}`)
  assert.deepEqual([...new Set(old.msgs.map((m) => m.gen))], [old.done.gen])
  assert.equal(old.done.order.length, old.groups.length)

  const { done, msgs } = await (next as Promise<Run>)
  assert.deepEqual([...new Set(msgs.map((m) => m.gen))], [old.done.gen + 1])
  assert.equal(done.cancelled, false)
  assert.equal(done.totalFiles, 38)
  assert.equal(done.scanned, 600)
  assert.equal(engine.liveJobs, 0)
  assert.ok((await busyMs(200)) < 100, 'no thread is left running')
})

test('cancelAll and cancel stop a running scan', async () => {
  for (const stop of [() => engine.cancelAll(), () => engine.cancel(generation)]) {
    const { done } = await run(big, SLOW, { hook: atFirstBatch(stop) })
    assert.equal(done.gen, generation)
    assert.equal(done.cancelled, true)
    assert.ok(done.scanned < big.snapshot.files.length)
    assert.equal(engine.generation, generation)
    assert.equal(engine.liveJobs, 0)
  }
})

test('the snapshot is let go when the search ends', async () => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  const ref = await (async () => {
    const { snapshot } = small()
    await run({ snapshot }, 'needle')
    return new WeakRef(snapshot)
  })()
  for (let i = 0; i < 20 && ref.deref() !== undefined; i++) {
    await sleep(5)
    gc()
  }
  assert.equal(ref.deref(), undefined)
})

/* ── long lines and hard patterns ─────────────────────────────────────────── */

const base64 = (length: number): string => randomBytes(length).toString('base64').slice(0, length)

test('a picture in a note does not hide the note, whatever the pattern', async () => {
  const picture = `![](data:image/png;base64,${base64(40_000)})`
  const fx = many(60, (i) => `n${i}.md`, (i) =>
    i === 0 ? 'write to bob@example.com\n' : `bob@example.com\n${picture}\nsee notes.md\n`
  )
  const cases: [string, number][] = [
    ['/\\S+@\\S+/', 60], ['/\\S+\\.md/', 59], ['/\\w+ to \\w+/', 1], ['/(x+x+)+#/', 0], ['/(a*|b*){40}c#/', 0],
  ]
  for (const [query, files] of cases) {
    const { done } = await run(fx, query)
    assert.deepEqual(
      [done.totalFiles, done.scanned, done.skipped, done.truncated],
      [files, 60, 0, false],
      query
    )
    assert.ok(done.elapsedMs < 2000, `${query}: ${done.elapsedMs} ms`)
  }
})

test('a search is stopped in the middle of a long note', async () => {
  const long = `zzqneedle\n${noise(64, 60_000)}`
  const fx = many(5 * CHUNK, (i) => `n${i}.md`, (i) => (i % CHUNK === 1 ? long : 'zzqneedle\n'))
  let next: Promise<Run> | undefined
  let startedAt = 0
  const old = await run(fx, SLOW, {
    hook: atFirstBatch(() => {
      startedAt = performance.now()
      next = run(fx, 'zzqneedle')
    }),
  })
  assert.equal(old.done.cancelled, true)
  assert.equal((await next)?.done.totalFiles, 5 * CHUNK)
  /* The notes that were being searched need several seconds each. */
  assert.ok(performance.now() - startedAt < 1000, `${performance.now() - startedAt} ms`)
  assert.ok((await busyMs(200)) < 100, 'no thread is left running')
})

/* ── a vault that changes under the search ────────────────────────────────── */

test('a deleted file is skipped and never an error', async () => {
  const fx = many(40, (i) => `n${i}.md`, () => 'zzqneedle\n')
  for (let i = 0; i < 40; i += 2) unlinkSync(join(fx.root, `n${i}.md`))
  assert.equal(fx.snapshot.files.length, 40)
  const { done, kinds } = await run(fx, 'zzqneedle')
  assert.equal(done.cancelled, false)
  assert.deepEqual([done.skipped, done.scanned, done.totalFiles], [20, 20, 20])
  assert.ok(!kinds.includes('error'))
})

test('a new file appears only in the next snapshot', async () => {
  const fx = fixture({ 'old.md': 'zzqneedle\n' })
  write(fx.root, 'new.md', 'zzqneedle\n')
  assert.deepEqual((await run(fx, 'zzqneedle')).rels, ['old.md'])
  const next = { snapshot: snapshotOf(fx.root, 2) }
  assert.deepEqual((await run(next, 'zzqneedle')).rels, ['new.md', 'old.md'])
})

test('a search keeps the snapshot it started with', async () => {
  const fx = small()
  const old = run(fx, 'needle')
  const replacement = snapshotOf(fx.root, 2)
  assert.notEqual(fx.snapshot, replacement)
  assert.ok((await old).groups.length > 0)
  assert.deepEqual([fx.snapshot.epoch, replacement.epoch], [1, 2])
})

/* ── limits ───────────────────────────────────────────────────────────────── */

test('a note over 8 MB is not read, but its name is found', async () => {
  const fx = fixture({
    'huge.md': Buffer.alloc(9 * 1024 * 1024, 'zzqneedle padding line that is not very long\n'),
    'small.md': 'zzqneedle\n',
  })
  const { rels, done } = await run(fx, 'zzqneedle')
  assert.deepEqual(rels, ['small.md'])
  assert.deepEqual([done.scanned, done.skipped], [1, 1])
  assert.ok((await run(fx, 'huge')).files.some((g) => g.rel === 'huge.md'))
})

test('a note with a line of 64 KiB is skipped, not an error, and counts as scanned', async () => {
  const fx = fixture({
    'long.md': `zzqneedle\n${'a'.repeat(MAX_LINE_BYTES)}\n`,
    'longest.md': `zzqneedle\n${'a'.repeat(MAX_LINE_BYTES - 1)}\n`,
    'ok.md': 'zzqneedle\n',
  })
  const { rels, done, kinds } = await run(fx, 'zzqneedle')
  assert.deepEqual(rels, ['longest.md', 'ok.md'])
  assert.deepEqual([done.scanned, done.skipped, done.totalMatches], [3, 1, 2])
  assert.ok(!kinds.includes('error'))
})

test('a credentials note is found by its name and never by its text', async () => {
  const fx = fixture({
    'zzqneedle keys.md': '---\ncairn-type: secrets\n---\nzzqneedle hunter2\n',
    'plain.md': 'zzqneedle\n',
  })
  const r = await run(fx, 'zzqneedle')
  assert.deepEqual(r.files.map((g) => g.rel), ['zzqneedle keys.md'])
  assert.deepEqual(r.rels, ['plain.md'])
  assert.deepEqual([r.done.scanned, r.done.skipped], [1, 1])
  assert.ok(!JSON.stringify(r.msgs).includes('hunter2'))
  assert.deepEqual(await engine.expand(join(fx.root, 'zzqneedle keys.md'), 'zzqneedle'), [])
})

test('the file cap cuts the search short and says so', async () => {
  const fx = many(MAX_FILES + 60, (i) => `d${i % 20}/n${i}.md`, () => 'zzqneedle\n')
  const { done, groups } = await run(fx, 'zzqneedle')
  assert.equal(done.truncated, true)
  assert.equal(done.totalFiles, MAX_FILES)
  assert.equal(groups.length, MAX_FILES)
  assert.deepEqual([...done.order].sort(), groups.map((g) => g.id).sort())
})

test('the match cap cuts the search short and says so', async () => {
  const fx = many(400, (i) => `n${i}.md`, () => 'aa\n'.repeat(20) + 'bb\n')
  const { done } = await run(fx, 'aa bb')
  assert.equal(done.truncated, true)
  assert.ok(done.totalMatches >= MAX_TOTAL_MATCHES)
  assert.ok(done.scanned < 400)
})

test('a vault with no notes completes cleanly', async () => {
  const { kinds, done } = await run(fixture({}), 'anything')
  assert.deepEqual(kinds, ['files', 'complete'])
  assert.deepEqual(
    { ...done, elapsedMs: 0 },
    {
      kind: 'complete',
      gen: generation,
      order: [],
      totalMatches: 0,
      totalFiles: 0,
      scanned: 0,
      skipped: 0,
      truncated: false,
      smartCase: false,
      cancelled: false,
      elapsedMs: 0,
    }
  )
})

test('the counts of the groups add up', async () => {
  const { done, groups } = await run(small(), 'needle')
  assert.equal(done.totalFiles, groups.length)
  assert.equal(done.totalMatches, groups.reduce((n, g) => n + g.matchCount, 0))
  for (const g of groups) {
    assert.ok(g.matchCount > 0)
    assert.equal(g.more, false)
  }
})

/* ── batches ──────────────────────────────────────────────────────────────── */

test('hits are batched, not sent one by one', async () => {
  const fx = many(150, (i) => `d${i % 10}/n${i}.md`, () => 'zzqneedle\n')
  const { batches, groups } = await run(fx, 'zzqneedle')
  assert.equal(groups.length, 150)
  assert.ok(batches.length < groups.length / 2, `${batches.length} messages`)
  for (const batch of batches) assert.ok(batch.length <= BATCH_MAX_GROUPS)
})

const group = (id: number, rel: string, snippets: Snippet[]): FileGroup => ({
  id,
  rel,
  name: 'x',
  nameRanges: [],
  snippets,
  matchCount: 3,
  more: false,
  rank: [1, 0xffff_ffff - 3, id],
})

test('batches respect both caps and cut the snippets', () => {
  const s: Snippet = { line: 1, text: 's'.repeat(300), ranges: [[0, 1]], col: 0, len: 1 }
  const groups = Array.from({ length: 40 }, (_, i) =>
    group(i, `f${i}.md`, new Array<Snippet>(MAX_SNIPPETS_PER_FILE).fill(s))
  )
  const sent: FileGroup[][] = []
  flushBatches((m) => {
    assert.ok(m.kind === 'batch')
    assert.equal(m.gen, 7)
    sent.push(m.groups)
  }, 7, groups)
  for (const batch of sent) {
    assert.ok(batch.length <= BATCH_MAX_GROUPS)
    for (const g of batch) assert.equal(g.snippets.length, MAX_SNIPPETS_IPC)
  }
  assert.deepEqual(sent.flat().map((g) => g.id), groups.map((g) => g.id))
  assert.ok(sent.length > 40 / BATCH_MAX_GROUPS, 'the byte cap comes first here')
})

test('a single oversized group is still sent', () => {
  const sent: SearchMsg[] = []
  flushBatches((m) => sent.push(m), 1, [group(0, 'x'.repeat(20_000), [])])
  assert.equal(sent.length, 1)
})

/* ── expand ───────────────────────────────────────────────────────────────── */

test('expand reads the file as it is now, and a deleted one is empty', async () => {
  const { root } = fixture({ 'e.md': 'zzqneedle one\nnope\nzzqneedle two\n' })
  const path = join(root, 'e.md')
  assert.deepEqual((await engine.expand(path, 'zzqneedle')).map((s) => s.line), [1, 3])
  write(root, 'e.md', 'zzqneedle only once now\n')
  assert.equal((await engine.expand(path, 'zzqneedle')).length, 1)
  assert.equal((await engine.expand(path, '/zzq\\w+/')).length, 1)
  assert.deepEqual(await engine.expand(path, '/[/'), [])
  assert.deepEqual(await engine.expand(path, ''), [])
  unlinkSync(path)
  assert.deepEqual(await engine.expand(path, 'zzqneedle'), [])
})

test('expand of the largest note does not hold up the thread that asks', async () => {
  const { root } = fixture({ 'a.md': `${noise(8000, 1000)}bob@example.com\n` })
  const ms = await longestBlock(async () => {
    const [found] = await engine.expand(join(root, 'a.md'), '/\\S+@\\S+/')
    assert.deepEqual([found?.line, found?.text], [8001, 'bob@example.com'])
  })
  assert.ok(ms < 100, `${ms} ms`)
})

test('expand does not wait for a search', async () => {
  const { root } = fixture({ 'a.md': 'zzqneedle\n' })
  let expanded: Promise<Snippet[]> | undefined
  let running = true
  const search = run(big, SLOW, {
    hook: atFirstBatch(() => { expanded = engine.expand(join(root, 'a.md'), 'zzqneedle') }),
  }).finally(() => { running = false })
  while (expanded === undefined) await sleep(1)
  assert.equal((await expanded).length, 1)
  assert.equal(running, true)
  engine.cancelAll()
  assert.equal((await search).done.cancelled, true)
})

test('another search ends an expand that nobody waits for any more', async () => {
  const { root } = fixture({ 'long.md': noise(4000, 1000), 'short.md': 'zzqneedle\n' })
  const { url, count: begun } = customWorker('begun', `
    parentPort.on('message', log)
    await import(${JSON.stringify(realWorker)})
  `)
  const e = new Search({ source: { url } })
  const expand = (name: string, query: string): Promise<Snippet[]> =>
    e.expand(join(root, name), query)
  for (const stop of [() => e.cancel(1), () => e.cancel(2), () => e.cancelAll()]) {
    const before = begun()
    const slow = [1, 2, 3].map(() => expand('long.md', SLOW))
    while (begun() === before) await sleep(1)
    const t0 = performance.now()
    stop()
    const next = expand('short.md', 'zzqneedle')
    assert.deepEqual(await Promise.all(slow), [[], [], []])
    assert.equal((await next).length, 1)
    assert.ok(performance.now() - t0 < 300, `${performance.now() - t0} ms`)
    assert.equal(begun(), before + 2, 'the ones that were still waiting are left out')
  }
  /* The end of the search that found the note is not the end of its result. */
  const wanted = expand('short.md', 'zzqneedle')
  e.cancel(e.generation)
  assert.equal((await wanted).length, 1)
  await e.dispose()
})

/* ── the threads ──────────────────────────────────────────────────────────── */

test('a thread that cannot start is an error, not an empty result', async () => {
  const e = new Search({ source: { url: pathToFileURL(join(scratch, 'missing.mjs')).href } })
  const r = await run(small(), 'needle', { on: e })
  assert.deepEqual(r.kinds, ['files', 'error'])
  assert.equal(e.liveJobs, 0)
  await e.dispose()
})

test('dispose comes to an end when nothing else keeps the process alive', () => {
  const search = new URL('../src/search.ts', import.meta.url).href
  /* Which thread ends first differs from round to round. */
  const code = `
    const { Search } = await import(${JSON.stringify(search)})
    const snapshot = { root: '/nope', epoch: 1, files: [{ rel: 'a.md', mtimeMs: 1 }] }
    for (let gen = 0; gen < 25; gen++) {
      const e = new Search({ source: { url: 'file:///nope/missing.mjs' } })
      await new Promise((done) => {
        void e.start(snapshot, 'needle', gen, (m) => { if (m.kind === 'error') done() })
      })
      await e.dispose()
    }
    console.log('all of them')`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' })
  assert.deepEqual([child.status, child.stdout], [0, 'all of them\n'], child.stderr)
})

const realWorker = new URL('../src/search-worker.ts', import.meta.url).href

/** A worker made of `code`; `count` tells how often that has called `log`. */
function customWorker(name: string, code: string): { url: string; count: () => number } {
  const path = join(scratch, `${name}.mjs`)
  const log = join(scratch, `${name}.log`)
  writeFileSync(log, '')
  writeFileSync(path, `
    import { appendFileSync } from 'node:fs'
    import { parentPort } from 'node:worker_threads'
    const log = () => appendFileSync(${JSON.stringify(log)}, '.')
    ${code}
  `)
  return { url: pathToFileURL(path).href, count: () => statSync(log).size }
}

/** The real one; `count` tells how often it has been started. */
const countedWorker = (name: string): ReturnType<typeof customWorker> =>
  customWorker(name, `log(); await import(${JSON.stringify(realWorker)})`)

test('threads that die are one error, and the next search has new ones', async () => {
  const flag = join(scratch, 'died')
  const { url } = customWorker('dies-once', `
    import { existsSync, writeFileSync } from 'node:fs'
    if (existsSync(${JSON.stringify(flag)})) await import(${JSON.stringify(realWorker)})
    else parentPort.once('message', () => {
      writeFileSync(${JSON.stringify(flag)}, '')
      throw new Error('boom')
    })
  `)
  const e = new Search({ source: { url } })
  const { kinds, msgs } = await run(small(), 'needle', { on: e })
  assert.deepEqual(kinds, ['files', 'error'])
  assert.deepEqual(msgs.at(-1), { kind: 'error', gen: generation, message: 'boom' })
  assert.equal(e.liveJobs, 0)
  assert.equal((await run(small(), 'needle', { on: e })).groups.length, 3)
  await e.dispose()
})

test('a thread that ends without an error is one too', async () => {
  const { url } = customWorker('leaves', `parentPort.once('message', () => process.exit(3))`)
  const e = new Search({ source: { url } })
  const { msgs } = await run(small(), 'needle', { on: e })
  assert.deepEqual(msgs.at(-1), {
    kind: 'error',
    gen: generation,
    message: 'the search thread ended with code 3',
  })
  await e.dispose()
})

test('a thread is kept for the next request, and a new one takes its place when none comes', async () => {
  const { root } = fixture({ 'a.md': 'zzqneedle\n' })
  const real = countedWorker('counted')
  const ask = async (e: Search): Promise<void> => {
    assert.equal((await e.expand(join(root, 'a.md'), 'zzqneedle')).length, 1)
  }
  const patient = new Search({ source: real, idleMs: 60_000 })
  for (let i = 0; i < 5; i++) await ask(patient)
  assert.equal(real.count(), 1)
  await patient.dispose()

  const hasty = new Search({ source: real, idleMs: 100 })
  await ask(hasty)
  assert.equal(real.count(), 2)
  for (let i = 0; i < 200 && real.count() < 3; i++) await sleep(10)
  /* The new one has read nothing, so it can stay. */
  await sleep(300)
  assert.equal(real.count(), 3)
  await ask(hasty)
  assert.equal(real.count(), 3, 'the request found a thread that was there')
  await hasty.dispose()
  await sleep(300)
  assert.equal(real.count(), 3, 'none comes after the last one')
})

test('the threads are there before the first search of a vault', async () => {
  const real = countedWorker('early-start')
  const e = new Search({ source: real })
  /* Two vaults, one right after the other. */
  e.warmSoon()
  await sleep(100)
  e.warmSoon()
  assert.equal(real.count(), 0, 'not while the page draws the vault')
  await sleep(1_500)
  assert.equal(real.count(), SEARCH_THREADS + 1)
  assert.equal((await run(small(), 'needle', { on: e })).groups.length, 3)
  assert.equal(real.count(), SEARCH_THREADS + 1)
  await e.dispose()

  const closed = new Search({ source: real })
  closed.warmSoon()
  await closed.dispose()
  await sleep(1_500)
  assert.equal(real.count(), SEARCH_THREADS + 1)
})

test('the thread that opens a result runs before the first click on one', async () => {
  const notes = fixture({ 'a.md': 'zzqneedle\n' })
  const real = countedWorker('early')
  const e = new Search({ source: real })
  await run(notes, 'zzqneedle', { on: e })
  await sleep(200)
  assert.equal(real.count(), SEARCH_THREADS + 1)
  assert.equal((await e.expand(join(notes.root, 'a.md'), 'zzqneedle')).length, 1)
  assert.equal(real.count(), SEARCH_THREADS + 1)
  await e.dispose()
})

test('a thread is not idle while it works, however long that takes', async () => {
  const { root } = fixture({ 'long.md': `${noise(600, 1000)}zzqneedle\n`, 'short.md': 'zzqneedle\n' })
  const idleMs = 30
  const e = new Search({ idleMs })
  await e.expand(join(root, 'short.md'), SLOW)
  const t0 = performance.now()
  assert.equal((await e.expand(join(root, 'long.md'), SLOW)).length, 1)
  assert.ok(performance.now() - t0 > 3 * idleMs, `${performance.now() - t0} ms`)
  await e.dispose()
})

test('a thread that stops when it is told to is kept', async () => {
  const real = countedWorker('stopped')
  const e = new Search({ source: real })
  const stopped = await run(big, SLOW, { on: e, hook: atFirstBatch(() => e.cancelAll()) })
  assert.equal(stopped.done.cancelled, true)
  /* Long enough for whoever still wants to end the thread for the search before. */
  const { done } = await run(big, SLOW, { on: e })
  assert.ok(done.elapsedMs > STOP_GRACE_MS, `${done.elapsedMs} ms`)
  assert.equal(done.scanned, 600)
  /* And the one that opens results. */
  assert.equal(real.count(), SEARCH_THREADS + 1)
  await e.dispose()
})

test('threads that a dead disk holds do not hold the next search', { timeout: 20_000 }, async (t) => {
  /* A pipe that nobody writes to is the disk: who opens it waits in the kernel,
   * where nothing but the "disk" can end the call. */
  const dead = many(SEARCH_THREADS * CHUNK, (i) => `n${i}.md`, () => 'zzqneedle\n')
  const healthy = fixture({ 'a.md': 'zzqneedle\n' })
  const pipe = join(scratch, 'pipe')
  execFileSync('mkfifo', [pipe])
  const { url, count: held } = customWorker('held', `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const { openSync } = fs
    fs.openSync = (path, ...rest) => {
      if (String(path).startsWith(${JSON.stringify(dead.root)})) {
        log()
        openSync(${JSON.stringify(pipe)}, 'r')
      }
      return openSync(path, ...rest)
    }
    syncBuiltinESMExports()
    await import(${JSON.stringify(realWorker)})
  `)
  const holds = async (n: number): Promise<void> => {
    while (held() < n) await sleep(5)
  }
  const revive = (): void => closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK))
  let isDead = true
  /* A thread cannot be ended before that, and it would keep this process. */
  t.after(() => isDead && revive())

  const e = new Search({ source: { url } })
  const search = run(dead, 'zzqneedle', { on: e })
  await holds(SEARCH_THREADS)
  e.cancelAll()
  assert.equal((await search).done.cancelled, true)
  assert.deepEqual((await run(healthy, 'zzqneedle', { on: e })).rels, ['a.md'])
  assert.equal(e.isHeld, true)

  const lines = e.expand(join(dead.root, 'n0.md'), 'zzqneedle')
  await holds(SEARCH_THREADS + 1)
  e.cancelAll()
  assert.deepEqual(await lines, [])
  assert.equal((await e.expand(join(healthy.root, 'a.md'), 'zzqneedle')).length, 1)
  assert.equal(e.isHeld, true)
  revive()
  isDead = false
  while (e.isHeld) await sleep(5)
  await e.dispose()
})

test('the threads run from a bundle too', async () => {
  const outdir = join(scratch, 'bundle')
  await build({
    entryPoints: [new URL('../src/search-worker.ts', import.meta.url).pathname],
    outdir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'error',
  })
  const e = new Search({ source: threadSource('search-worker', pathToFileURL(outdir).href + '/') })
  assert.equal((await run(small(), 'needle', { on: e })).groups.length, 3)
  await e.dispose()
})

test('the threads never keep the process alive', async () => {
  const { root } = small()
  const script = join(scratch, 'exits.mjs')
  writeFileSync(script, `
    import { Search } from ${JSON.stringify(new URL('../src/search.ts', import.meta.url).href)}
    const files = [{ rel: 'Alpha/one.md', mtimeMs: 0 }]
    const { promise, resolve } = Promise.withResolvers()
    void new Search().start({ root: ${JSON.stringify(root)}, files, epoch: 1 }, 'needle', 1, (m) => {
      if (m.kind === 'complete') resolve(m)
    })
    console.log((await promise).totalFiles)
  `)
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
  const giveUp = setTimeout(() => child.kill(), 10_000)
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  const { promise, resolve } = Promise.withResolvers<number | null>()
  child.on('close', resolve)
  assert.equal(await promise, 0)
  clearTimeout(giveUp)
  assert.equal(out, '1\n')
})

test('dispose ends the running search and refuses the next', async () => {
  const e = new Search()
  let disposed: Promise<void> | undefined
  const r = await run(big, SLOW, { on: e, hook: atFirstBatch(() => { disposed = e.dispose() }) })
  assert.equal(r.done.cancelled, true)
  await disposed
  assert.equal(e.liveJobs, 0)
  assert.deepEqual(await e.expand(join(big.root, 'd0/note_0.md'), 'zzqneedle'), [])
  const late = await run(big, 'zzqneedle', { on: e })
  assert.deepEqual(late.kinds, ['complete'])
  assert.equal(late.done.cancelled, true)
  await e.dispose()
})

test('dispose answers those who are still waiting', async () => {
  const { root } = fixture({ 'a.md': noise(4000, 1000) })
  const e = new Search()
  const waiting = [1, 2, 3].map(() => e.expand(join(root, 'a.md'), SLOW))
  await e.dispose()
  assert.deepEqual(await Promise.all(waiting), [[], [], []])
})

/* ── speed, on a vault from `tools/gen-vault.sh` ──────────────────────────── */

const median = (ms: number[]): number =>
  ms.toSorted((a, b) => a - b)[Math.floor(ms.length / 2)] as number

/** The worst median of a query that matches nothing, two that stop at the cap,
 *  one with two words, one with words of nearly every line and one of none, and a
 *  pattern that starts to match on nearly every line and never does. The first run
 *  is not counted. */
async function slowestQuery(root: string, label: string): Promise<number> {
  const snapshot = snapshotOf(root, 1)
  let worst = 0
  const pattern = '/\\w+ .{20,200} zzqabsent/'
  const queries = [
    'zzqabsent', 'memory', 'latency', 'postmortem handshake', 'the and of zzqabsent', pattern,
  ]
  for (const query of queries) {
    const ms: number[] = []
    for (let i = 0; i < 10; i++) {
      const { done } = await run({ snapshot }, query)
      assert.equal(done.cancelled, false)
      if (i > 0) ms.push(done.elapsedMs)
    }
    console.log(`${label}: ${query} ${median(ms).toFixed(1)} ms`)
    worst = Math.max(worst, median(ms))
  }
  return worst
}

const vault10 = process.env['CAIRN_VAULT_10MB']
const vault25 = process.env['CAIRN_VAULT_25MB']

test('gate G4: at most 65 ms over the 10 MB vault', { skip: !vault10 && 'needs $CAIRN_VAULT_10MB' }, async () => {
  const worst = await slowestQuery(vault10 as string, '10 MB')
  assert.ok(worst <= 65, `${worst} ms`)
})

test('for information: the 25 MB vault', { skip: !vault25 && 'needs $CAIRN_VAULT_25MB' }, async () => {
  await slowestQuery(vault25 as string, '25 MB')
})

test('names within one frame, the first batch within 30 ms of the scan', { skip: !vault10 && 'needs $CAIRN_VAULT_10MB' }, async () => {
  const snapshot = snapshotOf(vault10 as string, 1)
  for (const query of ['c', 'note', 'memory', 'n04', 'meetings/retro', 'zzqabsent']) {
    for (let i = 0; i < 6; i++) {
      const at = new Map<string, number>()
      const t0 = performance.now()
      await run({ snapshot }, query, {
        hook: (m) => { if (!at.has(m.kind)) at.set(m.kind, performance.now() - t0) },
      })
      if (i === 0) continue
      const names = at.get('files') as number
      const batch = at.get('batch') ?? 0
      assert.ok(names < 16, `${query}: names after ${names} ms`)
      assert.ok(batch < CONTENT_DEBOUNCE_MS + 30, `${query}: first batch after ${batch} ms`)
    }
  }
})
