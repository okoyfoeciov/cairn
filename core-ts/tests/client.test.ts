/* The main process's half with the real thread behind it: messages and their
 * order, what is checked before a command runs, the macOS trash, and the close. */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MessageChannel } from 'node:worker_threads'
import type { Worker, WorkerOptions } from 'node:worker_threads'

import { build } from 'esbuild'

import type { SearchMsg, VaultInfo, VaultState } from '../../src/ipc-types.ts'
import { CLOSE_DEADLINE_MS, LAST_FLUSH_MS } from '../src/client.ts'
import type { StartOptions } from '../src/client.ts'
import type { VaultErrorWire } from '../src/error.ts'
import { SHARED_BYTES, TRASH_SIGNAL } from '../src/protocol.ts'
import type { CoreInit, FromCore, Reply, TrashReply, TrashRequest } from '../src/protocol.ts'
import { threadSource } from '../src/thread-source.ts'
import { decodeNote } from './decode-note.ts'
import { test } from './watching-test.ts'

type Client = typeof import('../src/client.ts')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-client-')))
after(() => rmSync(scratch, { recursive: true, force: true }))
/* Before any thread starts: a delete on Linux goes to the trash named here. */
const DATA = join(scratch, 'data')
process.env['XDG_DATA_HOME'] = DATA

/** What the client says about a close that went wrong. */
const logged: string[] = []
console.error = (line: unknown) => void logged.push(String(line))

/* ── the core's thread, within reach of a test ────────────────────────────── */

const WORKER = new URL('../src/worker.ts', import.meta.url)

/** The same thread, told that it runs on a Mac: only there does a delete ask the
 *  main process. */
const ON_A_MAC = new URL(
  'data:text/javascript,' +
    encodeURIComponent(
      `Object.defineProperty(process, 'platform', { value: 'darwin' })
       await import(${JSON.stringify(WORKER.href)})`
    )
)

/** The same, where not one event for a change comes. */
const ON_A_DEAF_MAC = new URL(
  'data:text/javascript,' +
    encodeURIComponent(
      `Object.defineProperty(process, 'platform', { value: 'darwin' })
       const { seams } = await import(${JSON.stringify(new URL('../src/watcher.ts', import.meta.url).href)})
       seams.watch = () => ({ on() {}, close() {} })
       await import(${JSON.stringify(WORKER.href)})`
    )
)

/** The same thread with a fault in a timer, which no command waits for. */
const withABug = (thrown: string): URL =>
  new URL(
    'data:text/javascript,' +
      encodeURIComponent(
        `import { parentPort } from 'node:worker_threads'
         await import(${JSON.stringify(WORKER.href)})
         setTimeout(() => {
           parentPort.postMessage({ event: 'the timer runs', payload: {} })
           throw ${thrown}
         })`
      )
  )

const SLOW_STATE_MS = LAST_FLUSH_MS + 500
/** The same, on a disk that needs that long for each `state.json`. */
const SLOW_STATE = new URL(
  'data:text/javascript,' +
    encodeURIComponent(
      `import fs from 'node:fs'
       import { syncBuiltinESMExports } from 'node:module'
       const { renameSync } = fs
       fs.renameSync = (from, to) => {
         if (to.endsWith('/state.json')) {
           Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${SLOW_STATE_MS})
         }
         renameSync(from, to)
       }
       syncBuiltinESMExports()
       await import(${JSON.stringify(WORKER.href)})`
    )
)

/* `client.ts` keeps its thread to itself. The tests need it, to stop it at the
 * end and to see what happens when it dies. */
const threads = createRequire(import.meta.url)('node:worker_threads') as {
  Worker: new (url: URL, options: WorkerOptions) => Worker
}
let started: Worker | undefined
let instead: URL | undefined
threads.Worker = class extends threads.Worker {
  constructor(url: URL, options: WorkerOptions) {
    super(instead ?? url, options)
    started = this
  }
}
syncBuiltinESMExports()

let copies = 0
/** One core per process is the rule, so each test loads a copy of its own. */
const freshClient = async (): Promise<Client> =>
  (await import(`../src/client.ts?${++copies}.ts`)) as Client

interface Options extends StartOptions {
  prefs?: string | null
  /** Runs in place of the thread's own file. */
  thread?: URL
}

class Rig {
  readonly client: Client
  readonly thread: Worker
  readonly prefs: string | null
  /** Events, and whatever a test adds, in the order they came. */
  readonly log: unknown[] = []
  readonly events: { event: string; payload: unknown }[] = []
  readonly quits: { code: number; stuck: boolean; at: number }[] = []
  onQuit: () => void = () => {}
  /** Lets a stuck thread go on. */
  release: () => void = () => {}

  private constructor(client: Client, options: Options) {
    this.client = client
    this.prefs = options.prefs ?? null
    instead = options.thread
    client.start(
      (event, payload) => {
        this.events.push({ event, payload })
        this.log.push(event)
      },
      (code, stuck) => {
        this.quits.push({ code, stuck, at: performance.now() })
        this.onQuit()
      },
      this.prefs,
      options
    )
    this.thread = started ?? assert.fail('no thread was started')
  }

  static async start(t: TestContext, options: Options = {}, client?: Client): Promise<Rig> {
    const rig = new Rig(client ?? (await freshClient()), options)
    t.after(() => rig.end())
    return rig
  }
  async end(): Promise<void> {
    /* Or the clock of a close runs on after the test. */
    await this.client.confirmClose(false, 'the test is over')
    /* A thread that waits for a disk cannot be ended. */
    this.release()
    /* Not by ending the thread, which another one would then replace. */
    await this.client.confirmClose(true, null)
    await this.thread.terminate()
  }
  told<T = unknown>(event: string): T[] {
    return this.events.filter((e) => e.event === event).map((e) => e.payload as T)
  }
  async state(): Promise<VaultState['state']> {
    return (await this.client.currentVault()).state
  }
  async until(what: string, done: () => boolean): Promise<void> {
    const end = performance.now() + 10_000
    while (!done()) {
      if (performance.now() > end) assert.fail(`${what}: ${JSON.stringify(this.log)}`)
      await sleep(5)
    }
  }
  async quit(): Promise<{ code: number; stuck: boolean; at: number }> {
    await this.until('the app quits', () => this.quits.length > 0)
    return this.quits[0] ?? assert.fail()
  }
}

function makeVault(files: Record<string, string> = { 'Top.md': '# top\n' }): string {
  const root = join(mkdtempSync(join(scratch, 't-')), 'vault')
  mkdirSync(root)
  for (const [rel, body] of Object.entries(files)) writeFileSync(join(root, rel), body)
  return root
}

