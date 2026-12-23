import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import type { BigIntStats, FSWatcher } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

import { canonicalRoot, createFolder, createNote, renameEntry } from '../src/entries.ts'
import { walkVault } from '../src/scan.ts'
import { lstatOrUndefined, SelfWrites } from '../src/self-writes.ts'
import {
  Batch,
  DEBOUNCE_MS,
  degradeHint,
  MAX_ACCUM_MS,
  MAX_DIRTY,
  rootId,
  rootIsGone,
  seams,
  VaultWatcher,
  WatchStartError,
} from '../src/watcher.ts'
import type { WatchEvent } from '../src/watcher.ts'

const onLinux = process.platform === 'linux'
const isRoot = process.getuid?.() === 0

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-watch-')))
  t.after(() => {
    if (existsSync(dir)) execFileSync('chmod', ['-R', 'u+rwX', dir])
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

type Flush = Extract<WatchEvent, { kind: 'flush' }>

/** A watcher, and everything it said. */
class Watched {
  readonly events: WatchEvent[] = []
  readonly watcher: VaultWatcher

  constructor(t: TestContext, root: string, selfWrites = new SelfWrites()) {
    this.watcher = VaultWatcher.start(root, selfWrites, (ev) => this.events.push(ev))
    t.after(() => this.watcher.close())
  }
  get flushes(): Flush[] {
    return this.events.filter((ev) => ev.kind === 'flush')
  }
  get dirs(): string[] {
    return this.flushes.flatMap((f) => f.dirs)
  }
  get hits(): Flush['contentHits'] {
    return this.flushes.flatMap((f) => f.contentHits)
  }
  get lost(): string | undefined {
    return this.events.find((ev) => ev.kind === 'vaultLost')?.path
  }
  async until(what: string, done: () => boolean, ms = 10_000): Promise<void> {
    const end = performance.now() + ms
    while (!done()) {
      if (performance.now() > end) assert.fail(`${what}: ${JSON.stringify(this.events)}`)
      await sleep(10)
    }
  }
  /** What is said within `ms`, and nothing from before. */
  async during(ms: number): Promise<void> {
    this.events.length = 0
    await sleep(ms)
  }
}

/** The order of a real save: the destination's fingerprint is recorded from the
 *  temporary file, before the rename. */
function saveAsOurs(dest: string, text: string, selfWrites: SelfWrites): void {
  const tmp = join(dirname(dest), '.selftest.tmp')
  writeFileSync(tmp, text)
  const st = lstatOrUndefined(tmp) ?? assert.fail()
  selfWrites.recordExisting(dest, st)
  renameSync(tmp, dest)
}

/* ── a batch ──────────────────────────────────────────────────────────────── */

test('dirty folders are listed once, and a full list means everything', () => {
  const batch = new Batch()
  assert.ok(batch.isEmpty)
  batch.addDir('/v/A')
  batch.addDir('/v/A')
  assert.deepEqual(batch.toEvent().dirs, ['/v/A'])
  assert.equal(batch.toEvent().fullRescan, false)
  for (let i = 1; i < MAX_DIRTY; i++) batch.addDir(`/v/d${i}`)
  assert.equal(batch.toEvent().dirs.length, MAX_DIRTY)
  assert.equal(batch.toEvent().fullRescan, false)
  batch.addDir('/v/one-more')
  assert.deepEqual(batch.toEvent(), {
    kind: 'flush',
    contentHits: [],
    fullRescan: true,
    dirs: [],
  })
  batch.addDir('/v/later')
  assert.deepEqual(batch.toEvent().dirs, [], 'a full rescan carries no list')
})

/* The hits are what tells the page that its open note changed. */
test('content hits survive overflow and the incoming one is dropped', () => {
  const batch = new Batch()
  const hit = (n: number) => ({ abs: `/v/n${n}.md`, mtimeMs: 1_000 + n, size: n })
  batch.addHit(hit(0))
  batch.addHit({ abs: '/v/n0.md', mtimeMs: 9_999, size: 7 })
  assert.equal(batch.toEvent().contentHits.length, 1)
  for (let i = 1; i < MAX_DIRTY; i++) batch.addHit(hit(i))
  assert.equal(batch.toEvent().fullRescan, false)
  for (let i = MAX_DIRTY; i < MAX_DIRTY + 5; i++) batch.addHit(hit(i))

  const { contentHits, fullRescan } = batch.toEvent()
  assert.equal(fullRescan, true)
  assert.equal(contentHits.length, MAX_DIRTY)
  assert.deepEqual(contentHits[0], { abs: '/v/n0.md', mtimeMs: 9_999, size: 7 })
  batch.addHit({ abs: '/v/n3.md', mtimeMs: 5, size: 5 })
  assert.equal(batch.toEvent().contentHits[3]?.mtimeMs, 5, 'a known path is still renewed')
})

/* ── the root's identity ──────────────────────────────────────────────────── */

test('the root’s identity detects loss, but not the same folder', (t) => {
  const base = tempDir(t)
  const root = join(base, 'vault')
  mkdirSync(root)
  const id = rootId(root) ?? assert.fail()
  const gone = (path: string): boolean => {
    try {
      return rootIsGone(id, null, lstatOrThrow(path))
    } catch (e) {
      return rootIsGone(id, e, undefined)
    }
  }
  assert.equal(gone(root), false)

  const away = join(base, 'away')
  renameSync(root, away)
  assert.equal(gone(root), true, 'missing')
  assert.equal(gone(away), false, 'it is the folder that counts, not its path')
  mkdirSync(root)
  assert.equal(gone(root), true, 'another folder at the same path')
  rmSync(root, { recursive: true })
  writeFileSync(root, '')
  assert.equal(gone(root), true, 'a file at the same path')
  assert.equal(gone(join(root, 'x')), true, 'ENOTDIR')
  assert.equal(rootId(root), undefined)
  assert.equal(rootId(join(base, 'nope')), undefined)

  if (isRoot) return
  const locked = join(base, 'locked')
  mkdirSync(locked)
  renameSync(away, join(locked, 'away'))
  chmodSync(locked, 0o000)
  assert.throws(() => lstatOrThrow(join(locked, 'away')), { code: 'EACCES' })
  assert.equal(gone(join(locked, 'away')), false, 'EACCES was read as a lost vault')
  assert.equal(rootIsGone(id, Object.assign(new Error(), { code: 'EIO' }), undefined), false)
  assert.equal(rootIsGone(id, Object.assign(new Error(), { code: 'ESTALE' }), undefined), false)
})

/* ── the real file system ─────────────────────────────────────────────────── */

describe('live', { concurrency: true }, () => {
  test('our own write does not echo', async (t) => {
    const root = tempDir(t)
    const note = join(root, 'Misc.md')
    writeFileSync(note, 'before\n')
    const selfWrites = new SelfWrites()
    const w = new Watched(t, root, selfWrites)
    saveAsOurs(note, 'after\n', selfWrites)
    await sleep(1_000)
    assert.deepEqual(w.events, [])
  })

  test('our own creates and renames do not echo, and what they made is watched', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'Old/Deep'), { recursive: true })
    writeFileSync(join(root, 'Old/Deep/a.md'), 'a\n')
    const selfWrites = new SelfWrites()
    const w = new Watched(t, root, selfWrites)

    createFolder(root, 'Made', selfWrites)
    /* The page saves the open note right before it renames a folder above it. */
    saveAsOurs(join(root, 'Old/Deep/a.md'), 'saved\n', selfWrites)
    renameEntry(join(root, 'Old'), join(root, 'New'), selfWrites)
    createNote(root, 'n.md', selfWrites)
    await sleep(700)
    assert.deepEqual(w.events, [])

    writeFileSync(join(root, 'Made/x.md'), 'x')
    writeFileSync(join(root, 'New/Deep/a.md'), 'changed outside\n')
    await w.until('both folders are watched', () => w.dirs.includes(join(root, 'Made')))
    assert.deepEqual(
      w.hits.map((h) => h.abs).sort(),
      [join(root, 'Made/x.md'), join(root, 'New/Deep/a.md')]
    )
  })

  test('a file somebody adds to a folder we just moved is not taken for ours', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'Old/Deep'), { recursive: true })
    const selfWrites = new SelfWrites()
    const w = new Watched(t, root, selfWrites)
    renameEntry(join(root, 'Old'), join(root, 'New'), selfWrites)
    sleepSync(30)
    /* Before the watcher has heard of the move. */
    writeFileSync(join(root, 'New/Deep/theirs.md'), 'x')
    await w.until('the new note is reported', () => w.dirs.includes(join(root, 'New/Deep')))
    assert.deepEqual(w.hits.map((h) => h.abs), [join(root, 'New/Deep/theirs.md')])
  })

  test('a write from before the watcher started is not an external change', async (t) => {
    const root = tempDir(t)
    writeFileSync(join(root, 'Prior.md'), 'written before the watcher\n')
    const w = new Watched(t, root)
    await sleep(1_000)
    assert.deepEqual(w.events, [])
  })

  test('a write right after the start is not history', async (t) => {
    for (let i = 0; i < 5; i++) {
      const root = tempDir(t)
      const note = join(root, 'Note.md')
      writeFileSync(note, 'aaa\n')
      const w = new Watched(t, root)
      writeFileSync(note, 'bbb\n')
      await w.until('the first edit arrives', () => w.hits.some((h) => h.abs === note))
    }
  })

  test('a restore that backdates the mtime still arrives', async (t) => {
    const root = tempDir(t)
    const note = join(root, 'Restored.md')
    writeFileSync(note, 'original\n')
    const w = new Watched(t, root)
    await sleep(100)
    writeFileSync(note, 'restored from a backup, with the old mtime\n')
    utimesSync(note, 1_000_000_000, 1_000_000_000)
    await w.until('the restored note arrives', () => w.hits.length > 0)
    assert.deepEqual(w.hits, [{ abs: note, mtimeMs: 1_000_000_000_000, size: 43 }])
  })

  test('an external edit arrives, and marks no folder', async (t) => {
    const root = tempDir(t)
    const note = join(root, 'Misc.md')
    writeFileSync(note, 'before\n')
    const w = new Watched(t, root)
    await sleep(100)
    writeFileSync(note, 'an edit from Obsidian\n')
    await w.until('the edit arrives', () => w.hits.length > 0)
    const { mtimeNs } = lstatOrThrow(note)
    assert.deepEqual(w.hits, [{ abs: note, mtimeMs: Number(mtimeNs / 1_000_000n), size: 22 }])
    assert.deepEqual(w.dirs, [])
  })

  test('an external create marks the folder', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'Sub'))
    const w = new Watched(t, root)
    writeFileSync(join(root, 'Sub/New.md'), 'x')
    await w.until('the folder is marked', () => w.dirs.includes(join(root, 'Sub')))
  })

  test('an external epub copy marks the folder', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'Books'))
    const w = new Watched(t, root)
    writeFileSync(join(root, 'Books/Holes.epub'), 'PK\x03\x04')
    await w.until('the folder is marked', () => w.dirs.includes(join(root, 'Books')))
    assert.deepEqual(w.hits, [])
  })

  test('an external delete marks the folder', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'Sub'))
    writeFileSync(join(root, 'Sub/a.md'), 'x')
    const w = new Watched(t, root)
    unlinkSync(join(root, 'Sub/a.md'))
    await w.until('the folder is marked', () => w.dirs.includes(join(root, 'Sub')))
    assert.deepEqual(w.hits, [])
  })

  test('a rename marks both folders', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'A'))
    mkdirSync(join(root, 'B'))
    writeFileSync(join(root, 'A/x.md'), 'x')
    const w = new Watched(t, root)
    await sleep(100)
    renameSync(join(root, 'A/x.md'), join(root, 'B/y.md'))
    await w.until('a flush', () => w.flushes.length > 0)
    assert.deepEqual(w.dirs.sort(), [join(root, 'A'), join(root, 'B')])
  })

  test('reading a note is not a change', async (t) => {
    const root = tempDir(t)
    writeFileSync(join(root, 'a.md'), 'x')
    const w = new Watched(t, root)
    readFileSync(join(root, 'a.md'))
    readdirSync(root)
    await sleep(600)
    assert.deepEqual(w.events, [])
  })

  test('an external rename-over arrives', async (t) => {
    const root = tempDir(t)
    const note = join(root, 'Open.md')
    writeFileSync(note, 'before\n')
    const w = new Watched(t, root)
    /* A hidden temporary file is gedit's way, a visible one is Kate's. */
    for (const [tmp, body] of [
      ['.goutputstream-XYZ', 'saved by gedit\n'],
      ['Open.md.Qk3xYz', 'saved by kate, longer\n'],
    ] as const) {
      writeFileSync(join(root, tmp), body)
      renameSync(join(root, tmp), note)
      await w.until(`the save through ${tmp}`, () =>
        w.hits.some((h) => h.abs === note && h.size === body.length)
      )
    }
  })

  test('a chmod is not new content', async (t) => {
    const root = tempDir(t)
    writeFileSync(join(root, 'Open.md'), 'text\n')
    writeFileSync(join(root, 'Edited.md'), 'text\n')
    writeFileSync(join(root, 'photo.png'), 'x')
    await sleep(50)
    const w = new Watched(t, root)
    chmodSync(join(root, 'Open.md'), 0o600)
    chmodSync(join(root, 'photo.png'), 0o600)
    await sleep(600)
    assert.deepEqual(w.events, [])

    appendFileSync(join(root, 'Edited.md'), 'more')
    await w.until('a real edit still arrives', () => w.hits.length === 1)
    await sleep(100)
    chmodSync(join(root, 'Edited.md'), 0o600)
    await w.during(600)
    assert.deepEqual(w.events, [])
  })

  test('a metadata change to our own save is not external after the ttl', async (t) => {
    const root = tempDir(t)
    const note = join(root, 'Open.md')
    writeFileSync(note, 'before\n')
    let clock = 0
    const selfWrites = new SelfWrites(() => clock)
    const w = new Watched(t, root, selfWrites)
    saveAsOurs(note, 'after\n', selfWrites)
    await sleep(500)
    assert.deepEqual(w.events, [], 'no echo')

    clock = 60_000
    chmodSync(note, 0o600)
    await sleep(600)
    assert.deepEqual(w.hits, [])
  })

  test('a hidden name is never reported', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, '.obsidian'))
    mkdirSync(join(root, 'A'))
    const w = new Watched(t, root)
    writeFileSync(join(root, '.obsidian/app.json'), '{}')
    writeFileSync(join(root, 'A/.a.md.tmp-1-0'), 'x')
    writeFileSync(join(root, '.DS_Store'), 'x')
    mkdirSync(join(root, '.git/objects'), { recursive: true })
    await sleep(100)
    writeFileSync(join(root, '.git/objects/x.md'), 'x')
    await sleep(600)
    assert.deepEqual(w.events, [])
  })

  test('a vault whose own path has a hidden part is watched', async (t) => {
    const root = join(tempDir(t), '.config/.notes')
    mkdirSync(root, { recursive: true })
    const w = new Watched(t, root)
    writeFileSync(join(root, 'a.md'), 'x')
    await w.until('the create arrives', () => w.dirs.includes(root))
  })

  test('a symlinked folder is not watched', async (t) => {
    const base = tempDir(t)
    const root = join(base, 'vault')
    const target = join(base, 'target')
    mkdirSync(root)
    mkdirSync(join(target, 'build/obj'), { recursive: true })
    symlinkSync(target, join(root, 'Projects'))
    const w = new Watched(t, root)
    for (let i = 0; i < 10; i++) {
      writeFileSync(join(target, 'build/obj', `${i}.o`), 'obj')
      writeFileSync(join(target, 'build/obj', `${i}.md`), 'md')
      writeFileSync(join(target, `${i}.md`), 'md')
    }
    await sleep(700)
    assert.deepEqual(w.events, [])
    assert.equal(walkVault(root, 0, 1).tree.resolve('Projects'), undefined)

    symlinkSync(target, join(root, 'Later'))
    await w.until('the link itself is a change', () => w.dirs.includes(root))
    writeFileSync(join(target, 'more.md'), 'md')
    await w.during(500)
    assert.deepEqual(w.events, [])
  })

  test('fingerprints and events must share one canonical root', async (t) => {
    const base = tempDir(t)
    const vault = join(base, 'vault')
    const picked = join(base, 'vault-link')
    mkdirSync(vault)
    symlinkSync(vault, picked)
    assert.equal(canonicalRoot(picked), vault)

    const selfWrites = new SelfWrites()
    const w = new Watched(t, picked, selfWrites)
    assert.equal(w.watcher.root, vault)

    /* Recorded under the picked path, our own save comes back. */
    saveAsOurs(join(picked, 'Misc.md'), 'ours\n', selfWrites)
    await w.until('the mismatch shows', () => w.flushes.length > 0)
    await sleep(300)
    saveAsOurs(join(vault, 'Misc2.md'), 'ours\n', selfWrites)
    await w.during(600)
    assert.deepEqual(w.events, [])
  })

  test('a burst becomes few flushes', async (t) => {
    const root = tempDir(t)
    const w = new Watched(t, root)
    for (let i = 0; i < 40; i++) writeFileSync(join(root, `n${i}.md`), 'x')
    await w.until('a flush', () => w.flushes.length > 0)
    await sleep(400)
    assert.equal(w.flushes.length, 1)
    assert.equal(w.hits.length, 40)
    assert.deepEqual(w.dirs, [root])
  })

  test('noise without a pause is still reported in time', async (t) => {
    const root = tempDir(t)
    const w = new Watched(t, root)
    const from = performance.now()
    let first: number | undefined
    while (performance.now() - from < 2 * MAX_ACCUM_MS + 300) {
      writeFileSync(join(root, 'log.md'), String(performance.now()))
      await sleep(20)
      if (w.flushes.length > 0) first ??= performance.now() - from
    }
    assert.ok(first !== undefined && first >= MAX_ACCUM_MS - 50 && first < MAX_ACCUM_MS + 400, `${first}`)
    assert.equal(w.flushes.length, 2)
  })

  /* ── folders that come and go ───────────────────────────────────────────── */

  /** Every folder still reports a change in it, and nothing else does. */
  async function assertAllWatched(w: Watched, root: string): Promise<void> {
    await sleep(400)
    const tree = walkVault(root, 0, 1).tree
    const dirs = [tree.root, ...tree.preorder()].filter((n) => n.kind === 'dir')
    w.events.length = 0
    for (const dir of dirs) writeFileSync(join(tree.absPath(dir), 'probe.png'), 'x')
    await w.until('every folder is watched', () => new Set(w.dirs).size >= dirs.length)
    assert.deepEqual([...new Set(w.dirs)].sort(), dirs.map((d) => tree.absPath(d)).sort())
    w.events.length = 0
  }

  test('no change is lost while a tree of folders is made quickly', async (t) => {
    const root = tempDir(t)
    const w = new Watched(t, root)
    let seen: string[] = []
    const relsNow = (): string[] => {
      const { tree } = walkVault(root, 0, 1)
      return [...tree.preorder()].map((n) => tree.relPath(n))
    }
    /* What the vault's owner does on a flush. */
    const reader = setInterval(() => {
      if (w.flushes.length > 0) {
        w.events.length = 0
        seen = relsNow()
      }
    }, 1)
    t.after(() => clearInterval(reader))
    /* Another process, so that the folders appear while they are being added. */
    await promisify(execFile)('sh', [
      '-c',
      `cd "$1" && for a in 1 2 3 4 5 6 7 8; do
         mkdir -p $a/x/y/z && echo n > $a/x/y/z/deep.md && echo n > $a/x/n.md
         for b in 1 2 3 4 5 6 7 8 9 10; do mkdir -p $a/$b/s && echo n > $a/$b/s/n.md; done
       done`,
      'sh',
      root,
    ])
    await sleep(600)
    clearInterval(reader)
    const now = relsNow()
    assert.equal(now.length, 8 * (4 + 2 + 10 * 3))
    assert.deepEqual(seen, now, 'the last flush came after the last change')
    await assertAllWatched(w, root)
  })

  test('a whole folder that is copied, moved in or moved around stays watched', async (t) => {
    const base = tempDir(t)
    const root = join(base, 'vault')
    mkdirSync(join(root, 'A/B/C'), { recursive: true })
    mkdirSync(join(base, 'outside/P/Q'), { recursive: true })
    writeFileSync(join(base, 'outside/P/Q/old.md'), 'x')
    await sleep(50)
    const w = new Watched(t, root)

    renameSync(join(base, 'outside'), join(root, 'In'))
    cpSync(join(root, 'A'), join(root, 'Copy'), { recursive: true })
    renameSync(join(root, 'A'), join(root, 'Copy/Moved'))
    await w.until('the root is marked', () => w.dirs.includes(root))
    assert.deepEqual(w.hits, [], 'text that came along unchanged is not new text')
    await assertAllWatched(w, root)

    /* The old path is free for another folder. */
    mkdirSync(join(root, 'A/B'), { recursive: true })
    await assertAllWatched(w, root)

    renameSync(join(root, 'In'), join(base, 'out-again'))
    await w.until('the root is marked', () => w.dirs.includes(root))
    writeFileSync(join(base, 'out-again/P/Q/old.md'), 'not in the vault any more')
    await w.during(500)
    assert.deepEqual(w.events, [])
  })

  test('a folder replaced by one of the same name stays watched', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'A/A'), { recursive: true })
    writeFileSync(join(root, 'A/Open.md'), 'old text\n')
    const w = new Watched(t, root)
    /* All at once, so the first event already finds the new one. */
    rmSync(join(root, 'A'), { recursive: true })
    mkdirSync(join(root, 'A/A'), { recursive: true })
    writeFileSync(join(root, 'A/Open.md'), 'new text\n')
    await w.until('the new text arrives', () =>
      w.hits.some((h) => h.abs === join(root, 'A/Open.md'))
    )
    await assertAllWatched(w, root)
  })

  test('a folder and an entry in it may have one name', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'Same/Same'), { recursive: true })
    const selfWrites = new SelfWrites()
    const w = new Watched(t, root, selfWrites)
    await assertAllWatched(w, root)
    rmSync(join(root, 'Same/Same'), { recursive: true })
    await w.until('its removal marks the folder', () => w.dirs.includes(join(root, 'Same')))
    await w.during(300)
    writeFileSync(join(root, 'Same/Same'), 'a file now')
    await w.until('a flush', () => w.flushes.length > 0)
    assert.deepEqual(w.dirs, [join(root, 'Same')])

    selfWrites.recordRemoved(join(root, 'Same/Same'))
    unlinkSync(join(root, 'Same/Same'))
    await w.during(400)
    assert.deepEqual(w.events, [], 'our own delete does not echo here either')
  })

  /* ── the root goes ──────────────────────────────────────────────────────── */

  const loss = (name: string, act: (root: string, base: string) => void): void => {
    test(name, async (t) => {
      const base = tempDir(t)
      const root = join(base, 'Sync/Notes')
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'a.md'), 'x')
      const w = new Watched(t, root)
      act(root, base)
      await w.until('the vault is lost', () => w.lost !== undefined, 5_000)
      assert.equal(w.lost, root)
      await w.during(600)
      assert.deepEqual(w.events, [], 'and nothing is said after that')
    })
  }
  loss('a removed root is reported', (root) => rmSync(root, { recursive: true }))
  loss('a renamed root is reported', (root) => renameSync(root, `${root}-away`))
  loss('a renamed parent folder is reported', (_, base) => {
    renameSync(join(base, 'Sync'), join(base, 'Syncthing'))
    writeFileSync(join(base, 'Syncthing/Notes/a.md'), 'typed after the move')
  })
  loss('another folder in the root’s place is reported', (root) => {
    renameSync(root, `${root}-away`)
    mkdirSync(root)
  })

  /* ── the end ────────────────────────────────────────────────────────────── */

  test('closing is quick, sends what was collected, and is the end', async (t) => {
    const root = tempDir(t)
    for (let i = 0; i < 100; i++) mkdirSync(join(root, `d${i}`))
    const w = new Watched(t, root)
    writeFileSync(join(root, 'a.md'), 'x')
    await sleep(DEBOUNCE_MS / 3)
    assert.deepEqual(w.events, [])
    const from = performance.now()
    w.watcher.close()
    assert.ok(performance.now() - from < 500)
    assert.deepEqual(w.dirs, [root])

    writeFileSync(join(root, 'b.md'), 'x')
    rmSync(root, { recursive: true })
    await w.during(700)
    w.watcher.close()
    assert.deepEqual(w.events, [])
  })

  test('a folder nobody may read stops the start, but not a folder that comes later', async (t) => {
    if (isRoot || !onLinux) return t.skip('nothing is refused here')
    const root = tempDir(t)
    mkdirSync(join(root, 'Locked'), 0o000)
    assert.throws(() => new Watched(t, root), { name: 'WatchStartError', reason: 'watch-error' })

    chmodSync(join(root, 'Locked'), 0o755)
    const w = new Watched(t, root)
    const from = tempDir(t)
    for (const name of ['1', '2-locked', '3']) mkdirSync(join(from, 'New', name), { recursive: true })
    chmodSync(join(from, 'New/2-locked'), 0o000)
    renameSync(join(from, 'New'), join(root, 'New'))
    await w.until('the folder is marked', () => w.dirs.includes(root))
    writeFileSync(join(root, 'New/3/x.md'), 'x')
    await w.until('its neighbours are watched', () => w.dirs.includes(join(root, 'New/3')))
    assert.ok(w.events.every((ev) => ev.kind === 'flush'))
  })
})

