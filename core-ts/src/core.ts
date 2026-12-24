/* The vault core: which vault is open, every command on it, and what a change on
 * disk means to the page. One command runs at a time, to completion, so nothing
 * here needs a lock (`secretNotes` alone lets others run in between); `worker.ts`
 * is the thread it runs in. */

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
} from '../../src/ipc-types.ts'
import { writeNote } from './atomic-write.ts'
import type { DirProbe } from './disk-probe.ts'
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
  validateNewName,
} from './entries.ts'
import { errorText, VaultError } from './error.ts'
import { HandedOut } from './handed-out.ts'
import { log } from './log.ts'
import type { WriteArgs } from './note-frame.ts'
import {
  baseName,
  isMd,
  joinAbs,
  joinRel,
  parentRel,
  validateRelForLookup,
} from './path.ts'
import { applyPatch, PrefsStore, touchVault } from './prefs.ts'
import { readBook, readFile, readNote } from './read.ts'
import { walkVault } from './scan.ts'
import { Search } from './search.ts'
import { SelfWrites } from './self-writes.ts'
import { isFolder, lstatOrUndefined, mtimeMs, unixSeconds } from './stat.ts'
import { dropLeftBehind } from './temp-names.ts'
import { SORT_NAME_ASC, sortFrom } from './tree.ts'
import type { TreeNode } from './tree.ts'
import { openAt, Vault, vaultInfo } from './vault.ts'
import { degradeHint, VaultWatcher, WatchStartError } from './watcher.ts'
import type { DegradeReason, WatchEvent } from './watcher.ts'

export interface CoreHost {
  /** CONTRACT §1.4's events, and `search:<generation>` messages. */
  emit(event: string, payload: unknown): void
  /** Move one entry to the system trash, or throw an Error that says why not:
   *  `VaultError.originalLeft` when a copy is there and the original is too. */
  trash(abs: string): void
  /** True from the start of a vault open to its end, so `current_vault` can
   *  answer "loading" while this thread is busy with the walk. */
  setLoading(on: boolean): void
  /** Answers soon, also for a folder on a dead network disk. `again` gives the disk
   *  more time, for the one vault that the app cannot start without. */
  probeDir(path: string, again?: boolean): Promise<DirProbe>
  /** False while a thread of this process holds a file on a dead disk: a new
   *  process closes its copy of that first, and whoever starts it waits. */
  mayStartPrograms(): boolean
}

/** Longer than the watcher takes to be in place again and to tell what it saw. */
const LOOK_AFTER_MOVE_MS = 400

export class Core {
  readonly #host: CoreHost
  readonly #prefs: PrefsStore | undefined
  readonly #search: Search
  #vault: Vault | undefined
  #selfWrites = new SelfWrites()
  #watcher: VaultWatcher | undefined
  /** The one file the page shows, so an outside change to it is announced. */
  #openNote: string | null = null
  /** The note in the page's editor, with the time of the text that the page has or
   *  was told about. It stays there while a book or a preview is shown. */
  #inEditor: { rel: string; mtimeMs: number } | undefined
  readonly #handedOut = new HandedOut()
  #look: NodeJS.Timeout | undefined
  /** The time of a change that a look has announced. The watcher may be about to
   *  tell the same one. */
  #foundByLook: number | undefined
  #epoch: number

  constructor(host: CoreHost, prefsPath: string | null, search = new Search(), epoch = 0) {
    this.#host = host
    this.#prefs = prefsPath === null ? undefined : PrefsStore.load(prefsPath)
    this.#search = search
    this.#epoch = epoch
  }

  /* ── the vault ──────────────────────────────────────────────────────────── */