function writeState(state: object): string {
  const path = join(mkdtempSync(join(scratch, 'state-')), 'state.json')
  writeFileSync(path, JSON.stringify({ v: 1, recents: [], vaults: {}, ...state }))
  return path
}

/** For what would otherwise wait for ever when it goes wrong. */
const LIMIT = { timeout: 10_000 }

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

const VAULT_ERROR = 'cairn.VaultError:'

interface Refusal {
  /** A condition of the vault, which the page handles by its `kind`. */
  vault?: VaultErrorWire
  /** Anything else is a mistake in a program. */
  code?: string
  message: string
}

async function refusal(answer: Promise<unknown>): Promise<Refusal> {
  try {
    await answer
  } catch (e) {
    const { message, code } = e as Error & { code?: string }
    if (!message.startsWith(VAULT_ERROR)) return { message, ...(code && { code }) }
    return { message, vault: JSON.parse(message.slice(VAULT_ERROR.length)) as VaultErrorWire }
  }
  return assert.fail('it was not refused')
}

/* ── starting ─────────────────────────────────────────────────────────────── */

test('there is one core per process, and none before start', async (t) => {
  const client = await freshClient()
  await assert.rejects(async () => client.openVault('/x'), /start\(\) has not been called/)
  assert.throws(() => client.beginClose(), /start\(\) has not been called/)

  const first = writeState({ recents: ['/first'] })
  const rig = await Rig.start(t, { prefs: first })
  assert.throws(
    () => rig.client.start(() => {}, () => {}, writeState({ recents: ['/second'] })),
    /start\(\) was called twice/
  )
  const recents = (await rig.client.recentVaults()) as { root: string }[]
  assert.deepEqual(recents.map((r) => r.root), ['/first'], 'the first one goes on')
})

test('from the start of the startup open to its end, the vault is never "none"', async (t) => {
  const notes = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`n${i}.md`, 'x']))
  const root = makeVault(notes)
  const rig = await Rig.start(t, { prefs: writeState({ vault: root }) })
  await rig.client.startupOpen()
  assert.deepEqual(rig.events, [], 'it does not wait for the vault')

  /* The page waits for this event unless the answer is "none". */
  while (rig.told('nc://vault-opened').length === 0) {
    assert.notEqual(await rig.state(), 'none')
    await sleep(0)
  }
  const now = await rig.client.currentVault()
  assert.ok(now.state === 'open')
  assert.equal(now.info.root, root)
  assert.equal(now.info.nNotes, 400)
})

test('the vault is loading from the moment startupOpen is called', async (t) => {
  const rig = await Rig.start(t, { prefs: writeState({ vault: makeVault() }) })
  const opening = rig.client.startupOpen()
  const state = await rig.state()
  await opening
  assert.equal(state, 'loading')
})

test('with no vault to reopen the answer is none, and it stays none', async (t) => {
  const rig = await Rig.start(t, { prefs: writeState({}) })
  await rig.client.startupOpen()
  assert.equal(await rig.state(), 'none')
  assert.deepEqual(rig.events, [])
})

test(
  'a vault that cannot be reopened does not leave the page waiting',
  { skip: process.getuid?.() === 0 && 'root may open every folder' },
  async (t) => {
    const root = makeVault()
    const rig = await Rig.start(t, { prefs: writeState({ vault: root }) })
    chmodSync(root, 0o000)
    t.after(() => chmodSync(root, 0o755))
    await rig.client.startupOpen()
    while ((await rig.state()) === 'loading') await sleep(1)
    assert.equal(await rig.state(), 'none')
    assert.ok(logged.some((line) => line.startsWith(`cairn: could not reopen ${root}: `)))
  }
)

test('a vault is loading as soon as its open has begun, and not for ever if it fails', async (t) => {
  const root = makeVault()
  const rig = await Rig.start(t, { prefs: writeState({ vault: root }) })
  /* The first answer says that the folder is there. */
  rig.thread.prependListener('message', (m: FromCore) => {
    if ('id' in m) rmSync(root, { recursive: true, force: true })
  })
  await rig.client.startupOpen()
  /* The thread has not said a word about it yet. */
  assert.equal(await rig.state(), 'loading')
  await rig.client.recentVaults()
  assert.equal(await rig.state(), 'none')
})

/* ── messages ─────────────────────────────────────────────────────────────── */

test('an event of a command comes before its answer, and the next one after it', async (t) => {
  const rig = await Rig.start(t)
  const { client } = rig
  const root = makeVault({})
  const note = (answer: Promise<unknown>, name: string): Promise<unknown> =>
    answer.then(() => rig.log.push(name))
  await note(client.openVault(root), 'opened')
  assert.deepEqual(rig.log, ['nc://vault-opened', 'opened'])

  rig.log.length = 0
  await Promise.all([
    note(client.createNote('', 'a'), 'a'),
    note(client.currentVault(), 'read'),
    note(client.createNote('', 'b'), 'b'),
  ])
  assert.deepEqual(rig.log, ['nc://tree-changed', 'a', 'read', 'nc://tree-changed', 'b'])
})

test('commands sent together run one after the other, in the order sent', async (t) => {
  const rig = await Rig.start(t)
  const { client } = rig
  const root = makeVault({})
  const [, made, , moved, epoch, , gone] = await Promise.all([
    client.openVault(root),
    client.createNote('', 'a'),
    client.createFolder('', 'Dir'),
    client.moveEntry('a.md', 'Dir'),
    client.setSort(1),
    client.writeNote('Dir/a.md', bytes('text\n'), 0, null, false),
    refusal(client.readNote('a.md', true)),
  ])
  assert.deepEqual(made, { path: 'a.md', epoch: 2 })
  assert.deepEqual(moved, { path: 'Dir/a.md', epoch: 4 })
  assert.equal(epoch, 5)
  assert.equal(gone?.vault?.kind, 'notFound')
  assert.equal(readFileSync(join(root, 'Dir/a.md'), 'utf8'), 'text\n')
  const now = await client.currentVault()
  assert.ok(now.state === 'open')
  assert.deepEqual([now.info.epoch, now.info.sort, now.info.nNotes], [5, 1, 1])
})

/* `native.mjs` hands the memory behind a Buffer to the page. */
test('bytes arrive as a Buffer that is all of its memory', async (t) => {
  const rig = await Rig.start(t)
  const { client } = rig
  await client.openVault(makeVault({ 'a.md': 'ä\n', 'b.epub': 'PK', 'c.png': 'png' }))
  for (const answer of [
    client.treeSnapshot(),
    client.readNote('a.md', true),
    client.readEpub('b.epub'),
    client.readFile('c.png', 100),
    client.readFile('c.png', 0),
  ]) {
    const got = (await answer) as Buffer
    assert.ok(Buffer.isBuffer(got))
    assert.equal(got.byteOffset, 0)
    assert.equal(got.byteLength, got.buffer.byteLength)
  }
  const { text } = decodeNote((await client.readNote('a.md')) as Buffer)
  assert.equal(text, 'ä\n')
})

