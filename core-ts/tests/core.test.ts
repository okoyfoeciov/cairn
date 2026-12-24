/* The commands, driven without a thread. The watcher says only what a test makes
 * it say, except in the `live` tests at the end. */

import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn } from 'node:child_process'
import fs, {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  promises,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import type { PathLike } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, describe } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import type { SearchMsg, VaultInfo } from '../../src/ipc-types.ts'
import { seams as writeSeams } from '../src/atomic-write.ts'
import { Core } from '../src/core.ts'
import { probeDir } from '../src/disk-probe.ts'
import { VaultError } from '../src/error.ts'
import { FILE_FRAME_HEADER, FILE_FRAME_MAGIC } from '../src/read.ts'
import { Search } from '../src/search.ts'
import { STOP_GRACE_MS } from '../src/search-thread.ts'
import { SORT_MTIME_DESC, SORT_NAME_ASC, SORT_NAME_DESC } from '../src/tree.ts'
import { degradeHint, VaultWatcher, WatchStartError } from '../src/watcher.ts'
import type { DegradeReason, WatchEvent } from '../src/watcher.ts'
import { decodeNote } from './decode-note.ts'
import { patchBuiltin } from './patch-builtin.ts'
import { test } from './watching-test.ts'

/** For what would otherwise wait for ever when it goes wrong. */
const LIMIT = { timeout: 15_000 }
const NOT_ROOT = { skip: process.getuid?.() === 0 && 'root may open every folder' }

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-core-')))
after(() => rmSync(scratch, { recursive: true, force: true }))
/* No test here uses the real trash. This makes sure of it. */
process.env['XDG_DATA_HOME'] = join(scratch, 'data')

/* ── vaults on disk ───────────────────────────────────────────────────────── */

type Files = Record<string, string | Uint8Array>

const FILES: Files = {
  'Top.md': '# top\n',
  'Projects/Plan.md': '# plan\n',
  'Projects/2026/Q1.md': '# q1\n',
}
const SECRET = '---\ncairn-type: secrets\n---\n'

/** Long ago, in seconds. The tree keeps whole seconds, so a test that changes a
 *  file says to which second. */
const OLD = 1_600_000_000

function put(root: string, rel: string, body: string | Uint8Array, seconds = OLD): void {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  utimesSync(abs, seconds, seconds)
}

/** `<a new folder>/vault`. The folder around it is the "outside". */
function makeVault(files: Files = FILES): string {
  const root = join(mkdtempSync(join(scratch, 't-')), 'vault')
  mkdirSync(root)
  for (const [rel, body] of Object.entries(files)) put(root, rel, body)
  return root
}

/** Every entry below `dir`, with its content. */
function disk(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const abs = join(e.parentPath, e.name)
    out[abs.slice(dir.length + 1)] = e.isFile() ? readFileSync(abs, 'utf8') : '(not a file)'
  }
  return out
}

const read = (root: string, rel: string): string => readFileSync(join(root, rel), 'utf8')

/* ── state.json ───────────────────────────────────────────────────────────── */

interface StateFile {
  vault?: string
  recents: string[]
  vaults: Record<string, { sort: number; scroll_top?: number }>
}

function writeState(state: StateFile): string {
  const path = join(mkdtempSync(join(scratch, 'state-')), 'state.json')
  writeFileSync(path, JSON.stringify({ v: 1, ...state }))
  return path
}
const readState = (path: string): StateFile => JSON.parse(readFileSync(path, 'utf8')) as StateFile

/* ── a core ───────────────────────────────────────────────────────────────── */

class FakeWatcher {
  readonly tell: (ev: WatchEvent) => void
  closed = false
  /** Collected and not sent yet; closing sends it, as the real one does. */
  pending: WatchEvent | undefined

  constructor(sink: (ev: WatchEvent) => void) {
    this.tell = sink
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.pending !== undefined) this.tell(this.pending)
  }
}

/** By vault root. A root that is not here gets the real watcher. */
const quiet = new Map<string, Rig>()
const realStart = VaultWatcher.start
VaultWatcher.start = (root, selfWrites, sink) => {
  const rig = quiet.get(root)
  if (rig === undefined) return realStart.call(VaultWatcher, root, selfWrites, sink)
  if (rig.watchFails !== undefined) throw new WatchStartError(rig.watchFails)
  const watcher = new FakeWatcher(sink)
  rig.watchers.push(watcher)
  return watcher as unknown as VaultWatcher
}

type Flush = Extract<WatchEvent, { kind: 'flush' }>
const flush = (what: Partial<Flush> = {}): Flush => ({
  kind: 'flush',
  contentHits: [],
  fullRescan: false,
  ...what,
})

class Rig {
  readonly core: Core
  readonly search: Search
  readonly events: { event: string; payload: unknown }[] = []
  /** What `current_vault` said at each step of an open. */
  readonly loading: { on: boolean; state: string; watched: boolean }[] = []
  readonly trashed: string[] = []
  trashFails: string | undefined
  /** Folders on disks that do not answer. */
  readonly silent = new Set<string>()
  /** These answer when they get more time. */
  readonly slow = new Set<string>()
  mayStartPrograms = true
  readonly watchers: FakeWatcher[] = []
  watchFails: DegradeReason | undefined

  constructor(t: TestContext, prefsPath: string | null = null, search = new Search()) {
    this.search = search
    this.core = new Core(
      {
        emit: (event, payload) => this.events.push({ event, payload }),
        trash: (abs) => {
          if (this.trashFails !== undefined) throw new Error(this.trashFails)
          this.trashed.push(abs)
          rmSync(abs, { recursive: true })
        },
        setLoading: (on) => {
          const watched = this.watchers.some((w) => !w.closed)
          this.loading.push({ on, state: this.core.currentVault().state, watched })
        },
        probeDir: async (path, again) =>
          this.silent.has(path) || (this.slow.has(path) && !again)
            ? 'unknown'
            : probeDir(path, 1_000),
        mayStartPrograms: () => this.mayStartPrograms,
      },
      prefsPath,
      this.search
    )
    t.after(async () => {
      /* Or its timer writes the file again after the folder is deleted. */
      this.core.flushPrefs()
      await this.core.dispose()
    })
  }

  open(root = makeVault()): string {
    quiet.set(root, this)
    this.core.openVault(root)
    this.events.length = 0
    return root
  }
  get watcher(): FakeWatcher {
    return this.watchers.at(-1) ?? assert.fail('nothing is watched')
  }
  get info(): VaultInfo {
    const now = this.core.currentVault()
    return now.state === 'open' ? now.info : assert.fail(`the vault is ${now.state}`)
  }
  get openNote(): string | null {
    return this.info.lastNote
  }
  told<T = unknown>(event: string): T[] {
    return this.events.filter((e) => e.event === event).map((e) => e.payload as T)
  }
  get names(): string[] {
    return this.events.map((e) => e.event)
  }
  text(rel: string): string {
    return decodeNote(this.core.readNote(rel, false)).text
  }
  save(rel: string, body: string, create = false): void {
    this.core.writeNote({ rel, flags: 0, baseMtimeMs: null, create }, Buffer.from(body))
  }
  async until(what: string, done: () => boolean): Promise<void> {
    const end = performance.now() + 10_000
    while (!done()) {
      if (performance.now() > end) assert.fail(`${what}: ${JSON.stringify(this.events)}`)
      await sleep(5)
    }
  }
  /** Runs a search to its end. */
  async find(query: string, generation: number): Promise<SearchMsg[]> {
    const channel = `search:${generation}`
    await this.core.searchStart(query, generation, channel)
    return this.found(channel)
  }
  async found(channel: string): Promise<SearchMsg[]> {
    const over = (): boolean =>
      this.told<SearchMsg>(channel).some((m) => m.kind === 'complete' || m.kind === 'error')
    await this.until(`${channel} ends`, over)
    return this.told<SearchMsg>(channel)
  }
}

const EXTERNAL = 'nc://note-external-change'
const TREE = 'nc://tree-changed'
const OPENED = 'nc://vault-opened'

/** Why it was refused, or `done`. */
async function kindOf(run: () => unknown): Promise<string> {
  try {
    await run()
  } catch (e) {
    if (e instanceof VaultError) return e.kind
    throw e
  }
  return 'done'
}

/** The tree as the page gets it. */
function shown(core: Core): { epoch: number; paths: string[] } {
  const blob = Buffer.from(core.treeSnapshot())
  const n = blob.readUInt32LE(8)
  const text = blob.subarray(36 + 14 * n)
  const nameAt = (i: number): number => blob.readUInt32LE(32 + 8 * n + 4 * i)
  const paths: string[] = []
  for (let i = 0; i < n; i++) {
    const parent = blob.readInt32LE(32 + 4 * n + 4 * i)
    const name = text.toString('utf8', nameAt(i), nameAt(i + 1))
    paths.push(parent < 0 ? name : `${paths[parent]}/${name}`)
  }
  return { epoch: Number(blob.readBigUInt64LE(24)), paths }
}

/* ── one counter ──────────────────────────────────────────────────────────── */

test('every change of the tree takes the next epoch, and a refusal takes none', async (t) => {
  const rig = new Rig(t)
  const { core } = rig
  assert.equal(await kindOf(() => core.treeSnapshot()), 'notFound', 'nothing is open yet')
  rig.open()
  assert.equal(rig.info.epoch, 1, 'zero is never given out')

  assert.equal(core.createNote('', 'A').epoch, 2)
  assert.equal(await kindOf(() => core.createNote('', 'A')), 'alreadyExists')
  assert.equal(core.setSort(SORT_NAME_DESC), 3)
  assert.equal(await kindOf(() => core.setSort(4)), 'invalidPath')
  rig.watcher.tell(flush())
  assert.equal(core.deleteEntry('A.md', true).epoch, 5)
  assert.deepEqual(rig.told(TREE), [2, 3, 4, 5].map((epoch) => ({ epoch })))

  rig.open(makeVault())
  assert.equal(rig.info.epoch, 6, 'another vault goes on counting')
})