/* ── without the real watches; one at a time, because the seams are shared ── */

/** Stands in for `fs.watch`. The disk is real, the events are the test's. */
class Scripted {
  readonly open = new Map<string, (event: string, name: string | null) => void>()
  readonly log: string[]
  /** Not closed yet, a replaced watch included. */
  live = 0
  failWith: ((path: string) => string | undefined) | undefined

  constructor(t: TestContext, options: { recursive: boolean; floodSize?: number }, log: string[] = []) {
    this.log = log
    const real = { ...seams }
    t.after(() => Object.assign(seams, real))
    seams.recursive = options.recursive
    seams.replays = false
    seams.floodSize = options.floodSize ?? 1_000_000
    seams.watch = (path, { recursive }, onEvent) => {
      assert.equal(recursive, options.recursive)
      const code = this.failWith?.(path)
      if (code !== undefined) throw Object.assign(new Error(code), { code })
      this.log.push(`watch ${path}`)
      this.open.set(path, onEvent)
      this.live += 1
      const close = (): void => {
        this.live -= 1
        if (this.open.get(path) === onEvent) this.open.delete(path)
      }
      return Object.assign(new EventEmitter(), { close }) as unknown as FSWatcher
    }
  }
  send(dir: string, event: 'rename' | 'change', name: string | null): void {
    const onEvent = this.open.get(dir) ?? assert.fail(`${dir} is not watched`)
    onEvent(event, name)
  }
}