  openVault(path: string): VaultInfo {
    /* The page has just said where it was in the last vault. This thread may now be
     * busy for long, or never come back. */
    this.#prefs?.flushPending()
    const root = canonicalRoot(path)
    this.#leaveVault()

    this.#host.setLoading(true)
    let vault: Vault
    try {
      const sort = sortFrom(this.#prefs?.snapshot().vaults.get(root)?.sort) ?? SORT_NAME_ASC
      const opened = openAt(root, sort, ++this.#epoch)
      if (opened.swept > 0) {
        log(`swept ${opened.swept} temp file(s) left by a previous run`)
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
    this.#search.warmSoon()
    return info
  }

  /** "loading" is the caller's to answer: this thread is busy then. */
  currentVault(): VaultState {
    return this.#vault === undefined
      ? { state: 'none' }
      : { state: 'open', info: this.#info(this.#vault) }
  }

  recentVaults(): Promise<RecentVault[]> {
    const roots = this.#prefs?.snapshot().recents ?? []
    return Promise.all(
      roots.map(async (root) => ({
        root,
        name: basename(root) || root,
        exists: (await this.#host.probeDir(root)) === 'dir',
      }))
    )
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
    if (!isFolder(root)) throw VaultError.notFound(root)
    this.#stopWatcher()
    this.#startWatcher(root)
    const epoch = this.#repair()
    if (epoch === undefined) throw VaultError.notFound(root)
    this.#host.emit('nc://tree-changed', { epoch })
    this.#announceMissedChange(vault)
    const info = this.#info(vault)
    this.#host.emit('nc://vault-opened', info)
    return info
  }

  /** Somebody turns to the window. Does something on macOS only (§0.22.7). */
  lookAgain(): void {
    this.#watcher?.lookAgain()
  }

  /** §7.5: which vault to reopen, after dropping the ones that no longer exist.
   *  The caller opens it as a second step, so the page can load meanwhile. */
  async startupVault(): Promise<string | undefined> {
    if (this.#prefs === undefined) return undefined
    await this.pruneMissingVaults()
    const path = this.#prefs.snapshot().vault
    if (path === null) return undefined
    let found = await this.#host.probeDir(path)
    /* It may be a busy computer and not a dead disk. */
    if (found === 'unknown') found = await this.#host.probeDir(path, true)
    return found === 'dir' ? path : undefined
  }

  /** Only a root that is certainly gone. One that did not answer in time may be
   *  a sleeping disk, and forgetting it would lose its settings. */
  async pruneMissingVaults(): Promise<boolean> {
    const prefs = this.#prefs
    if (prefs === undefined) return false
    const { recents, vault } = prefs.snapshot()
    const roots = [...new Set(vault === null ? recents : [...recents, vault])]
    const probes = await Promise.all(roots.map((root) => this.#host.probeDir(root)))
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
    vault.tree.setSort(sort)
    vault.tree.epoch = epoch
    this.#prefs?.edit((s) => applyPatch(s, vault.root, { sort }))
    this.#prefs?.saveDebounced()
    this.#host.emit('nc://tree-changed', { epoch })
    return epoch
  }

  async secretNotes(): Promise<string[]> {
    const vault = this.#vault
    return vault === undefined ? [] : vault.secretNotes(() => this.#vault === vault)
  }

  /* ── reading ────────────────────────────────────────────────────────────── */

  /** `claimOpen: false` reads without making this the page's open note. */
  readNote(path: string, claimOpen: boolean): Uint8Array {
    const { abs } = this.#resolveFile(path)
    if (!isMd(path)) throw VaultError.invalidPath(path, 'not a note')
    const { framed, st } = readNote(abs, path)
    this.#handedOut.record(abs, st)
    if (claimOpen) {
      this.#openNote = path
      this.#inEditor = { rel: path, mtimeMs: mtimeMs(st) }
    }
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
    /* Without `cp` the note loses its tags for good, and a search that was ended may
     * only wait for one slow answer. Sleeping here keeps the save one uninterrupted
     * command, like every other. A new note has nothing to lose. It comes before the
     * look at the note, which another program may change meanwhile. */
    if (!args.create && this.#host.mayStartPrograms()) this.#search.sleepWhileHeld()
    let abs: string
    if (args.create) {
      const { parentAbs, name } = this.#resolveParent(args.rel)
      validateNewName(name, name)
      abs = joinAbs(parentAbs, name)
    } else {
      const found = this.#resolve(args.rel)
      if (found.isDir) throw VaultError.notADirectory(args.rel)
      abs = found.abs
    }
    if (!isMd(args.rel)) throw VaultError.invalidPath(args.rel, 'not a note')

    const mayStartPrograms = this.#host.mayStartPrograms() && !this.#search.isHeld
    const receipt = writeNote(
      abs,
      args,
      body,
      this.#selfWrites,
      mayStartPrograms,
      this.#handedOut
    )
    dropLeftBehind(vault.root)
    vault.invalidateSecret(args.rel)
    if (args.create || this.#inEditor?.rel === args.rel) {
      this.#inEditor = { rel: args.rel, mtimeMs: receipt.mtimeMs }
    }
    if (args.create) {
      this.#openNote = args.rel
      this.#repairAndEmit()
    } else {
      const node = vault.tree.resolve(args.rel)
      if (node !== undefined) node.mtime = unixSeconds(receipt.mtimeMs)
    }
    return receipt
  }

  /** `text` is in the file from the start, or there is no file. */
  createNote(parent: string, name: string | null, text: string | null = null): CreateResult {
    const { abs } = this.#resolve(parent)
    const path = joinRel(parent, createNote(abs, name, this.#selfWrites, text).name)
    this.#vault?.invalidateSecret(path)
    return { path, epoch: this.#repairAndEmit() }
  }

  createFolder(parent: string, name: string | null): CreateResult {
    const { abs } = this.#resolve(parent)
    const made = createFolder(abs, name, this.#selfWrites)
    return { path: joinRel(parent, made.name), epoch: this.#repairAndEmit() }
  }

  importEpub(source: string, parent: string): CreateResult {
    const dest = this.#resolve(parent)
    if (!dest.isDir) throw VaultError.notADirectory(parent)
    this.#prefs?.flushPending() // a big book from another disk takes long
    const abs = importEpub(source, dest.abs, this.#selfWrites)
    return { path: joinRel(parent, baseName(abs)), epoch: this.#repairAndEmit() }
  }

  renameEntry(path: string, newName: string): RenameResult {
    const src = this.#resolveEntry(path)
    const dst = renameTarget(src.abs, newName, !src.isDir)
    const done = renameEntry(src.abs, dst, this.#selfWrites)
    return this.#moved(path, joinRel(parentRel(path), baseName(done)))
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
    return this.#moved(path, joinRel(destParent, baseName(done)))
  }

  deleteEntry(path: string, permanent: boolean): DeleteResult {
    const { abs } = this.#resolveEntry(path)
    deleteEntry(abs, path, permanent, this.#selfWrites, (p) => this.#host.trash(p))
    this.#handedOut.clear()
    if (this.#openNote !== null && isAtOrUnder(this.#openNote, path)) this.#openNote = null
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
    const { lastNote } = patch
    /* The page says it a second after the note was opened, and that note may have
     * another path by now. */
    const node = lastNote ? this.#vault?.tree.resolve(lastNote) : undefined
    const isThere = node !== undefined && node.kind !== 'dir'
    if (lastNote === null || (lastNote !== undefined && isThere)) this.#openNote = lastNote
    this.#prefs.saveDebounced()
  }

  /** Never throws: this runs on the way out. */
  flushPrefs(): void {
    try {
      this.#prefs?.flushNow()
    } catch (e) {
      log(`could not write state.json: ${errorText(e)}`)
    }
  }

  revealInOs(path: string): void {
    revealInOs(this.#resolve(path).abs, path)
  }

  async dispose(): Promise<void> {
    clearTimeout(this.#look)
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
  #moved(from: string, to: string): RenameResult {
    const after = (rel: string): string =>
      isAtOrUnder(rel, from) ? to + rel.slice(from.length) : rel
    if (this.#openNote !== null) this.#openNote = after(this.#openNote)
    if (this.#inEditor !== undefined) this.#inEditor.rel = after(this.#inEditor.rel)
    this.#handedOut.clear()
    this.#lookSoon()
    return { path: to, epoch: this.#repairAndEmit() }
  }

  /** What another program writes in the moment before a moved folder is watched again
   *  raises no event. */
  #lookSoon(): void {
    const vault = this.#vault
    clearTimeout(this.#look)
    this.#look = setTimeout(() => {
      if (vault === undefined || this.#vault !== vault) return
      this.#foundByLook = this.#announceMissedChange(vault, true)
    }, LOOK_AFTER_MOVE_MS).unref()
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

  /** Asks nothing of the vault's disk, which may be dead: with no vault open,
   *  the last words of the watcher do not lead to another reading, and no later
   *  save looks at what was saved here. */
  #leaveVault(): void {
    this.#vault = undefined
    this.#openNote = null
    this.#inEditor = undefined
    this.#handedOut.clear()
    this.#selfWrites = new SelfWrites()
    this.#search.cancelAll()
    this.#stopWatcher()
  }

  #stopWatcher(): void {
    this.#watcher?.close()
    this.#watcher = undefined
  }

  /** A vault that cannot be watched still opens; the page shows its banner. */
  #startWatcher(root: string): void {
    try {
      this.#watcher = VaultWatcher.start(
        root,
        this.#selfWrites,
        (ev) => this.#onWatch(ev),
        () => this.#openNote
      )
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
        this.#leaveVault()
        this.#host.emit('nc://vault-lost', { path: ev.path })
        return
      case 'degraded':
        this.#emitDegraded(ev.reason, ev.hint)
    }
  }

  #onFlush(flush: Extract<WatchEvent, { kind: 'flush' }>): void {
    const vault = this.#vault
    if (vault === undefined) return
    const open = this.#openNote
    const abs = open === null ? undefined : joinAbs(vault.root, open)
    const hit = flush.contentHits.find((h) => h.abs === abs)
    if (open !== null && hit !== undefined && hit.mtimeMs !== this.#foundByLook) {
      this.#announce(open, hit.mtimeMs, hit.size)
    }
    this.#foundByLook = undefined
    const epoch = this.#repair()
    if (epoch !== undefined) this.#host.emit('nc://tree-changed', { epoch })
    if (hit === undefined) this.#announceMissedChange(vault)
  }

  #announce(rel: string, mtimeMs: number, size: number): void {
    if (this.#inEditor?.rel === rel) this.#inEditor.mtimeMs = mtimeMs
    this.#host.emit('nc://note-external-change', { path: rel, mtimeMs, size })
  }

  /** The watcher does not list the open note after a flood, after a time without a
   *  watcher, and when the change was still being collected under the path that the
   *  note had before a rename. Never for an unchanged note: the page would reload it
   *  and lose its undo history. The time of the change, if there was one.
   *
   *  `moved`: the move noted the note as it was then as our own work, and with it what
   *  another program had just written. Our own saves are in `#inEditor` anyway. */
  #announceMissedChange(vault: Vault, moved = false): number | undefined {
    const note = this.#inEditor
    if (note === undefined || note.rel !== this.#openNote) return undefined
    const abs = joinAbs(vault.root, note.rel)
    const st = lstatOrUndefined(abs)
    if (st === undefined || mtimeMs(st) === note.mtimeMs) return undefined
    if (!moved && this.#selfWrites.matches(abs, st)) return undefined
    this.#announce(note.rel, mtimeMs(st), Number(st.size))
    return mtimeMs(st)
  }
}

/** `path` itself, or anything inside it. */
function isAtOrUnder(rel: string, path: string): boolean {
  return rel === path || rel.startsWith(`${path}/`)
}
