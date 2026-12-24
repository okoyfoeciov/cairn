/* What the app remembers between launches: one file, `state.json`, one schema
 * (CONTRACT §7.6). The shell decides where it lives; it is never in the vault.
 *
 * A VAULT'S KEY IS ITS CANONICAL ROOT, and nothing in this file checks that. One
 * folder can have two spellings (on a Mac, `/var` is a link to `/private/var`),
 * and a lookup with the wrong one does not fail: it finds nothing and answers
 * with the defaults. Resolving paths here is not the answer either, because a
 * vault that is unmounted right now must stay in the list. So every caller passes
 * the root that `canonicalRoot` returned.
 *
 * `sidebar_w` and `explain_h` belong to the window, not to a vault, so they are
 * stored even when no vault is open. Everything else is per vault: going from A
 * to B and back must not lose what was open in A. */

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'

import type { EpubBookmark, UiPatch } from '../../src/ipc-types.ts'
import { atomicWrite } from './atomic-write.ts'
import { writeAll } from './copy-file.ts'
import { errnoName, errorText, quietly, VaultError } from './error.ts'
import { log } from './log.ts'
import { makeFolders } from './make-folder.ts'
import { compareUtf8 } from './path.ts'
import { asRecord, Float, fromPage, parseRecord, printJson } from './state-json.ts'
import type { Json } from './state-json.ts'
import { sweepTemp } from './temp-names.ts'
import { SORT_NAME_ASC, sortFrom } from './tree.ts'
import type { Sort } from './tree.ts'

/** Raising it orphans everybody's state: only for a change that reading each
 *  field on its own cannot absorb. */
export const SCHEMA_VERSION = 1
export const MAX_EXPANDED = 2_000
export const MAX_RECENTS = 8
export const DEBOUNCE_MS = 1_000
const READ_TRIES = 3
const READ_AGAIN_MS = 50

/* Bands for "could a drag have produced this", not the layout's limits: the page
 * clamps against the real window. */
export const SIDEBAR_W_MIN = 120
export const SIDEBAR_W_MAX = 4_000
/** `window-args.mjs` repeats this band: it reads the file before it is tidied. */
export const EXPLAIN_H_MIN = 140
export const EXPLAIN_H_MAX = 4_000

export const MAX_BOOKMARKS = 500
/** Bytes of UTF-8, both. */
export const MAX_BOOKMARK_HREF = 2_048
export const MAX_BOOKMARK_KEY = 4_096

/* Named as in the file, which is not a wire type; `UiPatch` is, and is camelCase. */

export interface VaultUi {
  sort: Sort
  expanded: string[]
  last_note: string | null
  scroll_top: number
  /** By the book's vault-relative path. */
  bookmarks: Map<string, EpubBookmark>
}

export interface State {
  /** The vault the next launch reopens. */
  vault: string | null
  /** Most recent first. */
  recents: string[]
  /** `null` is "never resized", which is not the same as "resized to the
   *  default". */
  sidebar_w: number | null
  explain_h: number | null
  vaults: Map<string, VaultUi>
}

/* In the order they are written. */
const STATE_FIELDS = ['v', 'vault', 'recents', 'sidebar_w', 'explain_h', 'vaults']
const VAULT_FIELDS = ['sort', 'expanded', 'last_note', 'scroll_top', 'bookmarks']
const BOOKMARK_FIELDS = ['chapter', 'href', 'offset', 'progress']

function emptyState(): State {
  return { vault: null, recents: [], sidebar_w: null, explain_h: null, vaults: new Map() }
}

/* ── reading one value; `undefined` is "not that type" ─────────────────────── */

type Read<T> = (json: Json | undefined) => T | undefined

const text: Read<string> = (json) => (typeof json === 'string' ? json : undefined)

const float: Read<number> = (json) =>
  json instanceof Float ? json.value : typeof json === 'number' ? json : undefined

const uint =
  (max: number): Read<number> =>
  (json) =>
    typeof json === 'number' && json >= 0 && json <= max ? json : undefined

const bookmark: Read<EpubBookmark> = (json) => {
  const f = asRecord(json, BOOKMARK_FIELDS)
  if (f === undefined) return undefined
  const field = <T>(name: string, read: Read<T>, missing: T): T | undefined =>
    f.has(name) ? read(f.get(name)) : missing
  const chapter = field('chapter', uint(0xffff_ffff), 0)
  const href = field('href', text, '')
  const offset = field('offset', float, 0)
  const progress = field('progress', float, 0)
  if (chapter === undefined || href === undefined) return undefined
  if (offset === undefined || progress === undefined) return undefined
  return { chapter, href, offset, progress }
}

/* ── the file ──────────────────────────────────────────────────────────────── */

const strings = (json: Json | undefined): string[] =>
  Array.isArray(json) ? json.filter((v) => typeof v === 'string') : []

