/* Changes that other programs make in the vault (CONTRACT §3.5, §7.3 cases 8
 * and 16). This module only reports them, in batches; the owner of the vault
 * reads the tree again and tells the page.
 *
 * An event is only a hint. Each system words the same change differently and
 * may join several into one, so what happened is always decided by looking at
 * the disk and at what was there before. What is said in the end is "read the
 * tree again", which is right for every kind of event, so renames are never
 * paired up.
 *
 * On Linux there is one watch per folder, because the kernel offers no other
 * kind. macOS watches the whole tree with one. */

import { lstat, lstatSync, watch } from 'node:fs'
import type { BigIntStats, FSWatcher } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { canonicalRoot } from './entries.ts'
import { errnoName } from './error.ts'
import { isMd } from './path.ts'
import { readNames } from './scan.ts'
import type { SelfWrites } from './self-writes.ts'
import { lstatOrUndefined, mtimeMs, sameFile } from './stat.ts'
import type { FileId } from './stat.ts'

/** A batch is sent after this much quiet. */
export const DEBOUNCE_MS = 150
/** Or after this much noise, so that a long `git checkout` shows progress. */
export const MAX_ACCUM_MS = 750
/** This many events at once are a flood. Far below the 16,384 that Linux holds:
 *  when that queue overflows, the system says so, but Node does not pass it on. */
const FLOOD_SIZE = 1024
/** How often the root is checked. A renamed parent folder or an unmount raises
 *  no event at all. */
export const ROOT_CHECK_MS = 500

/** Errors that say something about one folder, and nothing about watching. */
const NOT_TO_BE_WATCHED: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'])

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
  /** Read the tree again. `contentHits` are the notes whose text may differ;
   *  after a `fullRescan` some of them may be missing. */
  | { kind: 'flush'; contentHits: ContentHit[]; fullRescan: boolean }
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
  floodSize: FLOOD_SIZE,
}

/** What the next flush will say. */
interface Batch {
  /** When its first change was seen. */
  readonly since: number
  /** By path, so the latest look at a note counts. */
  readonly hits: Map<string, ContentHit>
  /** Events may be missing, so the flush first watches everything anew and
   *  compares it with what is known. */
  fullRescan: boolean
}

/** Which folder the root is: an unmount leaves an empty one with the same path
 *  behind. */
export function rootId(root: string): FileId | undefined {
  const st = lstatOrUndefined(root)
  return st?.isDirectory() ? { dev: st.dev, ino: st.ino } : undefined
}

/** True only when the root is certainly no longer that folder. Any other error,
 *  as from a slow network mount, reads as "still here". */
