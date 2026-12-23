import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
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

import type { FileGroup, SearchMsg, Snippet } from '../../src/ipc.d'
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

/** With `SLOW` a scan of this takes some hundred milliseconds, so the first
 *  batch always comes in the middle of it. */
let big: Fixture
const SLOW = '/zzqneedle|[a-z ]+zzq/'
before(() => {
  const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do\n'.repeat(130)
  big = many(
    600,
    (i) => `d${i % 60}/note_${i}.md`,
    (i) => (i % 16 === 0 ? 'zzqneedle here\n' : '') + filler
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
  assert.equal(engine.expand(join(fx.root, 'many.md'), 'needle').length, MAX_SNIPPETS_PER_FILE)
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

/* ── patterns that do not come back ───────────────────────────────────────── */

const TRAP = `${'x'.repeat(60)}\n`
const HANGS = '/(x+x+)+y/'

test('a note that the pattern hangs on is skipped, and all the others are found', async () => {
  const fx = many(100, (i) => `n${i}.md`, (i) => (i === 40 ? TRAP : 'xxy\n'))
  const t0 = performance.now()
  const { done, groups } = await run(fx, HANGS)
  assert.ok(performance.now() - t0 < 4000)
  assert.equal(groups.length, 99)
  assert.equal(new Set(groups.map((g) => g.id)).size, 99)
  assert.deepEqual(
    [done.scanned, done.skipped, done.totalFiles, done.totalMatches],
    [100, 1, 99, 99]
  )
  assert.deepEqual([done.truncated, done.cancelled], [false, false])
  assert.ok((await busyMs(200)) < 100, 'the thread is gone')
  assert.equal((await run(fx, 'xxy')).done.totalFiles, 99, 'and replaced')
})

test('the next search does not wait for a pattern that hangs', async () => {
  /* One trap for each thread. */
  const fx = many(4 * CHUNK, (i) => `n${i}.md`, (i) => (i % CHUNK === 5 ? TRAP : 'xxy\n'))
  const old = run(fx, HANGS)
  await sleep(CONTENT_DEBOUNCE_MS + 200)
  const t0 = performance.now()
  const next = run(fx, 'xxy')
  const { done } = await old
  assert.ok(performance.now() - t0 < 100, 'it is told at once')
  assert.equal(done.cancelled, true)
  assert.equal((await next).done.totalFiles, 4 * CHUNK - 4)
  assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`)
  assert.ok((await busyMs(200)) < 100, 'the threads are gone')
})

test('a pattern that hangs on every note ends the search, which says so', async () => {
  const fx = many(200, (i) => `n${i}.md`, () => TRAP)
  const t0 = performance.now()
  const { kinds, done } = await run(fx, HANGS)
  assert.ok(performance.now() - t0 < 6000, `${performance.now() - t0} ms`)
  assert.deepEqual(kinds, ['files', 'complete'])
  assert.deepEqual([done.truncated, done.cancelled, done.totalFiles], [true, false, 0])
  assert.ok(done.skipped >= 8 && done.skipped < 20, `${done.skipped}`)
})

test('expand gives up on a pattern that hangs', () => {
  const { root } = fixture({ 'a.md': TRAP, 'b.md': 'xxy\n' })
  const t0 = performance.now()
  assert.deepEqual(engine.expand(join(root, 'a.md'), HANGS), [])
  assert.ok(performance.now() - t0 < 1500)
  assert.equal(engine.expand(join(root, 'b.md'), HANGS).length, 1)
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
  assert.deepEqual(engine.expand(join(fx.root, 'zzqneedle keys.md'), 'zzqneedle'), [])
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

test('expand reads the file as it is now, and a deleted one is empty', () => {
  const { root } = fixture({ 'e.md': 'zzqneedle one\nnope\nzzqneedle two\n' })
  const path = join(root, 'e.md')
  assert.deepEqual(engine.expand(path, 'zzqneedle').map((s) => s.line), [1, 3])
  write(root, 'e.md', 'zzqneedle only once now\n')
  assert.equal(engine.expand(path, 'zzqneedle').length, 1)
  assert.equal(engine.expand(path, '/zzq\\w+/').length, 1)
  assert.deepEqual(engine.expand(path, '/[/'), [])
  assert.deepEqual(engine.expand(path, ''), [])
  unlinkSync(path)
  assert.deepEqual(engine.expand(path, 'zzqneedle'), [])
})

/* ── the threads ──────────────────────────────────────────────────────────── */

test('a thread that cannot start is an error, not an empty result', async () => {
  const e = new Search({ workerUrl: pathToFileURL(join(scratch, 'missing.mjs')) })
  const r = await run(small(), 'needle', { on: e })
  assert.deepEqual(r.kinds, ['files', 'error'])
  assert.equal(e.liveJobs, 0)
  await e.dispose()
})

test('a thread that dies is an error, and the next search has a new one', async () => {
  const url = join(scratch, 'dies-once.mjs')
  const flag = join(scratch, 'died')
  const real = new URL('../src/search-worker.ts', import.meta.url).href
  writeFileSync(url, `
    import { existsSync, writeFileSync } from 'node:fs'
    import { parentPort } from 'node:worker_threads'
    if (existsSync(${JSON.stringify(flag)})) await import(${JSON.stringify(real)})
    else parentPort.once('message', () => { writeFileSync(${JSON.stringify(flag)}, ''); throw new Error('boom') })
  `)
  const e = new Search({ workerUrl: pathToFileURL(url) })
  const { msgs } = await run(small(), 'needle', { on: e })
  assert.deepEqual(msgs.at(-1), { kind: 'error', gen: generation, message: 'boom' })
  await sleep(100)
  assert.equal((await run(small(), 'needle', { on: e })).groups.length, 3)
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
  const e = new Search({ workerUrl: pathToFileURL(join(outdir, 'search-worker.mjs')) })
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
  const late = await run(big, 'zzqneedle', { on: e })
  assert.deepEqual(late.kinds, ['complete'])
  assert.equal(late.done.cancelled, true)
  await e.dispose()
})

/* ── speed, on a vault from `tools/gen-vault.sh` ──────────────────────────── */

const median = (ms: number[]): number =>
  ms.toSorted((a, b) => a - b)[Math.floor(ms.length / 2)] as number

/** The worst median of a query that matches nothing, two that stop at the cap,
 *  and one with two words. The first run is not counted. */
async function slowestQuery(root: string, label: string): Promise<number> {
  const snapshot = snapshotOf(root, 1)
  let worst = 0
  for (const query of ['zzqabsent', 'memory', 'latency', 'postmortem handshake']) {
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
