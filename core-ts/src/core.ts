/* The vault core: which vault is open, every command on it, and what a change on
 * disk means to the page. One command runs at a time, to completion, so nothing
 * here needs a lock; `worker.ts` is the thread it runs in. */

import { promises as fsp, statSync } from 'node:fs'
import { basename } from 'node:path'

import type {
  CreateResult,
  DeleteResult,
  EpubBookmark,
  RecentVault,
  RenameResult,
  SearchMsg,
  Snippet,
  UiPatch,
  VaultInfo,
  VaultState,
  WriteReceipt,
} from '../../src/ipc.d'
import { writeNote } from './atomic-write.ts'
import {
  canonicalRoot,
  createFolder,
  createNote,
  deleteEntry,
  importEpub,
  moveEntry,
  renameEntry,
  renameTarget,
  revealInOs,
} from './entries.ts'
import { errnoName, VaultError } from './error.ts'
import type { WriteArgs } from './note-frame.ts'
import { baseName, isMd, joinRel, parentRel, validateName, validateRelForLookup } from './path.ts'
import { applyPatch, PrefsStore, touchVault } from './prefs.ts'
import { readBook, readFile, readNoteFramed } from './read.ts'
import { walkVault } from './scan.ts'
import { Search } from './search.ts'
import { mtimeMs, SelfWrites } from './self-writes.ts'
import { SORT_NAME_ASC, sortFrom } from './tree.ts'
import type { TreeNode } from './tree.ts'
import { openAt, Vault, vaultInfo } from './vault.ts'
import { degradeHint, VaultWatcher, WatchStartError } from './watcher.ts'
import type { DegradeReason, WatchEvent } from './watcher.ts'

export interface CoreHost {
  /** CONTRACT §1.4's events, and `search:<generation>` messages. */
  emit(event: string, payload: unknown): void
  /** Move one entry to the system trash, or throw an Error that says why not. */
  trash(abs: string): void
  /** True from the start of a vault open to its end, so `current_vault` can
   *  answer "loading" while this thread is busy with the walk. */
  setLoading(on: boolean): void
}

/** How long a vault root on a dead network mount may delay an answer. */
export const DIR_PROBE_MS = 300
/** Stats that may hang at once. libuv has four threads for the whole process:
 *  the watcher's own root check can hold a third, and one must stay free. */
const MAX_PROBES = 2

type DirProbe = 'dir' | 'gone' | 'unknown'

const logLine = (text: string): void => {
  process.stderr.write(`cairn: ${text}\n`)
}

export class Core {
  readonly #host: CoreHost
  readonly #prefs: PrefsStore | undefined
  readonly #selfWrites = new SelfWrites()
  readonly #search: Search
  readonly #probing = new Set<string>()
  #vault: Vault | undefined
  #watcher: VaultWatcher | undefined
  /** The one file the page shows, so an outside change to it is announced. */
  #openNote: string | null = null
  #epoch = 0

  constructor(host: CoreHost, prefsPath: string | null, search = new Search()) {
    this.#host = host
    this.#prefs = prefsPath === null ? undefined : PrefsStore.load(prefsPath)
    this.#search = search
  }

  /* ── the vault ──────────────────────────────────────────────────────────── */

  openVault(path: string): VaultInfo {
    const root = canonicalRoot(path)
    this.#search.cancelAll()
    this.#stopWatcher()
    this.#vault = undefined

    this.#host.setLoading(true)
    let vault: Vault
    try {
      const sort = sortFrom(this.#prefs?.snapshot().vaults.get(root)?.sort) ?? SORT_NAME_ASC
      const opened = openAt(root, sort, ++this.#epoch)
      if (opened.swept > 0) {
        logLine(`swept ${opened.swept} temp file(s) left by a previous run`)
      }
      vault = opened.vault
      this.#vault = vault
    } finally {
      this.#host.setLoading(false)
    }

    this.#startWatcher(root)
    this.#openNote =
      this.#prefs?.edit((s) => {
        touchVault(s, root)
        return s.vaults.get(root)?.last_note ?? null
      }) ?? null
    this.#prefs?.saveDebounced()

    const info = this.#info(vault)
    this.#host.emit('nc://vault-opened', info)
    return info
  }

