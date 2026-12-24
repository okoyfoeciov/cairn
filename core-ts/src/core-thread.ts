/* The thread of the vault core, as the main process sees it: the calls that it has
 * not answered yet, and whether it is held by a disk. */

import { readFileSync } from 'node:fs'
import { MessageChannel } from 'node:worker_threads'
import type { Worker } from 'node:worker_threads'

import type { VaultInfo } from '../../src/ipc-types.ts'
import { probeDir } from './disk-probe.ts'
import { errorText } from './error.ts'
import type { VaultErrorWire } from './error.ts'
import { log } from './log.ts'
import {
  AT_WORK,
  LOADING,
  NO_PROGRAMS,
  OS_THREAD,
  SHARED_BYTES,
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
import { startThread } from './thread-source.ts'
import type { ThreadSource } from './thread-source.ts'

/** How long a vault folder on a dead disk may delay the list of vaults. */
const DIR_PROBE_MS = 300
const DIR_PROBE_AGAIN_MS = 1_000

/** A bar of the page shows it. */
export const STOPPED = 'the vault core stopped'

/** `electron-shell/native.mjs` looks for this in front of a §1.5 error. */
const VAULT_ERROR = 'cairn.VaultError:'

export type OnEvent = (event: string, payload: unknown) => void
export type TrashItem = (abs: string) => Promise<void>

/** A call without an answer. */
export interface Pending extends Call {
  resolve: (value: unknown) => void
  reject: (e: Error) => void
}

export const vaultError = (wire: VaultErrorWire): Error =>
  new Error(VAULT_ERROR + JSON.stringify(wire))

/** What all the threads of one client have in common. */
export interface ThreadSetup {
  prefsPath: string | null
  coreThread: ThreadSource
  searchThread: ThreadSource
  onEvent: OnEvent
  trashItem: TrashItem
  trashLimitMs: number
  /** It ended although nobody asked it to. Its calls are still there. */
  onStopped: (thread: CoreThread) => void
}

export class CoreThread {
  /** The vault it has open, or had last. */
  root: string | undefined
  /** The number of the last vault or tree that it told about. */
  epoch: number
  /** It has started, and could do its work. */
  hasAnswered = false
  readonly #setup: ThreadSetup
  readonly #worker: Worker
  readonly #shared = new SharedArrayBuffer(SHARED_BYTES)
  readonly #flags = new Int32Array(this.#shared)
  readonly #pending = new Map<number, Pending>()
  readonly #trashPort: MessageChannel['port1']
  #dead: Error | undefined
  #wait: { number: string; since: number } | undefined

  constructor(epoch: number, setup: ThreadSetup) {
    this.epoch = epoch
    this.#setup = setup
    const { port1, port2 } = new MessageChannel()
    this.#trashPort = port1
    port1.unref()
    const { prefsPath, coreThread, searchThread, trashLimitMs } = setup
    const workerData: CoreInit = {
      prefsPath,
      epoch,
      shared: this.#shared,
      trashPort: port2,
      searchThread,
      trashLimitMs,
    }
    this.#worker = startThread(coreThread, {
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
      this.#setup.onEvent(m.event, m.payload)
    } else if ('trash' in m) void this.#trash(m)
    else if ('probe' in m) void this.#probe(m)
    else this.#answered(m)
  }

  async #probe({ probe, request, again }: ProbeRequest): Promise<void> {
    const ms = again ? DIR_PROBE_AGAIN_MS : DIR_PROBE_MS
    const reply: ProbeReply = { request, found: await probeDir(probe, ms) }
    this.#post(reply)
  }

  #post(message: ToCore): void {
    this.#worker.postMessage(message)
  }

  #answered(r: Reply): void {
    this.hasAnswered = true
    const p = this.#settle(r.id)
    if (p === undefined) return
    if (r.ok) p.resolve(r.value instanceof Uint8Array ? asBuffer(r.value) : r.value)
    else if (r.vault !== undefined) p.reject(vaultError(r.vault))
    else p.reject(Object.assign(new Error(r.message), r.code && { code: r.code }))
  }

  async #trash({ trash, request }: TrashRequest): Promise<void> {
    const reply: TrashReply = { request, error: null }
    try {
      await this.#setup.trashItem(trash)
    } catch (e) {
      reply.error = errorText(e)
    }
    this.#trashPort.postMessage(reply)
    Atomics.add(this.#flags, TRASH_SIGNAL, 1)
    Atomics.notify(this.#flags, TRASH_SIGNAL)
  }

  #stopped(why: unknown): void {
    if (this.#dead !== undefined) return
    this.#dead = vaultError({ kind: 'io', path: this.root ?? '', code: 0, message: STOPPED })
    log(`${STOPPED}: ${errorText(why)}`)
    this.#setup.onStopped(this)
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

/** `ipcMain` and `native.mjs` want a Buffer over exactly its own memory. */
function asBuffer(u8: Uint8Array): Buffer {
  return Buffer.from(u8.buffer as ArrayBuffer, u8.byteOffset, u8.byteLength)
}