const QUIET_MS = DEBOUNCE_MS + 50

test('running out of handles degrades instead of failing the vault', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Sub'))
  const script = new Scripted(t, { recursive: false })
  const reasonOf = (code: string, at: string): string => {
    script.failWith = (path) => (path === at ? code : undefined)
    try {
      VaultWatcher.start(root, new SelfWrites(), () => assert.fail('a failed start says nothing'))
    } catch (e) {
      assert.ok(e instanceof WatchStartError)
      assert.equal(e.message, degradeHint(e.reason))
      assert.equal(script.live, 0, 'a failed start leaves no watch behind')
      return e.reason
    }
    return assert.fail('the start must fail')
  }
  assert.equal(reasonOf('ENOSPC', root), 'watch-limit')
  assert.equal(reasonOf('ENOSPC', join(root, 'Sub')), 'watch-limit')
  assert.equal(reasonOf('EMFILE', root), 'watch-limit')
  assert.equal(reasonOf('EACCES', root), 'watch-error')
  assert.equal(reasonOf('ENOENT', root), 'watch-error')

  script.failWith = undefined
  for (const path of [join(root, 'nope'), join(root, 'file.md')]) {
    if (path.endsWith('.md')) writeFileSync(path, 'x')
    assert.throws(() => VaultWatcher.start(path, new SelfWrites(), () => {}), {
      reason: 'watch-error',
    })
  }
  assert.match(degradeHint('watch-limit'), /ran out of file-watch handles/)
  assert.match(degradeHint('watch-error'), /File watching stopped/)
})