/** The members of an object that `read` accepts. */
function mapOf<T>(json: Json | undefined, read: Read<T>): Map<string, T> {
  const out = new Map<string, T>()
  if (!(json instanceof Map)) return out
  for (const [key, member] of json) {
    const value = read(member)
    if (value !== undefined) out.set(key, value)
  }
  return out
}

const vaultUi: Read<VaultUi> = (json) => {
  const f = asRecord(json, VAULT_FIELDS)
  return (
    f && {
      sort: sortFrom(f.get('sort')) ?? SORT_NAME_ASC,
      expanded: strings(f.get('expanded')),
      last_note: text(f.get('last_note')) ?? null,
      scroll_top: float(f.get('scroll_top')) ?? 0,
      bookmarks: mapOf(f.get('bookmarks'), bookmark),
    }
  )
}

/** One missing or wrong-typed value costs that value only. `undefined` when the
 *  file is not this version's record at all. */
function parseState(raw: Uint8Array): State | undefined {
  const bom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
  let f: Map<string, Json>
  try {
    f = parseRecord(bom ? raw.subarray(3) : raw, STATE_FIELDS)
  } catch {
    return undefined
  }
  if (f.get('v') !== SCHEMA_VERSION) return undefined
  const state: State = {
    vault: text(f.get('vault')) ?? null,
    recents: strings(f.get('recents')),
    sidebar_w: float(f.get('sidebar_w')) ?? null,
    explain_h: float(f.get('explain_h')) ?? null,
    vaults: mapOf(f.get('vaults'), vaultUi),
  }
  sanitise(state)
  return state
}

/** A file that is there and gives no state: its content, when it has any that can
 *  be read. */
type Unusable = Uint8Array | 'unreadable'

/** Never throws: no lost window position is worth an error at startup. */
function readState(path: string): { state: State; unusable: Unusable | undefined } {
  let raw: Uint8Array
  try {
    raw = readPatiently(path)
  } catch (e) {
    const missing = errnoName(e) === 'ENOENT'
    return { state: emptyState(), unusable: missing ? undefined : 'unreadable' }
  }
  const state = parseState(raw)
  if (state !== undefined) return { state, unusable: undefined }
  const blank = raw.every((b) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d)
  return { state: emptyState(), unusable: blank ? undefined : raw }
}

/** A disk that has just woken up can answer the first read with an error, and the
 *  app would start as if it had never been used. */
function readPatiently(path: string): Uint8Array {
  for (let left = READ_TRIES - 1; ; left--) {
    try {
      return readFileSync(path)
    } catch (e) {
      if (left === 0 || errnoName(e) === 'ENOENT') throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, READ_AGAIN_MS)
    }
  }
}

/** What a power cut in the middle of a write left behind. */
function sweepOwnTemps(path: string): void {
  const dir = dirname(path)
  quietly(() => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(`.${basename(path)}.`)) sweepTemp(join(dir, name))
    }
  })
}

/** Keys in byte order, so a rewrite does not move lines that did not change. */
function byKey<T>(map: Map<string, T>): [string, T][] {
  return [...map].sort(([a], [b]) => compareUtf8(a, b))
}

function printState(s: State): string {
  const file = new Map<string, Json>([['v', SCHEMA_VERSION]])
  if (s.vault !== null) file.set('vault', s.vault)
  file.set('recents', s.recents)
  if (s.sidebar_w !== null) file.set('sidebar_w', new Float(s.sidebar_w))
  if (s.explain_h !== null) file.set('explain_h', new Float(s.explain_h))
  file.set('vaults', new Map(byKey(s.vaults).map(([root, ui]) => [root, vaultJson(ui)])))
  return printJson(file)
}

function vaultJson(ui: VaultUi): Json {
  const out = new Map<string, Json>([
    ['sort', ui.sort],
    ['expanded', ui.expanded],
  ])
  if (ui.last_note !== null) out.set('last_note', ui.last_note)
  out.set('scroll_top', new Float(ui.scroll_top))
  if (ui.bookmarks.size > 0) {
    out.set('bookmarks', new Map(byKey(ui.bookmarks).map(([k, b]) => [k, bookmarkJson(b)])))
  }
  return out
}

function bookmarkJson(b: EpubBookmark): Json {
  return new Map<string, Json>([
    ['chapter', b.chapter],
    ['href', b.href],
    ['offset', new Float(b.offset)],
    ['progress', new Float(b.progress)],
  ])
}

/* ── the limits ────────────────────────────────────────────────────────────── */

const sidebarFits = (w: number): boolean => w >= SIDEBAR_W_MIN && w <= SIDEBAR_W_MAX
const explainFits = (h: number): boolean => h >= EXPLAIN_H_MIN && h <= EXPLAIN_H_MAX