  /** "loading" is the caller's to answer: this thread is busy then. */
  currentVault(): VaultState {
    return this.#vault === undefined
      ? { state: 'none' }
      : { state: 'open', info: this.#info(this.#vault) }
  }

  async recentVaults(): Promise<RecentVault[]> {
    const roots = this.#prefs?.snapshot().recents ?? []
    const probes = await this.#probeDirs(roots)
    return roots.map((root, i) => ({
      root,
      name: basename(root) || root,
      exists: probes[i] === 'dir',
    }))
  }

  forgetVault(root: string): void {
    if (this.#vault?.root === root) {
      throw VaultError.invalidPath(root, "Can't remove a currently open vault.")
    }
    if (this.#prefs === undefined) return
    this.#prefs.edit((s) => {
      s.recents = s.recents.filter((r) => r !== root)
      if (s.vault === root) s.vault = null
    })
    this.#prefs.flushNow()
  }

  /** A full re-read, and a fresh watcher: a watcher that stopped is started
   *  again by exactly this. */
  rescanAll(): VaultInfo {
    const vault = this.#requireVault()
    const root = vault.root
    if (!isDirectory(root)) throw VaultError.notFound(root)
    /* A change between the old watcher's end and the new one's start reaches
     * neither. */
    const before = this.#openNoteTime(vault)
    this.#stopWatcher()
    this.#startWatcher(root)
    const epoch = this.#repair()
    if (epoch === undefined) throw VaultError.notFound(root)
    this.#host.emit('nc://tree-changed', { epoch })
    if (before !== undefined) this.#announceIfChanged(vault, before)
    const info = this.#info(vault)
    this.#host.emit('nc://vault-opened', info)
    return info
  }