test('a folder that vanishes during the start is not an error', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Gone'))
  mkdirSync(join(root, 'Kept'))
  const script = new Scripted(t, { recursive: false })
  script.failWith = (path) => (path.endsWith('Gone') ? 'ENOENT' : undefined)
  new Watched(t, root)
  assert.deepEqual([...script.open.keys()], [root, join(root, 'Kept')])
})

test('running out of handles later is reported once, and the rest goes on', async (t) => {
  const root = tempDir(t)
  const script = new Scripted(t, { recursive: false })
  const w = new Watched(t, root)
  script.failWith = () => 'ENOSPC'
  for (const name of ['A', 'B']) {
    mkdirSync(join(root, name))
    script.send(root, 'rename', name)
  }
  await sleep(QUIET_MS)
  assert.deepEqual(w.events, [
    { kind: 'degraded', reason: 'watch-limit', hint: degradeHint('watch-limit') },
    { kind: 'flush', contentHits: [], fullRescan: false, dirs: [root] },
  ])
})

test('a watch that fails while running is reported once', (t) => {
  const root = tempDir(t)
  new Scripted(t, { recursive: false })
  const open = seams.watch
  const made: FSWatcher[] = []
  seams.watch = (...args) => {
    const watcher = open(...args)
    made.push(watcher)
    return watcher
  }
  const w = new Watched(t, root)
  made[0]?.emit('error', Object.assign(new Error(), { code: 'EIO' }))
  made[0]?.emit('error', Object.assign(new Error(), { code: 'EIO' }))
  assert.deepEqual(w.events, [
    { kind: 'degraded', reason: 'watch-error', hint: degradeHint('watch-error') },
  ])
})

