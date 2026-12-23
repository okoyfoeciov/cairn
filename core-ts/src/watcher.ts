/* Changes that other programs make in the vault (CONTRACT §3.5, §7.3 cases 8
 * and 16). This module only reports them, in batches; the owner of the vault
 * reads the tree again and tells the page.
 *
 * An event is only a hint. Each system words the same change differently and
 * may join several into one, so what happened is always decided by looking at
 * the disk and at what was there before. The unit is a folder: "read this one
 * again" is right for every kind of event, so renames are never paired up.
 *
 * On Linux there is one watch per folder, because the kernel offers no other
 * kind. macOS watches the whole tree with one. */

import { lstat, lstatSync, readFileSync, watch } from 'node:fs'
import type { BigIntStats, FSWatcher } from 'node:fs'
import { basename, join } from 'node:path'

import { canonicalRoot } from './entries.ts'
import { errnoName } from './error.ts'
import { isMd } from './path.ts'
import { readNames } from './scan.ts'
import { lstatOrUndefined, mtimeMs } from './self-writes.ts'
import type { SelfWrites } from './self-writes.ts'

/** A batch is sent after this much quiet. */
export const DEBOUNCE_MS = 150
/** Or after this much noise, so that a long `git checkout` shows progress. */
export const MAX_ACCUM_MS = 750
/** Past this many, reading everything again is cheaper than following a list. */
export const MAX_DIRTY = 512
/** How often the root is checked. A renamed parent folder or an unmount raises
 *  no event at all. */
export const ROOT_CHECK_MS = 500

/** File times come from a clock that moves in steps of up to 10 ms. */
const CLOCK_STEP_NS = 20_000_000n

/** These strings are the event's `reason`; the page chooses its banner by them. */
export type DegradeReason = 'watch-limit' | 'watch-error'

export interface ContentHit {
  abs: string
  mtimeMs: number
  size: number
}

export type WatchEvent =
  /** Read the tree again. `contentHits` are the notes whose text may differ. */
  | { kind: 'flush'; contentHits: ContentHit[]; fullRescan: boolean; dirs: string[] }
  /** The root is gone, and nothing more will come. Do NOT read the tree again. */
  | { kind: 'vaultLost'; path: string }
  /** Some changes will be missed from now on. At most once per watcher. */
  | { kind: 'degraded'; reason: DegradeReason; hint: string }

/** No watcher was started. The vault still opens and still works. */
export class WatchStartError extends Error {
  readonly reason: DegradeReason

  constructor(reason: DegradeReason) {
    super(degradeHint(reason))
    this.name = 'WatchStartError'
    this.reason = reason
  }
}

/** There is no fallback to polling: reading thousands of files on a timer is
 *  the background work this app exists to avoid. */
export function degradeHint(reason: DegradeReason): string {
  return reason === 'watch-limit'
    ? 'The system ran out of file-watch handles. Use Refresh to pick up changes.'
    : 'File watching stopped. Use Refresh to pick up changes.'
}

/** Replaced by tests. */
export const seams = {
  watch: (
    path: string,
    options: { recursive: boolean },
    onEvent: (event: string, name: string | null) => void
  ): FSWatcher => watch(path, options, onEvent),
  /** One watch covers everything below its folder. */
  recursive: process.platform === 'darwin',
  /** The system may report changes from before the watch. */
  replays: process.platform === 'darwin',
  floodSize: floodSize(),
}

/** When the system drops events it says so, but Node does not pass that on. A
 *  queue that overflowed was full, so this many events at once is taken to mean
 *  that some are missing. Half the limit, because events of a folder that is no
 *  longer watched are thrown away uncounted. */
function floodSize(): number {
  if (process.platform === 'darwin') return 1024
  try {
    const max = Number(readFileSync('/proc/sys/fs/inotify/max_queued_events', 'utf8'))
    return max > 0 ? Math.ceil(max / 2) : 8192
  } catch {
    return 8192
  }
}

