/* The vault commands as the page uses them: class Core with a page that only
 * listens, and the real client and thread where the wire or a whole session is
 * the point. The parts behind the commands have their own tests. */

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  watch,
  writeFileSync,
} from 'node:fs'
import type { FSWatcher } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import type { SearchMsg, VaultInfo, VaultState } from '../../src/ipc-types.ts'
import * as client from '../src/client.ts'
import { Core } from '../src/core.ts'
import type { CoreHost } from '../src/core.ts'
import type { DirProbe } from '../src/disk-probe.ts'
import { VaultError } from '../src/error.ts'
import type { VaultErrorWire } from '../src/error.ts'
import { FLAG_BOM, FLAG_CRLF, MAX_NOTE_BYTES } from '../src/note-frame.ts'
import { parseTempPid } from '../src/temp-names.ts'
import { seams } from '../src/watcher.ts'
import { decodeNote } from './decode-note.ts'
import type { PageNote } from './decode-note.ts'
import { test } from './watching-test.ts'

/* Before the core's thread starts, because it gets a copy of the environment:
 * nothing here may land in the real trash. */
const home = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-commands-home-')))
process.env['XDG_DATA_HOME'] = join(home, 'data')
after(() => rmSync(home, { recursive: true, force: true }))

const SECRET = '---\ncairn-type: secrets\n---\n'
const TREE_CHANGED = 'nc://tree-changed'
const EXTERNAL_CHANGE = 'nc://note-external-change'
const VAULT_LOST = 'nc://vault-lost'

/* ── helpers ──────────────────────────────────────────────────────────────── */

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-commands-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const text = (abs: string): string => readFileSync(abs, 'utf8')
const names = (dir: string): string[] => readdirSync(dir).sort()

/** Every path under `dir`, hidden ones too, and a link as itself: Node's own
 *  recursive listing goes through links. */
function pathsUnder(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
    const rel = prefix + e.name
    return e.isDirectory() ? [`${rel}/`, ...pathsUnder(dir, `${rel}/`)] : [rel]
  })
}

async function until(what: string, done: () => boolean): Promise<void> {
  const end = performance.now() + 10_000
  while (!done()) {
    if (performance.now() > end) assert.fail(`never happened: ${what}`)
    await sleep(5)
  }
}

/** On macOS a new watch hears nothing for a moment, and then also of what was made
 *  before it. The page is told nothing of this file. */
async function untilHeard(root: string, heard: (name: string) => boolean): Promise<void> {
  await until('the watch hears', () => {
    writeFileSync(join(root, '.heard'), 'x')
    return heard('.heard')
  })
  unlinkSync(join(root, '.heard'))
  await sleep(300)
}

/** Everything the core says to the page. Its trash takes nothing. */
class Page implements CoreHost {
  readonly events: { event: string; payload: unknown }[] = []
  readonly trashed: string[] = []

  emit(event: string, payload: unknown): void {
    this.events.push({ event, payload })
  }
  trash(abs: string): void {
    this.trashed.push(abs)
  }
  setLoading(): void {}
  probeDir(): Promise<DirProbe> {
    return Promise.resolve('unknown')
  }
  mayStartPrograms(): boolean {
    return true
  }

  all(event: string): unknown[] {
    return this.events.filter((e) => e.event === event).map((e) => e.payload)
  }
  async first(event: string): Promise<unknown> {
    await until(event, () => this.all(event).length > 0)
    return this.all(event)[0]
  }
  clear(): void {
    this.events.length = 0
  }
}

interface Opened {
  core: Core
  page: Page
  info: VaultInfo
}

function open(t: TestContext, root: string): Opened {
  const page = new Page()
  const core = new Core(page, null)
  t.after(() => core.dispose())
  const info = core.openVault(root)
  page.clear()
  return { core, page, info }
}

/** A vault nobody watches, so its tree stays as the open left it. That is the
 *  moment between a change on disk and the repair, held still. */
function openUnwatched(t: TestContext, root: string): Opened {
  const { watch: real } = seams
  seams.watch = () => {
    throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' })
  }
  try {
    const opened = open(t, root)
    assert.equal(opened.info.watching, false)
    return opened
  } finally {
    seams.watch = real
  }
}

/** The real watches, by folder, and every path they heard of. */
function recordWatches(
  t: TestContext,
  onPath: (abs: string) => void = () => {}
): { made: Map<string, FSWatcher>; heard: string[] } {
  const made = new Map<string, FSWatcher>()
  const heard: string[] = []
  const { watch: real } = seams
  t.after(() => {
    seams.watch = real
  })
  seams.watch = (path, options, onEvent) => {
    const watcher = real(path, options, (event, name) => {
      heard.push(join(path, name ?? ''))
      onEvent(event, name)
      onPath(join(path, name ?? ''))
    })
    made.set(path, watcher)
    return watcher
  }
  return { made, heard }
}

const read = (core: Core, rel: string): PageNote => decodeNote(core.readNote(rel, true))

/** An autosave. `base` null is "Keep mine". */
const save = (core: Core, rel: string, body: string, base: number | null, flags = 0): number =>
  core.writeNote({ rel, flags, baseMtimeMs: base, create: false }, Buffer.from(body)).mtimeMs

const saveAs = (core: Core, rel: string, body: string): number =>
  core.writeNote({ rel, flags: 0, baseMtimeMs: null, create: true }, Buffer.from(body)).mtimeMs

async function refusal(run: () => unknown, what = 'it'): Promise<VaultErrorWire> {
  try {
    await run()
  } catch (e) {
    assert.ok(e instanceof VaultError, `${what}: not a VaultError: ${String(e)}`)
    return e.wire
  }
  return assert.fail(`${what} was not refused`)
}

/** The note that outside changes are announced for. */
function openNoteOf(core: Core): string | null {
  const now = core.currentVault()
  return now.state === 'open' ? now.info.lastNote : assert.fail(`the vault is ${now.state}`)
}

