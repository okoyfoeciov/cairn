/* The main process's half of the vault core: sends each call to the core's
 * thread, starts another one when a dead disk holds that, and owns the close
 * handshake (CONTRACT §1.6), which must work even then. */

import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import type { UiPatch, VaultState } from '../../src/ipc-types.ts'
import { CoreThread, STOPPED, vaultError } from './core-thread.ts'
import type { OnEvent, Pending, ThreadSetup, TrashItem } from './core-thread.ts'
import { diskAnswers, startAsking, within } from './disk-probe.ts'
import { errorText } from './error.ts'
import { log } from './log.ts'
import type { Call } from './protocol.ts'
import { threadSource } from './thread-source.ts'

/** How long the page has to answer "flush and close" while nothing is being
 *  written. */
export const CLOSE_DEADLINE_MS = 2_000
/** The end even if writes keep going. */
const CLOSE_HARD_CAP_MS = 15_000
const CLOSE_POLL_MS = 50
/** Nobody has run for that long: the computer slept or had no time for this app, so
 *  the page had none either. */
const STOOD_STILL_MS = 500
/** How long the last `state.json` write may take, which first waits for what the
 *  core is doing. On a disk that answers it gets the time that the close has left. */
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
/** And during any other change: a network disk that wakes up, or is busy with the
 *  flush of a note, keeps every question waiting. */
const CHANGE_ANSWER_MS = 8_000
/** How long the core may wait for one answer, of a disk that is alive, while the
 *  user wants to get to another vault. A disk may have to start turning first. */
const ONE_WAIT_MS = 15_000
const TRASH_LIMIT_MS = 60_000

/** A core that keeps ending is not started for ever. */
const MAX_RESTARTS = 3
const RESTARTS_WITHIN_MS = 60_000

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

/** A patch for the vault that is lost is dropped by the next thread, which has no
 *  vault open; what it says about the window is kept. */
function canDoWithout(root: string | undefined, { method, args }: Call): boolean {
  if (method === 'openVault') return args[0] !== root
  return FREE_OF_THE_VAULT.has(method) || method === 'saveUiState'
}

/** How long the disk may take to say that it is alive. */
function answerMs(atWork: Call | undefined): number {
  if (atWork?.method === 'importEpub') return IMPORT_ANSWER_MS
  return isChange(atWork) ? CHANGE_ANSWER_MS : DISK_ANSWER_MS
}

const isChange = (call: Call | undefined): boolean =>
  call !== undefined && MUTATIONS.has(call.method)

/** The vault that a thread has open, or was just opening. */
function vaultOf({ atWork, root }: CoreThread): string | undefined {
  return atWork?.method === 'openVault' ? String(atWork.args[0]) : root
}

export interface StartOptions {
  /** macOS's trash. Electron's `shell.trashItem` in the app. */
  trashItem?: TrashItem
  closeHardCapMs?: number
  /** Whether the main process holds unsaved text of a page that is still there.
   *  Then a page that does not answer gets all the time of `closeHardCapMs`. */
  held?: () => boolean
  oneWaitMs?: number
  /** How long one delete may wait for the system trash. */
  trashLimitMs?: number
}

/** `stuck`: a thread did not end, so an orderly exit, which waits for every
 *  thread, could hang for as long as a dead disk does. */
type OnQuit = (code: number, stuck: boolean) => void

class CoreClient {
  readonly #startThread: (epoch: number) => CoreThread
  readonly #onEvent: OnEvent
  readonly #onQuit: OnQuit
  readonly #hardCapMs: number
  readonly #held: () => boolean
  readonly #oneWaitMs: number
  /** Where `state.json` is. */
  readonly #prefsDir: string | undefined
  #thread: CoreThread
  /** They still wait for their disk. */
  readonly #givenUp = new Set<CoreThread>()
  /** When a thread took the place of one that had ended. */
  #restarts: number[] = []
  #nextId = 1
  readonly #writes = new Set<Promise<unknown>>()
  #writeActivity = 0
  /** Goes up with every click on the close button and every answer of the page:
   *  only the newest counts. */
  #closeToken = 0
  /** The page was asked to flush and has not answered yet. */
  #pageIsAsked = false
  /** Asked once more because of what was typed during a slow last write. Only once, or
   *  somebody who types could never quit. */
  #wasAskedForMore = false
  /** The threads are being ended, and no answer can stop that any more. */
  #isEnding = false
  #closeOk = false