const fraction = (n: number): number => (!Number.isFinite(n) || n < 0 ? 0 : n > 1 ? 1 : n)

function tidyBookmarks(all: Map<string, EpubBookmark>): Map<string, EpubBookmark> {
  const usable = byKey(all).filter(
    ([key]) => key !== '' && Buffer.byteLength(key) <= MAX_BOOKMARK_KEY
  )
  return new Map(
    usable.slice(0, MAX_BOOKMARKS).map(([key, b]) => [
      key,
      {
        chapter: b.chapter,
        href: Buffer.byteLength(b.href) > MAX_BOOKMARK_HREF ? '' : b.href,
        offset: fraction(b.offset),
        progress: fraction(b.progress),
      },
    ])
  )
}

/** On load and before every write, so a file edited by hand cannot put the app
 *  in a state that the rest of the code does not expect. */
function sanitise(s: State): void {
  s.recents = [...new Set(s.recents)].filter((r) => r !== '').slice(0, MAX_RECENTS)
  if (s.sidebar_w !== null && !sidebarFits(s.sidebar_w)) s.sidebar_w = null
  if (s.explain_h !== null && !explainFits(s.explain_h)) s.explain_h = null
  for (const [root, ui] of s.vaults) {
    /* What stops the file growing without end. The open vault stays even when
     * nobody has put it in `recents` yet. */
    if (root !== s.vault && !s.recents.includes(root)) {
      s.vaults.delete(root)
      continue
    }
    ui.expanded = ui.expanded.slice(0, MAX_EXPANDED)
    if (!Number.isFinite(ui.scroll_top) || ui.scroll_top < 0) ui.scroll_top = 0
    ui.bookmarks = tidyBookmarks(ui.bookmarks)
  }
}

/* ── the edits ─────────────────────────────────────────────────────────────── */

function uiFor(s: State, root: string): VaultUi {
  let ui = s.vaults.get(root)
  if (ui === undefined) {
    ui = {
      sort: SORT_NAME_ASC,
      expanded: [],
      last_note: null,
      scroll_top: 0,
      bookmarks: new Map(),
    }
    s.vaults.set(root, ui)
  }
  return ui
}

/** This vault is the open one, and the most recent. */
export function touchVault(s: State, root: string): void {
  s.vault = root
  s.recents = [root, ...s.recents.filter((r) => r !== root)].slice(0, MAX_RECENTS)
  uiFor(s, root)
}

/** A number outside its limits leaves that field as it was. `parseUiPatch` is
 *  what makes a `UiPatch` out of the page's message. */
export function applyPatch(s: State, root: string | undefined, patch: UiPatch): void {
  const { sidebarW, explainH, lastNote, expanded, scrollTop, bookmarks } = patch
  if (sidebarW !== undefined && sidebarFits(sidebarW)) s.sidebar_w = sidebarW
  if (explainH !== undefined && explainFits(explainH)) s.explain_h = explainH
  if (root === undefined) return
  const ui = uiFor(s, root)
  ui.sort = sortFrom(patch.sort) ?? ui.sort
  if (lastNote !== undefined) ui.last_note = lastNote
  if (expanded !== undefined) ui.expanded = expanded.slice(0, MAX_EXPANDED)
  if (scrollTop !== undefined && Number.isFinite(scrollTop) && scrollTop >= 0) {
    ui.scroll_top = scrollTop
  }
  if (bookmarks !== undefined) ui.bookmarks = tidyBookmarks(new Map(Object.entries(bookmarks)))
}

/** The page's message, checked. A string says what is wrong with it: one field of
 *  the wrong type refuses the whole patch, because the page has a bug then and
 *  half a patch would hide it. */
export function parseUiPatch(message: unknown): UiPatch | string {
  let f: Json
  try {
    f = fromPage(message)
  } catch (e) {
    return (e as Error).message
  }
  if (!(f instanceof Map)) return 'expected an object'
  const patch: UiPatch = {}
  for (const [name, json] of f) {
    /* `lastNote: null` is "no note is open now". Any other `null` is "not
     * mentioned". */
    if (json === null) {
      if (name === 'lastNote') patch.lastNote = null
      continue
    }
    if (!readField(patch, name, json)) return `${name} has the wrong type`
  }
  return patch
}

/** False for a wrong type. A field this version does not know is skipped. */
function readField(patch: UiPatch, name: string, json: Json): boolean {
  switch (name) {
    case 'lastNote': {
      const rel = text(json)
      if (rel !== undefined) patch.lastNote = rel
      return rel !== undefined
    }
    case 'sort': {
      const sort = sortFrom(json)
      if (sort !== undefined) patch.sort = sort
      return uint(0xff)(json) !== undefined
    }
    case 'expanded': {
      const all = strings(json)
      patch.expanded = all
      return Array.isArray(json) && all.length === json.length
    }
    case 'bookmarks': {
      const all = mapOf(json, bookmark)
      patch.bookmarks = Object.fromEntries(all)
      return json instanceof Map && all.size === json.size
    }
    case 'scrollTop':
    case 'sidebarW':
    case 'explainH': {
      const n = float(json)
      if (n !== undefined) patch[name] = n
      return n !== undefined
    }
    default:
      return true
  }
}

