import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs, {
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
import { basename, dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

import {
  canonicalRoot,
  createFolder,
  createNote,
  deleteEntry,
  renameEntry,
} from '../src/entries.ts'
import { walkVault } from '../src/scan.ts'
import { SelfWrites } from '../src/self-writes.ts'
import { lstatOrUndefined } from '../src/stat.ts'
import {
  DEBOUNCE_MS,
  degradeHint,
  MAX_ACCUM_MS,
  ROOT_CHECK_MS,
  rootId,
  rootIsGone,
  seams,
  VaultWatcher,
  WatchStartError,
} from '../src/watcher.ts'
import type { WatchEvent } from '../src/watcher.ts'
import { patchBuiltin } from './patch-builtin.ts'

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

/** What the system reports, by path and with every hidden name. */
const reported: string[] = []
const systemWatch = seams.watch
seams.watch = (path, options, onEvent) =>
  systemWatch(path, options, (event, name) => {
    reported.push(join(path, name ?? ''))
    onEvent(event, name)
  })

/** A watcher, and everything it said. */
class Watched {
  readonly events: WatchEvent[] = []
  readonly watcher: VaultWatcher

  constructor(
    t: TestContext,
    root: string,
    selfWrites = new SelfWrites(),
    openNote?: () => string | null
  ) {
    this.watcher = VaultWatcher.start(root, selfWrites, (ev) => this.events.push(ev), openNote)
    t.after(() => this.watcher.close())
  }
  get flushes(): Flush[] {
    return this.events.filter((ev) => ev.kind === 'flush')
  }
  get hits(): Flush['contentHits'] {
    return this.flushes.flatMap((f) => f.contentHits)
  }
  get hitPaths(): string[] {
    return this.hits.map((h) => h.abs).sort()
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
  /** Until the system has reported this path. */
  async untilReported(path: string, change: () => void): Promise<void> {
    const from = reported.length
    change()
    await this.until(`${path} is reported`, () => reported.includes(path, from))
  }
  /** On macOS the first events come some time after `fs.watch` has returned, and can
   *  be about what was there before. For the tests that count what is said, or ask for
   *  it at once; the time before that has tests of its own. */
  async live(): Promise<void> {
    const probe = join(this.watcher.root, '.live')
    for (let i = 0, from = reported.length; !reported.includes(probe, from); i++) {
      assert.ok(i < 500, 'the system reports nothing')
      writeFileSync(probe, `${i}`)
      await sleep(20)
    }
    unlinkSync(probe)
    await sleep(150)
  }
  untilFlush(what: string): Promise<void> {
    return this.until(what, () => this.flushes.length > 0)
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

/* All the watches of a thread share one stream on macOS, and each one that starts
 * or ends begins that stream anew. The app has one, so there each test has one. */
describe('live', { concurrency: onLinux }, () => {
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
    await w.until('both folders are watched', () => w.hits.length >= 2)
    assert.deepEqual(w.hitPaths, [join(root, 'Made/x.md'), join(root, 'New/Deep/a.md')])
  })

  test('what another program does with something we made is reported, every time', async (t) => {
    const base = tempDir(t)
    const root = join(base, 'vault')
    mkdirSync(root)
    const note = join(root, 'a.md')
    writeFileSync(note, 'old\n')
    writeFileSync(join(root, 'b.md'), 'b\n')
    const selfWrites = new SelfWrites()
    const w = new Watched(t, root, selfWrites)
    saveAsOurs(note, 'saved here\n', selfWrites)
    createFolder(root, 'Made', selfWrites)
    deleteEntry(join(root, 'b.md'), 'b.md', true, selfWrites, () => assert.fail())
    await sleep(400)
    assert.deepEqual(w.events, [])

    const reported = async (what: string, change: () => void): Promise<void> => {
      w.events.length = 0
      change()
      await w.untilFlush(what)
    }
    /* A move keeps the time and the size, so what comes back looks like our save. */
    for (const name of ['a.md', 'Made']) {
      const [here, away] = [join(root, name), join(base, name)]
      await reported(`${name} is moved out`, () => renameSync(here, away))
      await reported(`${name} is moved back`, () => renameSync(away, here))
    }
    await reported('b.md is restored', () => writeFileSync(join(root, 'b.md'), 'b\n'))
    await reported('b.md is deleted again', () => unlinkSync(join(root, 'b.md')))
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
    await w.untilFlush('the new note is reported')
    assert.deepEqual(w.hitPaths, [join(root, 'New/Deep/theirs.md')])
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

  test('an external edit arrives', async (t) => {
    const root = tempDir(t)
    const note = join(root, 'Misc.md')
    writeFileSync(note, 'before\n')
    const w = new Watched(t, root)
    await sleep(100)
    writeFileSync(note, 'an edit from Obsidian\n')
    await w.until('the edit arrives', () => w.hits.length > 0)
    const { mtimeNs } = lstatOrThrow(note)
    assert.deepEqual(w.hits, [{ abs: note, mtimeMs: Number(mtimeNs / 1_000_000n), size: 22 }])
  })

  test('what another program makes or deletes is reported', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'Sub'))
    const [note, book] = [join(root, 'Sub/New.md'), join(root, 'Sub/Holes.epub')]
    const w = new Watched(t, root)
    const hitsOf = async (what: string, change: () => void): Promise<string[]> => {
      w.events.length = 0
      change()
      await w.untilFlush(what)
      return w.hitPaths
    }
    assert.deepEqual(await hitsOf('a new note', () => writeFileSync(note, 'x')), [note])
    assert.deepEqual(await hitsOf('a new book', () => writeFileSync(book, 'PK\x03\x04')), [])
    assert.deepEqual(await hitsOf('no note any more', () => unlinkSync(note)), [])
  })

  test('a move to another folder is reported once', async (t) => {
    const root = tempDir(t)
    mkdirSync(join(root, 'A'))
    mkdirSync(join(root, 'B'))
    writeFileSync(join(root, 'A/x.md'), 'x')
    const w = new Watched(t, root)
    await sleep(100)
    renameSync(join(root, 'A/x.md'), join(root, 'B/y.md'))
    await w.untilFlush('the move')
    await sleep(300)
    assert.equal(w.flushes.length, 1)
    assert.deepEqual(w.hitPaths, [join(root, 'B/y.md')])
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
    await w.untilFlush('the create arrives')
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
    await w.untilFlush('the link itself is a change')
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
    await w.untilFlush('the mismatch shows')
    await sleep(300)
    saveAsOurs(join(vault, 'Misc2.md'), 'ours\n', selfWrites)
    await w.during(600)
    assert.deepEqual(w.events, [])
  })

  test('a burst becomes few flushes', async (t) => {
    const root = tempDir(t)
    const w = new Watched(t, root)
    await w.live()
    for (let i = 0; i < 40; i++) writeFileSync(join(root, `n${i}.md`), 'x')
    await w.untilFlush('the burst')
    await sleep(400)
    assert.equal(w.flushes.length, 1)
    assert.equal(w.hits.length, 40)
  })

  /* ── folders that come and go ───────────────────────────────────────────── */

  /** Every folder still reports a change in it, and nothing else does. */
  async function assertAllWatched(w: Watched, root: string): Promise<void> {
    await sleep(400)
    const tree = walkVault(root, 0, 1).tree
    const dirs = [tree.root, ...tree.preorder()].filter((n) => n.kind === 'dir')
    const probes = dirs.map((dir) => join(tree.absPath(dir), 'probe.md')).sort()
    w.events.length = 0
    for (const probe of probes) writeFileSync(probe, 'x')
    await w.until('every folder is watched', () => new Set(w.hitPaths).size >= probes.length)
    assert.deepEqual([...new Set(w.hitPaths)], probes)
    w.events.length = 0
  }

  test('no change is lost while a tree of folders is made quickly', async (t) => {
    const root = tempDir(t)
    const w = new Watched(t, root)
    await w.live()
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
    await w.untilFlush('the folders are reported')
    assert.deepEqual(w.hits, [], 'text that came along unchanged is not new text')
    await assertAllWatched(w, root)

    /* The old path is free for another folder. */
    mkdirSync(join(root, 'A/B'), { recursive: true })
    await assertAllWatched(w, root)

    renameSync(join(root, 'In'), join(base, 'out-again'))
    await w.untilFlush('it is reported')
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
    await w.untilFlush('its removal')
    await w.during(300)
    writeFileSync(join(root, 'Same/Same'), 'a file now')
    await w.untilFlush('the file')
    assert.equal(w.flushes[0]?.fullRescan, false, 'the event was not about the folder itself')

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
    await w.live()
    await w.untilReported(join(root, 'a.md'), () => writeFileSync(join(root, 'a.md'), 'x'))
    assert.deepEqual(w.events, [])
    const from = performance.now()
    w.watcher.close()
    assert.ok(performance.now() - from < 500)
    assert.deepEqual(w.hitPaths, [join(root, 'a.md')])

    writeFileSync(join(root, 'b.md'), 'x')
    rmSync(root, { recursive: true })
    await w.during(700)
    w.watcher.close()
    assert.deepEqual(w.events, [])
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

  constructor(
    t: TestContext,
    options: { recursive: boolean; floodSize?: number; quick?: boolean },
    log: string[] = []
  ) {
    this.log = log
    const real = { ...seams }
    t.after(() => Object.assign(seams, real))
    seams.recursive = options.recursive
    seams.replays = false
    seams.floodSize = options.floodSize ?? 1_000_000
    if (options.quick) {
      const { checkMs, lookRestMs } = seams
      Object.assign(seams, { checkMs: checkMs / 10, lookRestMs: lookRestMs / 10, lookTurnMs: 0 })
    }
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
/** With quick checks, a change that no event told is found and told in this time. For
 *  the waits in which nothing more may be said. */
const FOUND_MS = 500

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
    { kind: 'flush', contentHits: [], fullRescan: false },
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

  const hitsOf = async (event: 'rename' | 'change', name: string): Promise<[string, number][]> => {
    w.events.length = 0
    script.send(root, event, name)
    await sleep(QUIET_MS)
    assert.equal(w.events.length, 1)
    return w.hits.map((h) => [h.abs, h.size])
  }
  writeFileSync(join(root, '.tmp'), '12345')
  renameSync(join(root, '.tmp'), note)
  assert.deepEqual(await hitsOf('rename', 'n.md'), [[note, 5]])
  assert.deepEqual(await hitsOf('rename', 'gone.md'), [])
  assert.deepEqual(await hitsOf('change', 'gone.md'), [])
  mkdirSync(join(root, 'folder.md'))
  assert.deepEqual(await hitsOf('change', 'folder.md'), [])
})

test('every note that changed is in the list, once and as it is at last', async (t) => {
  const root = tempDir(t)
  const names = Array.from({ length: 700 }, (_, i) => `n${i}.md`)
  const script = new Scripted(t, { recursive: false })
  const w = new Watched(t, root)
  for (const text of ['x', 'longer']) {
    for (const name of names) {
      writeFileSync(join(root, name), text)
      script.send(root, 'change', name)
    }
  }
  await w.untilFlush('the notes')
  assert.equal(w.flushes.length, 1)
  assert.deepEqual(w.hitPaths, names.map((name) => join(root, name)).sort())
  assert.ok(w.hits.every((h) => h.size === 6))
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
  assert.deepEqual(w.hitPaths, [note])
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
  assert.deepEqual(w.hitPaths, [join(root, 'Sub/a.md'), join(root, 'Sub/b.md')])
})

test('an event without a name means everything', async (t) => {
  const root = tempDir(t)
  const script = new Scripted(t, { recursive: false })
  const w = new Watched(t, root)
  script.send(root, 'rename', null)
  await sleep(QUIET_MS)
  assert.deepEqual(w.events, [{ kind: 'flush', contentHits: [], fullRescan: true }])
})

test('a flood is cut off, and its flush renews the watches and finds what was missed', async (t) => {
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

  events(10)
  assert.equal(script.live, 0, 'the kernel would go on filling its queue')
  writeFileSync(join(root, 'Sub/n.md'), 'changed')
  mkdirSync(join(root, 'New'))
  renameSync(join(root, 'Out'), outside)
  await sleep(QUIET_MS)
  assert.deepEqual(log.splice(0), [
    `watch ${root}`,
    `watch ${join(root, 'New')}`,
    `watch ${join(root, 'Sub')}`,
    `flush true ${join(root, 'Sub/n.md')}`,
  ])
  assert.equal(script.live, 3)

  /* Out of handles for one folder. Each further flood tries it again, and says
   * nothing more if it fails again. */
  const [New, Sub] = [join(root, 'New'), join(root, 'Sub')]
  const flood = async (): Promise<string[]> => {
    events(10)
    await sleep(QUIET_MS)
    return log.splice(0)
  }
  script.failWith = (path) => (path === Sub ? 'ENOSPC' : undefined)
  assert.deepEqual(await flood(), [`watch ${root}`, `watch ${New}`, 'degraded', 'flush true '])
  assert.deepEqual(await flood(), [`watch ${root}`, `watch ${New}`, 'flush true '])
  script.failWith = undefined
  assert.deepEqual(await flood(), [
    `watch ${root}`,
    `watch ${New}`,
    `watch ${Sub}`,
    'flush true ',
  ])
  assert.equal(script.live, 3)

  /* With no handle left for the vault itself, nothing can say that it is time to
   * try again. That is what the banner's Refresh is for. */
  script.failWith = () => 'ENOSPC'
  assert.deepEqual(await flood(), ['flush true '])
  assert.equal(script.live, 0)
})

/* By itself: the other live tests make many files at once, and while this thread is
 * busy with that, 150 ms go by in which it hears of no write. */
test('noise without a pause is still reported in time', async (t) => {
  const root = tempDir(t)
  const w = new Watched(t, root)
  await w.live()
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

/* Reading events goes on for as long as there are any, and a save waits. */
test('a program that writes without a pause does not hold this thread', async (t) => {
  if (!onLinux) return t.skip('one watch joins the events of a file')
  const root = tempDir(t)
  writeFileSync(join(root, 'Open.md'), 'old\n')
  const w = new Watched(t, root)
  /* Two files in turn, because equal events in a row are joined into one. */
  const writer = spawn(
    process.execPath,
    [
      '-e',
      `const fs = require('node:fs')
       const files = ['a.log', 'b.csv'].map((name) => fs.openSync(name, 'a'))
       for (const end = Date.now() + 1500; Date.now() < end; )
         for (let i = 0; i < 200; i++) fs.writeSync(files[i % 2], 'line')`,
    ],
    { cwd: root, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
  )
  t.after(() => writer.kill('SIGKILL'))
  let writing = true
  writer.once('exit', () => (writing = false))
  let longest = 0
  for (let last = performance.now(); writing; ) {
    await sleep(5)
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  }
  assert.ok(longest < 500, `nothing else ran for ${Math.round(longest)} ms`)
  assert.ok(w.flushes.some((f) => f.fullRescan), 'premise: it was a flood')
  await w.during(300)
  writeFileSync(join(root, 'Open.md'), 'new\n')
  await w.until('and the vault is still watched', () => w.hits.length > 0)
})

/* The kernel ends the watch in both cases, and says no more than this. */
test('a folder that was replaced at once, or uncovered by an unmount, is watched again', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'Usb'))
  writeFileSync(join(root, 'Usb/n.md'), 'x')
  await sleep(50)
  const log: string[] = []
  const script = new Scripted(t, { recursive: false }, log)
  const w = new Watched(t, root)
  for (const folder of [root, join(root, 'Usb')]) {
    writeFileSync(join(root, 'Usb/n.md'), folder)
    log.length = 0
    w.events.length = 0
    script.send(folder, 'rename', basename(folder))
    await sleep(QUIET_MS)
    assert.deepEqual(log, [`watch ${root}`, `watch ${join(root, 'Usb')}`])
    assert.equal(script.live, 2)
    assert.equal(w.flushes.length, 1)
    assert.deepEqual(w.hitPaths, [join(root, 'Usb/n.md')])
  }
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
  await w.untilFlush('the flood')
  seams.floodSize = real.floodSize
  for (const dir of ['sub', 'kept']) {
    const note = join(root, dir, 'y.md')
    writeFileSync(note, 'y')
    await w.until(`${dir} is watched`, () => w.hitPaths.includes(note))
  }
})

test('a folder nobody may read stops nothing, and is watched once it can be read', async (t) => {
  if (isRoot) return t.skip('nothing is refused to root')
  const root = tempDir(t)
  for (const name of ['1', '2-locked/Deep', '3']) mkdirSync(join(root, name), { recursive: true })
  chmodSync(join(root, '2-locked'), 0o000)
  const w = new Watched(t, root)
  const isWatched = async (folder: string): Promise<void> => {
    await w.during(300)
    const note = join(root, folder, 'x.md')
    writeFileSync(note, String(performance.now()))
    await w.until(`${folder} is watched`, () => w.hitPaths.includes(note))
    assert.ok(w.events.every((ev) => ev.kind === 'flush'), JSON.stringify(w.events))
  }
  await isWatched('3')

  /* One that comes later, with neighbours of its own. */
  const from = tempDir(t)
  for (const name of ['1', '2-locked', '3']) mkdirSync(join(from, 'New', name), { recursive: true })
  chmodSync(join(from, 'New/2-locked'), 0o000)
  renameSync(join(from, 'New'), join(root, 'New'))
  await isWatched('New/3')

  /* Everything is watched anew. */
  const { floodSize } = seams
  seams.floodSize = 1
  writeFileSync(join(root, '1/x.png'), 'x')
  await w.until('a flood', () => w.flushes.some((f) => f.fullRescan))
  seams.floodSize = floodSize
  await isWatched('New/3')

  chmodSync(join(root, '2-locked'), 0o755)
  await isWatched('2-locked')
  await isWatched('2-locked/Deep')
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
  await w.until('a folder nobody heard of is watched', () => w.hits.length > 0)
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

  assert.equal(await next(['rename', 'A/.x.md.tmp-1-0'], ['change', '.git/index']), undefined)
  chmodSync(join(root, 'A/B/n.md'), 0o600)
  assert.equal(await next(['change', 'A/B/n.md']), undefined)

  /* The event for a folder may come after one for something inside it. */
  mkdirSync(join(root, 'New/Deep'), { recursive: true })
  writeFileSync(join(root, 'New/Deep/x.md'), 'x')
  flush = await next(['rename', 'New/Deep/x.md'], ['rename', 'New'])
  assert.deepEqual(flush?.contentHits.map((h) => h.abs), [join(root, 'New/Deep/x.md')])

  rmSync(join(root, 'New'), { recursive: true })
  flush = await next(['rename', 'New/Deep/x.md'], ['rename', 'New/Deep'], ['rename', 'New'])
  assert.deepEqual(flush?.contentHits, [])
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
  await sleep(QUIET_MS)
  assert.deepEqual(w.hitPaths, [join(root, 'Restored.md')])

  w.events.length = 0
  unlinkSync(join(root, 'Prior.md'))
  script.send(root, 'rename', 'Prior.md')
  await sleep(QUIET_MS)
  assert.equal(w.flushes.length, 1, 'a deletion always counts')
})

test('what was made in the moment before the start is history, too', async (t) => {
  const script = new Scripted(t, { recursive: true })
  seams.replays = true
  const all = Array.from({ length: 100 }, () => {
    const root = tempDir(t)
    writeFileSync(join(root, 'Prior.md'), 'x')
    symlinkSync('/nowhere', join(root, 'Link'))
    const w = new Watched(t, root)
    for (const name of ['Prior.md', 'Link']) script.send(root, 'rename', name)
    return w
  })
  await sleep(QUIET_MS)
  assert.deepEqual(all.flatMap((w) => w.events), [])
})

/* HFS+ leaves the change time alone in a rename, and exFAT has none, so there the
 * modification time is shown. */
test('an old change time does not hide a folder or a note that is new here', async (t) => {
  const root = tempDir(t)
  const outside = tempDir(t)
  mkdirSync(join(root, 'A'))
  for (const path of [join(root, 'A/n.md'), join(root, 'Same.md'), join(outside, 'In.md')]) {
    writeFileSync(path, 'old')
    utimesSync(path, 1_000_000_000, 1_000_000_000)
  }
  utimesSync(join(root, 'A'), 1_500_000_000, 1_500_000_000)
  await sleep(50)
  const real = { ...fs }
  patchBuiltin(t, fs, {
    lstatSync: ((path: string, options: object) => {
      const st = real.lstatSync(path, options) as unknown as BigIntStats | undefined
      return st && Object.assign(st, { ctimeNs: st.mtimeNs })
    }) as typeof fs.lstatSync,
  })
  const script = new Scripted(t, { recursive: true })
  seams.replays = true
  const w = new Watched(t, root)
  const after = async (...sent: ['rename' | 'change', string][]): Promise<string[]> => {
    w.events.length = 0
    for (const [event, path] of sent) script.send(root, event, path)
    await sleep(QUIET_MS)
    return w.hitPaths
  }

  renameSync(join(root, 'A'), join(root, 'B'))
  assert.deepEqual(await after(['rename', 'A'], ['rename', 'B']), [])
  assert.equal(w.flushes.length, 1)
  writeFileSync(join(root, 'B/n.md'), 'changed')
  assert.deepEqual(await after(['change', 'B/n.md']), [join(root, 'B/n.md')])

  renameSync(join(outside, 'In.md'), join(root, 'In.md'))
  assert.deepEqual(await after(['rename', 'In.md']), [join(root, 'In.md')])

  /* A backup is put back in place, with its old time. */
  writeFileSync(join(root, 'In.md'), 'longer text')
  utimesSync(join(root, 'In.md'), 1_000_000_001, 1_000_000_001)
  assert.deepEqual(await after(['change', 'In.md']), [join(root, 'In.md')])

  await after(['change', 'Same.md'])
  assert.deepEqual(w.events, [], 'and what did not change is still history')
})

/* The system may drop events and then name only the folder, whose own times say
 * nothing about a file further down. */
test('an event on a known folder means everything below it', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A/B'), { recursive: true })
  for (const name of ['open', 'same', 'gone']) writeFileSync(join(root, `A/B/${name}.md`), 'old')
  await sleep(50)
  /* A folder of our own still looks as we left it. */
  const selfWrites = new SelfWrites()
  renameEntry(join(root, 'A'), join(root, 'Ours'), selfWrites)
  const script = new Scripted(t, { recursive: true, quick: true })
  seams.replays = true
  const w = new Watched(t, root, selfWrites)
  await w.during(FOUND_MS)
  assert.deepEqual(w.events, [])
  const after = async (change: () => void, folder: string): Promise<string[]> => {
    w.events.length = 0
    change()
    script.send(root, 'change', folder)
    await w.untilFlush('it is found')
    return w.hitPaths
  }
  const [open, same, gone] = ['open', 'same', 'gone'].map((name) => join(root, `Ours/B/${name}.md`))
  assert.ok(open && same && gone)
  assert.deepEqual(await after(() => writeFileSync(open, 'new text'), 'Ours'), [open])

  await after(() => unlinkSync(gone), 'Ours')
  assert.deepEqual(w.events, [{ kind: 'flush', contentHits: [], fullRescan: false }])
  assert.deepEqual([...script.open.keys()], [root])

  w.events.length = 0
  for (const name of ['Ours', 'Ours/B', basename(root)]) script.send(root, 'change', name)
  await sleep(FOUND_MS)
  assert.deepEqual(w.events, [], 'nothing is said when nothing changed')
  const hits = await after(() => writeFileSync(same, 'new text'), basename(root))
  assert.deepEqual(hits, [same], 'the vault itself is one, too')
})

test('where events can be lost, the tree is right within two seconds', async (t) => {
  const root = tempDir(t)
  new Scripted(t, { recursive: true })
  const w = new Watched(t, root)
  for (const name of ['1.md', '2.md', '3.md']) {
    w.events.length = 0
    writeFileSync(join(root, name), 'x')
    await w.until(name, () => w.hits.length > 0, 2_000)
    assert.deepEqual(w.hitPaths, [join(root, name)])
  }
})

test('where events can be lost, whatever comes or goes is found', async (t) => {
  const root = tempDir(t)
  for (const dir of ['A/Deep', 'B']) mkdirSync(join(root, dir), { recursive: true })
  for (const name of ['A/gone.md', 'A/Deep/n.md', 'B/x.md']) writeFileSync(join(root, name), 'old')
  const script = new Scripted(t, { recursive: true, quick: true })
  const selfWrites = new SelfWrites()
  const w = new Watched(t, root, selfWrites)
  const found = async (what: string, change: () => void): Promise<string[]> => {
    w.events.length = 0
    change()
    await w.until(what, () => w.flushes.length > 0)
    return w.hitPaths
  }
  /* No event for any of these. */
  assert.deepEqual(
    await found('a note', () => writeFileSync(join(root, 'A/Deep/new.md'), 'x')),
    [join(root, 'A/Deep/new.md')]
  )
  await found('a delete', () => unlinkSync(join(root, 'A/gone.md')))
  await found('an attachment', () => writeFileSync(join(root, 'B/photo.png'), 'x'))
  await found('a renamed folder', () => renameSync(join(root, 'A'), join(root, 'Z')))
  await found('a note in it', () => writeFileSync(join(root, 'Z/Deep/later.md'), 'x'))
  const inNew = await found('a folder with a note', () => {
    mkdirSync(join(root, 'New/Deep'), { recursive: true })
    writeFileSync(join(root, 'New/Deep/x.md'), 'x')
  })
  assert.deepEqual(inNew, [join(root, 'New/Deep/x.md')])
  await found('a folder that goes', () => rmSync(join(root, 'New'), { recursive: true }))

  await w.during(FOUND_MS)
  assert.deepEqual(w.events, [], 'each is said once')

  createFolder(root, 'Made', selfWrites)
  createNote(join(root, 'B'), 'n.md', selfWrites)
  renameEntry(join(root, 'Z'), join(root, 'Y'), selfWrites)
  deleteEntry(join(root, 'B/x.md'), 'B/x.md', true, selfWrites, () => assert.fail())
  saveAsOurs(join(root, 'Y/Deep/n.md'), 'saved here', selfWrites)
  await w.during(FOUND_MS)
  assert.deepEqual(w.events, [], 'our own changes are not news')
  assert.deepEqual([...script.open.keys()], [root])
})

test('where events can be lost, every note is compared after the start and when asked', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A'))
  const note = join(root, 'A/n.md')
  writeFileSync(note, 'old')
  await sleep(50)
  const script = new Scripted(t, { recursive: true, quick: true })
  const w = new Watched(t, root)
  writeFileSync(note, 'changed while the watch was starting')
  await w.until('it is found', () => w.hits.length > 0)
  assert.deepEqual(w.hitPaths, [note])

  await w.during(FOUND_MS)
  writeFileSync(note, 'changed, and the event was dropped')
  w.watcher.lookAgain()
  await w.until('it is found, too', () => w.hits.length > 0)
  await w.during(FOUND_MS)
  assert.deepEqual(w.events, [], 'once')

  /* An event that is only late is not a second change. */
  writeFileSync(note, 'heard after a moment')
  w.watcher.lookAgain()
  await sleep(seams.checkMs)
  script.send(root, 'change', 'A/n.md')
  await w.untilFlush('it is told')
  await sleep(FOUND_MS)
  assert.equal(w.flushes.length, 1)
})

test('a wish for a look is also kept while one is going on', async (t) => {
  const root = tempDir(t)
  for (const dir of ['A', 'B']) mkdirSync(join(root, dir))
  const note = join(root, 'A/n.md')
  writeFileSync(note, 'old')
  await sleep(50)
  new Scripted(t, { recursive: true, quick: true })
  const w = new Watched(t, root)
  await w.during(FOUND_MS)

  const real = { ...fs }
  let isPastTheNote = false
  patchBuiltin(t, fs, {
    readdirSync: ((path: string, options: object) => {
      if (path === join(root, 'B') && !isPastTheNote) {
        isPastTheNote = true
        writeFileSync(note, 'changed')
        w.watcher.lookAgain()
      }
      return real.readdirSync(path, options as { withFileTypes: true })
    }) as typeof fs.readdirSync,
  })
  w.watcher.lookAgain()
  await w.until('the change', () => w.hits.length > 0)
  assert.ok(isPastTheNote)
})

/* A disk that ignores case also answers to a name that nothing has any more. */
test('a name that only the disk still answers to is dropped, and that is the end of it', async (t) => {
  const root = tempDir(t)
  writeFileSync(join(root, 'Notes.md'), 'x')
  await sleep(50)
  const script = new Scripted(t, { recursive: true, quick: true })
  const real = { ...fs }
  patchBuiltin(t, fs, {
    lstatSync: ((path: string, options: object) =>
      real.lstatSync(path.replace('/notes.md', '/Notes.md'), options)) as typeof fs.lstatSync,
  })
  const w = new Watched(t, root)
  script.send(root, 'rename', 'notes.md')
  await w.until('it is known for a moment', () => w.flushes.length > 0)
  await w.during(FOUND_MS)
  await w.during(FOUND_MS)
  assert.deepEqual(w.events, [])
})

test('a watch for the whole tree that hears nothing is started anew', async (t) => {
  const root = tempDir(t)
  const log: string[] = []
  const script = new Scripted(t, { recursive: true, quick: true }, log)
  const w = new Watched(t, root)
  await sleep(FOUND_MS)
  const missed = async (name: string): Promise<string[]> => {
    log.length = 0
    w.events.length = 0
    writeFileSync(join(root, name), 'x')
    await w.until(name, () => w.flushes.length > 0)
    return [...log]
  }
  assert.deepEqual(await missed('a.md'), [], 'a young watch gets time to start')
  seams.deafAfterMs = 0
  assert.deepEqual(await missed('b.md'), [`watch ${root}`])
  assert.equal(script.live, 1)

  /* One that hears something is only busy. */
  log.length = 0
  const others = setInterval(() => script.send(root, 'change', '.hidden'), 20)
  t.after(() => clearInterval(others))
  writeFileSync(join(root, 'c.md'), 'x')
  await w.until('c.md', () => w.hitPaths.includes(join(root, 'c.md')))
  assert.deepEqual(log, [])
})

/* A new watch would miss what is changed while it starts. */
test('a flood does not end the one watch for the whole tree', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A'))
  writeFileSync(join(root, 'A/n.md'), 'x')
  await sleep(50)
  const log: string[] = []
  const script = new Scripted(t, { recursive: true, floodSize: 10 }, log)
  const w = new Watched(t, root)
  writeFileSync(join(root, 'A/n.md'), 'changed')
  for (let i = 0; i < 25; i++) script.send(root, 'rename', 'other.txt')
  assert.equal(script.live, 1)
  await sleep(QUIET_MS)
  assert.equal(w.flushes[0]?.fullRescan, true)
  assert.deepEqual(w.hitPaths, [join(root, 'A/n.md')])
  assert.deepEqual(log, [`watch ${root}`])
})

test('where events can be lost, the open note is looked at from time to time', async (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'A'))
  writeFileSync(join(root, 'A/Open.md'), 'old')
  await sleep(50)
  new Scripted(t, { recursive: true })
  const selfWrites = new SelfWrites()
  const w = new Watched(t, root, selfWrites, () => 'A/Open.md')
  /* No event for any of these. */
  saveAsOurs(join(root, 'A/Open.md'), 'saved here', selfWrites)
  await sleep(ROOT_CHECK_MS + QUIET_MS)
  assert.deepEqual(w.events, [], 'our own save is not news')
  writeFileSync(join(root, 'A/Open.md'), 'changed')
  await w.until('the change is found', () => w.hits.length > 0)
  assert.deepEqual(w.hits.map((h) => [h.abs, h.size]), [[join(root, 'A/Open.md'), 7]])
  await w.during(ROOT_CHECK_MS + QUIET_MS)
  assert.deepEqual(w.events, [], 'once')
})

/* A network disk that dies answers for a while from what this side remembers,
 * and that can end for the note before it ends for the root. */
test('a note on a dead disk is asked about once, and holds nobody', async (t) => {
  const root = tempDir(t)
  const note = join(root, 'Open.md')
  writeFileSync(note, 'x')
  new Scripted(t, { recursive: true })
  const w = new Watched(t, root, new SelfWrites(), () => 'Open.md')
  const real = { ...fs }
  let asked = 0
  let held = 0
  patchBuiltin(t, fs, {
    lstatSync: ((path: string, options: object) => {
      if (path === note) held += 1
      return real.lstatSync(path, options)
    }) as typeof fs.lstatSync,
    lstat: ((path: string, options: object, done: () => void) => {
      if (path === note) asked += 1
      else real.lstat(path, options, done)
    }) as typeof fs.lstat,
  })
  await w.until('the note is asked about', () => asked + held > 0)
  await sleep(3 * ROOT_CHECK_MS)
  assert.deepEqual({ asked, held }, { asked: 1, held: 0 })
})

function lstatOrThrow(path: string): BigIntStats {
  return lstatSync(path, { bigint: true })
}

/** Holds this thread, so that no event is read meanwhile. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