test('a name arriving at an existing note is a content hit', async (t) => {
  const root = tempDir(t)
  const note = join(root, 'n.md')
  writeFileSync(note, '123')
  const script = new Scripted(t, { recursive: false })
  const w = new Watched(t, root)

  const next = async (event: 'rename' | 'change', name: string): Promise<Flush> => {
    w.events.length = 0
    script.send(root, event, name)
    await sleep(QUIET_MS)
    assert.equal(w.events.length, 1)
    return w.flushes[0] ?? assert.fail()
  }
  writeFileSync(join(root, '.tmp'), '12345')
  renameSync(join(root, '.tmp'), note)
  let flush = await next('rename', 'n.md')
  assert.deepEqual(flush.contentHits.map((h) => [h.abs, h.size]), [[note, 5]])
  assert.deepEqual(flush.dirs, [root], 'the name may be new to the tree')

  flush = await next('rename', 'gone.md')
  assert.deepEqual([flush.contentHits, flush.dirs], [[], [root]])
  flush = await next('change', 'gone.md')
  assert.deepEqual([flush.contentHits, flush.dirs], [[], [root]])
  mkdirSync(join(root, 'folder.md'))
  flush = await next('change', 'folder.md')
  assert.deepEqual([flush.contentHits, flush.dirs], [[], [root]])
})

