/* The main process's half of the vault core: sends each call to the core's
 * thread, starts another one when a dead disk holds that, and owns the close
 * handshake (CONTRACT §1.6), which must work even then. */

import { setTimeout as sleep } from 'node:timers/promises'
import { MessageChannel, Worker } from 'node:worker_threads'

import type { UiPatch, VaultInfo, VaultState } from '../../src/ipc.d'
import { diskAnswers, within } from './disk-probe.ts'
import type { VaultErrorWire } from './error.ts'
import { AT_WORK, LOADING, SHARED_BYTES, siblingUrl, TRASH_SIGNAL } from './protocol.ts'
import type { Call, CoreInit, FromCore, Reply, TrashReply, TrashRequest } from './protocol.ts'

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
/** A disk that says nothing for this long is dead. A network disk that is busy
 *  with a big import still answers in time. */
const DISK_ANSWER_MS = 2_000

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
  readonly #worker: Worker
  readonly #shared = new SharedArrayBuffer(SHARED_BYTES)
  readonly #flags = new Int32Array(this.#shared)
  readonly #pending = new Map<number, Pending>()
  readonly #onEvent: OnEvent
  readonly #trashItem: TrashItem
  readonly #trashPort: MessageChannel['port1']
  #dead: Error | undefined

  constructor(prefsPath: string | null, onEvent: OnEvent, trashItem: TrashItem) {
    this.#onEvent = onEvent
    this.#trashItem = trashItem
    const { port1, port2 } = new MessageChannel()
    this.#trashPort = port1
    port1.unref()
    const workerData: CoreInit = { prefsPath, shared: this.#shared, trashPort: port2 }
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

  get atWork(): Pending | undefined {
    return this.#pending.get(Atomics.load(this.#flags, AT_WORK))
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
      this.#worker.postMessage({ id, method, args })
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

  /** Ends it, and returns the calls that are left without an answer. */
  giveUp(): Pending[] {
    const left = [...this.#pending.values()]
    this.#pending.clear()
    void this.end()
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
      if (m.event === 'nc://vault-opened') this.root = (m.payload as VaultInfo).root
      this.#onEvent(m.event, m.payload)
    } else if ('trash' in m) void this.#trash(m)
    else this.#answered(m)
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
  readonly #startThread: () => CoreThread
  readonly #onEvent: OnEvent
  readonly #onQuit: OnQuit
  readonly #hardCapMs: number
  #thread: CoreThread
  /** They may still wait for their disk. */
  readonly #givenUp: CoreThread[] = []
  #nextId = 1
  #writesInFlight = 0
  #writeActivity = 0
  #closeToken = 0
  #closeOk = false

  constructor(onEvent: OnEvent, onQuit: OnQuit, prefsPath: string | null, opts: StartOptions) {
    this.#onEvent = onEvent
    this.#onQuit = onQuit
    this.#hardCapMs = opts.closeHardCapMs ?? CLOSE_HARD_CAP_MS
    const trashItem =
      opts.trashItem ?? (() => Promise.reject(new Error('there is no Trash in this process')))
    this.#startThread = () => new CoreThread(prefsPath, onEvent, trashItem)
    this.#thread = this.#startThread()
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
    this.#writeMoved(+1)
    return promise.finally(() => this.#writeMoved(-1))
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
   *  takes long, too, and must be left alone. */
  async #getPastDeadDisk(call: Pending): Promise<void> {
    for (;;) {
      await sleep(PATIENCE_MS, undefined, { ref: false })
      const thread = this.#thread
      if (!thread.waitsFor(call)) return
      const { atWork } = thread
      /* A disk may take its time to open a vault while nobody waits for more. */
      if (atWork === call) continue
      const root = atWork?.method === 'openVault' ? String(atWork.args[0]) : thread.root
      if (root === undefined || (await diskAnswers(root, DISK_ANSWER_MS))) continue
      const stillHeld = thread.waitsFor(call) && thread.atWork === atWork
      if (stillHeld) this.#giveUpThread(root)
    }
  }

  #giveUpThread(root: string): void {
    logLine(`the disk of ${root} does not answer; going on without that vault`)
    const left = this.#thread.giveUp()
    this.#givenUp.push(this.#thread)
    this.#thread = this.#startThread()
    /* Before the refusals: the page then keeps its unsaved text and stops saving. */
    this.#onEvent('nc://vault-lost', { path: root })
    const message = 'the disk does not answer'
    for (const call of left) {
      if (canDoWithout(root, call)) this.#thread.send(call)
      else call.reject(vaultError({ kind: 'io', path: root, code: 0, message }))
    }
  }

  #writeMoved(by: 1 | -1): void {
    this.#writesInFlight += by
    this.#writeActivity += 1
  }

  /* ── the close handshake ────────────────────────────────────────────────── */

  /** True when the close must wait: the page has been asked to flush, and either
   *  `confirmClose` or the watchdog ends it. */
  beginClose(): boolean {
    if (this.#closeOk) return false
    const token = ++this.#closeToken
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
      if (this.#writeActivity !== seen || this.#writesInFlight > 0) {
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
      void this.#quit()
    }, CLOSE_POLL_MS)
    return true
  }

  /** The page's answer. `ok: false` keeps the app open. */
  async confirmClose(ok: boolean, reason: string | null): Promise<void> {
    this.#closeToken += 1
    if (!ok) {
      logLine(`close cancelled by the frontend (${reason ?? 'no reason given'})`)
      return
    }
    await this.#writesEnded()
    await this.#quit()
  }

  /** The page waits for its saves before it says yes. One that it did not wait
   *  for must land all the same. */
  async #writesEnded(): Promise<void> {
    const end = performance.now() + this.#hardCapMs
    while (this.#writesInFlight > 0 && performance.now() < end) await sleep(CLOSE_POLL_MS)
  }

  async #quit(): Promise<void> {
    const flushed = await inTime(LAST_FLUSH_MS, this.call('flushPrefs'))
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