test('a condition of the vault crosses with all of its fields', async (t) => {
  const rig = await Rig.start(t)
  const { client } = rig
  assert.equal((await refusal(client.treeSnapshot())).vault?.kind, 'notFound')
  const root = makeVault()
  await client.openVault(root)
  const { mtimeMs } = decodeNote((await client.readNote('Top.md')) as Buffer)
  const { vault } = await refusal(
    client.writeNote('Top.md', bytes('x'), 0, mtimeMs - 5_000, false)
  )
  assert.deepEqual(vault, { kind: 'conflict', path: 'Top.md', diskMtimeMs: mtimeMs })
  assert.equal(readFileSync(join(root, 'Top.md'), 'utf8'), '# top\n')
})

test('search messages come on the channel that was asked for', async (t) => {
  const rig = await Rig.start(t)
  await rig.client.openVault(makeVault({ 'Plan.md': 'x' }))
  await rig.client.searchStart('plan', 4, 'search:4')
  const messages = (): SearchMsg[] => rig.told<SearchMsg>('search:4')
  await rig.until('it ends', () => messages().at(-1)?.kind === 'complete')
  assert.deepEqual(messages().map((m) => m.gen), messages().map(() => 4))
  assert.ok(messages().some((m) => m.kind === 'files' && m.groups[0]?.rel === 'Plan.md'))
})

/* ── arguments ────────────────────────────────────────────────────────────── */

test('an argument of the wrong type is a mistake in the page, and nothing is done', async (t) => {
  const state = writeState({})
  const rig = await Rig.start(t, { prefs: state })
  const { client } = rig
  const root = makeVault({ 'Top.md': '# top\n', 'c.png': 'png' })
  await client.openVault(root)
  rig.events.length = 0
  const body = bytes('clobbered')

  const calls: [keyof Client, unknown[]][] = [
    ['openVault', []],
    ['openVault', [null]],
    ['openVault', [[root]]],
    ['forgetVault', [7]],
    ['setSort', ['1']],
    ['setSort', [-1]],
    ['setSort', [0.5]],
    ['setSort', [Number.NaN]],
    ['readNote', [undefined]],
    ['readNote', ['Top.md', 'false']],
    ['readNote', ['Top.md', 0]],
    ['readEpub', [{}]],
    ['readFile', ['c.png']],
    ['readFile', ['c.png', -1]],
    ['readFile', ['c.png', Number.POSITIVE_INFINITY]],
    ['readFile', ['c.png', 2 ** 53]],
    ['readFile', ['c.png', 8n]],
    ['writeNote', [null, body, 0, null, false]],
    ['writeNote', ['Top.md', 'text', 0, null, false]],
    ['writeNote', ['Top.md', [1, 2], 0, null, false]],
    ['writeNote', ['Top.md', body.buffer, 0, null, false]],
    ['writeNote', ['Top.md', body, null, null, false]],
    ['writeNote', ['Top.md', body, 0, null]],
    ['writeNote', ['New.md', body, 0, null, 1]],
    ['createNote', [undefined, 'x']],
    ['createNote', ['', 7]],
    ['createNote', ['', 'x', 7]],
    ['createFolder', ['', false]],
    ['importEpub', [undefined, '']],
    ['importEpub', ['/x.epub', undefined]],
    ['renameEntry', ['Top.md', undefined]],
    ['moveEntry', ['Top.md', null]],
    ['deleteEntry', ['Top.md', undefined]],
    ['deleteEntry', ['Top.md', 'true']],
    ['deleteEntry', [null, true]],
    ['searchStart', ['x', '1', 'search:1']],
    ['searchStart', ['x', 1, undefined]],
    ['searchExpand', ['x', undefined]],
    ['searchCancel', [undefined]],
    ['saveUiState', ['patch']],
    ['saveUiState', [{ scrollTop: '9' }]],
    ['saveUiState', [{ expanded: ['a', 1] }]],
    ['revealInOs', [undefined]],
  ]
  const bad: string[] = []
  for (const [method, args] of calls) {
    const run = client[method] as (...a: unknown[]) => Promise<unknown>
    const said = await run(...args).then(
      () => 'done',
      (e: Error & { code?: string }) => `${e.code} ${e.message}`
    )
    if (!said.startsWith(`InvalidArg cairn: ${method}: `)) bad.push(`${method}: ${said}`)
  }
  assert.deepEqual(bad, [])
  assert.deepEqual(rig.events, [])
  assert.deepEqual(readdirSync(root).sort(), ['Top.md', 'c.png'])
  assert.equal(readFileSync(join(root, 'Top.md'), 'utf8'), '# top\n')
  assert.ok(!existsSync(join(DATA, 'Trash/files/Top.md')))
})

/* A conflict check that turns itself off when a number gets lost is no check. */
test('a save without the time it is based on is refused, and null means "keep mine"', async (t) => {
  const rig = await Rig.start(t)
  const { client } = rig
  const root = makeVault()
  await client.openVault(root)
  const save = (text: string, base: unknown): Promise<unknown> =>
    client.writeNote('Top.md', bytes(text), 0, base, false)
  const text = (): string => readFileSync(join(root, 'Top.md'), 'utf8')

  for (const lost of [undefined, Number.NaN, Number.POSITIVE_INFINITY, '0', 0n, new Date(0), false]) {
    const { code, message } = await refusal(save('clobbered', lost))
    assert.equal(code, 'InvalidArg', String(lost))
    assert.match(message, /^cairn: writeNote: expected a timestamp/)
    assert.equal(text(), '# top\n', String(lost))
  }
  assert.equal((await refusal(save('stale', 5))).vault?.kind, 'conflict')
  assert.equal(text(), '# top\n')

  const { mtimeMs } = (await save('forced\n', null)) as { mtimeMs: number }
  assert.equal(text(), 'forced\n')
  await save('with a fraction\n', mtimeMs + 0.75)
  assert.equal(text(), 'with a fraction\n')
})

test('what may be left out can be left out', async (t) => {
  const rig = await Rig.start(t)
  const { client } = rig
  await client.openVault(makeVault())
  const lastNote = async (): Promise<string | null> => {
    const now = await client.currentVault()
    return now.state === 'open' ? now.info.lastNote : assert.fail()
  }
  await client.readNote('Top.md', false)
  assert.equal(await lastNote(), null)
  await client.readNote('Top.md')
  assert.equal(await lastNote(), 'Top.md', 'a read opens the note unless it says otherwise')
  assert.deepEqual(await client.createNote(''), { path: 'Untitled.md', epoch: 2 })
  assert.deepEqual(await client.createFolder('', null), { path: 'Untitled', epoch: 3 })
})

