/* The main process's half of the vault core: sends each call to the core's
 * thread and owns the close handshake (CONTRACT §1.6), which must keep working
 * when that thread is stuck on a dead disk. */

import { MessageChannel, Worker } from 'node:worker_threads'

import type { UiPatch, VaultState } from '../../src/ipc.d'
import { LOADING, SHARED_BYTES, siblingUrl, TRASH_SIGNAL } from './protocol.ts'
import type { CoreInit, FromCore, Reply, TrashReply, TrashRequest } from './protocol.ts'

/** How long the page has to answer "flush and close" while nothing is being
 *  written. */
export const CLOSE_DEADLINE_MS = 2_000
/** The end even if writes keep going. */
export const CLOSE_HARD_CAP_MS = 15_000
const CLOSE_POLL_MS = 50
/** How long the last `state.json` write may take. */
const LAST_FLUSH_MS = 500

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

export interface StartOptions {
  /** macOS's trash. Electron's `shell.trashItem` in the app. */
  trashItem?: (abs: string) => Promise<void>
  closeHardCapMs?: number
}

type OnEvent = (event: string, payload: unknown) => void
/** `stuck`: the core's thread did not answer, so an orderly exit, which waits
 *  for every thread, could hang for as long as the disk does. */
type OnQuit = (code: number, stuck: boolean) => void

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (e: Error) => void
}

const logLine = (text: string): void => console.error(`cairn: ${text}`)

class CoreClient {
  readonly #worker: Worker
  readonly #shared = new SharedArrayBuffer(SHARED_BYTES)
  readonly #flags = new Int32Array(this.#shared)
  readonly #pending = new Map<number, Pending>()
  readonly #onEvent: OnEvent
  readonly #onQuit: OnQuit
  readonly #trashItem: (abs: string) => Promise<void>
  readonly #hardCapMs: number
  readonly #trashPort: MessageChannel['port1']
  #nextId = 1
  #dead: Error | undefined
  #writesInFlight = 0
  #writeActivity = 0
  #closeToken = 0
  #closeOk = false

  constructor(onEvent: OnEvent, onQuit: OnQuit, prefsPath: string | null, opts: StartOptions) {
    this.#onEvent = onEvent
    this.#onQuit = onQuit
    this.#hardCapMs = opts.closeHardCapMs ?? CLOSE_HARD_CAP_MS
    this.#trashItem =
      opts.trashItem ?? (() => Promise.reject(new Error('there is no Trash in this process')))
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

  call(method: string, ...args: unknown[]): Promise<unknown> {
    if (this.#dead !== undefined) return Promise.reject(this.#dead)
    const id = this.#nextId++
    const writes = MUTATIONS.has(method)
    if (writes) this.#writeMoved(+1)
    return new Promise<unknown>((resolve, reject) => {
      if (this.#pending.size === 0) this.#worker.ref()
      this.#pending.set(id, { method, resolve, reject })
      try {
        this.#worker.postMessage({ id, method, args })
      } catch (e) {
        this.#settle(id)
        reject(e as Error)
      }
    }).finally(() => {
      if (writes) this.#writeMoved(-1)
    })
  }

  get loading(): boolean {
    return Atomics.load(this.#flags, LOADING) === 1
  }

  /** Starts opening `path` and returns at once. "Loading" from this moment, not
   *  from when the core's thread gets to it. */
  openInBackground(path: string): void {
    Atomics.store(this.#flags, LOADING, 1)
    this.call('openVault', path).catch((e: unknown) => {
      Atomics.store(this.#flags, LOADING, 0)
      const why = e instanceof Error ? e.message : String(e)
      logLine(`could not reopen ${path}: ${why}`)
    })
  }

  #writeMoved(by: 1 | -1): void {
    this.#writesInFlight += by
    this.#writeActivity += 1
  }

  #settle(id: number): Pending | undefined {
    const p = this.#pending.get(id)
    this.#pending.delete(id)
    if (this.#pending.size === 0) this.#worker.unref()
    return p
  }

  #receive(m: FromCore): void {
    if ('event' in m) this.#onEvent(m.event, m.payload)
    else if ('trash' in m) void this.#trash(m)
    else this.#answered(m)
  }

  #answered(r: Reply): void {
    const p = this.#settle(r.id)
    if (p === undefined) return
    if (r.ok) p.resolve(r.value instanceof Uint8Array ? asBuffer(r.value) : r.value)
    else if (r.vault !== undefined) p.reject(new Error(VAULT_ERROR + JSON.stringify(r.vault)))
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
    await this.#quit()
  }

  async #quit(): Promise<void> {
    const flushed = await this.#flushPrefsInTime()
    this.#closeOk = true
    if (!flushed) logLine('the vault core did not answer; state.json may be out of date')
    this.#onQuit(0, !flushed)
  }

  async #flushPrefsInTime(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<boolean>((done) => {
      timer = setTimeout(() => done(false), LAST_FLUSH_MS)
    })
    const flush = this.call('flushPrefs').then(
      () => true,
      () => true
    )
    try {
      return await Promise.race([flush, late])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** `ipcMain` and `native.mjs` want a Buffer over exactly its own memory. */
function asBuffer(u8: Uint8Array): Buffer {
  return Buffer.from(u8.buffer as ArrayBuffer, u8.byteOffset, u8.byteLength)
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

/** Resolves once the vault to reopen is known and its open has begun, NOT when it
 *  is open: the page loads meanwhile, and `currentVault` answers "loading". */
export async function startupOpen(): Promise<void> {
  const path = (await core().call('startupVault')) as string | undefined
  if (path !== undefined) core().openInBackground(path)
}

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