/* A chmod moves the change time. Two writes within one step of the clock leave
 * all the times alike, so an event with nothing new to show may be the second. */
test('an event that a chmod does not explain is a content hit', async (t) => {
  const root = tempDir(t)
  const note = join(root, 'n.md')
  writeFileSync(note, 'one')
  await sleep(50)
  const script = new Scripted(t, { recursive: false })
  const w = new Watched(t, root)
  script.send(root, 'change', 'n.md')
  await sleep(QUIET_MS)
  assert.deepEqual(w.hits.map((h) => h.abs), [note])
  w.events.length = 0
  chmodSync(note, 0o600)
  script.send(root, 'change', 'n.md')
  await sleep(QUIET_MS)
  assert.deepEqual(w.events, [])
})

test('a write between a folder’s watch and its listing is reported', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Sub'))
  writeFileSync(join(root, 'Sub/a.md'), 'old')
  await sleep(50)
  const script = new Scripted(t, { recursive: false })
  const watch = seams.watch
  seams.watch = (path, options, onEvent) => {
    const watcher = watch(path, options, onEvent)
    if (path.endsWith('Sub')) {
      writeFileSync(join(path, 'a.md'), 'new')
      writeFileSync(join(path, 'b.md'), 'new')
      /* So the change time is not the write's any more. */
      chmodSync(join(path, 'a.md'), 0o600)
    }
    return watcher
  }
  const w = new Watched(t, root)
  sleepSync(20)
  chmodSync(join(root, 'Sub/a.md'), 0o644)
  script.send(join(root, 'Sub'), 'change', 'a.md')
  script.send(join(root, 'Sub'), 'rename', 'b.md')
  await sleep(QUIET_MS)
  assert.deepEqual(w.hits.map((h) => h.abs), [join(root, 'Sub/a.md'), join(root, 'Sub/b.md')])
  assert.deepEqual(w.dirs, [join(root, 'Sub')])
})