const treeHolds = (core: Core, name: string): boolean =>
  Buffer.from(core.treeSnapshot()).includes(name)

/* ── one core for the tests that need the real thread ─────────────────────── */

const said: { event: string; payload: unknown }[] = []
const quits: [number, boolean][] = []
const statePath = join(home, 'config/com.cairn.app/state.json')
let started = false

function startClient(): void {
  if (started) return
  started = true
  client.start(
    (event, payload) => said.push({ event, payload }),
    (code, stuck) => quits.push([code, stuck]),
    statePath,
    {
      /* macOS only: there the core asks for this instead. */
      trashItem: async (abs) => {
        mkdirSync(join(home, 'data/Trash/files'), { recursive: true })
        renameSync(abs, join(home, 'data/Trash/files', basename(abs)))
      },
    }
  )
}

/* ── the round trip ───────────────────────────────────────────────────────── */

test('opening a note and saving it with no edit leaves its bytes alone, over the whole wire', async (t) => {
  const root = tempDir(t)
  const cjk = '你好世界 😀🇯🇵'
  const cases: Record<string, [string, number]> = {
    'lf.md': ['one\ntwo\nthree\n', 0],
    'crlf.md': ['one\r\ntwo\r\nthree\r\n', FLAG_CRLF],
    'bom-lf.md': ['\ufeffone\ntwo\n', FLAG_BOM],
    'bom-crlf-cjk.md': [`\ufeff${cjk}\r\n${cjk}\r\n`, FLAG_BOM | FLAG_CRLF],
    'ascii-1m.md': ['the quick brown fox\n'.repeat(52_428), 0],
    'empty.md': ['', 0],
  }
  for (const [name, [body]] of Object.entries(cases)) writeFileSync(join(root, name), body)
  startClient()
  await client.openVault(root)
  for (const [name, [body, flags]] of Object.entries(cases)) {
    const framed = await client.readNote(name, true)
    assert.ok(Buffer.isBuffer(framed) && framed.byteLength === framed.buffer.byteLength, name)
    const note = decodeNote(framed)
    assert.equal(note.flags, flags, name)
    assert.ok(!/\ufeff|\r\n/.test(note.text), `${name}: BOM or CRLF shown`)

    await client.writeNote(name, Buffer.from(note.text), note.flags, note.mtimeMs, false)
    assert.ok(readFileSync(join(root, name)).equals(Buffer.from(body)), `${name} changed`)
  }
  assert.deepEqual(names(root), Object.keys(cases).sort())
})

/* ── gate G8 ──────────────────────────────────────────────────────────────── */

/** Every file under `root` with its text, and every folder as `name/`. */
const contentsOf = (root: string): Record<string, string> =>
  Object.fromEntries(
    pathsUnder(root).map((rel) => [rel, rel.endsWith('/') ? '' : text(join(root, rel))])
  )