export function rootIsGone(id: FileId, error: unknown, st: BigIntStats | undefined): boolean {
  if (st !== undefined) return !st.isDirectory() || !sameFile(st, id)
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

/** Nothing here is new, so an event for it can be about the time before the watch.
 *  The change time alone cannot tell: HFS+ leaves it as it is in a rename. */
function isKnown(folder: Folder, name: string, st: BigIntStats): boolean {
  const was = folder.files.get(name)
  if (st.isFile()) {
    return was?.mtimeNs === st.mtimeNs && was.ctimeNs === st.ctimeNs && was.size === st.size
  }
  return !st.isDirectory() && was === undefined && !folder.folders.has(name)
}

const nowNs = (): bigint => BigInt(Date.now()) * 1_000_000n

export class VaultWatcher {
  /** The canonical path. The tree must be built from the same one: a save is
   *  recognised as our own by its path. */
  readonly root: string
  readonly #id: FileId
  readonly #selfWrites: SelfWrites
  readonly #sink: (ev: WatchEvent) => void
  readonly #openNote: () => string | null
  readonly #top: Folder
  readonly #startedNs = nowNs()
  /** `undefined` while there is nothing to say. */
  #batch: Batch | undefined
  #flushTimer: NodeJS.Timeout | undefined
  #rootTimer: NodeJS.Timeout | undefined
  /** The disk has not answered the last regular look yet. */
  #checking = false
  /** Events in this turn of the event loop. */
  #burst = 0
  #degraded = false
  #closed = false

  private constructor(
    root: string,
    id: FileId,
    selfWrites: SelfWrites,
    sink: (ev: WatchEvent) => void,
    openNote: () => string | null
  ) {
    this.root = root
    this.#id = id
    this.#selfWrites = selfWrites
    this.#sink = sink
    this.#openNote = openNote
    this.#top = newFolder(root)
  }

  /** `openNote` is the path in the vault of the note on the screen. */
  static start(
    root: string,
    selfWrites: SelfWrites,
    sink: (ev: WatchEvent) => void,
    openNote: () => string | null = () => null
  ): VaultWatcher {
    let real: string
    try {
      real = canonicalRoot(root)
    } catch {
      throw new WatchStartError('watch-error')
    }
    const id = rootId(real)
    if (id === undefined) throw new WatchStartError('watch-error')
    const watcher = new VaultWatcher(real, id, selfWrites, sink, openNote)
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
          if (differs && !this.#selfWrites.matches(abs, st)) this.#newContent(abs, st)
        }
      }
      for (const name of gone) this.#forget(folder, name)
    }
    if (failure !== undefined) throw failure
  }

  /** False when the folder is no longer there, and when nobody may read it: the
   *  tree shows nothing of it then, so nothing in the tree can be old. A folder
   *  that already has a watch gets a new one, because it may be another folder with
   *  the same name. The old watch is closed last, so nothing is missed if it is the
   *  same one. */
  #watchFolder(folder: Folder): boolean {
    const old = folder.watcher
    if (seams.recursive && (folder !== this.#top || old !== undefined)) return true
    try {
      folder.watcher = seams.watch(folder.path, { recursive: seams.recursive }, (event, name) =>
        this.#onEvent(folder, event === 'rename', name)
      )
    } catch (e) {
      if (folder !== this.#top && NOT_TO_BE_WATCHED.has(errnoName(e) ?? '')) return false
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
      this.#changed().fullRescan = true
      /* Reading events goes on for as long as there are any, and nothing else
       * runs on this thread meanwhile, not even a save. Without watches it ends. */
      if (flooded) unwatch(this.#top)
    } else if (!this.#isAboutItself(folder, name)) this.#onEntry(folder, renamed, name)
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
    /* Its parent hears about a folder that went away. One that is still there may
     * be another folder by now, made at once in place of the old one or uncovered
     * by an unmount, and the old watch hears nothing from it. */
    if (!this.#closed && lstatOrUndefined(folder.path) !== undefined) {
      this.#changed().fullRescan = true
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
      this.#changed()
      return
    }
    if (st === undefined) {
      /* The folder went, too. Its parent hears about that, and knows whether it
       * was our own doing. */
      if (folder !== this.#top && lstatOrUndefined(folder.path) === undefined) return
    } else if (seams.recursive && st.isDirectory() && folder.folders.has(name)) {
      /* Events further down may have been dropped. All that is said then is the
       * name of a folder above, whose own times tell nothing about that, also
       * when they are still as we left them. */
      this.#changed().fullRescan = true
      return
    } else if (seams.replays && st.ctimeNs < this.#startedNs && isKnown(folder, name, st)) return

    const ours = this.#selfWrites.matches(abs, st)
    if (st?.isDirectory()) {
      folder.files.delete(name)
      /* One without a watch may be readable now. */
      if (renamed || folder.folders.get(name)?.watcher === undefined) {
        this.#arrived(folder, name, st, ours)
      }
    } else {
      this.#forget(folder, name)
      if (st?.isFile()) {
        this.#lookAtFile(folder, name, st, renamed, ours)
        return
      }
      folder.files.delete(name)
    }
    if (!ours) this.#changed()
  }

  #lookAtFile(
    folder: Folder,
    name: string,
    st: BigIntStats,
    renamed: boolean,
    ours: boolean
  ): void {
    const was = folder.files.get(name)
    folder.files.set(name, seen(st, false))
    if (ours) return
    if (was === undefined || !onlyAttributes(was, st)) this.#newContent(join(folder.path, name), st)
    else if (renamed) this.#changed()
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

  /** There will be a flush. Returns what it says so far. */
  #changed(): Batch {
    return (this.#batch ??= { since: performance.now(), hits: new Map(), fullRescan: false })
  }

  #newContent(abs: string, st: BigIntStats): void {
    const { hits } = this.#changed()
    if (isMd(abs)) hits.set(abs, { abs, mtimeMs: mtimeMs(st), size: Number(st.size) })
  }

  #schedule(): void {
    if (this.#batch === undefined) return
    if (performance.now() - this.#batch.since >= MAX_ACCUM_MS) this.#flush()
    else if (this.#flushTimer === undefined) {
      this.#flushTimer = setTimeout(() => this.#flush(), DEBOUNCE_MS)
    } else this.#flushTimer.refresh()
  }

  #flush(): void {
    clearTimeout(this.#flushTimer)
    this.#flushTimer = undefined
    if (this.#batch?.fullRescan) {
      /* Before the batch is sent: the reading it causes then covers whatever
       * changed while a folder had no watch. */
      try {
        this.#follow(this.#top, 0n)
      } catch (e) {
        this.#degrade(reasonFor(e))
      }
    }
    this.#send()
  }

  #send(): void {
    if (this.#batch === undefined) return
    const { hits, fullRescan } = this.#batch
    this.#batch = undefined
    this.#sink({ kind: 'flush', contentHits: [...hits.values()], fullRescan })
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
   *  this thread also has to open another vault. Never two at a time, because
   *  each one holds one of the few threads that Node has for this. */
  #checkRoot(): void {
    if (this.#checking) return
    this.#checking = true
    lstat(this.root, { bigint: true }, (e, st) => {
      this.#checking = false
      if (rootIsGone(this.#id, e, e === null ? st : undefined)) this.#lost()
      else if (seams.recursive && !this.#closed) this.#checkOpenNote()
    })
  }

  /** macOS can drop events without a word. The tree is then old until the next
   *  one, but old text on the screen would be edited and refused at the save.
   *  Asked like the root: a dead disk may still answer for that one. */
  #checkOpenNote(): void {
    const rel = this.#openNote()
    if (rel === null) return
    this.#checking = true
    lstat(join(this.root, rel), { bigint: true }, (e, st) => {
      this.#checking = false
      const was = this.#knownFile(rel)
      if (e !== null || was === undefined) return
      if (was.mtimeNs !== st.mtimeNs || was.size !== st.size) this.#onEvent(this.#top, false, rel)
    })
  }

  #knownFile(rel: string): Seen | undefined {
    let folder: Folder | undefined = this.#top
    for (const name of dirname(rel).split('/')) {
      if (name !== '.') folder = folder?.folders.get(name)
    }
    return folder?.files.get(basename(rel))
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