  constructor(onEvent: OnEvent, onQuit: OnQuit, prefsPath: string | null, opts: StartOptions) {
    this.#onEvent = onEvent
    this.#onQuit = onQuit
    this.#hardCapMs = opts.closeHardCapMs ?? CLOSE_HARD_CAP_MS
    this.#held = opts.held ?? (() => false)
    this.#oneWaitMs = opts.oneWaitMs ?? ONE_WAIT_MS
    this.#prefsDir = prefsPath === null ? undefined : dirname(prefsPath)
    const trashItem =
      opts.trashItem ?? (() => Promise.reject(new Error('there is no Trash in this process')))
    startAsking()
    const setup: ThreadSetup = {
      prefsPath,
      coreThread: threadSource('worker', import.meta.url),
      searchThread: threadSource('search-worker', import.meta.url),
      onEvent,
      trashItem,
      trashLimitMs: opts.trashLimitMs ?? TRASH_LIMIT_MS,
      onStopped: (thread) => this.#threadStopped(thread),
    }
    this.#startThread = (epoch) => new CoreThread(epoch, setup)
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
      log(`could not reopen ${path}: ${errorText(e)}`)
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
      const root = vaultOf(thread)
      if (root === undefined) continue
      const isStuck = thread.msInOneWait() >= this.#oneWaitMs && !isChange(atWork)
      if (!isStuck && (await diskAnswers(root, answerMs(atWork)))) continue
      const stillHeld = thread.waitsFor(call) && thread.atWork === atWork
      if (stillHeld) this.#giveUpThread(root)
    }
  }

  #giveUpThread(root: string): void {
    log(`the disk of ${root} does not answer; going on without that vault`)
    const old = this.#thread
    this.#givenUp.add(old)
    void old.end().then(() => {
      this.#givenUp.delete(old)
      this.#thread.mayStartPrograms = this.#givenUp.size === 0
    })
    this.#goOnWithout(old, root, 'the disk does not answer')
  }

  /** The thread ended: there was no memory left, or a fault in a program. Without
   *  another one nothing is saved any more until the app is started again. */
  #threadStopped(old: CoreThread): void {
    const root = vaultOf(old)
    const now = performance.now()
    this.#restarts = this.#restarts.filter((at) => now - at < RESTARTS_WITHIN_MS)
    /* One that never answered cannot start here, and the next one could not. */
    if (old.hasAnswered && this.#restarts.length < MAX_RESTARTS) {
      this.#restarts.push(now)
      this.#goOnWithout(old, root, STOPPED)
      return
    }
    for (const call of old.takeCalls()) call.reject(vaultLost(root, STOPPED))
  }

  /** Another thread takes the place of `old`, whose vault is lost. */
  #goOnWithout(old: CoreThread, root: string | undefined, why: string): void {
    const left = old.takeCalls()
    this.#thread = this.#startThread(old.epoch)
    this.#thread.mayStartPrograms = this.#givenUp.size === 0
    /* Before the refusals: the page then keeps its unsaved text and stops saving. */
    if (root !== undefined) this.#onEvent('nc://vault-lost', { path: root })
    for (const call of left) {
      if (canDoWithout(root, call)) this.#thread.send(call)
      else call.reject(vaultLost(root, why))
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
    let armedAt = performance.now()
    let quietSince = armedAt
    let lookedAt = armedAt
    let seen = this.#writeActivity
    const timer = setInterval(() => {
      if (this.#closeToken !== token) {
        clearInterval(timer)
        return
      }
      const now = performance.now()
      const gap = now - lookedAt
      lookedAt = now
      if (gap > STOOD_STILL_MS) {
        armedAt += gap
        quietSince += gap
      }
      if (this.#writeActivity !== seen || this.#writes.size > 0) {
        seen = this.#writeActivity
        quietSince = now
      }
      const quiet = now - quietSince >= CLOSE_DEADLINE_MS && !this.#held()
      if (!quiet && now - armedAt < this.#hardCapMs) return
      clearInterval(timer)
      const ms = quiet ? CLOSE_DEADLINE_MS : this.#hardCapMs
      log(
        (this.#writes.size === 0
          ? `the frontend did not answer flush-and-close within ${ms} ms`
          : `a vault write was still in progress ${ms} ms after flush-and-close`) +
          '; closing anyway and discarding whatever was unflushed'
      )
      void this.#quit(token, armedAt + this.#hardCapMs, false)
    }, CLOSE_POLL_MS)
    return true
  }

  /** The page's answer. `ok: false` keeps the app open. */
  async confirmClose(ok: boolean, reason: string | null): Promise<void> {
    if (this.#isEnding) return
    const token = ++this.#closeToken
    const end = performance.now() + this.#hardCapMs
    const wasAsked = this.#pageIsAsked
    this.#pageIsAsked = false
    if (!ok) {
      this.#wasAskedForMore = false
      log(`close cancelled by the frontend (${reason ?? 'no reason given'})`)
      return
    }
    if (this.#writes.size > 0) {
      /* The page waits for its saves before it says yes. A change that it did not
       * wait for must land all the same. Not what it saves from here on: a person
       * who goes on typing would hold up the close. */
      const haveEnded = await inTime(this.#hardCapMs, Promise.allSettled(this.#writes))
      if (this.#closeToken !== token) return
      if (!haveEnded) {
        log(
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
    await this.#quit(token, end, wasAsked)
  }

  /** `end`: when the close is over in any case. */
  async #quit(token: number, end: number, wasAsked: boolean): Promise<void> {
    const from = performance.now()
    const flushed = await this.#flushPrefs(end)
    if (this.#closeToken !== token) return
    const isLate = flushed && performance.now() - from > LAST_FLUSH_MS
    const hasNewText = this.#held() || this.#writes.size > 0
    if (isLate && hasNewText && wasAsked && !this.#wasAskedForMore) {
      this.#wasAskedForMore = true
      this.beginClose()
      return
    }
    this.#isEnding = true
    if (!flushed) log('the vault core did not answer; state.json may be out of date')
    /* Only the end of a thread shows that nothing in it waits for a disk: the
     * watcher and the searches ask one without holding any call. */
    const threads = [this.#thread, ...this.#givenUp]
    const allEnded = Promise.all(threads.map((thread) => thread.end()))
    const ended = flushed && (await inTime(THREADS_END_MS, allEnded))
    this.#closeOk = true
    this.#onQuit(0, !ended)
  }

  /** Whether the core did it in time. The disks are asked soon enough that a dead one
   *  costs no more than `LAST_FLUSH_MS`. */
  async #flushPrefs(end: number): Promise<boolean> {
    const flush = this.call('flushPrefs')
    const half = LAST_FLUSH_MS / 2
    if (await inTime(half, flush)) return true
    const answers = this.#disksAnswer(half)
    if (await inTime(half, flush)) return true
    return (await answers) && inTime(Math.max(end - performance.now(), 0), flush)
  }

  /** The vault's, which may hold up the core, and that of `state.json`. */
  async #disksAnswer(ms: number): Promise<boolean> {
    const paths = [vaultOf(this.#thread), this.#prefsDir].filter((path) => path !== undefined)
    const answers = await Promise.all(paths.map((path) => diskAnswers(path, ms)))
    return answers.every(Boolean)
  }
}

const vaultLost = (root: string | undefined, message: string): Error =>
  vaultError({ kind: 'io', path: root ?? '', code: 0, message })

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
export const lookAgain = forward('lookAgain')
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