test('a whole session writes the user’s notes into the vault and nothing else', async (t) => {
  const root = tempDir(t)
  const book = join(tempDir(t), 'Holes.epub')
  writeFileSync(book, 'PK a book')
  mkdirSync(join(root, '.obsidian'))
  writeFileSync(join(root, '.obsidian/app.json'), '{}')
  writeFileSync(join(root, 'photo.png'), 'PNG')
  const want = contentsOf(root)
  const asItWas = (rel: string): bigint[] => {
    const st = lstatSync(join(root, rel), { bigint: true })
    return [st.ino, st.mtimeNs, st.ctimeNs]
  }
  const theirs = ['.obsidian/app.json', 'photo.png'].map((rel) => [rel, asItWas(rel)] as const)

  /* Also what is there only for a moment. */
  const seen = new Set<string>()
  const spy = watch(root, (_event, name) => seen.add(name ?? ''))
  t.after(() => spy.close())
  await untilHeard(root, (name) => seen.has(name))
  seen.clear()

  /** Runs one command. `change` is all it may do to the vault: a new text for a
   *  path, or null for a path that goes. */
  const step = async (
    what: string,
    run: Promise<unknown>,
    change: Record<string, string | null> = {}
  ): Promise<unknown> => {
    const answer = await run
    for (const [rel, body] of Object.entries(change)) {
      if (body === null) delete want[rel]
      else want[rel] = body
    }
    assert.deepEqual(contentsOf(root), want, what)
    return answer
  }
  const refused = (run: Promise<unknown>, kind: string): Promise<void> =>
    assert.rejects(run, (e: Error) => e.message.includes(`"kind":"${kind}"`))
  const bytes = (s: string): Uint8Array => new Uint8Array(Buffer.from(s))

  startClient()
  await step('open', client.openVault(root))
  await step('a folder', client.createFolder('', 'Projects'), { 'Projects/': '' })
  const made = await step('a note', client.createNote('Projects', null), {
    'Projects/Untitled.md': '',
  })
  assert.equal((made as { path: string }).path, 'Projects/Untitled.md')
  const note = decodeNote((await client.readNote('Projects/Untitled.md', true)) as Buffer)
  await step(
    'an autosave',
    client.writeNote('Projects/Untitled.md', bytes('# Ideas\n'), 0, note.mtimeMs, false),
    { 'Projects/Untitled.md': '# Ideas\n' }
  )
  await step(
    'a refused save',
    refused(client.writeNote('Projects/Untitled.md', bytes('x'), 0, 1, false), 'conflict')
  )
  await step('a rename', client.renameEntry('Projects/Untitled.md', 'Ideas'), {
    'Projects/Untitled.md': null,
    'Projects/Ideas.md': '# Ideas\n',
  })
  await step('a scratch note', client.createNote('', 'Scratch'), { 'Scratch.md': '' })
  await step('a refused name', refused(client.createNote('', 'Scratch'), 'alreadyExists'))
  await step('to the trash', client.deleteEntry('Scratch.md', false), { 'Scratch.md': null })
  await step('another one', client.createNote('', 'Gone'), { 'Gone.md': '' })
  await step('deleted for good', client.deleteEntry('Gone.md', true), { 'Gone.md': null })
  await step('Save As', client.writeNote('Rescued.md', bytes('dirty\n'), 0, null, true), {
    'Rescued.md': 'dirty\n',
  })
  await step('a move', client.moveEntry('Rescued.md', 'Projects'), {
    'Rescued.md': null,
    'Projects/Rescued.md': 'dirty\n',
  })
  await step('an import', client.importEpub(book, 'Projects'), {
    'Projects/Holes.epub': 'PK a book',
  })

  /* None of these may leave anything at all: no index, no cache, no settings. */
  await step('a book', client.readEpub('Projects/Holes.epub'))
  await step('a preview', client.readFile('photo.png', 1 << 20))
  await step('the tree', client.treeSnapshot())
  await step('another order', client.setSort(2))
  await step('the secret notes', client.secretNotes())
  await step('a search', client.searchStart('Ideas', 1, 'search:1'))
  await until('the end of the search', () =>
    said.some((s) => s.event === 'search:1' && (s.payload as SearchMsg).kind === 'complete')
  )
  await step('its lines', client.searchExpand('Ideas', 'Projects/Ideas.md'))
  const place = { chapter: 1, href: 'c1.xhtml', offset: 0.5, progress: 0.25 }
  await step(
    'the view state',
    client.saveUiState({
      expanded: ['Projects'],
      scrollTop: 40,
      lastNote: 'Projects/Ideas.md',
      bookmarks: { 'Projects/Holes.epub': place },
    })
  )
  await step('a refresh', client.rescanAll())
  await step('the recent vaults', client.recentVaults())
  await step('the end', client.confirmClose(true, null))

  assert.deepEqual(quits, [[0, false]])
  for (const [rel, before] of theirs) assert.deepEqual(asItWas(rel), before, `${rel} was touched`)
  const allowed = ['Projects', 'Scratch.md', 'Gone.md', 'Rescued.md']
  const scratch = [...seen].filter((name) => !allowed.includes(name))
  assert.ok(seen.has('Rescued.md'), 'the spy saw nothing')
  for (const name of scratch) {
    assert.ok(/^\.Rescued\.md\./.test(name) && parseTempPid(name) !== undefined, `made ${name}`)
  }

  const state = JSON.parse(text(statePath)) as {
    vault: string
    vaults: Record<string, { expanded: string[] }>
  }
  assert.equal(state.vault, root)
  assert.deepEqual(state.vaults[root]?.expanded, ['Projects'])
  assert.deepEqual(names(join(home, 'data/Trash/files')), ['Scratch.md'])
  assert.ok(!existsSync(book), 'an import is a move')
})

/* ── what an autosave may do after the note went away ─────────────────────── */

test('a note that was deleted while it was open never comes back', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A/B'), { recursive: true })
  for (const [rel, remove, left] of [
    ['Misc.md', 'Misc.md', ['A']],
    ['A/B/n.md', 'A', []],
  ] as const) {
    writeFileSync(join(root, rel), 'before\n')
    const { core } = open(t, root)
    const { mtimeMs } = read(core, rel)
    core.deleteEntry(remove, true)
    assert.equal(openNoteOf(core), null)
    /* The idle save and the one on close, or "Keep mine". */
    for (const base of [mtimeMs, null]) {
      const e = await refusal(() => save(core, rel, 'typed\n', base))
      assert.deepEqual(e, { kind: 'notFound', path: rel })
    }
    assert.deepEqual(names(root), left)
  }
})

test('a note deleted by another program does not come back, whether or not the tree knows', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A'))
  writeFileSync(join(root, 'A/n.md'), 'before\n')
  const { core, page } = open(t, root)
  const { mtimeMs } = read(core, 'A/n.md')
  rmSync(join(root, 'A'), { recursive: true })
  for (const known of [false, true]) {
    if (known) await page.first(TREE_CHANGED)
    assert.equal(treeHolds(core, 'A'), !known)
    for (const base of [mtimeMs, null]) {
      const e = await refusal(() => save(core, 'A/n.md', 'typed\n', base))
      assert.deepEqual(e, { kind: 'notFound', path: 'A/n.md' })
    }
    assert.deepEqual(names(root), [])
  }
})

test('after an outside rename an autosave writes neither name, and Save As is the way out', async (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'Misc.md'), 'original\n')
  const { core, page } = open(t, root)
  const { mtimeMs } = read(core, 'Misc.md')
  renameSync(join(root, 'Misc.md'), join(root, 'Other.md'))
  for (const known of [false, true]) {
    if (known) await page.first(TREE_CHANGED)
    const e = await refusal(() => save(core, 'Misc.md', 'dirty\n', mtimeMs))
    assert.deepEqual(e, { kind: 'notFound', path: 'Misc.md' })
    assert.deepEqual(names(root), ['Other.md'])
    assert.equal(text(join(root, 'Other.md')), 'original\n', 'the save followed the rename')
  }

  saveAs(core, 'Rescued.md', 'dirty\n')
  assert.equal(text(join(root, 'Rescued.md')), 'dirty\n')
  assert.equal(openNoteOf(core), 'Rescued.md', 'the page now shows the new note')
  assert.deepEqual(await refusal(() => saveAs(core, 'Other.md', 'dirty\n')), {
    kind: 'alreadyExists',
    path: 'Other.md',
  })
  assert.equal(text(join(root, 'Other.md')), 'original\n')
  assert.equal(openNoteOf(core), 'Rescued.md', 'a refused save changed the open note')
  assert.deepEqual(names(root), ['Other.md', 'Rescued.md'])
})

