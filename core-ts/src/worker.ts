/* The thread the vault core runs in: takes one call at a time, checks its
 * arguments, answers it. A call that waits for something lets the next one in. */

import { readlinkSync } from 'node:fs'
import { basename } from 'node:path'
import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads'

import type { UiPatch } from '../../src/ipc-types.ts'
import { Core } from './core.ts'
import type { DirProbe } from './disk-probe.ts'
import { VaultError } from './error.ts'
import { log } from './log.ts'
import { parseUiPatch } from './prefs.ts'
import { AT_WORK, LOADING, NO_PROGRAMS, OS_THREAD, TRASH_SIGNAL } from './protocol.ts'
import type { Call, CoreInit, FromCore, ProbeReply, ToCore, TrashReply } from './protocol.ts'
import { Search } from './search.ts'
import { trashOnLinux } from './trash.ts'

/* Electron makes a `.asar` file look like a folder to `fs`. In a vault it is an
 * attachment like any other. */
;(process as { noAsar?: boolean }).noAsar = true

const port = parentPort
if (port === null) throw new Error('cairn: the vault core only runs as a worker thread')
const init = workerData as CoreInit
const shared = new Int32Array(init.shared)

const post = (message: FromCore, transfer: ArrayBuffer[] = []): void => {
  port.postMessage(message, transfer)
}

/** How long one delete may wait for the system trash. */
const TRASH_TIMEOUT_MS = 60_000
let trashRequests = 0

/** macOS: only the main process can reach the system trash. Sleeping here keeps
 *  the delete one uninterrupted command, like every other. */
function trashInMain(abs: string): void {
  const request = ++trashRequests
  const deadline = performance.now() + TRASH_TIMEOUT_MS
  let seen = Atomics.load(shared, TRASH_SIGNAL)
  post({ trash: abs, request })
  for (;;) {
    const answered = receiveMessageOnPort(init.trashPort)?.message as TrashReply | undefined
    if (answered?.request === request) {
      if (answered.error !== null) throw new Error(answered.error)
      return
    }
    if (answered !== undefined) continue
    const left = deadline - performance.now()
    if (left <= 0) throw new Error('the Trash did not answer')
    Atomics.wait(shared, TRASH_SIGNAL, seen, left)
    seen = Atomics.load(shared, TRASH_SIGNAL)
  }
}

if (process.platform === 'linux') {
  Atomics.store(shared, OS_THREAD, Number(basename(readlinkSync('/proc/thread-self'))))
}

const probes = new Map<number, (found: DirProbe) => void>()
let lastProbe = 0

function probeInMain(path: string, again = false): Promise<DirProbe> {
  const { promise, resolve } = Promise.withResolvers<DirProbe>()
  const request = ++lastProbe
  probes.set(request, resolve)
  post({ probe: path, request, again })
  return promise
}

const core = new Core(
  {
    emit: (event, payload) => post({ event, payload }),
    trash: process.platform === 'darwin' ? trashInMain : trashOnLinux,
    setLoading: (on) => Atomics.store(shared, LOADING, on ? 1 : 0),
    probeDir: probeInMain,
    mayStartPrograms: () => Atomics.load(shared, NO_PROGRAMS) === 0,
  },
  init.prefsPath,
  new Search({ source: init.searchThread }),
  init.epoch
)

/* ── arguments ────────────────────────────────────────────────────────────── */

/* They come from the page, so nothing is assumed about them. */

class BadArgument extends Error {}

const string = (v: unknown): string => {
  if (typeof v !== 'string') throw new BadArgument('expected a string')
  /* Half an emoji cannot be stored: the disk would hold U+FFFD and the name
   * asked for would never be found again. */
  return v.toWellFormed()
}
const stringOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : string(v))
const boolean = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new BadArgument('expected true or false')
  return v
}
const natural = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
    throw new BadArgument('expected a whole number that is not negative')
  }
  return v
}
const bytes = (v: unknown): Uint8Array => {
  if (!(v instanceof Uint8Array)) throw new BadArgument('expected bytes')
  return v
}
/** `null` is "save anyway". A MISSING value is refused: a conflict check that
 *  turns itself off when a number gets lost is no check. */
const baseMtime = (v: unknown): number | null => {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new BadArgument('expected a timestamp in milliseconds, or null')
  }
  return Math.trunc(v)
}