/* The disk would hold U+FFFD, and the name asked for would never be found. */
test('half an emoji in a name gives the name that is really on disk', async (t) => {
  const rig = await Rig.start(t)
  const { client } = rig
  const root = makeVault({})
  await client.openVault(root)
  const { path } = (await client.createNote('', 'a\ud83d')) as { path: string }
  assert.equal(path, 'a\ufffd.md')
  assert.deepEqual(readdirSync(root), [path])
  await client.writeNote('a\ud83d.md', bytes('x'), 0, null, false)
  assert.equal(readFileSync(join(root, path), 'utf8'), 'x')
})

/* ── the thread by itself, with the test as the main process ──────────────── */

class Thread {
  readonly worker: Worker
  readonly #messages: FromCore[] = []
  readonly #waiting: ((m: FromCore) => void)[] = []
  readonly #flags: Int32Array
  readonly #trashPort: MessageChannel['port1']
  #calls = 0

  constructor(t: TestContext, url: URL) {
    const shared = new SharedArrayBuffer(SHARED_BYTES)
    this.#flags = new Int32Array(shared)
    const { port1, port2 } = new MessageChannel()
    this.#trashPort = port1
    const searchThread = threadSource('search-worker', WORKER.href)
    const workerData: CoreInit = {
      prefsPath: null,
      epoch: 0,
      shared,
      trashPort: port2,
      searchThread,
      trashLimitMs: 60_000,
    }
    instead = undefined
    this.worker = new threads.Worker(url, { workerData, transferList: [port2] })
    this.worker.on('message', (m: FromCore) => {
      /* The tree is not what these tests are about. */
      if ('event' in m) return
      const next = this.#waiting.shift()
      if (next === undefined) this.#messages.push(m)
      else next(m)
    })
    t.after(async () => {
      port1.close()
      await this.worker.terminate()
    })
  }
  send(method: string, ...args: unknown[]): number {
    this.worker.postMessage({ id: ++this.#calls, method, args })
    return this.#calls
  }
  next(): Promise<FromCore> {
    const m = this.#messages.shift()
    return m === undefined ? new Promise((done) => this.#waiting.push(done)) : Promise.resolve(m)
  }
  async answer(): Promise<Reply> {
    const m = await this.next()
    return 'id' in m ? m : assert.fail(`not an answer: ${JSON.stringify(m)}`)
  }
  async trashRequest(): Promise<TrashRequest> {
    const m = await this.next()
    return 'trash' in m ? m : assert.fail(`not a request: ${JSON.stringify(m)}`)
  }
  trashAnswer(reply: TrashReply): void {
    this.#trashPort.postMessage(reply)
    Atomics.add(this.#flags, TRASH_SIGNAL, 1)
    Atomics.notify(this.#flags, TRASH_SIGNAL)
  }
}

test('a command that does not exist is refused, whatever its name is', async (t) => {
  const thread = new Thread(t, WORKER)
  for (const name of ['nope', 'constructor', 'toString', '__proto__', 'hasOwnProperty', '']) {
    const id = thread.send(name, 'x')
    assert.deepEqual(await thread.answer(), {
      id,
      ok: false,
      code: 'InvalidArg',
      message: `cairn: ${name}: there is no such command`,
    })
  }
})

test('a late answer from the trash is not taken for that of the next delete', async (t) => {
  const thread = new Thread(t, ON_A_MAC)
  const root = makeVault({ 'a.md': '', 'b.md': '', 'c.md': '' })
  thread.send('openVault', root)
  assert.equal((await thread.answer()).ok, true)
  const vaultError = (r: Reply): VaultErrorWire | undefined => (r.ok ? undefined : r.vault)

  thread.send('deleteEntry', 'a.md', false)
  const first = await thread.trashRequest()
  assert.equal(first.trash, join(root, 'a.md'))
  thread.trashAnswer({ request: first.request, error: 'it took too long' })
  assert.equal(vaultError(await thread.answer())?.kind, 'trashUnavailable')

  /* Now the first one succeeds after all, while the second one waits. */
  thread.send('deleteEntry', 'b.md', false)
  const second = await thread.trashRequest()
  assert.equal(second.trash, join(root, 'b.md'))
  assert.notEqual(second.request, first.request)
  thread.trashAnswer({ request: first.request, error: null })
  thread.trashAnswer({ request: second.request, error: 'it is locked' })
  assert.deepEqual(vaultError(await thread.answer()), {
    kind: 'trashUnavailable',
    path: 'b.md',
    message: 'it is locked',
  })
  assert.ok(existsSync(join(root, 'b.md')))

  /* And the other way round: a late failure does not hide a success. */
  thread.send('deleteEntry', 'c.md', false)
  const third = await thread.trashRequest()
  rmSync(join(root, 'c.md'))
  thread.trashAnswer({ request: second.request, error: 'late' })
  thread.trashAnswer({ request: third.request, error: null })
  assert.equal((await thread.answer()).ok, true)
})

/* ── the trash through the client ─────────────────────────────────────────── */

test('on macOS the main process moves the entry to the trash', async (t) => {
  const asked: string[] = []
  let refuse: unknown
  const rig = await Rig.start(t, {
    thread: ON_A_MAC,
    trashItem: async (abs) => {
      asked.push(abs)
      await sleep(1)
      if (refuse !== undefined) throw refuse
      rmSync(abs)
    },
  })
  const { client } = rig
  const root = makeVault({ 'a.md': '', 'b.md': '' })
  await client.openVault(root)
  /* The one after it waits for its turn. */
  const [, left] = await Promise.all([
    client.deleteEntry('a.md', false),
    client.currentVault() as Promise<{ info: VaultInfo }>,
  ])
  assert.equal(left.info.nNotes, 1)
  assert.deepEqual(asked, [join(root, 'a.md')])

  for (const why of [new Error('the volume has no Trash'), 'the volume has no Trash']) {
    refuse = why
    assert.deepEqual((await refusal(client.deleteEntry('b.md', false))).vault, {
      kind: 'trashUnavailable',
      path: 'b.md',
      message: 'the volume has no Trash',
    })
  }
  assert.ok(existsSync(join(root, 'b.md')))
  await client.deleteEntry('b.md', true)
  assert.equal(asked.length, 3, 'a permanent delete never asks')
  assert.ok(!existsSync(join(root, 'b.md')))
})

test('a Trash that never answers holds up the next save only for its limit', LIMIT, async (t) => {
  const rig = await Rig.start(t, {
    thread: ON_A_MAC,
    trashItem: () => new Promise(() => {}),
    trashLimitMs: 100,
  })
  const root = makeVault({ 'Top.md': 'old', 'b.md': '' })
  await rig.client.openVault(root)
  const [{ vault }] = await Promise.all([
    refusal(rig.client.deleteEntry('b.md', false)),
    rig.client.writeNote('Top.md', bytes('saved'), 0, null, false),
  ])
  assert.deepEqual(vault, {
    kind: 'trashUnavailable',
    path: 'b.md',
    message: 'the Trash did not answer',
  })
  assert.equal(readFileSync(join(root, 'Top.md'), 'utf8'), 'saved')
  assert.ok(existsSync(join(root, 'b.md')))
})

test('without a trash in the main process a delete is refused', async (t) => {
  const rig = await Rig.start(t, { thread: ON_A_MAC })
  const root = makeVault()
  await rig.client.openVault(root)
  const { vault } = await refusal(rig.client.deleteEntry('Top.md', false))
  assert.equal(vault?.kind, 'trashUnavailable')
  assert.ok(existsSync(join(root, 'Top.md')))
})

test(
  'on Linux the thread moves it to the trash of the desktop by itself',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const rig = await Rig.start(t, { trashItem: () => assert.fail('it asked for help') })
    const root = makeVault({ 'Linux trash.md': 'kept\n' })
    await rig.client.openVault(root)
    await rig.client.deleteEntry('Linux trash.md', false)
    assert.deepEqual(readdirSync(root), [])
    assert.equal(readFileSync(join(DATA, 'Trash/files/Linux trash.md'), 'utf8'), 'kept\n')
  }
)

/* ── what no event told (macOS) ───────────────────────────────────────────── */

test('a new text that no event told of is found when the window gets the focus', LIMIT, async (t) => {
  const rig = await Rig.start(t, { thread: ON_A_DEAF_MAC })
  const { client } = rig
  await client.lookAgain() // no vault is open yet
  const root = makeVault({ 'Top.md': 'old\n', 'Other.md': 'old\n' })
  await client.openVault(root)
  await client.readNote('Other.md')
  /* The look at every file that follows the start is over. */
  await sleep(2_500)
  rig.log.length = 0
  writeFileSync(join(root, 'Top.md'), 'changed in place\n')
  await sleep(1_500)
  assert.deepEqual(rig.log, [], 'the time of a folder does not tell of it')
  await client.lookAgain()
  await rig.until('it is found', () => rig.log.includes('nc://tree-changed'))
})

/* ── the thread dies ──────────────────────────────────────────────────────── */

test('a fault in a timer of the core is logged, and the core goes on', LIMIT, async (t) => {
  for (const thrown of ["new Error('a bug')", 'undefined', 'null', "'a text'"]) {
    const rig = await Rig.start(t, { thread: withABug(thrown) })
    await rig.until('the timer throws', () => rig.told('the timer runs').length > 0)
    const root = makeVault()
    await rig.client.openVault(root)
    assert.equal(decodeNote((await rig.client.readNote('Top.md')) as Buffer).text, '# top\n', thrown)
  }
})

const STOPPED = 'the vault core stopped'

/** A vault is open, and a delete that never ends keeps the thread at work. */
async function busyRig(t: TestContext): Promise<{ rig: Rig; root: string }> {
  const rig = await Rig.start(t, { thread: ON_A_MAC, trashItem: () => new Promise(() => {}) })
  const root = makeVault({ 'Top.md': '# top\n', 'b.md': '' })
  await rig.client.openVault(root)
  rig.log.length = 0
  return { rig, root }
}

test('when the thread ends the page is told first, and another one takes its place', LIMIT, async (t) => {
  const { rig, root } = await busyRig(t)
  const { client } = rig
  const note = (name: string, answer: Promise<unknown>): Promise<unknown> =>
    refusal(answer).then(({ vault }) => {
      rig.log.push(name)
      assert.deepEqual(vault, { kind: 'io', path: root, code: 0, message: STOPPED })
    })
  /* The delete never ends, so the save is still in the queue. */
  const lost = Promise.all([
    note('delete', client.deleteEntry('b.md', false)),
    note('save', client.writeNote('Top.md', bytes('never saved\n'), 0, null, false)),
  ])
  const state = client.currentVault()
  await rig.thread.terminate()
  await lost
  assert.deepEqual(rig.log, ['nc://vault-lost', 'delete', 'save'])
  assert.deepEqual(rig.told('nc://vault-lost'), [{ path: root }])
  assert.deepEqual(await state, { state: 'none' }, 'what needs no vault is asked again')

  /* No call was made a second time. */
  assert.equal(readFileSync(join(root, 'Top.md'), 'utf8'), '# top\n')
  assert.ok(existsSync(join(root, 'b.md')))
  const { epoch } = (await client.openVault(root)) as VaultInfo
  assert.equal(epoch, 2, 'the numbers of the events go on')
  await client.writeNote('Top.md', bytes('saved\n'), 0, null, false)
  assert.equal(readFileSync(join(root, 'Top.md'), 'utf8'), 'saved\n')
  await client.confirmClose(true, null)
  assert.deepEqual(rig.quits.map((q) => [q.code, q.stuck]), [[0, false]])
})

test('a vault whose opening ends the thread is not opened again by itself', LIMIT, async (t) => {
  const [last, other] = [makeVault({ 'ends the core.md': '' }), makeVault()]
  const thread = new URL(
    'data:text/javascript,' +
      encodeURIComponent(
        `import fs from 'node:fs'
         import { syncBuiltinESMExports } from 'node:module'
         const { lstatSync } = fs
         fs.lstatSync = (path, ...rest) => {
           if (String(path).endsWith('ends the core.md')) process.exit(3)
           return lstatSync(path, ...rest)
         }
         syncBuiltinESMExports()
         await import(${JSON.stringify(WORKER.href)})`
      )
  )
  const rig = await Rig.start(t, { thread, prefs: writeState({ vault: last }) })
  await rig.client.startupOpen()
  await rig.until('the page is told', () => rig.told('nc://vault-lost').length > 0)
  assert.equal(await rig.state(), 'none')
  await rig.client.openVault(other)
  assert.deepEqual(rig.log, ['nc://vault-lost', 'nc://vault-opened'])
})

test('a thread that never answered is not started again, and the app can still close', LIMIT, async (t) => {
  const rig = await Rig.start(t)
  const waiting = refusal(rig.client.readNote('Top.md'))
  await rig.thread.terminate()
  const nobody = { kind: 'io', path: '', code: 0, message: STOPPED }
  assert.deepEqual((await waiting).vault, nobody)
  assert.deepEqual((await refusal(rig.client.currentVault())).vault, nobody)
  assert.equal(started, rig.thread)
  assert.deepEqual(rig.events, [], 'no vault was open')
  assert.equal(rig.client.beginClose(), true)
  await rig.client.confirmClose(true, null)
  assert.deepEqual(rig.quits.map((q) => [q.code, q.stuck]), [[0, false]])
})

/* A new package takes the files away while the app is open. */
test('threads start without their files once the app is open', LIMIT, async (t) => {
  const outdir = join(scratch, 'bundle')
  await build({
    entryPoints: ['client', 'worker', 'search-worker'].map((n) =>
      fileURLToPath(new URL(`../src/${n}.ts`, import.meta.url))
    ),
    outdir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'error',
  })
  const bundle = (await import(pathToFileURL(join(outdir, 'client.mjs')).href)) as Client
  const rig = await Rig.start(t, {}, bundle)
  rmSync(outdir, { recursive: true })
  const root = makeVault()
  await bundle.openVault(root)
  await rig.thread.terminate()
  await bundle.openVault(root)
  await bundle.writeNote('Top.md', bytes('a river\n'), 0, null, false)
  await bundle.searchStart('river', 1, 'search:1')
  const last = (): SearchMsg | undefined => rig.told<SearchMsg>('search:1').at(-1)
  await rig.until('it ends', () => last()?.kind === 'complete')
  assert.ok(rig.told<SearchMsg>('search:1').some((m) => m.kind === 'batch'))
})

test('a core that keeps ending is started three times a minute', LIMIT, async (t) => {
  let now = 0
  const clock = t.mock.method(performance, 'now', () => now)
  const rig = await Rig.start(t)
  const root = makeVault()
  const endIt = async (at: number): Promise<void> => {
    now = at
    await rig.client.openVault(root)
    await started?.terminate()
  }
  const lost = (): number => rig.told('nc://vault-lost').length
  for (const at of [0, 20_000, 59_000]) await endIt(at)
  assert.equal(lost(), 3)
  await endIt(61_000) // the first one is long ago
  assert.equal(lost(), 4)
  await endIt(62_000)
  assert.equal(lost(), 4, 'the page keeps its bar of a note that is not saved')
  const { vault } = await refusal(rig.client.openVault(root))
  assert.deepEqual(vault, { kind: 'io', path: root, code: 0, message: STOPPED })
  clock.mock.restore()
})

/* ── closing ──────────────────────────────────────────────────────────────── */

/** A core that is stuck as if on a dead disk: its settings are in a pipe that
 *  nobody writes to, so its thread waits before it takes the first call. */
async function stuckRig(t: TestContext, options: Options = {}): Promise<Rig> {
  const prefs = join(mkdtempSync(join(scratch, 'stuck-')), 'state.json')
  execFileSync('mkfifo', [prefs])
  const rig = await Rig.start(t, { ...options, prefs })
  let stuck = true
  rig.release = () => {
    const end = performance.now() + 5_000
    while (stuck) {
      try {
        closeSync(openSync(prefs, constants.O_WRONLY | constants.O_NONBLOCK))
        stuck = false
      } catch (e) {
        /* The thread has not got as far as opening it. */
        if (performance.now() > end) throw e
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
      }
    }
  }
  return rig
}

/** Not asked for, so that a promise nobody waits for does not end the process. */
const ignored = (answer: Promise<unknown>): void => void answer.catch(() => {})

const between = (ms: number, from: number, to: number, what: string): void =>
  assert.ok(ms >= from && ms <= to, `${what}: ${Math.round(ms)} ms, not ${from} to ${to}`)

/** The deadline, give or take a step of its timer and a busy machine. */
const atDeadline = (ms: number, what: string): void =>
  between(ms, CLOSE_DEADLINE_MS - 100, CLOSE_DEADLINE_MS + 2_500, what)

describe('closing', { concurrency: true }, () => {
  test('the page is asked, and its yes ends the app after state.json is written', async (t) => {
    const prefs = writeState({})
    const rig = await Rig.start(t, { prefs })
    const { client } = rig
    const root = makeVault()
    await client.openVault(root)
    await client.saveUiState({ scrollTop: 432 })
    rig.events.length = 0
    let atQuit = ''
    rig.onQuit = () => (atQuit = readFileSync(prefs, 'utf8'))

    assert.equal(client.beginClose(), true)
    assert.deepEqual(rig.events, [
      { event: 'nc://flush-and-close', payload: { deadlineMs: CLOSE_DEADLINE_MS } },
    ])
    await client.confirmClose(true, null)
    assert.deepEqual(rig.quits.map((q) => [q.code, q.stuck]), [[0, false]])
    assert.match(atQuit, /"scroll_top": ?432/)
    assert.equal(client.beginClose(), false, 'the window may go now')
    assert.equal(rig.events.length, 1)
  })

  test('a yes waits for the saves that nobody waited for, and for state.json', LIMIT, async (t) => {
    const rig = await stuckRig(t)
    const { client } = rig
    const root = makeVault({})
    ignored(client.openVault(root))
    const names = Array.from({ length: 60 }, (_, i) => `n${i}.md`)
    const body = new Uint8Array(256 * 1024).fill(0x78)
    for (const name of names) ignored(client.writeNote(name, body, 0, null, true))
    ignored(client.saveUiState({ sidebarW: 333 }))
    let saved: string[] = []
    let state: { sidebar_w?: number } = {}
    rig.onQuit = () => {
      const isWhole = (name: string): boolean =>
        existsSync(join(root, name)) && readFileSync(join(root, name)).equals(body)
      saved = names.filter(isWhole)
      /* Before the first write it is still the pipe, and reading that never ends. */
      const prefs = rig.prefs ?? assert.fail()
      if (statSync(prefs).isFile()) state = JSON.parse(readFileSync(prefs, 'utf8')) as typeof state
    }
    const closing = client.confirmClose(true, null)
    /* Longer than it waits when only state.json is left to write. */
    await sleep(LAST_FLUSH_MS + 300)
    assert.equal(rig.quits.length, 0, 'it quit with saves on their way')
    rig.release()
    await closing
    assert.deepEqual(rig.quits.map((q) => [q.code, q.stuck]), [[0, false]])
    assert.deepEqual(saved, names)
    assert.equal(state.sidebar_w, 333)
  })

  const asked = (rig: Rig): number => rig.told('nc://flush-and-close').length

  /** The page said yes, and a change that it did not wait for still runs. */
  async function yesWithAWriteOnItsWay(t: TestContext): Promise<{ rig: Rig; yes: Promise<void> }> {
    const rig = await stuckRig(t)
    ignored(rig.client.createNote('', null))
    rig.client.beginClose()
    return { rig, yes: rig.client.confirmClose(true, null) }
  }

  test('a later no counts, also when an earlier yes still waits for a save', LIMIT, async (t) => {
    const { rig, yes } = await yesWithAWriteOnItsWay(t)
    assert.equal(rig.client.beginClose(), true)
    await rig.client.confirmClose(false, 'conflict')
    rig.release()
    await yes
    await sleep(LAST_FLUSH_MS)
    assert.deepEqual(rig.quits, [])
    assert.equal(asked(rig), 2, 'it asked again after the no')
  })

  test('a page that was open while a yes had to wait is asked once more', LIMIT, async (t) => {
    const { rig, yes } = await yesWithAWriteOnItsWay(t)
    assert.equal(asked(rig), 1)
    rig.release()
    await yes
    assert.deepEqual(rig.quits, [], 'what was typed meanwhile is lost')
    assert.equal(asked(rig), 2)
    await rig.client.confirmClose(true, null)
    assert.equal(rig.quits.length, 1)
  })

  test('a yes does not wait for what is changed after it', LIMIT, async (t) => {
    const deletes: (() => void)[] = []
    const trashItem = (): Promise<void> => new Promise((done) => deletes.push(done))
    const rig = await Rig.start(t, { thread: ON_A_MAC, trashItem })
    const { client } = rig
    await client.openVault(makeVault({ 'a.md': '', 'b.md': '' }))
    ignored(client.deleteEntry('a.md', false))
    client.beginClose()
    const yes = client.confirmClose(true, null)
    ignored(client.deleteEntry('b.md', false))
    await rig.until('the first delete runs', () => deletes.length === 1)
    deletes[0]?.()
    await rig.until('the second one runs', () => deletes.length === 2)
    await yes
    assert.equal(asked(rig), 2)
    deletes[1]?.()
  })

  test('"discard and quit" waits for a save, but the page is not asked again', LIMIT, async (t) => {
    const rig = await stuckRig(t)
    ignored(rig.client.createNote('', null))
    rig.client.beginClose()
    await rig.client.confirmClose(false, 'conflict')
    const discard = rig.client.confirmClose(true, null)
    rig.release()
    await discard
    assert.equal(asked(rig), 1)
    assert.equal(rig.quits.length, 1)
  })

  test('the app quits once, however often the page says yes', LIMIT, async (t) => {
    const rig = await stuckRig(t)
    ignored(rig.client.createNote('', null))
    const answers = [1, 2, 3].map(() => rig.client.confirmClose(true, null))
    rig.release()
    await Promise.all(answers)
    assert.equal(rig.quits.length, 1)

    const idle = await Rig.start(t)
    await Promise.all([1, 2, 3].map(() => idle.client.confirmClose(true, null)))
    assert.equal(idle.quits.length, 1)
  })

  test('while the threads are being ended no new answer is taken', LIMIT, async (t) => {
    const rig = await Rig.start(t)
    const { thread } = rig
    const terminate = thread.terminate.bind(thread)
    let more: unknown
    thread.terminate = async () => {
      thread.terminate = terminate
      more = rig.client.beginClose()
      ignored(rig.client.confirmClose(true, null))
      await sleep(100)
      return terminate()
    }
    await rig.client.confirmClose(true, null)
    await sleep(200)
    assert.equal(more, true, 'the window closed before the app was ready to quit')
    assert.equal(asked(rig), 0)
    assert.equal(rig.quits.length, 1)
  })

  test('a yes does not wait for ever for a save that never ends', LIMIT, async (t) => {
    const cap = 500
    const rig = await stuckRig(t, { closeHardCapMs: cap })
    ignored(rig.client.writeNote('Top.md', bytes('x'), 0, null, false))
    const from = performance.now()
    await rig.client.confirmClose(true, null)
    const least = cap + LAST_FLUSH_MS
    between(performance.now() - from, least - 100, least + 1_000, 'the quit')
    assert.deepEqual(rig.quits.map((q) => [q.code, q.stuck]), [[0, true]])
    assert.ok(logged.some((line) => line.includes(`${cap} ms after the frontend said yes`)))
  })

  test('either answer of the page stops the clock, and "no" keeps the app open', async (t) => {
    const rig = await Rig.start(t)
    const { client } = rig
    assert.equal(client.beginClose(), true)
    await client.confirmClose(false, 'the disk is full')
    assert.ok(logged.some((line) => line.includes('cancelled by the frontend (the disk is full)')))
    await sleep(CLOSE_DEADLINE_MS + 600)
    assert.deepEqual(rig.quits, [])

    assert.equal(client.beginClose(), true, 'it did not allow the next close')
    assert.equal(rig.told('nc://flush-and-close').length, 2)
    await client.confirmClose(true, null)
    await sleep(CLOSE_DEADLINE_MS + 600)
    assert.equal(rig.quits.length, 1)
  })

  test('a page that does not answer is given up at the deadline', async (t) => {
    const rig = await Rig.start(t)
    const from = performance.now()
    rig.client.beginClose()
    const { at, code, stuck } = await rig.quit()
    atDeadline(at - from, 'the quit')
    assert.deepEqual([code, stuck], [0, false])
    assert.equal(rig.client.beginClose(), false)
  })

  test('a second click on the close button starts the clock again', async (t) => {
    const rig = await Rig.start(t)
    rig.client.beginClose()
    await sleep(1_000)
    const from = performance.now()
    rig.client.beginClose()
    atDeadline((await rig.quit()).at - from, 'the quit after the second click')
    await sleep(200)
    assert.equal(rig.quits.length, 1)
  })

  test('the deadline counts from the end of a write, not from the click', async (t) => {
    const rig = await stuckRig(t)
    const write = refusal(rig.client.writeNote('Top.md', bytes('x'), 0, null, false))
    rig.client.beginClose()
    await sleep(CLOSE_DEADLINE_MS + 700)
    assert.deepEqual(rig.quits, [], 'it quit during a write')
    rig.release()
    /* There is no vault. A write that fails has ended, too. */
    assert.equal((await write).vault?.kind, 'notFound')
    const ended = performance.now()
    const { at, code, stuck } = await rig.quit()
    atDeadline(at - ended, 'the quit after the write')
    assert.deepEqual([code, stuck], [0, false])
  })

  test('every command that changes the vault holds the close back, and no other', async (t) => {
    const changes: ((client: Client) => Promise<unknown>)[] = [
      (c) => c.writeNote('a.md', bytes(''), 0, null, false),
      (c) => c.createNote('', null),
      (c) => c.createFolder('', null),
      (c) => c.importEpub('/x.epub', ''),
      (c) => c.renameEntry('a.md', 'b'),
      (c) => c.moveEntry('a.md', 'b'),
      (c) => c.deleteEntry('a.md', true),
    ]
    const closing = async (
      run: (client: Client) => Promise<unknown>,
      options: Options = {}
    ): Promise<Rig> => {
      const rig = await stuckRig(t, options)
      ignored(run(rig.client))
      rig.client.beginClose()
      return rig
    }
    const held = await Promise.all(changes.map((change) => closing(change)))
    const reading = await closing((c) => c.readNote('a.md', true), {
      closeHardCapMs: CLOSE_DEADLINE_MS,
    })
    const { stuck } = await reading.quit()
    assert.equal(stuck, true)
    await sleep(100)
    assert.deepEqual(held.map((rig) => rig.quits.length), changes.map(() => 0))
  })

  test('a write that never ends is given up at the hard cap', async (t) => {
    const cap = CLOSE_DEADLINE_MS + 700
    const rig = await stuckRig(t, { closeHardCapMs: cap })
    ignored(rig.client.writeNote('Top.md', bytes('x'), 0, null, false))
    const from = performance.now()
    rig.client.beginClose()
    const { at, stuck } = await rig.quit()
    /* And the wait for state.json, which is not written either. */
    between(at - from, cap - 100, cap + LAST_FLUSH_MS + 1_000, 'the quit')
    assert.equal(stuck, true, 'an orderly exit would wait for the thread')
    assert.ok(logged.some((line) => line.includes(`still in progress ${cap} ms after`)))
  })

  test('a yes does not wait for ever for a core that is stuck on a disk that answers', LIMIT, async (t) => {
    const cap = LAST_FLUSH_MS + 1_000
    const rig = await stuckRig(t, { closeHardCapMs: cap })
    rig.client.beginClose()
    const from = performance.now()
    await rig.client.confirmClose(true, null)
    between(performance.now() - from, cap - 100, cap + 1_000, 'the quit')
    assert.deepEqual(rig.quits.map((q) => [q.code, q.stuck]), [[0, true]])
  })

  const sidebarOf = (prefs: string): unknown =>
    (JSON.parse(readFileSync(prefs, 'utf8')) as { sidebar_w?: number }).sidebar_w

  test('the last change of state.json is kept on a disk that is only slow', LIMIT, async (t) => {
    const prefs = writeState({})
    const rig = await Rig.start(t, { prefs, thread: SLOW_STATE })
    ignored(rig.client.saveUiState({ sidebarW: 333 }))
    rig.client.beginClose()
    await rig.client.confirmClose(true, null)
    assert.deepEqual(rig.quits.map((q) => [q.code, q.stuck]), [[0, false]])
    assert.equal(sidebarOf(prefs), 333)
    assert.equal(asked(rig), 1)
  })

  test('what is typed during such a slow write is asked for, but once', LIMIT, async (t) => {
    let held = false
    const rig = await Rig.start(t, { prefs: writeState({}), thread: SLOW_STATE, held: () => held })
    rig.client.beginClose()
    const yes = rig.client.confirmClose(true, null)
    held = true
    await yes
    assert.deepEqual([asked(rig), rig.quits.length], [2, 0])
    await rig.client.confirmClose(true, null)
    assert.deepEqual([asked(rig), rig.quits.length], [2, 1])
  })

  test('but not after "discard and quit"', LIMIT, async (t) => {
    const rig = await Rig.start(t, { prefs: writeState({}), thread: SLOW_STATE, held: () => true })
    rig.client.beginClose()
    await rig.client.confirmClose(false, 'conflict')
    await rig.client.confirmClose(true, null)
    assert.deepEqual([asked(rig), rig.quits.length], [1, 1])
  })

  test('a change that was refused is not counted as one that still runs', async (t) => {
    const rig = await Rig.start(t)
    const { client } = rig
    await client.openVault(makeVault())
    assert.equal((await refusal(client.createNote('Nope', 'x'))).vault?.kind, 'notFound')
    assert.equal((await refusal(client.deleteEntry('Top.md', 'yes'))).code, 'InvalidArg')
    /* This one cannot even be sent. */
    const { message } = await refusal(client.renameEntry('Top.md', () => {}))
    assert.match(message, /could not be cloned/)
    const from = performance.now()
    client.beginClose()
    atDeadline((await rig.quit()).at - from, 'the quit')
  })
})

/** A clock that only a test moves. Its steps are short, so the app is seen to run. */
function handClock(t: TestContext): { jump: (ms: number) => Promise<void>; run: (ms: number) => Promise<void> } {
  let now = 1_000
  t.mock.method(performance, 'now', () => now)
  /* Longer than the time between two looks. */
  const jump = async (ms: number): Promise<void> => {
    now += ms
    await sleep(120)
  }
  const run = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 400) await jump(Math.min(left, 400))
  }
  return { jump, run }
}

test('time in which the app itself stood still is not counted at the close', LIMIT, async (t) => {
  const { jump, run } = handClock(t)
  const rig = await Rig.start(t)
  rig.client.beginClose()
  await run(CLOSE_DEADLINE_MS - 400)
  await jump(4_000)
  assert.equal(rig.quits.length, 0, 'the page had no time to answer')
  await run(800)
  assert.equal(rig.quits.length, 1)
})

test('nor does it use up the time of a save', LIMIT, async (t) => {
  const { jump, run } = handClock(t)
  const cap = 3_000
  const rig = await stuckRig(t, { closeHardCapMs: cap })
  ignored(rig.client.writeNote('Top.md', bytes('x'), 0, null, false))
  rig.client.beginClose()
  await run(cap - 400)
  await jump(60_000)
  const said = (): boolean => logged.some((line) => line.includes(`in progress ${cap} ms after`))
  assert.equal(said(), false)
  await run(800)
  assert.equal(said(), true)
})

test('while the main process holds unsaved text, the page gets more time', LIMIT, async (t) => {
  const { run } = handClock(t)
  const cap = 6_000
  let held = true
  const rig = await Rig.start(t, { closeHardCapMs: cap, held: () => held })
  rig.client.beginClose()
  await run(cap - 400)
  assert.equal(rig.quits.length, 0)
  await run(800)
  assert.equal(rig.quits.length, 1)
  assert.ok(logged.some((line) => line.includes(`did not answer flush-and-close within ${cap} ms`)))

  held = true
  const saved = await Rig.start(t, { closeHardCapMs: cap, held: () => held })
  saved.client.beginClose()
  await run(CLOSE_DEADLINE_MS + 400)
  assert.equal(saved.quits.length, 0)
  held = false
  await run(400)
  assert.equal(saved.quits.length, 1, 'a page without unsaved text gets no more than before')
})

test('the only thing in the trash is what a test put there', () => {
  const files = join(DATA, 'Trash/files')
  const trashed = existsSync(files) ? readdirSync(files) : []
  assert.deepEqual(trashed, process.platform === 'linux' ? ['Linux trash.md'] : [])
})