test('an edit from Obsidian is never overwritten without asking', async (t) => {
  const root = tempDir(t)
  const abs = join(root, 'Shared.md')
  writeFileSync(abs, 'as opened\n')
  const { core } = open(t, root)
  const { mtimeMs } = read(core, 'Shared.md')
  writeFileSync(abs, 'obsidian wrote this\n')
  utimesSync(abs, 1_700_000_000, 1_700_000_000.25)
  assert.deepEqual(await refusal(() => save(core, 'Shared.md', 'my typing\n', mtimeMs)), {
    kind: 'conflict',
    path: 'Shared.md',
    diskMtimeMs: 1_700_000_000_250,
  })
  assert.equal(text(abs), 'obsidian wrote this\n')
  assert.deepEqual(names(root), ['Shared.md'], 'the refused save left something behind')

  const kept = save(core, 'Shared.md', 'my typing\n', null)
  assert.equal(text(abs), 'my typing\n')
  save(core, 'Shared.md', 'and more\n', kept)
  assert.equal(text(abs), 'and more\n', 'the receipt is the base of the next save')
})

test('a note that cannot be opened is refused, untouched, and does not become the open note', async (t) => {
  const root = tempDir(t)
  const latin1 = Buffer.from('caf\xe9\r\nna\xefve\r\n', 'latin1')
  writeFileSync(join(root, 'Binary.md'), latin1)
  writeFileSync(join(root, 'Fine.md'), 'fine\n')
  writeFileSync(join(root, 'Huge.md'), '')
  truncateSync(join(root, 'Huge.md'), MAX_NOTE_BYTES + 1)
  const { core } = open(t, root)
  read(core, 'Fine.md')
  assert.deepEqual(await refusal(() => core.readNote('Binary.md', true)), {
    kind: 'notUtf8',
    path: 'Binary.md',
  })
  const tooLarge = {
    kind: 'tooLarge',
    path: 'Huge.md',
    bytes: MAX_NOTE_BYTES + 1,
    limit: MAX_NOTE_BYTES,
  }
  assert.deepEqual(await refusal(() => core.readNote('Huge.md', true)), tooLarge)
  /* The same limit on the way in, or the app could save what it cannot open. */
  const body = 'y'.repeat(MAX_NOTE_BYTES + 1)
  assert.deepEqual(await refusal(() => save(core, 'Huge.md', body, null)), tooLarge)
  assert.equal(statSync(join(root, 'Huge.md')).size, MAX_NOTE_BYTES + 1)
  assert.ok(readFileSync(join(root, 'Binary.md')).equals(latin1))
  assert.equal(openNoteOf(core), 'Fine.md')
})

/* ── the tree behind the commands ─────────────────────────────────────────── */

test('a case-only rename works, and a collision by case is refused', async (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'notes.md'), 'the content\n')
  writeFileSync(join(root, 'Other.md'), 'other\n')
  const { core } = open(t, root)
  read(core, 'notes.md')
  assert.equal(core.renameEntry('notes.md', 'Notes').path, 'Notes.md')
  assert.equal(openNoteOf(core), 'Notes.md')
  assert.equal(read(core, 'Notes.md').text, 'the content\n')
  assert.deepEqual(await refusal(() => core.readNote('notes.md', true)), {
    kind: 'notFound',
    path: 'notes.md',
  })
  assert.deepEqual(await refusal(() => core.renameEntry('Other.md', 'Notes')), {
    kind: 'alreadyExists',
    path: 'Notes.md',
  })
  assert.equal(text(join(root, 'Notes.md')), 'the content\n')
  assert.deepEqual(names(root), ['Notes.md', 'Other.md'])
})

test('opening a vault clears what a crash left and spares a save in progress', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A/B'), { recursive: true })
  const { pid } = spawnSync('/bin/sh', ['-c', ':'])
  const inFlight = `.Keep.md.tmp-${process.pid}-3`
  const files = ['Keep.md', 'A/B/Deep.md', '.obsidian', '.DS_Store', inFlight]
  for (const rel of files) writeFileSync(join(root, rel), rel)
  writeFileSync(join(root, `.Keep.md.tmp-${pid}-1`), 'half')
  writeFileSync(join(root, `A/B/.Deep.md.tmp-${pid}-2`), 'half')

  const { core, info } = open(t, root)
  assert.deepEqual([info.nNotes, info.nDirs], [2, 2])
  assert.deepEqual(names(root), ['.DS_Store', '.obsidian', 'A', 'Keep.md', inFlight].sort())
  assert.deepEqual(names(join(root, 'A/B')), ['Deep.md'])
  assert.ok(!treeHolds(core, '.tmp-') && !treeHolds(core, 'obsidian'))
})

/* A create and the save of its template fall within one second, and the tree
 * keeps whole seconds. */
test('a note is marked as secret right after the save that makes it one', async (t) => {
  const { core } = open(t, tempDir(t))
  core.createNote('', 'Creds')
  assert.deepEqual(await core.secretNotes(), [])
  save(core, 'Creds.md', SECRET, null)
  assert.deepEqual(await core.secretNotes(), ['Creds.md'])
  save(core, 'Creds.md', 'plain\n', null)
  assert.deepEqual(await core.secretNotes(), [])
})

test('a note made with the text of a secret file is marked, whatever had its name before', async (t) => {
  const root = tempDir(t)
  const { core } = open(t, root)
  core.createNote('', 'Creds')
  assert.deepEqual(await core.secretNotes(), [])
  core.deleteEntry('Creds.md', true)
  assert.equal(core.createNote('', 'Creds', SECRET).path, 'Creds.md')
  assert.equal(readFileSync(join(root, 'Creds.md'), 'utf8'), SECRET)
  assert.deepEqual(await core.secretNotes(), ['Creds.md'])
})