/* ── the commands ─────────────────────────────────────────────────────────── */

type Args = readonly unknown[]

const COMMANDS: Record<string, (a: Args) => unknown> = {
  startupVault: () => core.startupVault(),
  openVault: ([path]) => core.openVault(string(path)),
  currentVault: () => core.currentVault(),
  recentVaults: () => core.recentVaults(),
  rescanAll: () => core.rescanAll(),
  forgetVault: ([root]) => core.forgetVault(string(root)),

  treeSnapshot: () => core.treeSnapshot(),
  setSort: ([sort]) => core.setSort(natural(sort)),
  secretNotes: () => core.secretNotes(),

  readNote: ([path, claimOpen]) => core.readNote(string(path), boolean(claimOpen ?? true)),
  readEpub: ([path]) => core.readEpub(string(path)),
  readFile: ([path, maxBytes]) => core.readFile(string(path), natural(maxBytes)),

  writeNote: ([path, body, flags, base, create]) =>
    core.writeNote(
      {
        rel: string(path),
        flags: natural(flags),
        baseMtimeMs: baseMtime(base),
        create: boolean(create),
      },
      bytes(body)
    ),
  createNote: ([parent, name]) => core.createNote(string(parent), stringOrNull(name)),
  createFolder: ([parent, name]) => core.createFolder(string(parent), stringOrNull(name)),
  importEpub: ([source, parent]) => core.importEpub(string(source), string(parent)),
  renameEntry: ([path, newName]) => core.renameEntry(string(path), string(newName)),
  deleteEntry: ([path, permanent]) => core.deleteEntry(string(path), boolean(permanent)),
  moveEntry: ([path, destParent]) => core.moveEntry(string(path), string(destParent)),

  searchStart: ([query, generation, channel]) =>
    core.searchStart(string(query), natural(generation), string(channel)),
  searchExpand: ([query, rel]) => core.searchExpand(string(query), string(rel)),
  searchCancel: ([generation]) => core.searchCancel(natural(generation)),

  saveUiState: ([patch]) => core.saveUiState(uiPatch(patch)),
  flushPrefs: () => core.flushPrefs(),
  revealInOs: ([path]) => core.revealInOs(string(path)),
}

function uiPatch(v: unknown): UiPatch {
  const patch = parseUiPatch(v)
  if (typeof patch === 'string') throw new BadArgument(`malformed UI patch: ${patch}`)
  return patch
}

function answer(id: number, value: unknown): void {
  /* Moved, not copied: a book can be 256 MB. */
  const transfer = value instanceof Uint8Array ? [value.buffer as ArrayBuffer] : []
  post({ id, ok: true, value }, transfer)
}

function refuse(id: number, method: string, e: unknown): void {
  if (e instanceof VaultError) {
    post({ id, ok: false, vault: e.wire, message: e.message })
    return
  }
  if (e instanceof BadArgument) {
    post({ id, ok: false, code: 'InvalidArg', message: `cairn: ${method}: ${e.message}` })
    return
  }
  const what = e instanceof Error ? (e.stack ?? e.message) : String(e)
  post({ id, ok: false, message: `cairn: ${method}: ${what}` })
}

port.on('message', (message: ToCore) => {
  if ('method' in message) take(message)
  else heard(message)
})

function heard({ request, found }: ProbeReply): void {
  probes.get(request)?.(found)
  probes.delete(request)
}

function take({ id, method, args }: Call): void {
  const run = Object.hasOwn(COMMANDS, method) ? COMMANDS[method] : undefined
  Atomics.store(shared, AT_WORK, id)
  try {
    if (run === undefined) throw new BadArgument('there is no such command')
    const result = run(args)
    /* Answered at once when it can be: a promise would let an event raised by
     * the next message overtake this answer. */
    if (result instanceof Promise) {
      result.then(
        (value) => answer(id, value),
        (e: unknown) => refuse(id, method, e)
      )
    } else {
      answer(id, result)
    }
  } catch (e) {
    refuse(id, method, e)
  } finally {
    Atomics.store(shared, AT_WORK, 0)
  }
}

/* A bug in one timer or watch callback must not take every later save with it. What
 * was thrown can be anything, and an error in here would end the thread. */
process.on('uncaughtException', (e: Partial<Error> | null | undefined) => {
  log(`the vault core caught an error: ${String(e?.stack ?? e?.message ?? e)}`)
})
