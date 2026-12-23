/* The main process's half of the vault core: sends each call to the core's
 * thread, starts another one when a dead disk holds that, and owns the close
 * handshake (CONTRACT §1.6), which must work even then. */

import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { MessageChannel, Worker } from 'node:worker_threads'

import type { UiPatch, VaultInfo, VaultState } from '../../src/ipc-types.ts'
import { diskAnswers, probeDir, startAsking, within } from './disk-probe.ts'
import type { VaultErrorWire } from './error.ts'
import {
  AT_WORK,
  LOADING,
  NO_PROGRAMS,
  OS_THREAD,
  SHARED_BYTES,
  siblingUrl,
  TRASH_SIGNAL,
} from './protocol.ts'
import type {
  Call,
  CoreInit,
  FromCore,
  ProbeReply,
  ProbeRequest,
  Reply,
  ToCore,
  TrashReply,
  TrashRequest,
} from './protocol.ts'

/** How long the page has to answer "flush and close" while nothing is being
 *  written. */
export const CLOSE_DEADLINE_MS = 2_000
/** The end even if writes keep going. */
export const CLOSE_HARD_CAP_MS = 15_000
const CLOSE_POLL_MS = 50
/** How long the last `state.json` write may take, which first waits for what the
 *  core is doing. */
export const LAST_FLUSH_MS = 2_000
/** How long the threads may take to end. */
const THREADS_END_MS = 500

/** How long a call may wait before the disk is asked whether it is alive. */
const PATIENCE_MS = 2_000
/** A disk that says nothing for this long is dead. */
export const DISK_ANSWER_MS = 2_000
/** The same while a book is imported. A slow network first has to send what is
 *  still on its way, and the answer comes after that. */
const IMPORT_ANSWER_MS = 30_000
/** How long the core may wait for one answer, of a disk that is alive, while the
 *  user wants to get to another vault. A disk may have to start turning first. */
const ONE_WAIT_MS = 15_000
/** How long a vault folder on a dead disk may delay the list of vaults. */
const DIR_PROBE_MS = 300

/** `electron-shell/native.mjs` looks for this in front of a §1.5 error. */
const VAULT_ERROR = 'cairn.VaultError:'

/** Calls that change the vault. While one runs, the close waits for it. */
const MUTATIONS = new Set([
  'writeNote',
  'createNote',
  'createFolder',
  'importEpub',
  'renameEntry',
  'deleteEntry',
  'moveEntry',
])

/** Calls that need no answer from the open vault's disk. They are how the user
 *  gets to another vault, so a dead disk must not hold them. */
const FREE_OF_THE_VAULT = new Set([
  'startupVault',
  'openVault',
  'currentVault',
  'recentVaults',
  'forgetVault',
])

export interface StartOptions {
  /** macOS's trash. Electron's `shell.trashItem` in the app. */
  trashItem?: TrashItem
  closeHardCapMs?: number
  oneWaitMs?: number
}

type OnEvent = (event: string, payload: unknown) => void
type TrashItem = (abs: string) => Promise<void>
/** `stuck`: a thread did not end, so an orderly exit, which waits for every
 *  thread, could hang for as long as a dead disk does. */
type OnQuit = (code: number, stuck: boolean) => void

/** A call without an answer. */
interface Pending extends Call {
  resolve: (value: unknown) => void
  reject: (e: Error) => void
}

const logLine = (text: string): void => console.error(`cairn: ${text}`)

const vaultError = (wire: VaultErrorWire): Error => new Error(VAULT_ERROR + JSON.stringify(wire))

/* ── one thread ───────────────────────────────────────────────────────────── */

/** The thread of the core, and the calls that it has not answered. */
class CoreThread {
  /** The vault it has open, or had last. */
  root: string | undefined
  /** The number of the last vault or tree that it told about. */
  epoch: number
  readonly #worker: Worker
  readonly #shared = new SharedArrayBuffer(SHARED_BYTES)
  readonly #flags = new Int32Array(this.#shared)
  readonly #pending = new Map<number, Pending>()
  readonly #onEvent: OnEvent
  readonly #trashItem: TrashItem
  readonly #trashPort: MessageChannel['port1']
  #dead: Error | undefined
  #wait: { number: string; since: number } | undefined