/* ── paths ────────────────────────────────────────────────────────────────── */

/** Every command that takes a path of the vault, with that path left open. */
const TAKES_A_PATH: Record<string, (core: Core, rel: string, book: string) => unknown> = {
  readNote: (core, rel) => core.readNote(rel, true),
  readEpub: (core, rel) => core.readEpub(rel),
  readFile: (core, rel) => core.readFile(rel, 100),
  autosave: (core, rel) => save(core, rel, 'x', null),
  saveAs: (core, rel) => saveAs(core, rel, 'x'),
  createNote: (core, rel) => core.createNote(rel, 'made'),
  createFolder: (core, rel) => core.createFolder(rel, 'made'),
  importEpub: (core, rel, book) => core.importEpub(book, rel),
  renameEntry: (core, rel) => core.renameEntry(rel, 'renamed'),
  moveEntry: (core, rel) => core.moveEntry(rel, 'Sub'),
  moveInto: (core, rel) => core.moveEntry('Top.md', rel),
  toTheTrash: (core, rel) => core.deleteEntry(rel, false),
  deleteEntry: (core, rel) => core.deleteEntry(rel, true),
  searchExpand: (core, rel) => core.searchExpand('outside', rel),
  revealInOs: (core, rel) => core.revealInOs(rel),
}

/** A vault with links that lead out of it and back into it. */
function besideTheVault(t: TestContext): { base: string; root: string; book: string } {
  const base = tempDir(t)
  const root = join(base, 'vault')
  mkdirSync(join(root, 'Sub'), { recursive: true })
  mkdirSync(join(base, 'outside'))
  writeFileSync(join(root, 'Top.md'), 'top\n')
  writeFileSync(join(base, 'outside/secret.md'), 'outside\n')
  const book = join(base, 'Book.epub')
  writeFileSync(book, 'PK')
  symlinkSync('..', join(root, 'loop'))
  symlinkSync(join(base, 'outside'), join(root, 'escape'))
  return { base, root, book }
}

test('no command reaches a file outside the vault, whatever path it is given', async (t) => {
  const { base, root, book } = besideTheVault(t)
  const { core, page } = openUnwatched(t, root)
  const before = pathsUnder(base)
  const attempts = [
    '../outside/secret.md',
    `${base}/outside/secret.md`,
    'Sub/../../outside/secret.md',
    'loop/../../outside/secret.md',
    '..',
    '../',
    './Top.md',
    'Sub/..',
    'Sub//Top.md',
    'Top.md/',
    '/',
    'Top.md\0.png',
    Array(256).fill('a').join('/'),
  ]
  for (const [name, run] of Object.entries(TAKES_A_PATH)) {
    for (const rel of attempts) {
      const what = `${name}(${JSON.stringify(rel.slice(0, 60))})`
      const e = await refusal(() => run(core, rel, book), what)
      assert.equal(e.kind, 'invalidPath', what)
      assert.equal(e.kind === 'invalidPath' && e.path, rel, what)
    }
    /* These are well formed, but a link is no part of the vault. */
    for (const rel of ['escape', 'escape/secret.md', 'loop/outside/secret.md']) {
      /* The two that may be asked about a path the tree does not have: a search
       * result can outlive its file, and Save As makes a new one. */
      if (rel === 'escape' && (name === 'searchExpand' || name === 'saveAs')) continue
      if (name === 'searchExpand') {
        assert.deepEqual(await run(core, rel, book), [])
        continue
      }
      const what = `${name}(${rel})`
      const e = await refusal(() => run(core, rel, book), what)
      assert.deepEqual(e, { kind: 'notFound', path: rel }, what)
    }
  }
  assert.deepEqual(pathsUnder(base), before)
  assert.equal(text(join(base, 'outside/secret.md')), 'outside\n')
  assert.deepEqual(page.trashed, [])
})

test('a new name cannot carry an entry out of its folder', async (t) => {
  const { base, root } = besideTheVault(t)
  const { core } = openUnwatched(t, root)
  const before = pathsUnder(base)
  for (const name of ['../x', '../../x.md', '/tmp/x', 'Sub/x', '..', '.', 'x\0', '.hidden']) {
    for (const run of [
      () => core.createNote('Sub', name),
      () => core.createFolder('Sub', name),
      () => core.renameEntry('Top.md', name),
      () => core.renameEntry('Sub', name),
    ]) {
      const e = await refusal(run, JSON.stringify(name))
      assert.equal(e.kind, 'invalidName', JSON.stringify(name))
    }
  }
  assert.deepEqual(pathsUnder(base), before)
})

/* `''` is a valid path: it is the vault. A delete of it would take every note. */
test('the vault itself cannot be renamed, moved or deleted', async (t) => {
  const { base, root } = besideTheVault(t)
  const { core, page } = openUnwatched(t, root)
  const before = pathsUnder(base)
  for (const [what, run] of Object.entries({
    rename: () => core.renameEntry('', 'Renamed'),
    move: () => core.moveEntry('', 'Sub'),
    'move onto itself': () => core.moveEntry('', ''),
    trash: () => core.deleteEntry('', false),
    delete: () => core.deleteEntry('', true),
  })) {
    const e = await refusal(run, what)
    assert.deepEqual([e.kind, e.kind === 'invalidPath' && e.path], ['invalidPath', ''], what)
  }
  assert.deepEqual(page.trashed, [])
  assert.deepEqual(pathsUnder(base), before)
  assert.equal(core.createNote('', 'Still here').path, 'Still here.md')
})