test('an event without a name means everything', async (t) => {
  const root = tempDir(t)
  const script = new Scripted(t, { recursive: false })
  const w = new Watched(t, root)
  script.send(root, 'rename', null)
  await sleep(QUIET_MS)
  assert.deepEqual(w.events, [{ kind: 'flush', contentHits: [], fullRescan: true, dirs: [] }])
})

test('a flood renews the watches before its flush, and a failure is reported once', async (t) => {
  const root = tempDir(t)
  const outside = join(tempDir(t), 'Out')
  mkdirSync(join(root, 'Out'))
  mkdirSync(join(root, 'Sub'))
  writeFileSync(join(root, 'n.md'), 'x')
  writeFileSync(join(root, 'Sub/n.md'), 'x')
  await sleep(50)
  const log: string[] = []
  const script = new Scripted(t, { recursive: false, floodSize: 10 }, log)
  const watcher = VaultWatcher.start(root, new SelfWrites(), (ev) => {
    if (ev.kind !== 'flush') log.push(ev.kind)
    else log.push(`flush ${ev.fullRescan} ${ev.contentHits.map((h) => h.abs)}`)
  })
  t.after(() => watcher.close())
  assert.deepEqual(log.splice(0), ['', '/Out', '/Sub'].map((rel) => `watch ${root}${rel}`))
  const events = (n: number): void => {
    for (let i = 0; i < n; i++) script.send(root, 'rename', 'other.txt')
  }

  events(9)
  await sleep(QUIET_MS)
  assert.deepEqual(log.splice(0), ['flush false '], 'an ordinary burst renews nothing')

  /* The events of these three went missing. */
  writeFileSync(join(root, 'Sub/n.md'), 'changed')
  mkdirSync(join(root, 'New'))
  renameSync(join(root, 'Out'), outside)
  events(10)
  await sleep(QUIET_MS)
  assert.deepEqual(log.splice(0), [
    `watch ${root}`,
    `watch ${join(root, 'New')}`,
    `watch ${join(root, 'Sub')}`,
    `flush true ${join(root, 'Sub/n.md')}`,
  ])
  assert.equal(script.live, 3, 'the old watches are closed, and the one on the folder that left')

  script.failWith = () => 'ENOSPC'
  events(20)
  await sleep(QUIET_MS)
  events(10)
  await sleep(QUIET_MS)
  assert.deepEqual(log.splice(0), ['degraded', 'flush true ', 'flush true '])
})