test('the tree carries the epoch that was announced for it', (t) => {
  const rig = new Rig(t)
  rig.open()
  assert.equal(shown(rig.core).epoch, 1)
  const { epoch } = rig.core.createNote('', 'A')
  assert.equal(shown(rig.core).epoch, epoch)
  /* The same order as before, and still a new number. */
  assert.equal(rig.core.setSort(SORT_NAME_ASC), epoch + 1)
  assert.equal(shown(rig.core).epoch, epoch + 1)
  assert.equal(rig.info.epoch, epoch + 1)
})

/* ── a path is found in the tree, or it is refused ────────────────────────── */

test('a path names what the walk found, and the empty path is the vault', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  assert.equal(rig.text('Projects/2026/Q1.md'), '# q1\n')
  assert.equal(rig.core.createNote('Projects/2026', 'Q2').path, 'Projects/2026/Q2.md')
  assert.equal(rig.core.createNote('', 'New').path, 'New.md')
  assert.equal(rig.core.createFolder('', 'Dir').path, 'Dir')
  assert.equal(rig.core.createFolder('Dir', null).path, 'Dir/Untitled')
  assert.deepEqual(Object.keys(disk(root)).sort(), [
    'Dir',
    'Dir/Untitled',
    'New.md',
    'Projects',
    'Projects/2026',
    'Projects/2026/Q1.md',
    'Projects/2026/Q2.md',
    'Projects/Plan.md',
    'Top.md',
  ])
})

/** Every command that takes a path, each given `path`. */
function everyCommand(rig: Rig, path: string, book: string): Record<string, () => unknown> {
  const { core } = rig
  return {
    readNote: () => core.readNote(path, true),
    readEpub: () => core.readEpub(path),
    readFile: () => core.readFile(path, 8),
    writeNote: () => rig.save(path, 'clobbered'),
    saveAs: () => rig.save(path, 'clobbered', true),
    createNote: () => core.createNote(path, 'n'),
    createFolder: () => core.createFolder(path, 'd'),
    importEpub: () => core.importEpub(book, path),
    renameEntry: () => core.renameEntry(path, 'renamed'),
    moveEntry: () => core.moveEntry(path, 'Projects'),
    moveInto: () => core.moveEntry('Top.md', path),
    deleteEntry: () => core.deleteEntry(path, true),
    trashEntry: () => core.deleteEntry(path, false),
    revealInOs: () => core.revealInOs(path),
  }
}

test('no command follows a path out of the vault', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const base = dirname(root)
  put(base, 'outside.md', 'outside\n')
  put(base, 'Book.epub', 'PK\x03\x04')
  const before = disk(base)
  const bad: string[] = []
  for (const [path, kind] of [
    ['../outside.md', 'invalidPath'],
    ['Projects/../../outside.md', 'invalidPath'],
    [join(base, 'outside.md'), 'invalidPath'],
    ['..', 'invalidPath'],
    ['.', 'invalidPath'],
    ['Projects/./Plan.md', 'invalidPath'],
    ['Projects//Plan.md', 'invalidPath'],
    ['Projects/', 'invalidPath'],
    ['Top.md\0', 'invalidPath'],
    ['Missing/Plan.md', 'notFound'],
    ['Top.md/Plan.md', 'notFound'],
  ] as const) {
    for (const [name, run] of Object.entries(everyCommand(rig, path, join(base, 'Book.epub')))) {
      const got = await kindOf(run)
      if (got !== kind) bad.push(`${name}(${JSON.stringify(path)}): ${got}, not ${kind}`)
    }
  }
  assert.deepEqual(bad, [])
  assert.deepEqual(disk(base), before)
  assert.deepEqual(rig.events, [])
})

test('a folder the walk skips cannot be reached by any command', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ ...FILES, '.git/config': 'x', '.git/a.md': 'x' }))
  put(dirname(root), 'Book.epub', 'PK\x03\x04')
  const before = disk(root)
  for (const path of ['.git', '.git/config', '.git/a.md', '.git/new.md']) {
    for (const [name, run] of Object.entries(
      everyCommand(rig, path, join(dirname(root), 'Book.epub'))
    )) {
      /* That would make a new entry in the vault itself: refused for its kind. */
      if (path === '.git' && name === 'saveAs') continue
      assert.equal(await kindOf(run), 'notFound', `${name}(${path})`)
    }
  }
  assert.deepEqual(disk(root), before)
})

test('Save As makes a new note in a folder that exists, and no folder', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.save('Projects/New.md', 'new\n', true)
  assert.equal(read(root, 'Projects/New.md'), 'new\n')
  assert.equal(rig.openNote, 'Projects/New.md', 'it is the open note now')
  assert.ok(shown(rig.core).paths.includes('Projects/New'))
  assert.equal(rig.told(TREE).length, 1)
  rig.save('Top2.md', 'top\n', true)
  assert.equal(rig.openNote, 'Top2.md')

  const before = disk(root)
  assert.equal(await kindOf(() => rig.save('Nope/New.md', 'x', true)), 'notFound')
  assert.equal(await kindOf(() => rig.save('../New.md', 'x', true)), 'invalidPath')
  assert.equal(await kindOf(() => rig.save('Top.md', 'x', true)), 'alreadyExists')
  /* A new name has to meet the strict rules, unlike one that is already there. */
  assert.equal(await kindOf(() => rig.save('CON.md', 'x', true)), 'invalidName')
  /* The tree would never show it. */
  const said = (run: () => unknown): string => {
    try {
      run()
    } catch (e) {
      return e instanceof VaultError ? e.message : assert.fail(String(e))
    }
    return assert.fail('it was not refused')
  }
  assert.equal(
    said(() => rig.save('Projects/.hidden.md', 'x', true)),
    said(() => rig.core.createNote('Projects', '.hidden'))
  )
  assert.equal(await kindOf(() => rig.save('', 'x', true)), 'invalidPath')
  assert.deepEqual(disk(root), before)
  assert.equal(rig.openNote, 'Top2.md', 'a refused one is not opened')
})

test('the vault itself cannot be renamed, moved or deleted', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const before = disk(dirname(root))
  for (const path of ['', root, '.', '/']) {
    assert.equal(await kindOf(() => rig.core.renameEntry(path, 'x')), 'invalidPath')
    assert.equal(await kindOf(() => rig.core.moveEntry(path, 'Projects')), 'invalidPath')
    assert.equal(await kindOf(() => rig.core.moveEntry(path, '')), 'invalidPath')
    assert.equal(await kindOf(() => rig.core.deleteEntry(path, false)), 'invalidPath')
    assert.equal(await kindOf(() => rig.core.deleteEntry(path, true)), 'invalidPath')
  }
  assert.deepEqual(disk(dirname(root)), before)
  assert.deepEqual(rig.trashed, [])
  assert.deepEqual(rig.events, [])
  assert.equal(rig.core.moveEntry('Projects/Plan.md', '').path, 'Plan.md', 'moving INTO it is fine')
})

/* ── reading the vault again ──────────────────────────────────────────────── */

test('a note that another program made appears, with a new epoch', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  put(root, 'Late.md', '# late\n')
  assert.equal(await kindOf(() => rig.text('Late.md')), 'notFound')
  rig.watcher.tell(flush())
  assert.equal(rig.text('Late.md'), '# late\n')
  assert.deepEqual(rig.events, [{ event: TREE, payload: { epoch: 2 } }])
  assert.equal(shown(rig.core).epoch, 2)
})

test('a chosen order survives reading the vault again', (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ 'a.md': '', 'b.md': '' }))
  rig.core.setSort(SORT_NAME_DESC)
  put(root, 'c.md', '')
  rig.watcher.tell(flush())
  assert.deepEqual(shown(rig.core).paths, ['c', 'b', 'a'])
  assert.equal(rig.info.sort, SORT_NAME_DESC)
})

test('a running search keeps the list of notes it started with', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ 'note 1.md': '', 'note 2.md': '', 'note 3.md': '' }))
  const names = (messages: SearchMsg[]): string[] =>
    messages.flatMap((m) => (m.kind === 'files' ? m.groups.map((g) => g.name) : []))

  const first = rig.core.searchStart('note', 1, 'search:1')
  put(root, 'note 4.md', '')
  rig.watcher.tell(flush())
  await first
  assert.deepEqual(names(await rig.found('search:1')), ['note 1', 'note 2', 'note 3'])
  assert.deepEqual(names(await rig.find('note', 2)), ['note 1', 'note 2', 'note 3', 'note 4'])
})

test('a vault folder that went away leaves the last tree in place', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const { watcher } = rig
  const before = shown(rig.core)
  rmSync(root, { recursive: true })
  rig.watcher.tell(flush())
  assert.deepEqual(shown(rig.core), before, 'the tree, and its epoch')
  assert.deepEqual(rig.events, [], 'a failed reading is not announced')
  assert.equal(await kindOf(() => rig.core.rescanAll()), 'notFound')
  assert.deepEqual(shown(rig.core), before)
  assert.equal(watcher.closed, false, 'the old watcher still reports the loss')

  mkdirSync(root)
  watcher.tell(flush())
  assert.deepEqual(rig.told(TREE), [{ epoch: 2 }], 'a failed reading takes no epoch')
})

/* ── credentials notes ────────────────────────────────────────────────────── */

test('the marked notes are listed, and nothing else', async (t) => {
  const rig = new Rig(t)
  assert.deepEqual(await rig.core.secretNotes(), [], 'no vault is not an error')
  rig.open(
    makeVault({
      ...FILES,
      'Creds.md': SECRET,
      'Projects/Keys.md': SECRET,
      'Plain.md': '# plain\n',
      'notes.txt': SECRET,
    })
  )
  assert.deepEqual(await rig.core.secretNotes(), ['Projects/Keys.md', 'Creds.md'])
  assert.deepEqual(await rig.core.secretNotes(), ['Projects/Keys.md', 'Creds.md'])
})

test('a note that lost its mark, or is gone, leaves the list', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ 'Creds.md': SECRET }))
  assert.deepEqual(await rig.core.secretNotes(), ['Creds.md'])
  const change = (body: string, seconds: number): Promise<string[]> => {
    put(root, 'Creds.md', body, seconds)
    rig.watcher.tell(flush())
    return rig.core.secretNotes()
  }
  assert.deepEqual(await change('# now plain\n', OLD + 2), [])
  assert.deepEqual(await change(SECRET, OLD + 4), ['Creds.md'])
  unlinkSync(join(root, 'Creds.md'))
  rig.watcher.tell(flush())
  assert.deepEqual(await rig.core.secretNotes(), [])
})