/* They come from other programs. A note the user can see must also open. */
test('a name this app would not make can still be opened, saved, renamed and deleted', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Archive /v1.'), { recursive: true })
  const awkward = ['Archive /v1./CON.md', 'star*name.md', 'back\\slash.md', ' space.md']
  for (const rel of awkward) writeFileSync(join(root, rel), 'old\n')
  const { core } = open(t, root)
  for (const rel of awkward) {
    const note = read(core, rel)
    save(core, rel, `${note.text}new\n`, note.mtimeMs)
    assert.equal(text(join(root, rel)), 'old\nnew\n')
  }
  for (const run of [
    () => core.createNote('', 'CON'),
    () => core.createFolder('', 'v1.'),
    () => core.renameEntry('star*name.md', 'star*'),
    () => saveAs(core, 'Archive /AUX.md', 'x'),
  ]) {
    assert.equal((await refusal(run)).kind, 'invalidName')
  }
  assert.equal(core.renameEntry('Archive /v1./CON.md', 'Console').path, 'Archive /v1./Console.md')
  for (const rel of ['star*name.md', 'back\\slash.md', ' space.md']) core.deleteEntry(rel, true)
  assert.deepEqual(names(root), ['Archive '])
})

test('two spellings of an accented name are two notes where the disk keeps them apart', (t) => {
  const root = tempDir(t)
  const [composed, decomposed] = ['caf\u00e9.md', 'cafe\u0301.md']
  writeFileSync(join(root, composed), 'composed\n')
  if (existsSync(join(root, decomposed))) return t.skip('this disk takes them for one')
  writeFileSync(join(root, decomposed), 'decomposed\n')
  const { core, info } = open(t, root)
  assert.equal(info.nNotes, 2)
  save(core, decomposed, 'edited\n', read(core, decomposed).mtimeMs)
  assert.equal(read(core, composed).text, 'composed\n')
  assert.equal(text(join(root, decomposed)), 'edited\n')
})

/* ── an entry replaced after the walk ─────────────────────────────────────── */

interface Swap {
  root: string
  outside: string
  /** Puts a link to a file outside in the place of an entry. */
  link(rel: string, target: string): void
}