/* ── the store ─────────────────────────────────────────────────────────────── */

export class PrefsStore {
  readonly path: string
  readonly #state: State
  readonly #debounceMs: number
  /** Still to be kept aside. */
  #unusable: Unusable | undefined
  #timer: NodeJS.Timeout | undefined

  private constructor(path: string, debounceMs: number) {
    this.path = path
    this.#debounceMs = debounceMs
    sweepOwnTemps(path)
    const { state, unusable } = readState(path)
    this.#state = state
    this.#unusable = unusable
  }

  /** Never throws: a file that is missing or cannot be used gives the defaults. */
  static load(path: string, debounceMs = DEBOUNCE_MS): PrefsStore {
    return new PrefsStore(path, debounceMs)
  }

  /** A copy: a later edit does not show in it. */
  snapshot(): Readonly<State> {
    return structuredClone(this.#state)
  }

  edit<R>(fn: (s: State) => R): R {
    return fn(this.#state)
  }

  /** Within the limits already, so no caller checks again. A vault never seen
   *  gives the defaults. */
  viewState(root: string): { expanded: string[]; scrollTop: number } {
    const ui = this.#state.vaults.get(root)
    return { expanded: [...(ui?.expanded ?? [])], scrollTop: ui?.scroll_top ?? 0 }
  }

  bookmarks(root: string): Record<string, EpubBookmark> {
    const all = this.#state.vaults.get(root)?.bookmarks ?? []
    return Object.fromEntries(Array.from(all, ([key, b]) => [key, { ...b }]))
  }

  /** One write, a full quiet period after the last call. */
  saveDebounced(): void {
    if (this.#timer !== undefined) {
      this.#timer.refresh()
      return
    }
    this.#timer = setTimeout(() => this.flushPending(), this.#debounceMs)
    /* The quit path flushes; the timer alone must not keep a process alive. */
    this.#timer.unref()
  }

  /** Writes at once what `saveDebounced` still waits with. Never throws. */
  flushPending(): void {
    if (this.#timer === undefined) return
    clearTimeout(this.#timer)
    this.#timer = undefined
    try {
      this.flushNow()
    } catch (e) {
      log(`could not write ${this.path}: ${errorText(e)}`)
    }
  }

  /** The bytes are on disk when this returns: the quit path depends on that.
   *  Throws a VaultError. */
  flushNow(): void {
    sanitise(this.#state)
    const bytes = Buffer.from(printState(this.#state))

    const dir = dirname(this.path)
    try {
      makeFolders(dir)
    } catch (e) {
      throw VaultError.io(dir, e)
    }

    /* A file that could not be used is the only copy of that state. It goes aside
     * first, or the write does not happen. */
    if (this.#unusable !== undefined) {
      keepAside(this.path, this.#unusable)
      this.#unusable = undefined
    }

    /* A linked state.json is written THROUGH the link: replacing the link would
     * leave the file it names out of date for ever. A path that does not resolve
     * (first run, a dangling link) is written as itself. */
    let target = this.path
    let mode = 0o600
    try {
      target = realpathSync.native(this.path)
      mode = statSync(target).mode & 0o7777
    } catch {
      /* Private by default: it says which folders hold the user's notes. */
    }
    atomicWrite(target, bytes, mode)

    clearTimeout(this.#timer)
    this.#timer = undefined
  }
}

/** Keeps the file at `path` under a new name beside it: a copy that is on disk
 *  before this returns, or the file itself when it cannot be read. */
function keepAside(path: string, unusable: Unusable): void {
  if (unusable === 'unreadable' && !existsSync(path)) return
  const stem = join(dirname(path), `${basename(path)}.bad-${Math.floor(Date.now() / 1000)}`)
  for (let n = 0; n < 100; n++) {
    const aside = n === 0 ? stem : `${stem}-${n}`
    let fd: number
    try {
      fd = openSync(aside, 'wx', 0o600)
    } catch (e) {
      if (errnoName(e) === 'EEXIST') continue
      throw VaultError.io(aside, e)
    }
    try {
      if (unusable === 'unreadable') {
        renameSync(path, aside)
      } else {
        writeAll(fd, unusable)
        fsyncSync(fd)
      }
    } catch (e) {
      rmSync(aside, { force: true })
      throw VaultError.io(aside, e)
    } finally {
      closeSync(fd)
    }
    log(`${path} could not be used; the original is kept as ${aside}`)
    return
  }
  throw VaultError.io(path, new Error('no free name to keep an unusable state file aside'))
}