test('a save shows in the list at once, even within the second of the last look', async (t) => {
  const rig = new Rig(t)
  rig.open(makeVault({}))
  const { path } = rig.core.createNote('', 'Creds')
  assert.deepEqual(await rig.core.secretNotes(), [])
  rig.save(path, SECRET)
  assert.deepEqual(await rig.core.secretNotes(), ['Creds.md'])
  rig.save(path, 'plain\n')
  assert.deepEqual(await rig.core.secretNotes(), [])
})

/** Every opening of a note takes longer than the look for the marks may go on
 *  without a pause. Returns the names, in the order they were opened. */
function slowNotes(t: TestContext): string[] {
  const opened: string[] = []
  const { openSync } = fs
  patchBuiltin(t, fs, {
    openSync: ((path: PathLike, ...rest: [number]) => {
      if (String(path).endsWith('.md')) {
        opened.push(basename(String(path)))
        const end = performance.now() + 25
        while (performance.now() < end);
      }
      return openSync(path, ...rest)
    }) as typeof openSync,
  })
  return opened
}
const many = (n: number): Files =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i + 10}.md`, 'plain\n']))

test('a save does not wait for the look for the marks, and is in its answer', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ 'a.md': SECRET, 'b.md': 'plain\n', 'c.md': SECRET, ...many(12) }))
  const opened = slowNotes(t)
  let isOver = false
  const marks = rig.core.secretNotes().finally(() => (isOver = true))
  await rig.until('the first notes were looked at', () => opened.includes('n11.md'))
  rig.save('a.md', 'plain\n')
  rig.save('b.md', SECRET)
  assert.equal(read(root, 'b.md'), SECRET)
  assert.equal(isOver, false)
  assert.deepEqual(await marks, ['b.md', 'c.md'])
})

test('a rename, a delete and another program during the look are in its answer', async (t) => {
  const rig = new Rig(t)
  const files = { 'a.md': SECRET, 'b.md': SECRET, 'c.md': 'plain\n', ...many(12) }
  const root = rig.open(makeVault(files))
  const opened = slowNotes(t)
  const marks = rig.core.secretNotes()
  await rig.until('the first notes were looked at', () => opened.includes('n11.md'))
  rig.core.renameEntry('a.md', 'z')
  rig.core.deleteEntry('b.md', true)
  put(root, 'c.md', SECRET, OLD + 2)
  rig.watcher.tell(flush())
  assert.deepEqual(await marks, ['c.md', 'z.md'])
})

test('two looks at once open each note once, and give one answer', async (t) => {
  const rig = new Rig(t)
  rig.open(makeVault({ ...many(12), 'z.md': SECRET }))
  const opened = slowNotes(t)
  const first = rig.core.secretNotes()
  await rig.until('it has begun', () => opened.length > 2)
  assert.deepEqual(await Promise.all([first, rig.core.secretNotes()]), [['z.md'], ['z.md']])
  assert.equal(opened.length, 13, opened.join(' '))
})

test('a note that cannot be read does not hold the look for the marks', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ ...many(3), 'z.md': SECRET }))
  unlinkSync(join(root, 'n11.md'))
  const opened = slowNotes(t)
  assert.deepEqual(await rig.core.secretNotes(), ['z.md'])
  assert.deepEqual(opened, ['n10.md', 'n11.md', 'n12.md', 'z.md'])
})

test('the look for the marks ends with its vault', async (t) => {
  const rig = new Rig(t)
  rig.open(makeVault({ 'a.md': SECRET, ...many(12) }))
  const next = makeVault({ 'other.md': SECRET })
  const opened = slowNotes(t)
  const marks = rig.core.secretNotes()
  await rig.until('it has begun', () => opened.length > 2)
  rig.open(next)
  const { length } = opened
  /* What it knew. A page that shows a vault it lost keeps the marks it has. */
  assert.deepEqual(await marks, ['a.md'])
  assert.equal(opened.length, length, 'it went on in a closed vault')
  assert.deepEqual(await rig.core.secretNotes(), ['other.md'])
})

/* ── the open note ────────────────────────────────────────────────────────── */

test('the open note is followed when it, or a folder above it, is renamed', (t) => {
  const rig = new Rig(t)
  rig.open()
  rig.core.readNote('Projects/Plan.md', true)
  assert.equal(rig.core.renameEntry('Projects/Plan.md', 'Roadmap').path, 'Projects/Roadmap.md')
  assert.equal(rig.openNote, 'Projects/Roadmap.md')

  rig.core.readNote('Projects/2026/Q1.md', true)
  assert.equal(rig.core.renameEntry('Projects', 'Archive').path, 'Archive')
  assert.equal(rig.openNote, 'Archive/2026/Q1.md')
  assert.equal(rig.text('Archive/2026/Q1.md'), '# q1\n')

  rig.core.readNote('Top.md', true)
  rig.core.renameEntry('Archive', 'Elsewhere')
  assert.equal(rig.openNote, 'Top.md', 'it has nothing to do with that rename')
})

test('the open note is followed when it, or a folder above it, is moved', (t) => {
  const rig = new Rig(t)
  rig.open(makeVault({ ...FILES, 'Archive/Plan.md': 'older\n' }))
  rig.core.readNote('Projects/Plan.md', true)
  assert.equal(rig.core.moveEntry('Projects/Plan.md', 'Archive').path, 'Archive/Plan 1.md')
  assert.equal(rig.openNote, 'Archive/Plan 1.md', 'under the name it really got')
  rig.core.readNote('Projects/2026/Q1.md', true)
  rig.core.moveEntry('Projects', 'Archive')
  assert.equal(rig.openNote, 'Archive/Projects/2026/Q1.md')
})

test('a folder whose name only starts the same is another folder', (t) => {
  const rig = new Rig(t)
  rig.open(makeVault({ 'Work/b.md': '', 'Workshop/a.md': '' }))
  rig.core.readNote('Workshop/a.md', true)
  rig.core.renameEntry('Work', 'Job')
  assert.equal(rig.openNote, 'Workshop/a.md')
  assert.equal(rig.core.moveEntry('Job', 'Workshop').path, 'Workshop/Job')
  rig.core.renameEntry('Workshop/Job', 'Work')
  rig.core.moveEntry('Workshop/Work', '')
  assert.equal(rig.openNote, 'Workshop/a.md')
  rig.core.deleteEntry('Work', true)
  assert.equal(rig.openNote, 'Workshop/a.md')
})

test('deleting the open note, or a folder above it, leaves none open', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  rig.core.deleteEntry('Projects', true)
  assert.equal(rig.openNote, 'Top.md', 'another entry')
  rig.core.deleteEntry('Top.md', true)
  assert.equal(rig.openNote, null)
  /* An autosave that was on its way. */
  assert.equal(await kindOf(() => rig.save('Top.md', 'back from the dead')), 'notFound')
  assert.deepEqual(disk(root), {})

  rig.open()
  rig.core.readNote('Projects/2026/Q1.md', true)
  rig.core.deleteEntry('Projects', true)
  assert.equal(rig.openNote, null)
})

test('a delete goes to the trash, and one the trash refuses changes nothing', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  const before = disk(root)
  rig.trashFails = 'it is full'
  assert.throws(
    () => rig.core.deleteEntry('Top.md', false),
    (e: VaultError) => {
      assert.deepEqual(e.wire, { kind: 'trashUnavailable', path: 'Top.md', message: 'it is full' })
      return true
    }
  )
  assert.deepEqual(disk(root), before)
  assert.equal(rig.openNote, 'Top.md')
  assert.deepEqual(rig.events, [])

  rig.trashFails = undefined
  rig.core.deleteEntry('Top.md', false)
  assert.deepEqual(rig.trashed, [join(root, 'Top.md')])
  assert.equal(rig.openNote, null)
  assert.ok(!shown(rig.core).paths.includes('Top'))
})

test('reading a note makes it the open one, and a refused read does not', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const { text, flags, mtimeMs } = decodeNote(rig.core.readNote('Projects/Plan.md', true))
  assert.equal(text, '# plan\n')
  assert.equal(flags, 0)
  assert.equal(mtimeMs, OLD * 1000)
  assert.equal(rig.openNote, 'Projects/Plan.md')
  assert.equal(await kindOf(() => rig.core.readNote('Projects', true)), 'notFound')
  assert.equal(await kindOf(() => rig.core.readNote('', true)), 'notFound')
  unlinkSync(join(root, 'Top.md'))
  assert.equal(await kindOf(() => rig.core.readNote('Top.md', true)), 'notFound')
  assert.equal(rig.openNote, 'Projects/Plan.md')
})

test('a read for a copy leaves the open note alone', async (t) => {
  const rig = new Rig(t)
  rig.open()
  rig.core.readNote('Projects/Plan.md', true)
  assert.equal(rig.text('Top.md'), '# top\n')
  assert.equal(rig.openNote, 'Projects/Plan.md')
  assert.equal(await kindOf(() => rig.core.readNote('Projects', false)), 'notFound')
  assert.equal(rig.openNote, 'Projects/Plan.md')
})

test('a file that is no note is neither read nor written as one', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ ...FILES, 'notes.txt': 'plain utf-8\n', README: 'readme\n' }))
  rig.core.readNote('Top.md', true)
  const before = disk(root)
  for (const rel of ['notes.txt', 'README']) {
    for (const claim of [true, false]) {
      assert.throws(
        () => rig.core.readNote(rel, claim),
        (e: VaultError) => e.kind === 'invalidPath' && e.message.includes('not a note')
      )
    }
    assert.equal(await kindOf(() => rig.save(rel, 'clobbered\n')), 'invalidPath')
  }
  assert.equal(await kindOf(() => rig.save('Projects/new.txt', 'x', true)), 'invalidPath')
  assert.equal(await kindOf(() => rig.save('Projects', 'x')), 'notADirectory')
  assert.deepEqual(disk(root), before)
  assert.equal(rig.openNote, 'Top.md')
  rig.save('Top.md', 'a note still saves\n')
  assert.equal(read(root, 'Top.md'), 'a note still saves\n')
})

test('a preview reads any file but a note, and becomes the open document', async (t) => {
  const rig = new Rig(t)
  const png = Buffer.from('\x89PNG\r\n', 'latin1')
  rig.open(makeVault({ ...FILES, 'Projects/photo.png': png, 'Book.epub': 'PK\x03\x04' }))
  rig.core.readNote('Top.md', true)

  const framed = Buffer.from(rig.core.readFile('Projects/photo.png', 1 << 20))
  assert.equal(framed.readUInt32LE(0), FILE_FRAME_MAGIC)
  assert.deepEqual(framed.subarray(FILE_FRAME_HEADER), png)
  assert.equal(rig.openNote, 'Projects/photo.png')
  assert.equal(await kindOf(() => rig.core.readFile('Book.epub', 8)), 'done')
  assert.equal(rig.openNote, 'Book.epub')

  rig.core.readNote('Top.md', true)
  for (const [rel, kind] of [
    ['Top.md', 'invalidPath'],
    ['Projects', 'notFound'],
    ['', 'notFound'],
    ['Projects/missing.png', 'notFound'],
    ['../outside.png', 'invalidPath'],
    ['Projects/../Top.md', 'invalidPath'],
  ] as const) {
    assert.equal(await kindOf(() => rig.core.readFile(rel, 8)), kind, rel)
  }
  assert.equal(rig.openNote, 'Top.md', 'a refused read opens nothing')
})

test('reading a book makes it the open document, and nothing else is a book', async (t) => {
  const rig = new Rig(t)
  rig.open(makeVault({ ...FILES, 'Book.epub': 'PK\x03\x04', 'notes.txt': 'x' }))
  rig.core.readNote('Top.md', true)
  for (const rel of ['Top.md', 'notes.txt']) {
    assert.equal(await kindOf(() => rig.core.readEpub(rel)), 'invalidPath', rel)
  }
  assert.equal(await kindOf(() => rig.core.readEpub('Projects')), 'notFound')
  assert.equal(rig.openNote, 'Top.md')
  assert.equal(Buffer.from(rig.core.readEpub('Book.epub')).toString(), 'PK\x03\x04')
  assert.equal(rig.openNote, 'Book.epub')
})

/* The page may give up on a preview that then still lands. */
test('the page can take the open note back from a late preview', (t) => {
  const rig = new Rig(t, writeState({ recents: [], vaults: {} }))
  const root = rig.open(makeVault({ ...FILES, 'clip.mp4': new Uint8Array(64).fill(7) }))
  rig.core.readNote('Top.md', true)
  rig.core.readFile('clip.mp4', 1 << 20)
  assert.equal(rig.openNote, 'clip.mp4')
  rig.core.saveUiState({ lastNote: 'Top.md' })
  assert.equal(rig.openNote, 'Top.md')
  put(root, 'Top.md', 'outside\n', OLD + 5)
  rig.watcher.tell(flush({ fullRescan: true }))
  assert.equal(rig.told(EXTERNAL).length, 1, 'and is told about it again')
})

/* ── moves ────────────────────────────────────────────────────────────────── */

test('a move that goes nowhere does nothing, and an impossible one is refused', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ ...FILES, 'Projects2/x.md': '' }))
  const before = disk(root)
  assert.deepEqual(rig.core.moveEntry('Top.md', ''), { path: 'Top.md', epoch: 1 })
  assert.deepEqual(rig.core.moveEntry('Projects/Plan.md', 'Projects'), {
    path: 'Projects/Plan.md',
    epoch: 1,
  })
  assert.equal(await kindOf(() => rig.core.moveEntry('Projects', 'Projects')), 'invalidPath')
  assert.equal(await kindOf(() => rig.core.moveEntry('Projects', 'Projects/2026')), 'invalidPath')
  assert.equal(await kindOf(() => rig.core.moveEntry('Projects', 'Top.md')), 'invalidPath')
  assert.deepEqual(disk(root), before)
  assert.deepEqual(rig.events, [], 'nothing was read again')
  assert.equal(rig.core.moveEntry('Projects', 'Projects2').path, 'Projects2/Projects')
})

test('a book is moved in from outside, into a folder and never over anything', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ ...FILES, 'Projects/Holes.epub': 'an older copy' }))
  const source = join(dirname(root), 'Holes.epub')
  writeFileSync(source, 'PK\x03\x04')
  assert.throws(
    () => rig.core.importEpub(source, 'Top.md'),
    (e: VaultError) => {
      assert.deepEqual(e.wire, { kind: 'notADirectory', path: 'Top.md' })
      return true
    }
  )
  assert.ok(existsSync(source))
  assert.deepEqual(rig.core.importEpub(source, 'Projects'), {
    path: 'Projects/Holes 1.epub',
    epoch: 2,
  })
  assert.ok(!existsSync(source))
  assert.equal(read(root, 'Projects/Holes.epub'), 'an older copy')
  assert.equal(read(root, 'Projects/Holes 1.epub'), 'PK\x03\x04')
  assert.deepEqual(rig.told(TREE), [{ epoch: 2 }])
})

/* ── which vault is open ──────────────────────────────────────────────────── */

test('no vault and an open vault are different answers', (t) => {
  const rig = new Rig(t)
  assert.deepEqual(rig.core.currentVault(), { state: 'none' })
  const root = makeVault()
  quiet.set(root, rig)
  const info = rig.core.openVault(root)
  assert.deepEqual(rig.core.currentVault(), { state: 'open', info })
  assert.deepEqual(rig.events, [{ event: OPENED, payload: info }])
  assert.equal(info.root, root)
  assert.deepEqual([info.nNotes, info.nDirs, info.watching], [3, 2, true])
  assert.deepEqual([info.truncated, info.truncatedDepth], [false, false])
  assert.deepEqual(rig.loading, [
    { on: true, state: 'none', watched: false },
    { on: false, state: 'open', watched: false },
  ])
})

test('a vault is opened under its real path, whatever path was given', (t) => {
  const rig = new Rig(t)
  const root = makeVault()
  quiet.set(root, rig)
  const link = join(dirname(root), 'link')
  symlinkSync(root, link)
  assert.equal(rig.core.openVault(link).root, root)
})

test('opening a vault gets the search threads ready', (t) => {
  const rig = new Rig(t)
  const ready = t.mock.method(rig.search, 'warmSoon')
  rig.open()
  assert.equal(ready.mock.callCount(), 1)
})

test('the old vault is let go before the next one is read', async (t) => {
  const rig = new Rig(t)
  rig.open()
  const [first] = rig.watchers
  rig.loading.length = 0
  rig.open(makeVault({ 'Other.md': '' }))
  assert.deepEqual(rig.loading[0], { on: true, state: 'none', watched: false })
  assert.equal(first?.closed, true)
  assert.deepEqual(shown(rig.core).paths, ['Other'])
})

test('a folder that is not there leaves the open vault as it was', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  assert.equal(await kindOf(() => rig.core.openVault(join(root, 'nope'))), 'notFound')
  assert.equal(await kindOf(() => rig.core.openVault(join(root, 'Top.md'))), 'notADirectory')
  assert.equal(rig.info.root, root)
  assert.equal(rig.watcher.closed, false)
  assert.deepEqual(rig.events, [])
})

test('a vault that cannot be read ends as no vault, not as one that is loading', NOT_ROOT, async (t) => {
  const rig = new Rig(t)
  rig.open()
  const locked = makeVault()
  quiet.set(locked, rig)
  chmodSync(locked, 0o000)
  try {
    assert.equal(await kindOf(() => rig.core.openVault(locked)), 'io')
  } finally {
    chmodSync(locked, 0o755)
  }
  assert.equal(rig.loading.at(-1)?.on, false)
  assert.deepEqual(rig.core.currentVault(), { state: 'none' })
})

test('opening another vault cancels the search, and leaves the page its number', async (t) => {
  const rig = new Rig(t)
  rig.open()
  rig.core.searchCancel(7)
  assert.equal(rig.search.generation, 7)
  const other = makeVault()
  quiet.set(other, rig)
  const started = rig.core.searchStart('plan', 8, 'search:8')
  rig.core.openVault(other)
  await started
  const last = (await rig.found('search:8')).at(-1)
  assert.ok(last?.kind === 'complete' && last.cancelled)
  assert.equal(last.gen, 8)
  assert.equal(rig.search.generation, 8)
  await rig.until('nothing is running', () => rig.search.liveJobs === 0)
})

test('a search without a vault still ends, with nothing found', async (t) => {
  const rig = new Rig(t)
  const messages = await rig.find('plan', 1)
  assert.deepEqual(messages[0], { kind: 'files', gen: 1, groups: [] })
  const last = messages.at(-1)
  assert.ok(last?.kind === 'complete' && !last.cancelled && last.totalFiles === 0)
  assert.deepEqual(await rig.core.searchExpand('plan', 'Top.md'), [])
})

test('a vault that cannot be watched opens, and Refresh tries again', (t) => {
  const rig = new Rig(t)
  rig.watchFails = 'watch-limit'
  const root = makeVault()
  quiet.set(root, rig)
  assert.equal(rig.core.openVault(root).watching, false)
  const banner = {
    event: 'nc://watch-degraded',
    payload: { reason: 'watch-limit', hint: degradeHint('watch-limit') },
  }
  assert.deepEqual(rig.events[0], banner)
  assert.deepEqual(rig.names, ['nc://watch-degraded', OPENED])
  assert.equal(rig.text('Top.md'), '# top\n')
  assert.equal(rig.info.watching, false)

  rig.watchFails = undefined
  assert.equal(rig.core.rescanAll().watching, true)
  rig.watcher.tell({ kind: 'degraded', reason: 'watch-limit', hint: degradeHint('watch-limit') })
  assert.deepEqual(rig.events.at(-1), banner, 'one that fails later says the same')
})

test('a lost vault is closed, not read again', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  const running = rig.core.searchStart('plan', 3, 'search:3')
  const { watcher } = rig
  watcher.tell({ kind: 'vaultLost', path: root })
  assert.deepEqual(rig.events, [{ event: 'nc://vault-lost', payload: { path: root } }])
  assert.deepEqual(rig.core.currentVault(), { state: 'none' })
  assert.equal(watcher.closed, true)
  watcher.tell(flush())
  assert.equal(rig.events.length, 1)
  assert.equal(await kindOf(() => rig.save('Top.md', 'x')), 'notFound')
  await running
  const last = (await rig.found('search:3')).at(-1)
  assert.ok(last?.kind === 'complete' && last.cancelled)
})

/* ── Refresh ──────────────────────────────────────────────────────────────── */

test('Refresh reads everything again, with a new watcher', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const old = rig.watcher
  rig.core.readNote('Top.md', true)
  put(root, 'Late.md', '')
  const info = rig.core.rescanAll()
  assert.deepEqual([info.nNotes, info.epoch, info.watching], [4, 2, true])
  assert.equal(old.closed, true)
  assert.notEqual(rig.watcher, old)
  assert.deepEqual(rig.events, [
    { event: TREE, payload: { epoch: 2 } },
    { event: OPENED, payload: info },
  ])
})

/* It may have happened while no watcher was running. */
test('Refresh tells the page that its open note changed outside', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  put(root, 'Top.md', 'outside\n', OLD + 5)
  rig.core.rescanAll()
  const payload = { path: 'Top.md', mtimeMs: (OLD + 5) * 1000, size: 8 }
  assert.deepEqual(rig.told(EXTERNAL), [payload])
  rig.core.rescanAll()
  assert.equal(rig.told(EXTERNAL).length, 1, 'it has not changed again')
})

test('Refresh tells it once, when the old watcher had seen the change as well', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  put(root, 'Top.md', 'outside\n', OLD + 5)
  rig.watcher.pending = flush({
    contentHits: [{ abs: join(root, 'Top.md'), mtimeMs: (OLD + 5) * 1000, size: 8 }],
  })
  rig.core.rescanAll()
  assert.equal(rig.told(EXTERNAL).length, 1)
})

/* ── changes from outside ─────────────────────────────────────────────────── */

test('only a change to the open note is announced, by its path in the vault', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const hit = (abs: string, size = 0) => ({ abs, mtimeMs: 5, size })
  rig.watcher.tell(flush({ contentHits: [hit(join(root, 'Top.md'))] }))
  assert.deepEqual(rig.told(EXTERNAL), [], 'no note is open')

  rig.core.readNote('Projects/Plan.md', true)
  rig.watcher.tell(
    flush({
      contentHits: [
        hit(root),
        hit('/elsewhere/Projects/Plan.md'),
        hit(`${root}2/Projects/Plan.md`),
        hit(join(root, 'Top.md')),
        hit(join(root, 'Projects/Plan.md'), 7),
        hit(join(root, 'Projects/2026/Q1.md')),
      ],
    })
  )
  assert.deepEqual(rig.told(EXTERNAL), [{ path: 'Projects/Plan.md', mtimeMs: 5, size: 7 }])
})

test('after a flood the open note is compared with the tree, and announced once', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  rig.watcher.tell(flush({ fullRescan: true }))
  assert.deepEqual(rig.told(EXTERNAL), [], 'a reload for nothing would lose the undo history')

  put(root, 'Top.md', 'outside\n', OLD + 5)
  rig.watcher.tell(flush({ fullRescan: true }))
  assert.deepEqual(rig.names, [TREE, TREE, EXTERNAL])
  assert.deepEqual(rig.told(EXTERNAL), [
    { path: 'Top.md', mtimeMs: (OLD + 5) * 1000, size: 8 },
  ])

  rig.events.length = 0
  put(root, 'Top.md', 'outside again\n', OLD + 9)
  const contentHits = [{ abs: join(root, 'Top.md'), mtimeMs: (OLD + 9) * 1000, size: 14 }]
  rig.watcher.tell(flush({ fullRescan: true, contentHits }))
  assert.equal(rig.told(EXTERNAL).length, 1, 'it was in the list as well')

  unlinkSync(join(root, 'Top.md'))
  rig.events.length = 0
  rig.watcher.tell(flush({ fullRescan: true }))
  assert.deepEqual(rig.names, [TREE], 'a note that is gone has no new text')
})

test('after a flood our own save is not taken for a change from outside', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  rig.save('Top.md', '# ours\n')
  rig.watcher.tell(flush({ fullRescan: true }))
  assert.deepEqual(rig.told(EXTERNAL), [])

  /* With the tree's time still that of before the save, only the fingerprint can
   * tell. */
  put(root, 'Top.md', 'older\n')
  rig.watcher.tell(flush())
  rig.events.length = 0
  writeSeams.afterRename = () => rig.watcher.tell(flush({ fullRescan: true }))
  rig.save('Top.md', '# ours again\n')
  assert.equal(writeSeams.afterRename, undefined, 'the flood came in the middle')
  assert.deepEqual(rig.told(EXTERNAL), [])

  put(root, 'Top.md', '# theirs, longer\n', OLD + 5)
  rig.watcher.tell(flush({ fullRescan: true }))
  assert.equal(rig.told(EXTERNAL).length, 1)
})

test('a change that was still being collected under the old path is announced', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Projects/Plan.md', true)
  put(root, 'Projects/Plan.md', 'outside\n', OLD + 5)
  rig.core.renameEntry('Projects', 'Work')
  /* The watcher finds nothing at the path that it had noted. */
  rig.watcher.tell(flush())
  rig.watcher.tell(flush())
  assert.deepEqual(rig.told(EXTERNAL), [
    { path: 'Work/Plan.md', mtimeMs: (OLD + 5) * 1000, size: 8 },
  ])

  /* Nothing is announced that this app did itself. */
  rig.events.length = 0
  rig.core.readNote('Work/Plan.md', true)
  rig.save('Work/Plan.md', 'ours\n')
  rig.core.renameEntry('Work/Plan.md', 'Again')
  rig.core.moveEntry('Work/Again.md', '')
  rig.save('Again.md', 'ours, too\n')
  rig.watcher.tell(flush())
  assert.deepEqual(rig.told(EXTERNAL), [])
})

test('what is written before the moved folder is watched again is found by a look', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Projects/Plan.md', true)
  rig.core.renameEntry('Projects', 'Work')
  put(root, 'Work/Plan.md', 'outside\n', OLD + 5)
  await rig.until('the page is told', () => rig.told(EXTERNAL).length > 0)
  assert.deepEqual(rig.told(EXTERNAL), [
    { path: 'Work/Plan.md', mtimeMs: (OLD + 5) * 1000, size: 8 },
  ])

  /* The watcher tells the same change, and then another one. */
  const abs = join(root, 'Work/Plan.md')
  for (const seconds of [OLD + 5, OLD + 6]) {
    rig.watcher.tell(flush({ contentHits: [{ abs, mtimeMs: seconds * 1000, size: 8 }] }))
  }
  const times = rig.told<{ mtimeMs: number }>(EXTERNAL).map((e) => e.mtimeMs / 1000 - OLD)
  assert.deepEqual(times, [5, 6])

  /* Another vault is open by then. */
  rig.core.renameEntry('Work', 'Projects')
  put(root, 'Projects/Plan.md', 'outside again\n', OLD + 9)
  rig.open(makeVault())
  rig.core.readNote('Projects/Plan.md', true)
  await sleep(600)
  assert.deepEqual(rig.told(EXTERNAL), [])
})

/* The rename notes the time and size of the note as its own work, and the outside
 * change is in them already. */
test('what another program wrote just before Cairn renames or moves the note itself is announced', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  rig.core.readNote('Projects/Plan.md', true)
  put(root, 'Projects/Plan.md', 'outside\n', OLD + 5)
  rig.core.renameEntry('Projects/Plan.md', 'Goal')
  rig.watcher.tell(flush())
  await rig.until('the page is told', () => rig.told(EXTERNAL).length > 0)
  put(root, 'Projects/Goal.md', 'outside again\n', OLD + 6)
  rig.core.moveEntry('Projects/Goal.md', '')
  await rig.until('the page is told again', () => rig.told(EXTERNAL).length > 1)
  assert.deepEqual(rig.told(EXTERNAL), [
    { path: 'Projects/Goal.md', mtimeMs: (OLD + 5) * 1000, size: 8 },
    { path: 'Goal.md', mtimeMs: (OLD + 6) * 1000, size: 14 },
  ])

  /* Our own work is no news, neither the move nor a save after it. */
  rig.events.length = 0
  rig.core.renameEntry('Goal.md', 'Plan')
  rig.save('Plan.md', 'ours\n')
  await sleep(600)
  assert.deepEqual(rig.told(EXTERNAL), [])
})

/* The page answers the event by reading the note, which refuses anything else. */
test('after a flood an open picture or book is not announced', (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ ...FILES, 'photo.png': 'x', 'Book.epub': 'PK' }))
  const open: Record<string, () => unknown> = {
    'photo.png': () => rig.core.readFile('photo.png', 8),
    'Book.epub': () => rig.core.readEpub('Book.epub'),
    'Top.md': () => rig.core.readNote('Top.md', true),
  }
  for (const [rel, run] of Object.entries(open)) {
    run()
    assert.equal(rig.openNote, rel)
    rig.events.length = 0
    put(root, rel, 'changed', OLD + 5)
    rig.watcher.tell(flush({ fullRescan: true }))
    assert.equal(rig.told(EXTERNAL).length, rel === 'Top.md' ? 1 : 0, rel)
    assert.equal(rig.told(TREE).length, 1)
  }
})

/* ── the page's version of a note ─────────────────────────────────────────── */

/** What the page has of a note, and saves on top of. */
function pageOf(rig: Rig, rel: string): { save: (text: string) => Promise<string> } {
  let base = decodeNote(rig.core.readNote(rel, true)).mtimeMs
  return {
    save: (text) =>
      kindOf(() => {
        const args = { rel, flags: 0, baseMtimeMs: base, create: false }
        base = rig.core.writeNote(args, Buffer.from(text)).mtimeMs
      }),
  }
}

test('a change within the millisecond that the page knows is not overwritten', async (t) => {
  const changes: [string, number][] = [
    ['# TOP\n', 0.000_7],
    ['# top, longer\n', 0.000_2],
  ]
  for (const [text, at] of changes) {
    const rig = new Rig(t)
    const root = rig.open()
    put(root, 'Top.md', '# top\n', OLD + 0.000_2)
    const page = pageOf(rig, 'Top.md')
    put(root, 'Top.md', text, OLD + at)
    assert.equal(await page.save('mine\n'), 'conflict', text)
    assert.equal(read(root, 'Top.md'), text)

    /* "Keep mine": the other version is read for a copy, and then saved over. */
    const { mtimeMs } = decodeNote(rig.core.readNote('Top.md', false))
    const args = { rel: 'Top.md', flags: 0, baseMtimeMs: mtimeMs, create: false }
    rig.core.writeNote(args, Buffer.from('mine\n'))
    assert.equal(read(root, 'Top.md'), 'mine\n')
  }
})

test('the same after a save: another program that saves right behind it is seen', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const page = pageOf(rig, 'Top.md')
  assert.equal(await page.save('mine\n'), 'done')
  const { mtimeMs } = statSync(join(root, 'Top.md'))
  put(root, 'Top.md', 'mine, formatted\n', Math.floor(mtimeMs) / 1_000 + 0.000_5)
  assert.equal(await page.save('mine, too\n'), 'conflict')
})

test('nobody else has saved, so nothing is in conflict', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const page = pageOf(rig, 'Top.md')
  for (let i = 0; i < 30; i++) assert.equal(await page.save(`${i}\n`), 'done')

  /* The same note under other names, with the time of the last save. */
  const { mtimeMs } = decodeNote(rig.core.readNote('Top.md', false))
  const saveAs = (rel: string, base: number): Promise<string> =>
    kindOf(() => {
      const args = { rel, flags: 0, baseMtimeMs: base, create: false }
      rig.core.writeNote(args, Buffer.from('after\n'))
    })
  rig.core.renameEntry('Top.md', 'Renamed')
  assert.equal(await saveAs('Renamed.md', mtimeMs), 'done')
  const moved = decodeNote(rig.core.readNote('Renamed.md', false)).mtimeMs
  rig.core.moveEntry('Renamed.md', 'Projects')
  /* Another note takes the name that it had. */
  put(root, 'Renamed.md', 'another\n', moved / 1_000 + 0.000_3)
  rig.watcher.tell(flush())
  assert.equal(await saveAs('Projects/Renamed.md', moved), 'done')
  assert.equal(await saveAs('Renamed.md', moved), 'done', 'compared as before, by milliseconds')

  /* A text kept from before a crash: this core has given nobody anything yet. */
  const draft = decodeNote(rig.core.readNote('Projects/Plan.md', false)).mtimeMs
  const next = new Rig(t)
  next.open(root)
  const args = { rel: 'Projects/Plan.md', flags: 0, baseMtimeMs: draft, create: false }
  next.core.writeNote(args, Buffer.from('from the draft\n'))
  assert.equal(read(root, 'Projects/Plan.md'), 'from the draft\n')
})

test('a save renews the time of its own note, without reading the vault', (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({}))
  put(root, 'a.md', '', OLD + 3)
  put(root, 'b.md', '', OLD + 2)
  put(root, 'c.md', '', OLD + 1)
  /* The year 2100. Milliseconds kept as if they were seconds are later still. */
  put(root, 'future.md', '', 4_102_444_800)
  rig.watcher.tell(flush())
  rig.events.length = 0

  /* Not reported, so it only shows if everything is read again. */
  put(root, 'b.md', '', OLD + 1_000)
  rig.save('c.md', 'saved\n')
  assert.deepEqual(rig.events, [])
  assert.equal(rig.info.epoch, 2)
  rig.core.setSort(SORT_MTIME_DESC)
  assert.deepEqual(shown(rig.core).paths, ['future', 'c', 'a', 'b'])
})

/* A disk can report an old error at the close. For a file that was only read it
 * says nothing about the work, and an error would make the page keep an old time
 * and then see a conflict that nobody caused. */
test('a close that fails makes no error of work that is done, except after a write', async (t) => {
  const rig = new Rig(t)
  const root = rig.open(makeVault({ ...FILES, 'Folder/a.md': 'x', 'Book.epub': 'PK' }))
  const { openSync, closeSync } = fs
  const written = new Set<number>()
  let failed = 0
  const fails = { read: true, written: false }
  patchBuiltin(t, fs, {
    openSync: (path, flags, mode) => {
      const fd = openSync(path, flags, mode)
      if (typeof flags === 'string' && flags.startsWith('w')) written.add(fd)
      return fd
    },
    closeSync: (fd) => {
      closeSync(fd)
      if (!(written.delete(fd) ? fails.written : fails.read)) return
      failed += 1
      throw Object.assign(new Error('EIO'), { code: 'EIO', errno: -5 })
    },
  })
  rig.core.readNote('Top.md', true)
  rig.save('Top.md', 'one\n')
  rig.save('New.md', 'two\n', true)
  rig.core.readEpub('Book.epub')
  assert.deepEqual(await rig.core.secretNotes(), [])
  rig.core.deleteEntry('Folder', true)
  assert.equal(existsSync(join(root, 'Folder')), false)
  assert.ok(failed > 5, `${failed} closes failed`)

  Object.assign(fails, { read: false, written: true })
  assert.throws(() => rig.save('Top.md', 'three\n'), VaultError)
  assert.equal(read(root, 'Top.md'), 'one\n', 'the text may not be on the disk')
})

/** `unlink` answers with an error for our own temporary files. */
function keepTemps(t: TestContext): () => void {
  const { unlinkSync: real } = fs
  return patchBuiltin(t, fs, {
    unlinkSync: (path) => {
      if (!String(path).includes('.tmp-')) return real(path)
      throw Object.assign(new Error('EIO'), { code: 'EIO', errno: -5 })
    },
  })
}

/* It can hold a whole credentials note, and nobody sees it. */
test('a temporary file that could not be deleted goes at the next save or opening', (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  const other = makeVault()
  const temps = (dir = root): number => readdirSync(dir).filter((n) => n.includes('.tmp-')).length
  const leaveOne = (): void => {
    const restore = keepTemps(t)
    writeSeams.beforeRecheck = (abs) => rmSync(abs)
    assert.throws(() => rig.save('Top.md', 'ours\n'), VaultError)
    restore()
    put(root, 'Top.md', 'back\n')
    assert.equal(temps(), 1)
  }
  leaveOne()
  rig.save('Top.md', 'ours\n')
  assert.equal(temps(), 0, 'after the next save')

  leaveOne()
  const restore = keepTemps(t)
  rig.save('Top.md', 'ours\n')
  restore()
  assert.equal(temps(), 1, 'the disk still refused')
  rig.open(other)
  rig.save('Top.md', 'ours\n')
  assert.equal(temps(), 1, 'the other vault may be on a disk that does not answer')
  rig.open(root)
  assert.equal(temps(), 0, 'after the opening')
})

/* ── what is remembered ───────────────────────────────────────────────────── */

test('forgetting a vault drops it and its view state, and no file in it', (t) => {
  const gone = makeVault()
  const state = writeState({
    /* Nothing is open, and the file still names it: a vault that was lost. */
    vault: gone,
    recents: [gone, '/kept'],
    vaults: { [gone]: { sort: 2 }, '/kept': { sort: 1 } },
  })
  const rig = new Rig(t, state)
  rig.core.forgetVault(gone)
  /* On disk already: a crash must not bring it back. */
  const left = readState(state)
  assert.deepEqual(left.recents, ['/kept'])
  assert.deepEqual(Object.keys(left.vaults), ['/kept'])
  assert.equal(left.vault, undefined, 'the next launch would reopen it')
  assert.equal(read(gone, 'Top.md'), '# top\n')
  assert.equal(Object.keys(disk(gone)).length, 5)
})

test('the open vault cannot be forgotten', async (t) => {
  const state = writeState({ recents: [], vaults: {} })
  const rig = new Rig(t, state)
  const root = rig.open()
  rig.core.flushPrefs()
  const before = readFileSync(state, 'utf8')
  assert.equal(await kindOf(() => rig.core.forgetVault(root)), 'invalidPath')
  rig.core.flushPrefs()
  assert.equal(readFileSync(state, 'utf8'), before)
  assert.deepEqual((await rig.core.recentVaults()).map((r) => r.root), [root])
})

test('a launch forgets the vaults that are gone, and keeps the rest as it was', async (t) => {
  const kept = makeVault()
  const gone = join(dirname(kept), 'gone')
  const state = writeState({
    vault: gone,
    recents: [kept, gone],
    vaults: { [kept]: { sort: 2 }, [gone]: { sort: 1 } },
  })
  const rig = new Rig(t, state)
  assert.equal(await rig.core.startupVault(), undefined, 'there is none to reopen')
  const left = readState(state)
  assert.deepEqual(left.recents, [kept])
  assert.equal(left.vault, undefined)
  assert.deepEqual(Object.keys(left.vaults), [kept])
  assert.equal(left.vaults[kept]?.sort, 2)
  assert.equal(await rig.core.pruneMissingVaults(), false, 'nothing is missing now')
})

test('a launch reopens the last vault, and only a folder', async (t) => {
  const last = makeVault()
  const at = (vault?: string): Rig =>
    new Rig(t, writeState({ ...(vault && { vault }), recents: [], vaults: {} }))
  assert.equal(await at(last).core.startupVault(), last)
  assert.equal(await at().core.startupVault(), undefined)
  assert.equal(await at(join(last, 'Top.md')).core.startupVault(), undefined)
})

test('without a place for state.json everything still works', async (t) => {
  const rig = new Rig(t)
  const { core } = rig
  assert.deepEqual(await core.recentVaults(), [])
  assert.equal(await core.startupVault(), undefined)
  assert.equal(await core.pruneMissingVaults(), false)
  core.saveUiState({ scrollTop: 9 })
  core.flushPrefs()
  core.forgetVault('/kept')
  rig.open()
  core.saveUiState({ expanded: ['Projects'], scrollTop: 9 })
  core.setSort(SORT_NAME_DESC)
  assert.deepEqual([rig.info.expanded, rig.info.scrollTop], [[], 0])
  assert.deepEqual(rig.info.bookmarks, {})
})

test('a state.json that cannot be written does not stop the way out', (t) => {
  const state = writeState({ recents: [], vaults: {} })
  const rig = new Rig(t, state)
  rig.open()
  rmSync(dirname(state), { recursive: true })
  writeFileSync(dirname(state), 'a file where the folder was')
  const said = t.mock.method(process.stderr, 'write', () => true)
  rig.core.flushPrefs()
  said.mock.restore()
  assert.match(String(said.mock.calls[0]?.arguments[0]), /could not write state\.json/)
  rmSync(dirname(state))
})

test('a patch changes the open note only when it speaks of it', (t) => {
  const rig = new Rig(t, writeState({ recents: [], vaults: {} }))
  rig.open()
  rig.core.readNote('Top.md', true)
  rig.core.saveUiState({ scrollTop: 1 })
  assert.equal(rig.openNote, 'Top.md')
  rig.core.saveUiState({ lastNote: 'Projects/Plan.md' })
  assert.equal(rig.openNote, 'Projects/Plan.md')
  rig.core.saveUiState({ lastNote: null })
  assert.equal(rig.openNote, null)
})

/* The page says it a second after it opened the note. */
test('a patch that is late does not bring back a path that is gone', (t) => {
  const state = writeState({ recents: [], vaults: {} })
  const rig = new Rig(t, state)
  const root = rig.open()
  rig.core.readNote('Top.md', true)
  rig.core.moveEntry('Top.md', 'Projects')
  for (const lastNote of ['Top.md', 'Projects', '']) {
    rig.core.saveUiState({ lastNote })
    assert.equal(rig.openNote, 'Projects/Top.md', lastNote)
  }
  put(root, 'Projects/Top.md', 'outside\n', OLD + 5)
  rig.watcher.tell(flush())
  assert.equal(rig.told(EXTERNAL).length, 1)
})

test('what the sidebar looked like survives a quit and a new launch', (t) => {
  const state = writeState({ recents: [], vaults: {} })
  const root = makeVault()
  const bookmarks = { 'Book.epub': { chapter: 2, href: 'c2.xhtml', offset: 0.5, progress: 0.25 } }
  const first = new Rig(t, state)
  first.open(root)
  first.core.setSort(SORT_NAME_DESC)
  first.core.saveUiState({
    expanded: ['Projects', 'Projects/2026'],
    scrollTop: 432,
    lastNote: 'Projects/2026/Q1.md',
    bookmarks,
  })
  first.core.flushPrefs()
  assert.deepEqual(Object.keys(readState(state).vaults), [root])

  const second = new Rig(t, state)
  quiet.set(root, second)
  const info = second.core.openVault(root)
  assert.deepEqual(info.expanded, ['Projects', 'Projects/2026'])
  assert.equal(info.scrollTop, 432)
  assert.equal(info.lastNote, 'Projects/2026/Q1.md')
  assert.equal(info.sort, SORT_NAME_DESC)
  assert.deepEqual(info.bookmarks, bookmarks)
  assert.deepEqual(second.told(OPENED), [info])
  assert.deepEqual(shown(second.core).paths, [
    'Projects',
    'Projects/2026',
    'Projects/2026/Q1',
    'Projects/Plan',
    'Top',
  ])
})

test('each vault gets its own view back', (t) => {
  const rig = new Rig(t, writeState({ recents: [], vaults: {} }))
  const a = rig.open()
  rig.core.saveUiState({ lastNote: 'Top.md', scrollTop: 10 })
  rig.open()
  assert.deepEqual([rig.openNote, rig.info.scrollTop], [null, 0])
  rig.open(a)
  assert.deepEqual([rig.openNote, rig.info.scrollTop], ['Top.md', 10])
})

test('every answer about a vault has the same view state', (t) => {
  const rig = new Rig(t, writeState({ recents: [], vaults: {} }))
  rig.open()
  rig.core.saveUiState({ expanded: ['Projects'], scrollTop: 96 })
  for (const info of [rig.info, rig.core.rescanAll(), rig.info]) {
    assert.deepEqual([info.expanded, info.scrollTop], [['Projects'], 96])
  }
  assert.deepEqual(rig.told<VaultInfo>(OPENED).map((i) => i.scrollTop), [96])
})

/* ── vaults on a disk that does not answer ────────────────────────────────── */

type StatAnswer = () => Promise<never>

function fakeStat(t: TestContext, answers: Map<string, StatAnswer>): void {
  const real = promises.stat
  const stat = (path: PathLike): Promise<unknown> => answers.get(String(path))?.() ?? real(path)
  t.mock.method(promises, 'stat', stat as typeof promises.stat)
}

const failing =
  (code: string): StatAnswer =>
  () =>
    Promise.reject(Object.assign(new Error(code), { code }))

test('only a folder that is certainly gone is forgotten', async (t) => {
  const kept = makeVault()
  const file = join(kept, 'Top.md')
  const gone = ['ENOENT', 'ENOTDIR']
  const unsure = ['EACCES', 'EPERM', 'EIO', 'ETIMEDOUT']
  const at = (code: string): string => join(dirname(kept), code)
  fakeStat(t, new Map([...gone, ...unsure, 'ESTALE'].map((c) => [at(c), failing(c)])))
  const state = writeState({
    vault: at('ESTALE'),
    recents: [kept, file, ...gone.map(at), ...unsure.map(at)],
    vaults: {},
  })
  const rig = new Rig(t, state)
  assert.equal(await rig.core.pruneMissingVaults(), true)
  const left = readState(state)
  assert.deepEqual(left.recents, [kept, ...unsure.map(at)])
  assert.equal(left.vault, at('ESTALE'))
})

test('a vault behind a folder we may not enter is kept, and shown as missing', NOT_ROOT, async (t) => {
  const kept = makeVault()
  const locked = join(dirname(kept), 'locked')
  const behind = join(locked, 'vault')
  mkdirSync(behind, { recursive: true })
  const state = writeState({
    vault: behind,
    recents: [kept, behind],
    vaults: { [behind]: { sort: 2 } },
  })
  const rig = new Rig(t, state)
  chmodSync(locked, 0o000)
  try {
    assert.equal(await rig.core.startupVault(), undefined)
    assert.equal(await rig.core.pruneMissingVaults(), false)
    assert.deepEqual(await rig.core.recentVaults(), [
      { root: kept, name: 'vault', exists: true },
      { root: behind, name: 'vault', exists: false },
    ])
  } finally {
    chmodSync(locked, 0o755)
  }
  rig.core.flushPrefs()
  const left = readState(state)
  assert.equal(left.vault, behind)
  assert.equal(left.vaults[behind]?.sort, 2)
})

test('a vault on a disk that does not answer is kept, and holds up no other', async (t) => {
  const last = makeVault()
  const [gone, nas, usb] = ['gone', 'nas', 'usb'].map((name) => join(dirname(last), name))
  const recents = [nas, usb, gone, last] as string[]
  const state = writeState({ vault: last, recents, vaults: { [nas as string]: { sort: 2 } } })
  const rig = new Rig(t, state)
  for (const root of [nas, usb]) rig.silent.add(root as string)
  assert.equal(await rig.core.startupVault(), last)
  const left = readState(state)
  assert.deepEqual(left.recents, [nas, usb, last], 'no answer is not "gone"')
  assert.equal(left.vaults[nas as string]?.sort, 2)
  assert.deepEqual((await rig.core.recentVaults()).map((r) => r.exists), [false, false, true])
})

test('the last vault is asked about once more, and is not given up for one slow answer', async (t) => {
  const last = makeVault()
  const rig = new Rig(t, writeState({ vault: last, recents: [last], vaults: {} }))
  rig.slow.add(last)
  assert.equal(await rig.core.startupVault(), last)
  rig.silent.add(last)
  assert.equal(await rig.core.startupVault(), undefined)
  rig.silent.clear()
  rmSync(last, { recursive: true })
  assert.equal(await rig.core.startupVault(), undefined, 'gone stays gone')
})

test('what the page said last is on the disk before a vault opens or a book is imported', (t) => {
  const state = writeState({ recents: [], vaults: {} })
  const { core } = new Rig(t, state)
  const root = makeVault()
  core.openVault(root)
  const work = [() => core.openVault('/no/such/vault'), () => core.importEpub('/no/such/book', '')]
  for (const [i, hangs] of work.entries()) {
    core.saveUiState({ scrollTop: 70 + i })
    /* It ends here. On a dead disk it would not, and the timer would never fire. */
    assert.throws(hangs, VaultError)
    assert.equal(readState(state).vaults[root]?.scroll_top, 70 + i)
  }
  const { mtimeNs } = statSync(state, { bigint: true })
  assert.throws(() => core.openVault('/no/such/vault'), VaultError)
  assert.equal(statSync(state, { bigint: true }).mtimeNs, mtimeNs, 'there was nothing to write')
})

/** Saves `a.md`, and tells how many programs that started and how long it took. */
function countedSave(t: TestContext, rig: Rig): (body: string) => { started: number; ms: number } {
  let started = 0
  const { spawnSync } = childProcess
  patchBuiltin(t, childProcess, {
    spawnSync: ((...args: Parameters<typeof spawnSync>) => {
      started += 1
      return spawnSync(...args)
    }) as typeof spawnSync,
  })
  return (body) => {
    started = 0
    const from = performance.now()
    rig.save('a.md', body)
    const ms = performance.now() - from
    assert.equal(rig.text('a.md'), body)
    return { started, ms }
  }
}

test('no program is started while a file on a dead disk is open', (t) => {
  const rig = new Rig(t)
  rig.open(makeVault({ 'a.md': 'old' }))
  const save = countedSave(t, rig)
  assert.equal(save('one').started, 1)
  rig.mayStartPrograms = false
  assert.equal(save('two').started, 0)
  rig.mayStartPrograms = true
  Object.defineProperty(rig.search, 'isHeld', { value: true })
  assert.equal(save('three').started, 0)
})

/** A vault with `Slow.md`, whose disk is a pipe that nobody has written to yet. */
class SlowVault {
  readonly search: Search
  readonly rig: Rig
  readonly #dir = mkdtempSync(join(scratch, 'slow-'))
  readonly #pipe = join(this.#dir, 'pipe')
  readonly #waits = join(this.#dir, 'waits')
  readonly #t: TestContext
  #ended = 0

  /** `after` runs in the thread when the disk has answered. */
  constructor(t: TestContext, heldMs?: number, after = '') {
    this.#t = t
    execFileSync('mkfifo', [this.#pipe])
    const url =
      'data:text/javascript,' +
      encodeURIComponent(`
        import fs from 'node:fs'
        import { syncBuiltinESMExports } from 'node:module'
        const { closeSync, openSync, writeFileSync } = fs
        fs.openSync = (path, ...rest) => {
          if (String(path).endsWith('/Slow.md')) {
            writeFileSync(${JSON.stringify(this.#waits)}, '')
            closeSync(openSync(${JSON.stringify(this.#pipe)}, 'r'))
            ${after}
          }
          return openSync(path, ...rest)
        }
        syncBuiltinESMExports()
        await import(${JSON.stringify(new URL('../src/search-worker.ts', import.meta.url).href)})`)
    this.search = new Search({ source: { url }, ...(heldMs !== undefined && { heldMs }) })
    this.rig = new Rig(t, null, this.search)
    /* A thread cannot be ended before that. */
    t.after(() => {
      if (this.search.isHeld) this.#write()
    })
    this.rig.open(makeVault({ 'a.md': 'old', 'Slow.md': 'needle' }))
  }
  #write(): void {
    closeSync(openSync(this.#pipe, constants.O_WRONLY | constants.O_NONBLOCK))
  }
  /** Starts a search and ends it while one of its threads waits in the kernel. */
  async endSearch(): Promise<void> {
    const generation = ++this.#ended
    rmSync(this.#waits, { force: true })
    await this.rig.core.searchStart('needle', generation, `search:${generation}`)
    await this.rig.until('a thread waits', () => existsSync(this.#waits))
    this.rig.core.searchCancel(generation)
    await sleep(STOP_GRACE_MS + 100)
    assert.equal(this.search.isHeld, true)
  }
  /** By another process, because a save holds this thread. */
  answerAfter(seconds: number): void {
    const shell = spawn('/bin/sh', ['-c', `sleep ${seconds}; : > "$0"`, this.#pipe], { stdio: 'ignore' })
    /* It waits for ever when nobody waits for it. */
    this.#t.after(() => void shell.kill('SIGKILL'))
  }
  async answer(): Promise<void> {
    this.#write()
    await this.rig.until('the threads are back', () => !this.search.isHeld)
  }
}

test('a save waits for a slow disk that still holds two ended searches', LIMIT, async (t) => {
  const slow = new SlowVault(t)
  const save = countedSave(t, slow.rig)
  await slow.endSearch()
  await slow.endSearch()
  slow.answerAfter(1)
  const { started, ms } = save('new')
  assert.equal(started, 1, 'the note has lost its tags')
  assert.ok(ms > 900 && ms < 3_000, `${ms} ms`)
  assert.equal(slow.search.isHeld, false)
})

test('a dead disk that holds ended searches costs one save, and not for ever', LIMIT, async (t) => {
  const slow = new SlowVault(t, 1_500)
  const save = countedSave(t, slow.rig)
  const isQuick = (): void => {
    const { started, ms } = save('quick')
    assert.equal(started, 0)
    assert.ok(ms < 300, `${ms} ms`)
  }
  await slow.endSearch()
  const first = save('one')
  assert.equal(first.started, 0)
  assert.ok(first.ms > 500 && first.ms < 1_500, `${first.ms} ms`)
  isQuick()
  await slow.endSearch()
  isQuick()
  slow.rig.open(makeVault({ 'a.md': 'old' }))
  isQuick()
  await slow.answer()
  assert.equal(save('two').started, 1)
})

test('a save does not wait for ever for a search thread that dies', LIMIT, async (t) => {
  const slow = new SlowVault(t, 1_500, 'process.exit()')
  const save = countedSave(t, slow.rig)
  await slow.endSearch()
  slow.answerAfter(0.1)
  assert.ok(save('one').ms < 1_500)
  await slow.rig.until('its end is known', () => !slow.search.isHeld)
  assert.equal(save('two').started, 1)
})

test('what is made new does not wait for the disk of an ended search', LIMIT, async (t) => {
  const slow = new SlowVault(t)
  await slow.endSearch()
  const from = performance.now()
  slow.rig.save('new.md', 'x', true)
  const ms = performance.now() - from
  assert.ok(ms < 1_000, `${ms} ms`)
  await slow.answer()
})

test('a note that another program changes while a save waits is not overwritten', LIMIT, async (t) => {
  const slow = new SlowVault(t)
  const { core, info } = slow.rig
  const abs = join(info.root, 'a.md')
  const { mtimeMs: baseMtimeMs } = decodeNote(core.readNote('a.md', false))
  await slow.endSearch()
  spawn('/bin/sh', ['-c', 'sleep 0.3; echo theirs > "$0"', abs], { stdio: 'ignore' })
  slow.answerAfter(1)
  assert.throws(
    () => core.writeNote({ rel: 'a.md', flags: 0, baseMtimeMs, create: false }, Buffer.from('ours')),
    (e) => e instanceof VaultError && e.wire.kind === 'conflict'
  )
  assert.equal(readFileSync(abs, 'utf8'), 'theirs\n')
})

/* ── the lines of one search result ───────────────────────────────────────── */

test('a result is only read when the tree holds it, and never through a link', async (t) => {
  const root = makeVault({
    'Top.md': 'CONFINE top\n',
    'Folder.md/in.md': 'CONFINE in\n',
    'Projects/a.md': '',
    'Creds.md': `${SECRET}CONFINE pw\n`,
    'notes.txt': 'CONFINE att\n',
  })
  const outside = join(dirname(root), 'outside')
  put(outside, 'secret.md', 'CONFINE secret\n')
  put(outside, 'x.md', 'CONFINE x\n')
  symlinkSync(join(outside, 'secret.md'), join(root, 'link.md'))
  symlinkSync(outside, join(root, 'dir-link'))

  const rig = new Rig(t)
  rig.open(root)
  const { core } = rig
  const lines = async (rel: string): Promise<string[]> =>
    (await core.searchExpand('CONFINE', rel)).map((s) => s.text)

  assert.deepEqual(await lines('Top.md'), ['CONFINE top'])
  assert.deepEqual(await lines('link.md'), [], 'a linked note')
  assert.deepEqual(await lines('dir-link/x.md'), [], 'a note under a linked folder')
  assert.deepEqual(await lines('Creds.md'), [], 'a credentials note')
  assert.equal(await kindOf(() => lines('Folder.md')), 'invalidPath', 'a folder named like a note')
  assert.equal(await kindOf(() => lines('Projects')), 'invalidPath')
  assert.ok(shown(core).paths.includes('notes.txt'), 'so only its kind refuses it')
  assert.equal(await kindOf(() => lines('notes.txt')), 'invalidPath')

  /* The tree still has the note, and something else is in its place. */
  unlinkSync(join(root, 'Top.md'))
  symlinkSync(join(outside, 'secret.md'), join(root, 'Top.md'))
  assert.deepEqual(await lines('Top.md'), [], 'swapped for a link')
  unlinkSync(join(root, 'Top.md'))
  assert.deepEqual(await lines('Top.md'), [], 'deleted')
  assert.ok(shown(core).paths.includes('Top'))
})

test('a result outside the vault is refused before anything is looked up', async (t) => {
  const rig = new Rig(t)
  const root = rig.open()
  put(dirname(root), 'outside.md', '# top\n')
  put(dirname(root), 'b.md', '# top\n')
  for (const rel of [
    '../outside.md',
    '/etc/passwd.md',
    join(root, 'Top.md'),
    'a/../../b.md',
    'Projects/../Top.md',
    'Projects//Plan.md',
    '',
    'Projects',
    'Projects/',
    'Top',
    'Top.txt',
    'Top.md\0.md',
  ]) {
    assert.equal(await kindOf(() => rig.core.searchExpand('top', rel)), 'invalidPath', rel)
  }
  assert.deepEqual(await rig.core.searchExpand('top', 'Missing.md'), [], 'only gone')
})

test('a note with an odd name gives its lines like any other', async (t) => {
  const rig = new Rig(t)
  const names = ['Projects/B.MD', 'a\\b.md']
  rig.open(makeVault(Object.fromEntries(names.map((name) => [name, 'needle\n']))))
  for (const rel of names) {
    const lines = await rig.core.searchExpand('needle', rel)
    assert.deepEqual(lines.map((s) => s.text), ['needle'], rel)
  }
})

/* ── with the real watcher ────────────────────────────────────────────────── */

describe('live', { concurrency: true }, () => {
  test('an edit from outside is announced, and our own save is not', async (t) => {
    const rig = new Rig(t)
    const root = makeVault()
    rig.core.openVault(root)
    rig.core.readNote('Top.md', true)
    rig.save('Top.md', 'ours\n')
    rig.events.length = 0

    /* Reported after our own save would have been. */
    writeFileSync(join(root, 'Late.md'), 'x')
    await rig.until('the new note arrives', () => rig.told(TREE).length > 0)
    assert.equal(rig.text('Late.md'), 'x')
    assert.deepEqual(rig.told(EXTERNAL), [])

    writeFileSync(join(root, 'Projects/Plan.md'), 'theirs\n')
    writeFileSync(join(root, 'Top.md'), 'theirs too\n')
    await rig.until('the edit arrives', () => rig.told(EXTERNAL).length > 0)
    const mtimeMs = Number(statSync(join(root, 'Top.md'), { bigint: true }).mtimeNs / 1_000_000n)
    assert.deepEqual(rig.told(EXTERNAL), [{ path: 'Top.md', mtimeMs, size: 11 }])
  })

  test('a vault that is moved away is lost', async (t) => {
    const rig = new Rig(t)
    const root = makeVault()
    rig.core.openVault(root)
    renameSync(root, `${root}-moved`)
    await rig.until('the loss is told', () => rig.names.includes('nc://vault-lost'))
    assert.deepEqual(rig.told('nc://vault-lost'), [{ path: root }])
    assert.deepEqual(rig.core.currentVault(), { state: 'none' })
  })
})