function swapFixture(t: TestContext): Swap {
  const base = tempDir(t)
  const root = join(base, 'vault')
  const outside = join(base, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  writeFileSync(join(root, 'Top.md'), 'CONFINE top\n')
  writeFileSync(join(root, 'Other.md'), 'CONFINE other\n')
  writeFileSync(join(root, 'Book.epub'), 'PK vault book')
  writeFileSync(join(root, 'photo.png'), 'PNG vault photo')
  writeFileSync(join(outside, 'secret.md'), 'CONFINE secret\n')
  writeFileSync(join(outside, 'secret.epub'), 'PK CONFINE secret')
  writeFileSync(join(outside, 'secret.png'), 'PNG CONFINE secret')
  return {
    root,
    outside,
    link: (rel, target) => {
      unlinkSync(join(root, rel))
      symlinkSync(join(outside, target), join(root, rel))
    },
  }
}

test('no read follows a link that took an entry’s place, or makes it the open note', async (t) => {
  const { root, link } = swapFixture(t)
  const { core } = openUnwatched(t, root)
  read(core, 'Other.md')
  link('Top.md', 'secret.md')
  link('Book.epub', 'secret.epub')
  link('photo.png', 'secret.png')
  for (const [rel, run] of [
    ['Top.md', () => core.readNote('Top.md', true)],
    ['Book.epub', () => core.readEpub('Book.epub')],
    ['photo.png', () => core.readFile('photo.png', 1 << 20)],
  ] as const) {
    assert.deepEqual(await refusal(run, rel), { kind: 'notFound', path: rel })
    assert.equal(openNoteOf(core), 'Other.md', `${rel}: a refused read took the open note`)
    assert.ok(treeHolds(core, rel.slice(0, 3)), 'the tree must still list it')
  }
  assert.deepEqual(await core.searchExpand('CONFINE', 'Top.md'), [])
})

test('a search has no line from a note that a link replaced', async (t) => {
  const { root, link } = swapFixture(t)
  const { core, page } = openUnwatched(t, root)
  link('Top.md', 'secret.md')
  await core.searchStart('CONFINE', 1, 'search:1')
  const messages = (): SearchMsg[] => page.all('search:1') as SearchMsg[]
  await until('the end of the search', () => messages().some((m) => m.kind === 'complete'))

  const lines = messages().flatMap((m) =>
    m.kind === 'batch' ? m.groups.flatMap((g) => g.snippets.map((s) => [g.rel, s.text])) : []
  )
  assert.deepEqual(lines, [['Other.md', 'CONFINE other']])
  const end = messages().at(-1)
  assert.ok(end?.kind === 'complete')
  assert.deepEqual([end.scanned, end.skipped], [1, 1])
})

/* The mark would tell what a file outside the vault holds. */
test('a note that a link replaced is not marked as secret', async (t) => {
  const { root, outside, link } = swapFixture(t)
  writeFileSync(join(root, 'Creds.md'), `${SECRET}inner\n`)
  writeFileSync(join(outside, 'creds.md'), `${SECRET}outer\n`)
  const { core } = openUnwatched(t, root)
  link('Other.md', 'creds.md')
  assert.deepEqual(await core.secretNotes(), ['Creds.md'])
})

test('a save over a link asks first, and Keep mine replaces the link and not its target', async (t) => {
  const { root, outside, link } = swapFixture(t)
  const top = join(root, 'Top.md')
  chmodSync(top, 0o600)
  const { core } = openUnwatched(t, root)
  utimesSync(top, 1_000_000_000, 1_000_000_000)
  const { mtimeMs } = read(core, 'Top.md')
  link('Top.md', 'secret.md')

  assert.equal((await refusal(() => save(core, 'Top.md', 'mine\n', mtimeMs))).kind, 'conflict')
  assert.ok(lstatSync(top).isSymbolicLink())
  save(core, 'Top.md', 'mine\n', null)
  const st = lstatSync(top)
  assert.ok(st.isFile(), 'the link is still there')
  /* A link's own mode is 0777, which is no mode for a note. */
  assert.equal(st.mode & 0o7777, 0o644)
  assert.equal(text(top), 'mine\n')
  assert.equal(text(join(outside, 'secret.md')), 'CONFINE secret\n', 'written through the link')
})

/* Opening a FIFO waits for a writer, and would stop this process for good. So
 * it is another process, with a time limit. */
test('a FIFO in the place of an entry blocks no command', async (t) => {
  const { root } = swapFixture(t)
  const url = (name: string): string =>
    JSON.stringify(new URL(`../src/${name}.ts`, import.meta.url).href)
  const script = `
    import { execFileSync } from 'node:child_process'
    import { lstatSync, unlinkSync } from 'node:fs'
    import { Core } from ${url('core')}
    import { seams } from ${url('watcher')}
    const root = process.argv[2]
    let ended
    const end = new Promise((done) => (ended = done))
    const lines = []
    const emit = (event, m) => {
      if (event !== 'search:1') return
      if (m.kind === 'batch') for (const g of m.groups) lines.push(g.rel)
      if (m.kind === 'complete') ended([m.scanned, m.skipped])
    }
    seams.watch = () => { throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' }) }
    const core = new Core({ emit, trash() {}, setLoading() {}, mayStartPrograms: () => true }, null)
    core.openVault(root)
    core.readNote('Other.md', true)
    for (const rel of ['Top.md', 'Book.epub', 'photo.png']) {
      unlinkSync(root + '/' + rel)
      execFileSync('mkfifo', [root + '/' + rel])
    }
    const kind = (run) => {
      try { run() } catch (e) { return e.kind ?? String(e) }
      return 'not refused'
    }
    const out = {
      readNote: kind(() => core.readNote('Top.md', true)),
      readEpub: kind(() => core.readEpub('Book.epub')),
      readFile: kind(() => core.readFile('photo.png', 1 << 20)),
      openNote: core.currentVault().info.lastNote,
      secrets: await core.secretNotes(),
      expand: await core.searchExpand('CONFINE', 'Top.md'),
    }
    await core.searchStart('CONFINE', 1, 'search:1')
    out.counts = await end
    out.lines = lines
    const args = { rel: 'Top.md', flags: 0, baseMtimeMs: null, create: false }
    out.saved = core.writeNote(args, Buffer.from('mine')).size
    out.isFile = lstatSync(root + '/Top.md').isFile()
    await core.dispose()
    process.stdout.write(JSON.stringify(out))`
  /* A file and not `-e`, whose flags the search threads would take over. */
  const file = join(tempDir(t), 'fifo.mjs')
  writeFileSync(file, script)
  const out = execFileSync(process.execPath, [file, root], {
    timeout: 8_000,
    killSignal: 'SIGKILL',
    encoding: 'utf8',
  })
  assert.deepEqual(JSON.parse(out), {
    readNote: 'notFound',
    readEpub: 'notFound',
    readFile: 'notFound',
    openNote: 'Other.md',
    secrets: [],
    expand: [],
    counts: [1, 1],
    lines: ['Other.md'],
    saved: 4,
    isFile: true,
  })
})

/* ── the watcher, as the page hears it ────────────────────────────────────── */

/* The vault's own folder never moves, so no event names it. */
test('a renamed parent folder surfaces as a lost vault, and no save lands anywhere', async (t) => {
  const base = tempDir(t)
  const root = join(base, 'Sync/Notes')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'Open.md'), 'typed before\n')
  const { core, page } = open(t, root)
  const { mtimeMs } = read(core, 'Open.md')

  renameSync(join(base, 'Sync'), join(base, 'Syncthing'))
  for (const lost of [false, true]) {
    if (lost) assert.deepEqual(await page.first(VAULT_LOST), { path: root })
    for (const attempt of [
      () => save(core, 'Open.md', 'typed after\n', mtimeMs),
      () => save(core, 'Open.md', 'typed after\n', null),
      () => saveAs(core, 'Rescued.md', 'typed after\n'),
    ]) {
      const { kind } = await refusal(attempt)
      assert.ok(kind === 'notFound' || (!lost && kind === 'io'), kind)
    }
    assert.deepEqual(names(base), ['Syncthing'], 'a save made the old path again')
  }
  assert.deepEqual(core.currentVault(), { state: 'none' } satisfies VaultState)
  assert.deepEqual(page.events, [{ event: VAULT_LOST, payload: { path: root } }])
  assert.equal(text(join(base, 'Syncthing/Notes/Open.md')), 'typed before\n')
})

test('an outside save over the open note reaches the editor, and our own does not', async (t) => {
  const root = tempDir(t)
  const note = join(root, 'Open.md')
  writeFileSync(note, 'before\n')
  writeFileSync(join(root, 'Closed.md'), 'before\n')
  const { core, page } = open(t, root)
  const { mtimeMs } = read(core, 'Open.md')

  /* Theirs comes second and into another note, so when it has been heard of,
   * ours would have been too. */
  save(core, 'Open.md', 'typed in cairn\n', mtimeMs)
  writeFileSync(join(root, 'Closed.md'), 'not the open note\n')
  await page.first(TREE_CHANGED)
  assert.deepEqual(page.all(EXTERNAL_CHANGE), [])

  /* How `sed -i`, gedit and Kate save. */
  writeFileSync(join(root, '.Open.md.swp'), 'saved elsewhere\n')
  renameSync(join(root, '.Open.md.swp'), note)
  const { mtimeNs } = lstatSync(note, { bigint: true })
  assert.deepEqual(await page.first(EXTERNAL_CHANGE), {
    path: 'Open.md',
    mtimeMs: Number(mtimeNs / 1_000_000n),
    size: 16,
  })
})