  constructor(prefsPath: string | null, epoch: number, onEvent: OnEvent, trashItem: TrashItem) {
    this.epoch = epoch
    this.#onEvent = onEvent
    this.#trashItem = trashItem
    const { port1, port2 } = new MessageChannel()
    this.#trashPort = port1
    port1.unref()
    const workerData: CoreInit = { prefsPath, epoch, shared: this.#shared, trashPort: port2 }
    this.#worker = new Worker(siblingUrl('worker', import.meta.url), {
      name: 'cairn-core',
      workerData,
      transferList: [port2],
    })
    this.#worker.on('message', (m: FromCore) => this.#receive(m))
    this.#worker.on('error', (e: unknown) => this.#stopped(e))
    this.#worker.on('exit', (code) => this.#stopped(new Error(`exit code ${code}`)))
    /* The core never keeps the process alive by itself; a call in flight does. */
    this.#worker.unref()
  }

  get loading(): boolean {
    return Atomics.load(this.#flags, LOADING) === 1
  }
  set loading(on: boolean) {
    Atomics.store(this.#flags, LOADING, on ? 1 : 0)
  }

  set mayStartPrograms(on: boolean) {
    Atomics.store(this.#flags, NO_PROGRAMS, on ? 0 : 1)
  }

  get atWork(): Pending | undefined {
    return this.#pending.get(Atomics.load(this.#flags, AT_WORK))
  }

  /** How long it has waited for one and the same answer, counted from the first
   *  look. Linux numbers the waits of a thread; on macOS nobody can tell. */
  msInOneWait(): number {
    const now = performance.now()
    const number = numberOfWaits(Atomics.load(this.#flags, OS_THREAD))
    if (number === undefined) return 0
    if (number !== this.#wait?.number) this.#wait = { number, since: now }
    return now - this.#wait.since
  }

  waitsFor(call: Pending): boolean {
    return this.#pending.has(call.id)
  }

  send(call: Pending): void {
    if (this.#dead !== undefined) {
      call.reject(this.#dead)
      return
    }
    if (this.#pending.size === 0) this.#worker.ref()
    this.#pending.set(call.id, call)
    const { id, method, args } = call
    try {
      this.#post({ id, method, args })
    } catch (e) {
      this.#settle(id)
      call.reject(e as Error)
    }
  }

  /** Nothing more is heard from it, and it does nothing more. Settles when it has
   *  ended: a system call cannot be broken off, so on a dead disk that is when
   *  the disk answers. */
  async end(): Promise<void> {
    this.#dead = new Error('cairn: this thread was ended')
    const ended = this.#worker.terminate()
    /* After terminate(), which makes the process wait for the thread again. */
    this.#worker.unref()
    await ended
  }

  /** The calls without an answer, which are somebody else's now. */
  takeCalls(): Pending[] {
    const left = [...this.#pending.values()]
    this.#pending.clear()
    return left
  }

  #settle(id: number): Pending | undefined {
    const p = this.#pending.get(id)
    this.#pending.delete(id)
    if (this.#pending.size === 0) this.#worker.unref()
    return p
  }

  #receive(m: FromCore): void {
    if (this.#dead !== undefined) return
    if ('event' in m) {
      const { root, epoch } = m.payload as Partial<VaultInfo>
      if (m.event === 'nc://vault-opened') this.root = root
      this.epoch = epoch ?? this.epoch
      this.#onEvent(m.event, m.payload)
    } else if ('trash' in m) void this.#trash(m)
    else if ('probe' in m) void this.#probe(m)
    else this.#answered(m)
  }

  async #probe({ probe, request }: ProbeRequest): Promise<void> {
    const reply: ProbeReply = { request, found: await probeDir(probe, DIR_PROBE_MS) }
    this.#post(reply)
  }

  #post(message: ToCore): void {
    this.#worker.postMessage(message)
  }

  #answered(r: Reply): void {
    const p = this.#settle(r.id)
    if (p === undefined) return
    if (r.ok) p.resolve(r.value instanceof Uint8Array ? asBuffer(r.value) : r.value)
    else if (r.vault !== undefined) p.reject(vaultError(r.vault))
    else p.reject(Object.assign(new Error(r.message), r.code && { code: r.code }))
  }

  async #trash({ trash, request }: TrashRequest): Promise<void> {
    const reply: TrashReply = { request, error: null }
    try {
      await this.#trashItem(trash)
    } catch (e) {
      reply.error = e instanceof Error ? e.message : String(e)
    }
    this.#trashPort.postMessage(reply)
    Atomics.add(this.#flags, TRASH_SIGNAL, 1)
    Atomics.notify(this.#flags, TRASH_SIGNAL)
  }

  #stopped(why: unknown): void {
    if (this.#dead !== undefined) return
    const text = why instanceof Error ? why.message : String(why)
    this.#dead = new Error(`cairn: the vault core stopped (${text})`)
    logLine(`the vault core stopped: ${text}`)
    for (const p of this.#pending.values()) p.reject(this.#dead)
    this.#pending.clear()
  }
}

/** `undefined` when it is not waiting, or when this system cannot tell. */
function numberOfWaits(thread: number): string | undefined {
  try {
    const status = readFileSync(`/proc/self/task/${thread}/status`, 'utf8')
    if (/^State:\tR/m.test(status)) return undefined
    return /^voluntary_ctxt_switches:\t(\d+)$/m.exec(status)?.[1]
  } catch {
    return undefined
  }
}

/** A patch for the vault that is lost is dropped by the next thread, which has no
 *  vault open; what it says about the window is kept. */
function canDoWithout(root: string, { method, args }: Call): boolean {
  if (method === 'openVault') return args[0] !== root
  return FREE_OF_THE_VAULT.has(method) || method === 'saveUiState'
}

/** `ipcMain` and `native.mjs` want a Buffer over exactly its own memory. */
function asBuffer(u8: Uint8Array): Buffer {
  return Buffer.from(u8.buffer as ArrayBuffer, u8.byteOffset, u8.byteLength)
}

/* ── the client ───────────────────────────────────────────────────────────── */

class CoreClient {
  readonly #startThread: (epoch: number) => CoreThread
  readonly #onEvent: OnEvent
  readonly #onQuit: OnQuit
  readonly #hardCapMs: number
  readonly #oneWaitMs: number
  #thread: CoreThread
  /** They still wait for their disk. */
  readonly #givenUp = new Set<CoreThread>()
  #nextId = 1
  readonly #writes = new Set<Promise<unknown>>()
  #writeActivity = 0
  /** Goes up with every click on the close button and every answer of the page:
   *  only the newest counts. */
  #closeToken = 0
  /** The page was asked to flush and has not answered yet. */
  #pageIsAsked = false
  /** The threads are being ended, and no answer can stop that any more. */
  #isEnding = false
  #closeOk = false

  constructor(onEvent: OnEvent, onQuit: OnQuit, prefsPath: string | null, opts: StartOptions) {
    this.#onEvent = onEvent
    this.#onQuit = onQuit
    this.#hardCapMs = opts.closeHardCapMs ?? CLOSE_HARD_CAP_MS
    this.#oneWaitMs = opts.oneWaitMs ?? ONE_WAIT_MS
    const trashItem =
      opts.trashItem ?? (() => Promise.reject(new Error('there is no Trash in this process')))
    startAsking()
    this.#startThread = (epoch) => new CoreThread(prefsPath, epoch, onEvent, trashItem)
    this.#thread = this.#startThread(0)
  }

  get loading(): boolean {
    return this.#thread.loading
  }

  call(method: string, ...args: unknown[]): Promise<unknown> {
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    const call: Pending = { id: this.#nextId++, method, args, resolve, reject }
    this.#thread.send(call)
    if (FREE_OF_THE_VAULT.has(method)) void this.#getPastDeadDisk(call)
    if (!MUTATIONS.has(method)) return promise
    this.#writes.add(promise)
    this.#writeActivity += 1
    return promise.finally(() => {
      this.#writes.delete(promise)
      this.#writeActivity += 1
    })
  }

  /** Resolves once the vault to reopen is known and its open has begun, NOT when
   *  it is open: the page loads meanwhile, and `currentVault` answers "loading". */
  async reopenLastVault(): Promise<void> {
    const thread = this.#thread
    thread.loading = true
    let path: string | undefined
    try {
      path = (await this.call('startupVault')) as string | undefined
    } finally {
      if (path === undefined) thread.loading = false
    }
    if (path === undefined) return
    this.call('openVault', path).catch((e: unknown) => {
      thread.loading = false
      const why = e instanceof Error ? e.message : String(e)
      logLine(`could not reopen ${path}: ${why}`)
    })
  }

  /* ── a dead disk ────────────────────────────────────────────────────────── */

  /** A thread that is in a system call to a dead disk does not come back, and
   *  `call` would wait behind it for ever. The disk is asked first: a big import
   *  takes long, too, and must be left alone.
   *
   *  A disk that is alive can also have one file that never answers. Then the
   *  thread stays in one and the same wait, where long work goes from one to the
   *  next. A change is left alone even so: flushing a big file is one wait. */
  async #getPastDeadDisk(call: Pending): Promise<void> {
    for (;;) {
      await sleep(PATIENCE_MS, undefined, { ref: false })
      const thread = this.#thread
      if (!thread.waitsFor(call)) return
      const { atWork } = thread
      /* A disk may take its time to open a vault while nobody waits for more. */
      if (atWork === call) continue
      const root = atWork?.method === 'openVault' ? String(atWork.args[0]) : thread.root
      if (root === undefined) continue
      const isChange = atWork !== undefined && MUTATIONS.has(atWork.method)
      const isStuck = thread.msInOneWait() >= this.#oneWaitMs && !isChange
      const ms = atWork?.method === 'importEpub' ? IMPORT_ANSWER_MS : DISK_ANSWER_MS
      if (!isStuck && (await diskAnswers(root, ms))) continue
      const stillHeld = thread.waitsFor(call) && thread.atWork === atWork
      if (stillHeld) this.#giveUpThread(root)
    }
  }

  #giveUpThread(root: string): void {
    logLine(`the disk of ${root} does not answer; going on without that vault`)
    const old = this.#thread
    const left = old.takeCalls()
    this.#givenUp.add(old)
    void old.end().then(() => {
      this.#givenUp.delete(old)
      this.#thread.mayStartPrograms = this.#givenUp.size === 0
    })
    this.#thread = this.#startThread(old.epoch)
    this.#thread.mayStartPrograms = false
    /* Before the refusals: the page then keeps its unsaved text and stops saving. */
    this.#onEvent('nc://vault-lost', { path: root })
    const message = 'the disk does not answer'
    for (const call of left) {
      if (canDoWithout(root, call)) this.#thread.send(call)
      else call.reject(vaultError({ kind: 'io', path: root, code: 0, message }))
    }
  }

  /* ── the close handshake ────────────────────────────────────────────────── */

  /** True when the close must wait: the page has been asked to flush, and either
   *  `confirmClose` or the watchdog ends it. */
  beginClose(): boolean {
    if (this.#closeOk) return false
    if (this.#isEnding) return true
    const token = ++this.#closeToken
    this.#pageIsAsked = true
    this.#onEvent('nc://flush-and-close', { deadlineMs: CLOSE_DEADLINE_MS })
    const armedAt = performance.now()
    let quietSince = armedAt
    let seen = this.#writeActivity
    const timer = setInterval(() => {
      if (this.#closeToken !== token) {
        clearInterval(timer)
        return
      }
      const now = performance.now()
      if (this.#writeActivity !== seen || this.#writes.size > 0) {
        seen = this.#writeActivity
        quietSince = now
      }
      const quiet = now - quietSince >= CLOSE_DEADLINE_MS
      if (!quiet && now - armedAt < this.#hardCapMs) return
      clearInterval(timer)
      logLine(
        (quiet
          ? `the frontend did not answer flush-and-close within ${CLOSE_DEADLINE_MS} ms`
          : `a vault write was still in progress ${this.#hardCapMs} ms after flush-and-close`) +
          '; closing anyway and discarding whatever was unflushed'
      )
      void this.#quit(token)
    }, CLOSE_POLL_MS)
    return true
  }

  /** The page's answer. `ok: false` keeps the app open. */
  async confirmClose(ok: boolean, reason: string | null): Promise<void> {
    if (this.#isEnding) return
    const token = ++this.#closeToken
    const wasAsked = this.#pageIsAsked
    this.#pageIsAsked = false
    if (!ok) {
      logLine(`close cancelled by the frontend (${reason ?? 'no reason given'})`)
      return
    }
    if (this.#writes.size > 0) {
      /* The page waits for its saves before it says yes. A change that it did not
       * wait for must land all the same. Not what it saves from here on: a person
       * who goes on typing would hold up the close. */
      const haveEnded = await inTime(this.#hardCapMs, Promise.allSettled(this.#writes))
      if (this.#closeToken !== token) return
      if (!haveEnded) {
        logLine(
          `a vault write was still in progress ${this.#hardCapMs} ms after the frontend said yes` +
            '; closing anyway and discarding it'
        )
      } else if (wasAsked) {
        /* The window was open all the time, and there may be new text in it. A yes
         * that was not asked for is "Discard changes and quit". */
        this.beginClose()
        return
      }
    }
    await this.#quit(token)
  }

  async #quit(token: number): Promise<void> {
    const flushed = await inTime(LAST_FLUSH_MS, this.call('flushPrefs'))
    if (this.#closeToken !== token) return
    this.#isEnding = true
    if (!flushed) logLine('the vault core did not answer; state.json may be out of date')
    /* Only the end of a thread shows that nothing in it waits for a disk: the
     * watcher and the searches ask one without holding any call. */
    const threads = [this.#thread, ...this.#givenUp]
    const allEnded = Promise.all(threads.map((thread) => thread.end()))
    const ended = flushed && (await inTime(THREADS_END_MS, allEnded))
    this.#closeOk = true
    this.#onQuit(0, !ended)
  }
}

/** Whether `work` comes to an end within `ms`, good or bad. */
async function inTime(ms: number, work: Promise<unknown>): Promise<boolean> {
  const over = (): boolean => true
  return (await within(ms, work.then(over, over))) ?? false
}

let client: CoreClient | undefined

function core(): CoreClient {
  if (client === undefined) throw new Error('cairn: start() has not been called')
  return client
}

export function start(
  onEvent: OnEvent,
  onQuit: OnQuit,
  prefsPath: string | null,
  opts: StartOptions = {}
): void {
  if (client !== undefined) {
    throw new Error('cairn: start() was called twice; there is one vault core per process')
  }
  client = new CoreClient(onEvent, onQuit, prefsPath, opts)
}

export const beginClose = (): boolean => core().beginClose()
export const confirmClose = (ok: boolean, reason: string | null): Promise<void> =>
  core().confirmClose(ok, reason)

export const startupOpen = (): Promise<void> => core().reopenLastVault()

export async function currentVault(): Promise<VaultState> {
  if (core().loading) return { state: 'loading' }
  return (await core().call('currentVault')) as VaultState
}

type Method = (...args: unknown[]) => Promise<unknown>
const forward =
  (method: string): Method =>
  (...args) =>
    core().call(method, ...args)

export const openVault = forward('openVault')
export const recentVaults = forward('recentVaults')
export const rescanAll = forward('rescanAll')
export const forgetVault = forward('forgetVault')
export const treeSnapshot = forward('treeSnapshot')
export const setSort = forward('setSort')
export const secretNotes = forward('secretNotes')
export const readNote = forward('readNote')
export const readEpub = forward('readEpub')
export const readFile = forward('readFile')
export const writeNote = forward('writeNote')
export const createNote = forward('createNote')
export const createFolder = forward('createFolder')
export const importEpub = forward('importEpub')
export const renameEntry = forward('renameEntry')
export const deleteEntry = forward('deleteEntry')
export const moveEntry = forward('moveEntry')
export const searchStart = forward('searchStart')
export const searchExpand = forward('searchExpand')
export const searchCancel = forward('searchCancel')
export const saveUiState = (patch: UiPatch): Promise<unknown> => core().call('saveUiState', patch)
export const revealInOs = forward('revealInOs')