  /** §7.5: which vault to reopen, after dropping the ones that no longer exist.
   *  The caller opens it as a second step, so the page can load meanwhile. */
  async startupVault(): Promise<string | undefined> {
    if (this.#prefs === undefined) return undefined
    await this.pruneMissingVaults()
    const path = this.#prefs.snapshot().vault
    if (path === null) return undefined
    const [probe] = await this.#probeDirs([path])
    return probe === 'dir' ? path : undefined
  }

  /** Only a root that is certainly gone. One that did not answer in time may be
   *  a sleeping disk, and forgetting it would lose its settings. */
  async pruneMissingVaults(): Promise<boolean> {
    const prefs = this.#prefs
    if (prefs === undefined) return false
    const { recents, vault } = prefs.snapshot()
    const roots = [...new Set(vault === null ? recents : [...recents, vault])]
    const probes = await this.#probeDirs(roots)
    const gone = new Set(roots.filter((_, i) => probes[i] === 'gone'))
    if (gone.size === 0) return false
    const changed = prefs.edit((s) => {
      const kept = s.recents.filter((r) => !gone.has(r))
      const lost = s.vault !== null && gone.has(s.vault)
      const differs = kept.length !== s.recents.length || lost
      s.recents = kept
      if (lost) s.vault = null
      return differs
    })
    if (changed) this.flushPrefs()
    return changed
  }

  /* ── the tree ───────────────────────────────────────────────────────────── */

  treeSnapshot(): Uint8Array {
    return this.#requireVault().tree.encodeBlob()
  }

  setSort(value: number): number {
    const sort = sortFrom(value)
    if (sort === undefined) throw VaultError.invalidPath('<sort>', 'sort must be 0, 1, 2 or 3')
    const vault = this.#requireVault()
    const epoch = ++this.#epoch
    vault.tree.setSort(sort, epoch)
    vault.tree.epoch = epoch
    this.#prefs?.edit((s) => applyPatch(s, vault.root, { sort }))
    this.#prefs?.saveDebounced()
    this.#host.emit('nc://tree-changed', { epoch })
    return epoch
  }

  secretNotes(): string[] {
    return this.#vault?.secretNotes() ?? []
  }

  /* ── reading ────────────────────────────────────────────────────────────── */

  /** `claimOpen: false` reads without making this the page's open note. */
  readNote(path: string, claimOpen: boolean): Uint8Array {
    const { abs } = this.#resolveFile(path)
    if (!isMd(path)) throw VaultError.invalidPath(path, 'not a note')
    const framed = readNoteFramed(abs, path)
    if (claimOpen) this.#openNote = path
    return framed
  }

  readEpub(path: string): Uint8Array {
    const { abs } = this.#resolveFile(path)
    const bytes = readBook(abs, path)
    this.#openNote = path
    return bytes
  }

  readFile(path: string, maxBytes: number): Uint8Array {
    const { abs } = this.#resolveFile(path)
    const framed = readFile(abs, path, maxBytes)
    this.#openNote = path
    return framed
  }

  /* ── writing ────────────────────────────────────────────────────────────── */

  writeNote(args: WriteArgs, body: Uint8Array): WriteReceipt {
    const vault = this.#requireVault()
    let abs: string
    if (args.create) {
      const { parentAbs, name } = this.#resolveParent(args.rel)
      validateName(name)
      abs = joinAbs(parentAbs, name)
    } else {
      const found = this.#resolve(args.rel)
      if (found.isDir) throw VaultError.notADirectory(args.rel)
      abs = found.abs
    }
    if (!isMd(args.rel)) throw VaultError.invalidPath(args.rel, 'not a note')

    const receipt = writeNote(abs, args, body, this.#selfWrites)
    vault.invalidateSecret(args.rel)
    if (args.create) {
      this.#openNote = args.rel
      this.#repairAndEmit()
    } else {
      const node = vault.tree.resolve(args.rel)
      if (node !== undefined) node.mtime = unixSeconds(receipt.mtimeMs)
    }
    return receipt
  }

  createNote(parent: string, name: string | null): CreateResult {
    const { abs } = this.#resolve(parent)
    const made = createNote(abs, name, this.#selfWrites)
    return { path: joinRel(parent, made.name), epoch: this.#repairAndEmit() }
  }

  createFolder(parent: string, name: string | null): CreateResult {
    const { abs } = this.#resolve(parent)
    const made = createFolder(abs, name, this.#selfWrites)
    return { path: joinRel(parent, made.name), epoch: this.#repairAndEmit() }
  }

  importEpub(source: string, parent: string): CreateResult {
    const dest = this.#resolve(parent)
    if (!dest.isDir) throw VaultError.notADirectory(parent)
    const abs = importEpub(source, dest.abs, this.#selfWrites)
    return { path: joinRel(parent, baseName(abs)), epoch: this.#repairAndEmit() }
  }

  renameEntry(path: string, newName: string): RenameResult {
    const src = this.#resolveEntry(path)
    const dst = renameTarget(src.abs, newName, !src.isDir)
    const done = renameEntry(src.abs, dst, this.#selfWrites)
    return this.#moved(path, joinRel(parentRel(path), baseName(done)), src.isDir)
  }

  moveEntry(path: string, destParent: string): RenameResult {
    const src = this.#resolveEntry(path)
    const dest = this.#resolve(destParent)
    if (!dest.isDir) {
      throw VaultError.invalidPath(
        destParent,
        'a note cannot contain anything - drop onto a folder'
      )
    }
    if (src.isDir && isAtOrUnder(destParent, path)) {
      throw VaultError.invalidPath(
        path,
        'a folder cannot be moved into itself or one of its own subfolders'
      )
    }
    if (parentRel(path) === destParent) return { path, epoch: this.#epoch }
    const done = moveEntry(src.abs, dest.abs, src.isDir, this.#selfWrites)
    return this.#moved(path, joinRel(destParent, baseName(done)), src.isDir)
  }

  deleteEntry(path: string, permanent: boolean): DeleteResult {
    const { abs, isDir } = this.#resolveEntry(path)
    deleteEntry(abs, path, permanent, this.#selfWrites, (p) => this.#host.trash(p))
    const open = this.#openNote
    if (open !== null && (isDir ? isAtOrUnder(open, path) : open === path)) this.#openNote = null
    return { epoch: this.#repairAndEmit() }
  }

  /* ── search ─────────────────────────────────────────────────────────────── */

  searchStart(query: string, generation: number, channel: string): Promise<void> {
    const snapshot = this.#vault?.snapshot() ?? { root: '', files: [], epoch: 0 }
    return this.#search.start(snapshot, query, generation, (m: SearchMsg) =>
      this.#host.emit(channel, m)
    )
  }

  async searchExpand(query: string, rel: string): Promise<Snippet[]> {
    if (this.#vault === undefined) return []
    validateRelForLookup(rel)
    if (!isMd(rel)) throw VaultError.invalidPath(rel, 'not a note')
    const node = this.#vault.tree.resolve(rel)
    /* A result can outlive its file by a moment. */
    if (node === undefined) return []
    if (node.kind === 'dir') throw VaultError.invalidPath(rel, 'a folder is not a note')
    return this.#search.expand(this.#vault.tree.absPath(node), query)
  }

  searchCancel(generation: number): void {
    this.#search.cancel(generation)
  }

  /* ── settings and the rest ──────────────────────────────────────────────── */

  saveUiState(patch: UiPatch): void {
    if (this.#prefs === undefined) return
    this.#prefs.edit((s) => applyPatch(s, this.#vault?.root, patch))
    if (patch.lastNote !== undefined) this.#openNote = patch.lastNote
    this.#prefs.saveDebounced()
  }

  /** Never throws: this runs on the way out. */
  flushPrefs(): void {
    try {
      this.#prefs?.flushNow()
    } catch (e) {
      logLine(`could not write state.json: ${errorText(e)}`)
    }
  }

  revealInOs(path: string): void {
    revealInOs(this.#resolve(path).abs, path)
  }

  async dispose(): Promise<void> {
    this.#stopWatcher()
    await this.#search.dispose()
  }

  /* ── inside ─────────────────────────────────────────────────────────────── */

  #requireVault(): Vault {
    if (this.#vault === undefined) throw VaultError.notFound('<no vault is open>')
    return this.#vault
  }

  /** The traversal guard (§7.3 cases 12 and 13): a path is only ever turned into
   *  a disk path by finding it in the scanned tree. */
  #resolve(rel: string): { abs: string; isDir: boolean } {
    const { tree } = this.#requireVault()
    validateRelForLookup(rel)
    const node: TreeNode | undefined = tree.resolve(rel)
    if (node === undefined) throw VaultError.notFound(rel)
    return { abs: tree.absPath(node), isDir: node.kind === 'dir' }
  }

  /** `''` is the vault itself, and no command may rename, move or delete that. */
  #resolveEntry(rel: string): { abs: string; isDir: boolean } {
    if (rel === '') throw VaultError.invalidPath(rel, 'the vault folder itself cannot be changed')
    return this.#resolve(rel)
  }

  #resolveFile(rel: string): { abs: string } {
    const found = this.#resolve(rel)
    if (found.isDir) throw VaultError.notFound(rel)
    return found
  }

  #resolveParent(rel: string): { parentAbs: string; name: string } {
    const { tree } = this.#requireVault()
    validateRelForLookup(rel)
    const found = tree.resolveParent(rel)
    if (found === undefined) throw VaultError.notFound(rel)
    if (found.name === '') throw VaultError.invalidPath(rel, 'it has no final component')
    return { parentAbs: tree.absPath(found.parent), name: found.name }
  }

  /** The open note keeps being the open note when it, or a folder above it, is
   *  renamed or moved. */
  #moved(from: string, to: string, isDir: boolean): RenameResult {
    const open = this.#openNote
    if (open !== null) {
      if (open === from) this.#openNote = to
      else if (isDir && isAtOrUnder(open, from)) this.#openNote = to + open.slice(from.length)
    }
    return { path: to, epoch: this.#repairAndEmit() }
  }

  /** §3.5: the tree is never patched, always re-read. `undefined` when there is
   *  no vault or its root cannot be read; the old tree then stays. */
  #repair(): number | undefined {
    const vault = this.#vault
    if (vault === undefined) return undefined
    try {
      const { tree } = walkVault(vault.root, vault.tree.sort, this.#epoch)
      tree.epoch = ++this.#epoch
      vault.tree = tree
      return tree.epoch
    } catch (e) {
      if (e instanceof VaultError) return undefined
      throw e
    }
  }

  #repairAndEmit(): number {
    const epoch = this.#repair()
    if (epoch === undefined) return this.#epoch
    this.#host.emit('nc://tree-changed', { epoch })
    return epoch
  }

  #info(vault: Vault): VaultInfo {
    const view = this.#prefs?.viewState(vault.root) ?? { expanded: [], scrollTop: 0 }
    const bookmarks: Record<string, EpubBookmark> = this.#prefs?.bookmarks(vault.root) ?? {}
    return vaultInfo(vault, {
      lastNote: this.#openNote,
      watching: this.#watcher !== undefined,
      bookmarks,
      ...view,
    })
  }

  #stopWatcher(): void {
    this.#watcher?.close()
    this.#watcher = undefined
  }

  /** A vault that cannot be watched still opens; the page shows its banner. */
  #startWatcher(root: string): void {
    try {
      this.#watcher = VaultWatcher.start(root, this.#selfWrites, (ev) => this.#onWatch(ev))
    } catch (e) {
      if (!(e instanceof WatchStartError)) throw e
      this.#emitDegraded(e.reason, degradeHint(e.reason))
    }
  }

  #emitDegraded(reason: DegradeReason, hint: string): void {
    this.#host.emit('nc://watch-degraded', { reason, hint })
  }

  #onWatch(ev: WatchEvent): void {
    switch (ev.kind) {
      case 'flush':
        this.#onFlush(ev)
        return
      case 'vaultLost':
        this.#search.cancelAll()
        this.#stopWatcher()
        this.#vault = undefined
        this.#openNote = null
        this.#host.emit('nc://vault-lost', { path: ev.path })
        return
      case 'degraded':
        this.#emitDegraded(ev.reason, ev.hint)
    }
  }

  #onFlush(flush: Extract<WatchEvent, { kind: 'flush' }>): void {
    const vault = this.#vault
    if (vault === undefined) return
    const openAbs = this.#openNote === null ? undefined : joinAbs(vault.root, this.#openNote)
    const hit = flush.contentHits.find((h) => h.abs === openAbs)
    if (hit !== undefined && this.#openNote !== null) {
      this.#host.emit('nc://note-external-change', {
        path: this.#openNote,
        mtimeMs: hit.mtimeMs,
        size: hit.size,
      })
    }

    /* A flood of changes stops the watcher from listing each file, so the open
     * note's own change may not be in the list. */
    const before =
      flush.fullRescan && hit === undefined ? this.#openNoteTime(vault) : undefined
    const epoch = this.#repair()
    if (epoch !== undefined) this.#host.emit('nc://tree-changed', { epoch })
    if (before !== undefined) this.#announceIfChanged(vault, before)
  }

  /** The open note's time in the tree. Taken BEFORE a repair, which renews it. */
  #openNoteTime(vault: Vault): { rel: string; seconds: number } | undefined {
    const rel = this.#openNote
    if (rel === null || !isMd(rel)) return undefined
    const node = vault.tree.resolve(rel)
    return node === undefined ? undefined : { rel, seconds: node.mtime }
  }

  /** Never for an unchanged file: the page would reload the note and lose its
   *  undo history. The tree keeps whole seconds, so a change within the same
   *  second is missed here. */
  #announceIfChanged(vault: Vault, before: { rel: string; seconds: number }): void {
    const abs = joinAbs(vault.root, before.rel)
    try {
      const st = statSync(abs, { bigint: true })
      const ms = mtimeMs(st)
      if (unixSeconds(ms) === before.seconds || this.#selfWrites.matchesOnDisk(abs)) return
      this.#host.emit('nc://note-external-change', {
        path: before.rel,
        mtimeMs: ms,
        size: Number(st.size),
      })
    } catch (e) {
      if (errnoName(e) === undefined) throw e
    }
  }

  /** What each path is, within `DIR_PROBE_MS`. A path that hung last time and is
   *  still hanging is not asked again. */
  async #probeDirs(paths: readonly string[]): Promise<DirProbe[]> {
    const out: DirProbe[] = paths.map(() => 'unknown')
    const waiting = paths.map((path, i) => ({ path, i }))
    const lane = async (): Promise<void> => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        const { path, i } = next
        if (this.#probing.has(path)) continue
        this.#probing.add(path)
        try {
          out[i] = await probeDir(path)
        } finally {
          this.#probing.delete(path)
        }
      }
    }
    const lanes = Math.max(0, MAX_PROBES - this.#probing.size)
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<void>((done) => {
      timer = setTimeout(done, DIR_PROBE_MS)
    })
    await Promise.race([Promise.all(Array.from({ length: lanes }, lane)), deadline])
    clearTimeout(timer)
    /* Nothing may start, or land in the answer, after this. */
    waiting.length = 0
    return [...out]
  }
}

async function probeDir(path: string): Promise<DirProbe> {
  try {
    return (await fsp.stat(path)).isDirectory() ? 'dir' : 'gone'
  } catch (e) {
    const code = errnoName(e)
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'gone' : 'unknown'
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function isDirectory(abs: string): boolean {
  try {
    return statSync(abs).isDirectory()
  } catch {
    return false
  }
}

function joinAbs(dir: string, rel: string): string {
  return dir.endsWith('/') ? dir + rel : `${dir}/${rel}`
}

/** `path` itself, or anything inside it. */
function isAtOrUnder(rel: string, path: string): boolean {
  return rel === path || rel.startsWith(`${path}/`)
}

function unixSeconds(ms: number): number {
  return Math.floor(Math.max(ms, 0) / 1000)
}