test(
  'a refresh watches a folder again that the watcher had lost',
  { skip: process.platform !== 'linux' && 'one watch covers every folder' },
  async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'sub'))
    writeFileSync(join(root, 'sub/Open.md'), 'one\n')
    const { made } = recordWatches(t)
    const { core, page } = open(t, root)
    read(core, 'sub/Open.md')

    /* What a full event queue leaves behind for a folder it never heard of. */
    made.get(join(root, 'sub'))?.close()
    writeFileSync(join(root, 'sub/Unheard.md'), 'x')
    writeFileSync(join(root, 'sub/Open.md'), 'two, unheard\n')
    await sleep(400)
    assert.deepEqual(page.events, [], 'premise: nobody watches sub')

    assert.equal(core.rescanAll().watching, true)
    page.clear()
    writeFileSync(join(root, 'sub/Open.md'), 'three, and heard\n')
    const { path, size } = (await page.first(EXTERNAL_CHANGE)) as { path: string; size: number }
    assert.deepEqual([path, size], ['sub/Open.md', 17])
    page.clear()
    writeFileSync(join(root, 'sub/New.md'), 'x')
    await page.first(TREE_CHANGED)
    assert.equal(read(core, 'sub/New.md').text, 'x')
  }
)

test('a refresh starts a watcher that could not start, and tells the editor once what it missed', (t) => {
  const root = tempDir(t)
  const note = join(root, 'Open.md')
  writeFileSync(note, 'before\n')
  utimesSync(note, 1_000_000_000, 1_000_000_000)
  const { core, page } = openUnwatched(t, root)
  read(core, 'Open.md')

  /* An unchanged note must not be announced: a reload costs its undo history. */
  assert.equal(core.rescanAll().watching, true)
  assert.deepEqual(
    page.events.map((e) => e.event),
    [TREE_CHANGED, 'nc://vault-opened']
  )

  page.clear()
  writeFileSync(note, 'after\n')
  utimesSync(note, 1_100_000_000, 1_100_000_000)
  core.rescanAll()
  assert.deepEqual(page.all(EXTERNAL_CHANGE), [
    { path: 'Open.md', mtimeMs: 1_100_000_000_000, size: 6 },
  ])
  page.clear()
  core.rescanAll()
  assert.deepEqual(page.all(EXTERNAL_CHANGE), [])
})

test('a refresh announces a change once when the watcher had just heard of it', async (t) => {
  const root = tempDir(t)
  const note = join(root, 'Open.md')
  writeFileSync(note, 'before\n')
  utimesSync(note, 1_000_000_000, 1_000_000_000)
  const event = Promise.withResolvers<void>()
  let isWritten = false
  const { heard } = recordWatches(t, (abs) => isWritten && abs === note && event.resolve())
  const { core, page } = open(t, root)
  read(core, 'Open.md')
  await untilHeard(root, (name) => heard.includes(join(root, name)))
  isWritten = true
  writeFileSync(note, 'after\n')
  await event.promise
  assert.deepEqual(page.events, [], 'premise: it still waits for a quiet moment')
  core.rescanAll()
  assert.equal(page.all(EXTERNAL_CHANGE).length, 1)
})

/* Without a watcher the page tells the user to refresh. */
test('a refresh tells the editor what it missed, even when the tree was read again in between', (t) => {
  const root = tempDir(t)
  const note = join(root, 'Open.md')
  writeFileSync(note, 'before\n')
  utimesSync(note, 1_000_000_000, 1_000_000_000)
  const { core, page } = openUnwatched(t, root)
  read(core, 'Open.md')
  writeFileSync(note, 'after\n')
  utimesSync(note, 1_100_000_000, 1_100_000_000)
  core.createNote('', 'Another')
  core.rescanAll()
  assert.deepEqual(page.all(EXTERNAL_CHANGE), [
    { path: 'Open.md', mtimeMs: 1_100_000_000_000, size: 6 },
  ])
})

test('a linked folder is neither listed nor watched, and no command goes through it', async (t) => {
  const base = tempDir(t)
  const root = join(base, 'vault')
  const outside = join(base, 'outside')
  mkdirSync(root)
  mkdirSync(join(outside, 'Deep'), { recursive: true })
  writeFileSync(join(root, 'Real.md'), 'real\n')
  writeFileSync(join(outside, 'Linked.md'), 'linked\n')
  symlinkSync(outside, join(root, 'link'))
  const { made, heard } = recordWatches(t)
  const { core, page, info } = open(t, root)
  assert.deepEqual([info.nNotes, info.nDirs], [1, 0])
  await untilHeard(root, (name) => heard.includes(join(root, name)))

  /* One that appears while the vault is open, too. */
  symlinkSync(outside, join(root, 'later'))
  await page.first(TREE_CHANGED)
  page.clear()
  heard.length = 0
  writeFileSync(join(outside, 'Linked.md'), 'linked changed\n')
  writeFileSync(join(outside, 'Deep/New.md'), 'new\n')
  writeFileSync(join(root, 'Real2.md'), 'real\n')
  await page.first(TREE_CHANGED)

  assert.deepEqual([...made.keys()], [root])
  assert.ok(heard.includes(join(root, 'Real2.md')))
  const inLinks = heard.filter((abs) => !abs.startsWith(root) || /\/(link|later)\//.test(abs))
  assert.deepEqual(inLinks, [], 'nothing behind a link is heard')
  assert.ok(treeHolds(core, 'Real2') && !treeHolds(core, 'link') && !treeHolds(core, 'later'))
  for (const rel of ['link', 'link/Linked.md', 'later/Deep/New.md']) {
    assert.deepEqual(await refusal(() => save(core, rel, 'x', null)), { kind: 'notFound', path: rel })
    assert.deepEqual(await refusal(() => core.deleteEntry(rel, true)), {
      kind: 'notFound',
      path: rel,
    })
  }
  assert.equal(text(join(outside, 'Linked.md')), 'linked changed\n')
})