test('renewing restores a watch that was lost', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'sub'))
  mkdirSync(join(root, 'kept'))
  const real = { ...seams }
  t.after(() => Object.assign(seams, real))
  const made = new Map<string, FSWatcher>()
  seams.watch = (path, options, onEvent) => {
    const watcher = real.watch(path, options, onEvent)
    made.set(path, watcher)
    return watcher
  }
  if (!onLinux) return t.skip('one watch covers everything')
  const w = new Watched(t, root)
  made.get(join(root, 'sub'))?.close()
  writeFileSync(join(root, 'sub/x.png'), 'x')
  await sleep(500)
  assert.deepEqual(w.events, [], 'sub is not watched now')

  seams.floodSize = 1
  writeFileSync(join(root, 'kept/x.png'), 'x')
  await w.until('a flush', () => w.flushes.length > 0)
  seams.floodSize = real.floodSize
  for (const dir of ['sub', 'kept']) {
    w.events.length = 0
    writeFileSync(join(root, dir, 'y.png'), 'y')
    await w.until(`${dir} is watched`, () => w.dirs.includes(join(root, dir)))
  }
})

test('the kernel’s own overflow loses nothing', async (t) => {
  if (!onLinux) return t.skip('inotify only')
  const root = tempDir(t)
  const noise = [join(root, 'a.png'), join(root, 'b.png')] as const
  for (const path of noise) writeFileSync(path, 'x')
  writeFileSync(join(root, 'Open.md'), 'old\n')
  await sleep(50)
  const w = new Watched(t, root)
  const limit = Number(readFileSync('/proc/sys/fs/inotify/max_queued_events', 'utf8'))
  if (limit > 50_000) return t.skip('this queue is too long to fill')
  /* This thread reads no events meanwhile. Two names in turn, because equal
   * events in a row are joined into one. */
  for (let i = 0; i <= limit / 2; i++) for (const path of noise) chmodSync(path, 0o600 + (i % 2))
  mkdirSync(join(root, 'Late/Deep'), { recursive: true })
  writeFileSync(join(root, 'Open.md'), 'new text\n')
  await w.until('everything is read again', () => w.flushes.some((f) => f.fullRescan))
  assert.ok(w.hits.some((h) => h.abs === join(root, 'Open.md')), 'the note’s own event was dropped')

  await w.during(300)
  writeFileSync(join(root, 'Late/Deep/x.md'), 'x')
  await w.until('a folder nobody heard of is watched', () =>
    w.dirs.includes(join(root, 'Late/Deep'))
  )
})

/* ── one watch for the whole tree, as on macOS ────────────────────────────── */

test('with one watch for the tree, a path leads to its folder', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A/B'), { recursive: true })
  writeFileSync(join(root, 'A/B/n.md'), '1')
  await sleep(50)
  const script = new Scripted(t, { recursive: true })
  const w = new Watched(t, root)
  assert.deepEqual([...script.open.keys()], [root])
  const next = async (...sent: ['rename' | 'change', string][]): Promise<Flush | undefined> => {
    w.events.length = 0
    for (const [event, path] of sent) script.send(root, event, path)
    await sleep(QUIET_MS)
    return w.flushes[0]
  }

  writeFileSync(join(root, 'A/B/n.md'), '12')
  let flush = await next(['change', 'A/B/n.md'])
  assert.deepEqual(flush?.contentHits.map((h) => [h.abs, h.size]), [[join(root, 'A/B/n.md'), 2]])
  assert.deepEqual(flush?.dirs, [])

  assert.equal(await next(['rename', 'A/.x.md.tmp-1-0'], ['change', '.git/index']), undefined)
  chmodSync(join(root, 'A/B/n.md'), 0o600)
  assert.equal(await next(['change', 'A/B/n.md']), undefined)

  /* The event for a folder may come after one for something inside it. */
  mkdirSync(join(root, 'New/Deep'), { recursive: true })
  writeFileSync(join(root, 'New/Deep/x.md'), 'x')
  flush = await next(['rename', 'New/Deep/x.md'], ['rename', 'New'])
  assert.deepEqual(flush?.contentHits.map((h) => h.abs), [join(root, 'New/Deep/x.md')])
  assert.ok(flush?.dirs.includes(root))

  rmSync(join(root, 'New'), { recursive: true })
  flush = await next(['rename', 'New/Deep/x.md'], ['rename', 'New/Deep'], ['rename', 'New'])
  assert.deepEqual(flush?.contentHits, [])
  assert.ok(flush?.dirs.includes(root))
  assert.deepEqual([...script.open.keys()], [root])
})

test('where the system replays the past, a change from before the start is skipped', async (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'Prior.md'), 'x')
  writeFileSync(join(root, 'Restored.md'), 'x')
  await sleep(50)
  const script = new Scripted(t, { recursive: true })
  seams.replays = true
  const w = new Watched(t, root)
  script.send(root, 'rename', 'Prior.md')
  await sleep(QUIET_MS)
  assert.deepEqual(w.events, [])

  /* The mtime can be set back; the change time cannot. */
  writeFileSync(join(root, 'Restored.md'), 'restored')
  utimesSync(join(root, 'Restored.md'), 1_000_000_000, 1_000_000_000)
  script.send(root, 'change', 'Restored.md')
  unlinkSync(join(root, 'Prior.md'))
  script.send(root, 'rename', 'Prior.md')
  await sleep(QUIET_MS)
  assert.deepEqual(w.hits.map((h) => h.abs), [join(root, 'Restored.md')])
  assert.deepEqual(w.dirs, [root], 'a deletion always counts')
})

function lstatOrThrow(path: string): BigIntStats {
  return lstatSync(path, { bigint: true })
}

/** Holds this thread, so that no event is read meanwhile. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