/** What one flush will say. */
export class Batch {
  readonly #dirs = new Set<string>()
  readonly #hits = new Map<string, ContentHit>()
  #fullRescan = false

  get isEmpty(): boolean {
    return !this.#fullRescan && this.#dirs.size === 0 && this.#hits.size === 0
  }

  rescanEverything(): void {
    this.#fullRescan = true
    this.#dirs.clear()
  }

  addDir(dir: string): void {
    if (this.#fullRescan || this.#dirs.has(dir)) return
    if (this.#dirs.size >= MAX_DIRTY) this.rescanEverything()
    else this.#dirs.add(dir)
  }

  /** The latest one wins for a path. When the list is full the NEW one is
   *  dropped: a hit is the only thing that tells the page its open note
   *  changed, so those already collected must stay. */
  addHit(hit: ContentHit): void {
    if (this.#hits.size >= MAX_DIRTY && !this.#hits.has(hit.abs)) this.rescanEverything()
    else this.#hits.set(hit.abs, hit)
  }

  toEvent(): Extract<WatchEvent, { kind: 'flush' }> {
    return {
      kind: 'flush',
      contentHits: [...this.#hits.values()],
      fullRescan: this.#fullRescan,
      dirs: [...this.#dirs],
    }
  }
}

/** Which folder the root is, whatever its path: an unmount leaves an empty
 *  folder with the same path behind. */
export interface RootId {
  dev: bigint
  ino: bigint
}

export function rootId(root: string): RootId | undefined {
  const st = lstatOrUndefined(root)
  return st?.isDirectory() ? { dev: st.dev, ino: st.ino } : undefined
}

/** True only when the root is certainly no longer that folder. Any other error,
 *  as from a slow network mount, reads as "still here". */
export function rootIsGone(id: RootId, error: unknown, st: BigIntStats | undefined): boolean {
  if (st !== undefined) return !st.isDirectory() || st.dev !== id.dev || st.ino !== id.ino
  const code = errnoName(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** A file as it was when it was last looked at. */
interface Seen {
  mtimeNs: bigint
  ctimeNs: bigint
  size: bigint
  /** It changed at about the time its folder was first watched, so an event for
   *  that change may still be on its way. */
  unreported: boolean
}

interface Folder {
  readonly path: string
  readonly name: string
  files: Map<string, Seen>
  readonly folders: Map<string, Folder>
  /** Stays `undefined` below the root when one watch covers everything. */
  watcher: FSWatcher | undefined
}

function newFolder(path: string): Folder {
  return { path, name: basename(path), files: new Map(), folders: new Map(), watcher: undefined }
}

/** A chmod or an extended attribute, not new text: reloading the open note for
 *  it would throw its undo history away. The change time tells it from a second
 *  write within the same step of the clock. */
function onlyAttributes(was: Seen, st: BigIntStats): boolean {
  return (
    !was.unreported &&
    was.mtimeNs === st.mtimeNs &&
    was.size === st.size &&
    was.ctimeNs !== st.ctimeNs
  )
}

const nowNs = (): bigint => BigInt(Date.now()) * 1_000_000n

export class VaultWatcher {
  /** The canonical path. The tree must be built from the same one: a save is
   *  recognised as our own by its path. */
  readonly root: string
  readonly #id: RootId
  readonly #selfWrites: SelfWrites
  readonly #sink: (ev: WatchEvent) => void
  readonly #top: Folder
  readonly #startedNs = nowNs()
  #batch = new Batch()
  /** When the batch got its first entry. */
  #firstAt: number | undefined
  #flushTimer: NodeJS.Timeout | undefined
  #rootTimer: NodeJS.Timeout | undefined
  #checkingRoot = false
  /** Events in this turn of the event loop. */
  #burst = 0
  #rewatch = false
  #degraded = false
  #closed = false

  private constructor(
    root: string,
    id: RootId,
    selfWrites: SelfWrites,
    sink: (ev: WatchEvent) => void
  ) {
    this.root = root
    this.#id = id
    this.#selfWrites = selfWrites
    this.#sink = sink
    this.#top = newFolder(root)
  }

  static start(
    root: string,
    selfWrites: SelfWrites,
    sink: (ev: WatchEvent) => void
  ): VaultWatcher {
    let real: string
    try {
      real = canonicalRoot(root)
    } catch {
      throw new WatchStartError('watch-error')
    }
    const id = rootId(real)
    if (id === undefined) throw new WatchStartError('watch-error')
    const watcher = new VaultWatcher(real, id, selfWrites, sink)
    try {
      watcher.#follow(watcher.#top, undefined)
    } catch (e) {
      watcher.#stop()
      throw new WatchStartError(reasonFor(e))
    }
    watcher.#rootTimer = setInterval(() => watcher.#checkRoot(), ROOT_CHECK_MS)
    return watcher
  }

  /** What was already collected is still sent, before this returns. */
  close(): void {
    if (this.#closed) return
    this.#stop()
    this.#send()
  }

  #stop(): void {
    this.#closed = true
    clearTimeout(this.#flushTimer)
    clearInterval(this.#rootTimer)
    unwatch(this.#top)
  }

  /* ── the set of watches ─────────────────────────────────────────────────── */

  /** Watch `top` and every folder below it, and note every file. Each folder is
   *  watched BEFORE it is listed: whatever appears in between raises an event,
   *  is in the list, or both.
   *
   *  `news` decides which files already there are reported: `undefined` for
   *  none, otherwise each one that differs from what was known, or that was not
   *  known and whose inode changed at that time or later.
   *
   *  One folder that cannot be watched does not stop the others: the first such
   *  error is thrown at the end. Out of handles, there is no point in going on. */
  #follow(top: Folder, news: bigint | undefined): void {
    let failure: unknown
    const queue = [top]
    /* The queue grows while it is read. */
    for (const folder of queue) {
      const watchedNs = nowNs()
      try {
        if (!this.#watchFolder(folder)) continue
      } catch (e) {
        if (reasonFor(e) === 'watch-limit') throw e
        failure ??= e
        continue
      }
      const known = folder.files
      folder.files = new Map()
      const gone = new Set(folder.folders.keys())
      for (const name of namesIn(folder.path)) {
        if (name.startsWith('.')) continue
        const abs = join(folder.path, name)
        const st = lstatOrUndefined(abs)
        if (st?.isDirectory()) {
          gone.delete(name)
          const sub = folder.folders.get(name) ?? newFolder(abs)
          folder.folders.set(name, sub)
          queue.push(sub)
        } else if (st?.isFile()) {
          const unreported = st.ctimeNs >= watchedNs - CLOCK_STEP_NS
          folder.files.set(name, seen(st, unreported))
          if (news === undefined) continue
          const was = known.get(name)
          const differs =
            was === undefined
              ? st.ctimeNs >= news
              : was.mtimeNs !== st.mtimeNs || was.size !== st.size
          if (differs && !this.#selfWrites.matches(abs, st)) {
            if (isMd(name)) this.#batch.addHit(hit(abs, st))
            this.#batch.addDir(folder.path)
          }
        }
      }
      for (const name of gone) this.#forget(folder, name)
    }
    if (failure !== undefined) throw failure
  }

  /** False when the folder is no longer there. A folder that already has a watch
   *  gets a new one, because it may be another folder with the same name. The
   *  old watch is closed last, so nothing is missed if it is the same one. */
  #watchFolder(folder: Folder): boolean {
    const old = folder.watcher
    if (seams.recursive && (folder !== this.#top || old !== undefined)) return true
    try {
      folder.watcher = seams.watch(folder.path, { recursive: seams.recursive }, (event, name) =>
        this.#onEvent(folder, event === 'rename', name)
      )
    } catch (e) {
      const code = errnoName(e)
      if (folder !== this.#top && (code === 'ENOENT' || code === 'ENOTDIR')) return false
      throw e
    }
    folder.watcher.on('error', (e) => this.#degrade(reasonFor(e)))
    old?.close()
    return true
  }

  #forget(parent: Folder, name: string): void {
    const folder = parent.folders.get(name)
    if (folder === undefined) return
    parent.folders.delete(name)
    unwatch(folder)
  }

  /* ── events ─────────────────────────────────────────────────────────────── */

  /** `name` is one entry of `folder`; with one watch for the whole tree it is a
   *  path. `renamed` covers an entry that appeared or went, too. */
  #onEvent(folder: Folder, renamed: boolean, name: string | null): void {
    if (this.#closed) return
    const flooded = this.#countBurst()
    if (flooded || name === null) {
      this.#batch.rescanEverything()
      this.#rewatch = true
    }
    if (name !== null && !this.#isAboutItself(folder, name)) this.#onEntry(folder, renamed, name)
    if (!this.#closed) this.#schedule()
  }

  #countBurst(): boolean {
    if (this.#burst === 0) {
      setImmediate(() => {
        this.#burst = 0
      })
    }
    this.#burst += 1
    return this.#burst % seams.floodSize === 0
  }

  /** An event about the watched folder itself carries the folder's own name,
   *  which could also be an entry in it. */
  #isAboutItself(folder: Folder, name: string): boolean {
    if (name !== folder.name || folder.files.has(name) || folder.folders.has(name)) return false
    if (lstatOrUndefined(join(folder.path, name)) !== undefined) return false
    if (folder === this.#top) this.#checkRootNow()
    /* Its parent hears about a folder that went away. */
    if (!this.#closed && lstatOrUndefined(folder.path) !== undefined) {
      this.#batch.addDir(folder.path)
    }
    return true
  }

  #onEntry(top: Folder, renamed: boolean, path: string): void {
    const names = path.split('/')
    const last = names.pop()
    /* The walk hides these too. Our own temporary files are among them, and
     * every save makes one. */
    if (last === undefined || path.startsWith('.') || path.includes('/.')) return
    let folder = top
    for (const name of names) {
      const next = folder.folders.get(name)
      if (next === undefined) {
        /* Not known yet: looking at it finds everything inside. */
        this.#look(folder, name, true)
        return
      }
      folder = next
    }
    this.#look(folder, last, renamed)
  }

  #look(folder: Folder, name: string, renamed: boolean): void {
    const abs = join(folder.path, name)
    let st: BigIntStats | undefined
    try {
      st = lstatSync(abs, { bigint: true, throwIfNoEntry: false })
    } catch {
      /* Not known to be gone, so its watches stay. */
      this.#batch.addDir(folder.path)
      return
    }
    if (st === undefined) {
      /* The folder went, too. Its parent hears about that, and knows whether it
       * was our own doing. */
      if (folder !== this.#top && lstatOrUndefined(folder.path) === undefined) return
    } else if (seams.replays && st.ctimeNs < this.#startedNs) return

    const ours = this.#selfWrites.matches(abs, st)
    if (st?.isDirectory()) {
      folder.files.delete(name)
      if (renamed || !folder.folders.has(name)) this.#arrived(folder, name, st, ours)
    } else {
      this.#forget(folder, name)
      if (st?.isFile()) {
        this.#lookAtFile(folder, name, st, renamed, ours)
        return
      }
      folder.files.delete(name)
    }
    if (!ours) this.#batch.addDir(folder.path)
  }

  #lookAtFile(folder: Folder, name: string, st: BigIntStats, renamed: boolean, ours: boolean): void {
    const was = folder.files.get(name)
    folder.files.set(name, seen(st, false))
    if (ours) return
    const newContent = was === undefined || !onlyAttributes(was, st)
    if (newContent && isMd(name)) this.#batch.addHit(hit(join(folder.path, name), st))
    /* New text in a note the tree already has changes nothing in the tree. */
    if (renamed || was === undefined || (newContent && !isMd(name))) {
      this.#batch.addDir(folder.path)
    }
  }

  /** A folder is new, or another one took its name. */
  #arrived(parent: Folder, name: string, st: BigIntStats, ours: boolean): void {
    const folder = parent.folders.get(name) ?? newFolder(join(parent.path, name))
    parent.folders.set(name, folder)
    try {
      /* What is inside and older came along with the folder. In a folder we made
       * or moved, a file of the same moment is one we had just saved. */
      this.#follow(folder, ours ? st.ctimeNs + 1n : st.ctimeNs)
    } catch (e) {
      if (reasonFor(e) === 'watch-limit') this.#degrade('watch-limit')
    }
  }

  /* ── flushing ───────────────────────────────────────────────────────────── */

  #schedule(): void {
    if (this.#batch.isEmpty) return
    const now = performance.now()
    this.#firstAt ??= now
    if (now - this.#firstAt >= MAX_ACCUM_MS) this.#flush()
    else if (this.#flushTimer === undefined) {
      this.#flushTimer = setTimeout(() => this.#flush(), DEBOUNCE_MS)
    } else this.#flushTimer.refresh()
  }

  #flush(): void {
    clearTimeout(this.#flushTimer)
    this.#flushTimer = undefined
    this.#firstAt = undefined
    if (this.#rewatch) {
      /* Before the batch is sent: the reading it causes then covers whatever
       * changed while a folder had no watch. */
      this.#rewatch = false
      try {
        this.#follow(this.#top, 0n)
      } catch (e) {
        this.#degrade(reasonFor(e))
      }
    }
    this.#send()
  }

  #send(): void {
    if (this.#batch.isEmpty) return
    const batch = this.#batch
    this.#batch = new Batch()
    this.#sink(batch.toEvent())
  }

  /** Once: a watcher that failed usually fails again, and a banner that keeps
   *  coming back is worse than what it reports. */
  #degrade(reason: DegradeReason): void {
    if (this.#degraded || this.#closed) return
    this.#degraded = true
    this.#sink({ kind: 'degraded', reason, hint: degradeHint(reason) })
  }

  /* ── the root ───────────────────────────────────────────────────────────── */

  /** Not a synchronous call: on a dead network mount it would never return, and
   *  this thread also has to open another vault. */
  #checkRoot(): void {
    if (this.#checkingRoot) return
    this.#checkingRoot = true
    lstat(this.root, { bigint: true }, (e, st) => {
      this.#checkingRoot = false
      if (rootIsGone(this.#id, e, e === null ? st : undefined)) this.#lost()
    })
  }

  #checkRootNow(): void {
    try {
      if (rootIsGone(this.#id, null, lstatSync(this.root, { bigint: true }))) this.#lost()
    } catch (e) {
      if (rootIsGone(this.#id, e, undefined)) this.#lost()
    }
  }

  #lost(): void {
    if (this.#closed) return
    this.#stop()
    this.#sink({ kind: 'vaultLost', path: this.root })
  }
}

function seen(st: BigIntStats, unreported: boolean): Seen {
  return { mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, size: st.size, unreported }
}

function hit(abs: string, st: BigIntStats): ContentHit {
  return { abs, mtimeMs: mtimeMs(st), size: Number(st.size) }
}

/** A folder that cannot be read, or that just went away, holds nothing to
 *  follow; its parent's events cover both. */
function namesIn(dir: string): string[] {
  try {
    return readNames(dir)
  } catch {
    return []
  }
}

function unwatch(top: Folder): void {
  const stack = [top]
  for (let folder = stack.pop(); folder !== undefined; folder = stack.pop()) {
    folder.watcher?.close()
    folder.watcher = undefined
    for (const sub of folder.folders.values()) stack.push(sub)
  }
}

function reasonFor(e: unknown): DegradeReason {
  const code = errnoName(e)
  return code === 'ENOSPC' || code === 'EMFILE' ? 'watch-limit' : 'watch-error'
}
