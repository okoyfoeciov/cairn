import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs, {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'

import { atomicWrite, cpRest, seams, writeNote } from '../src/atomic-write.ts'
import { VaultError } from '../src/error.ts'
import type { VaultErrorWire } from '../src/error.ts'
import {
  FLAG_BOM,
  FLAG_CRLF,
  MAX_NOTE_BYTES,
  type WriteArgs,
} from '../src/note-frame.ts'
import { readNote } from '../src/read.ts'
import { SelfWrites } from '../src/self-writes.ts'
import { mtimeMs } from '../src/stat.ts'
import { parseTempPid, sweepTemp } from '../src/temp-names.ts'
import { decodeNote } from './decode-note.ts'
import { matchesOnDisk } from './matches-on-disk.ts'
import { patchBuiltin } from './patch-builtin.ts'

const ATOMIC_WRITE_TS = new URL('../src/atomic-write.ts', import.meta.url).href
const SELF_WRITES_TS = new URL('../src/self-writes.ts', import.meta.url).href
const IS_ROOT = process.getuid?.() === 0
const LINUX_ONLY = { skip: process.platform !== 'linux' }

afterEach(() => {
  cpRest.until = 0
  seams.beforeRecheck = undefined
  seams.afterRename = undefined
})

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-atomic-write-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const bytes = (text: string): Uint8Array => Buffer.from(text)
const text = (abs: string): string => readFileSync(abs, 'utf8')
const stat = (abs: string): BigIntStats => statSync(abs, { bigint: true })
const mode = (abs: string): number => lstatSync(abs).mode & 0o7777

function args(rel: string, baseMtimeMs: number | null, create = false, flags = 0): WriteArgs {
  return { rel, flags, baseMtimeMs, create }
}

function seed(dir: string, name: string, body: string): { abs: string; base: number } {
  const abs = join(dir, name)
  writeFileSync(abs, body)
  return { abs, base: mtimeMs(stat(abs)) }
}

/** The error as the page gets it. */
function refusal(op: () => unknown): VaultErrorWire {
  let caught: unknown
  try {
    op()
  } catch (e) {
    caught = e
  }
  assert.ok(caught instanceof VaultError, `expected a VaultError, got ${String(caught)}`)
  return caught.wire
}

/** Another program's save: a new file renamed over the note. */
function replaceBy(abs: string, body: string, mtimeSeconds: number): void {
  const theirs = join(dirname(abs), '.syncthing.tmp')
  writeFileSync(theirs, body)
  utimesSync(theirs, mtimeSeconds, mtimeSeconds)
  renameSync(theirs, abs)
}

/* ── what a save leaves behind ── */

test('a save leaves the note and nothing else', (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Misc.md', 'old\n')
  writeNote(abs, args('Misc.md', base), bytes('new\n'), new SelfWrites())
  assert.deepEqual(readdirSync(dir), ['Misc.md'])
  assert.equal(text(abs), 'new\n')
})

test('a failed save leaves no temp behind and the old text whole', (t) => {
  if (IS_ROOT) return t.skip('root can write anywhere')
  const dir = tempDir(t)
  const ro = join(dir, 'ro')
  mkdirSync(ro)
  const { abs } = seed(ro, 'Misc.md', 'old\n')
  chmodSync(ro, 0o500)
  const wire = refusal(() =>
    writeNote(abs, args('ro/Misc.md', null), bytes('new\n'), new SelfWrites())
  )
  chmodSync(ro, 0o700)
  assert.deepEqual(wire, {
    kind: 'io',
    path: ro,
    code: 13,
    message: 'Permission denied (os error 13)',
  })
  assert.deepEqual(readdirSync(ro), ['Misc.md'])
  assert.equal(text(abs), 'old\n')
})

test('a rename that fails after the temp is written leaves no temp behind', (t) => {
  if (IS_ROOT) return t.skip('root can write anywhere')
  const dir = tempDir(t)
  /* A file cannot be renamed over a folder. */
  const target = join(dir, 'state.json')
  mkdirSync(target)
  assert.equal(refusal(() => atomicWrite(target, bytes('{}'), null)).kind, 'io')
  assert.deepEqual(readdirSync(dir), ['state.json'])
})

test('a save whose folder is renamed meanwhile leaves no temp behind', LINUX_ONLY, (t) => {
  const dir = tempDir(t)
  for (const [from, to] of [['Work', 'Job'], ['Job', 'Play']] as const) {
    if (from === 'Work') mkdirSync(join(dir, from))
    const { abs } = seed(join(dir, from), 'n.md', 'old\n')
    /* The second time another folder is at the old path by then. */
    seams.beforeRecheck = () => {
      renameSync(join(dir, from), join(dir, to))
      if (from === 'Job') mkdirSync(join(dir, from))
    }
    const wire = refusal(() =>
      writeNote(abs, args(`${from}/n.md`, null), bytes('private\n'), new SelfWrites())
    )
    assert.equal(wire.kind, 'notFound')
    assert.deepEqual(readdirSync(join(dir, to)), ['n.md'])
    assert.equal(text(join(dir, to, 'n.md')), 'old\n')
  }
})

test('a note can be saved in a folder that one may write to but not list', (t) => {
  if (IS_ROOT) return t.skip('root can list anything')
  const dir = tempDir(t)
  const { abs } = seed(dir, 'n.md', 'old\n')
  chmodSync(dir, 0o300)
  try {
    writeNote(abs, args('n.md', null), bytes('new\n'), new SelfWrites())
  } finally {
    chmodSync(dir, 0o700)
  }
  assert.deepEqual(readdirSync(dir), ['n.md'])
  assert.equal(text(abs), 'new\n')
})

test('an overwrite keeps the mode and a new note gets 0644', (t) => {
  const dir = tempDir(t)
  const s = new SelfWrites()
  for (const m of [0o640, 0o600, 0o666, 0o444, 0o755]) {
    const { abs } = seed(dir, `m${m}.md`, 'old\n')
    chmodSync(abs, m)
    writeNote(abs, args('m.md', null), bytes('new\n'), s)
    assert.equal(mode(abs), m, `0${m.toString(8)}`)
    assert.equal(text(abs), 'new\n')
  }
  const old = process.umask(0o077)
  try {
    const fresh = join(dir, 'Fresh.md')
    writeNote(fresh, args('Fresh.md', null, true), bytes('x\n'), s)
    assert.equal(mode(fresh), 0o644)
  } finally {
    process.umask(old)
  }
})

test('the first text of a credentials note is for its owner only', (t) => {
  const dir = tempDir(t)
  const secret = bytes('---\ncairn-type: secrets\n---\n- a\n')
  const save = (name: string, body: Uint8Array, flags = 0): number => {
    const abs = join(dir, name)
    const create = !existsSync(abs)
    writeNote(abs, { ...args(name, null, create), flags }, body, new SelfWrites())
    return mode(abs)
  }
  assert.equal(save('SaveAs.md', secret), 0o600)
  assert.equal(save('Windows.md', secret, FLAG_CRLF | FLAG_BOM), 0o600)

  /* A new note is empty first. */
  for (const [before, after] of [[0o644, 0o600], [0o600, 0o600], [0o444, 0o400]] as const) {
    const name = `Empty${before}.md`
    writeFileSync(join(dir, name), '')
    chmodSync(join(dir, name), before)
    assert.equal(save(name, secret), after)
    assert.equal(save(name, secret), after, 'the next save')
  }

  writeFileSync(join(dir, 'Shared.md'), 'text\n')
  chmodSync(join(dir, 'Shared.md'), 0o644)
  assert.equal(save('Shared.md', secret), 0o644, 'somebody gave it these rights')
  assert.equal(save('Plain.md', bytes('cairn-type: secrets\n')), 0o644)
})

test('a 255-byte note name saves and leaves no temp', (t) => {
  for (const name of [`${'a'.repeat(252)}.md`, `${'日'.repeat(84)}.md`]) {
    assert.equal(Buffer.byteLength(name), 255)
    const dir = tempDir(t)
    const abs = join(dir, name)
    const s = new SelfWrites()
    writeNote(abs, args(name, null, true), bytes(''), s)
    for (let i = 0; i < 3; i++) {
      writeNote(abs, args(name, null), bytes(`save ${i}\n`), s)
      assert.equal(text(abs), `save ${i}\n`)
    }
    assert.deepEqual(readdirSync(dir), [name])
  }
})

test('a save closes every file it opens', LINUX_ONLY, (t) => {
  const { abs } = seed(tempDir(t), 'Misc.md', 'old\n')
  const handles = (): number => readdirSync('/proc/self/fd').length
  const before = handles()
  for (let i = 0; i < 3; i++) writeNote(abs, args('Misc.md', null), bytes(`${i}`), new SelfWrites())
  assert.equal(handles(), before)
})

test('the new text is on the disk before it takes the place of the old one', LINUX_ONLY, (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Misc.md', 'old\n')
  const { fdatasyncSync, fsyncSync } = fs
  const steps: string[] = []
  patchBuiltin(t, fs, {
    fdatasyncSync: (fd) => {
      steps.push(`flush ${readFileSync(`/proc/self/fd/${fd}`, 'utf8')}, note ${text(abs)}`)
      fdatasyncSync(fd)
    },
    fsyncSync: (fd) => {
      steps.push(`flush ${readlinkSync(`/proc/self/fd/${fd}`)}, note ${text(abs)}`)
      fsyncSync(fd)
    },
  })
  writeNote(abs, args('Misc.md', base), bytes('new\n'), new SelfWrites())
  assert.deepEqual(steps, ['flush new\n, note old\n', `flush ${dir}, note new\n`])
})

/* Everywhere, also on macOS, where the last step does not exist. */
test('the text is flushed, and has its rights, before it takes the place of the note', (t) => {
  const { abs, base } = seed(tempDir(t), 'Misc.md', 'old\n')
  const steps: string[] = []
  let temp = -1
  const real = { ...fs }
  const step =
    <A extends unknown[], R>(name: string, run: (...args: A) => R) =>
    (...stepArgs: A): R => {
      const fd = stepArgs[0]
      if (typeof fd !== 'number' || fd === temp) steps.push(name)
      return run(...stepArgs)
    }
  patchBuiltin(t, fs, {
    openSync: (path, flags, openMode) => {
      const fd = real.openSync(path, flags, openMode)
      if (parseTempPid(basename(String(path))) !== undefined) temp = fd
      return fd
    },
    writeSync: step('write', real.writeSync as (...a: unknown[]) => number) as typeof fs.writeSync,
    fdatasyncSync: step('flush', real.fdatasyncSync),
    fchmodSync: step('rights', real.fchmodSync),
    closeSync: step('close', real.closeSync),
    renameSync: step('rename', real.renameSync),
  })
  writeNote(abs, args('Misc.md', base), bytes('new\n'), new SelfWrites())
  assert.deepEqual(steps, ['write', 'flush', 'rights', 'close', 'rename'])
})

test('a disk that takes no bytes and gives no error refuses the save', (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Misc.md', 'old\n')
  patchBuiltin(t, fs, { writeSync: () => 0 })
  assert.throws(
    () => writeNote(abs, args('Misc.md', base), bytes('new\n'), new SelfWrites()),
    /the disk took no more bytes/
  )
  assert.equal(text(abs), 'old\n')
  assert.deepEqual(readdirSync(dir), ['Misc.md'])
})

test('a save that landed is not called a failure when its folder cannot be flushed', LINUX_ONLY, (t) => {
  const { abs, base } = seed(tempDir(t), 'Misc.md', 'old\n')
  let asked = 0
  patchBuiltin(t, fs, {
    fsyncSync: () => {
      asked += 1
      throw Object.assign(new Error('EIO'), { code: 'EIO', errno: -5 })
    },
  })
  const r = writeNote(abs, args('Misc.md', base), bytes('new\n'), new SelfWrites())
  assert.equal(asked, 1)
  assert.equal(text(abs), 'new\n')
  assert.deepEqual(r, { mtimeMs: mtimeMs(stat(abs)), size: 4 })
})

/* ── our own save is not somebody else's change ── */

test('the fingerprint is recorded before the rename, and only for a save that lands', (t) => {
  const { abs, base } = seed(tempDir(t), 'Misc.md', 'old\n')
  const s = new SelfWrites()
  let atRename = false
  seams.afterRename = (p) => {
    atRename = matchesOnDisk(s, p)
  }
  const r = writeNote(abs, args('Misc.md', base), bytes('new\n'), s)
  assert.ok(atRename, 'the event for the rename can arrive before the fingerprint')
  assert.ok(matchesOnDisk(s, abs), 'no fingerprint was recorded')
  assert.equal(s.size, 1)

  const refused = new SelfWrites()
  seams.beforeRecheck = (p) => writeFileSync(p, 'theirs, longer\n')
  refusal(() => writeNote(abs, args('Misc.md', r.mtimeMs), bytes('x\n'), refused))
  assert.equal(refused.size, 0, 'a refused save left a fingerprint')
})

/* ── whether a save may create a note ── */

test('a save without `create` never creates', (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'Gone.md')
  for (const base of [null, 123]) {
    assert.deepEqual(
      refusal(() => writeNote(abs, args('Gone.md', base), bytes('typed\n'), new SelfWrites())),
      { kind: 'notFound', path: 'Gone.md' }
    )
    assert.deepEqual(readdirSync(dir), [], 'an autosave resurrected a deleted note')
  }
})

test('a save with `create` never overwrites', (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Taken.md', "somebody else's note\n")
  for (const b of [null, base]) {
    assert.deepEqual(
      refusal(() => writeNote(abs, args('Taken.md', b, true), bytes('mine\n'), new SelfWrites())),
      { kind: 'alreadyExists', path: 'Taken.md' }
    )
  }
  /* A dangling symlink takes the name too. */
  symlinkSync('nowhere', join(dir, 'Link.md'))
  assert.equal(
    refusal(() =>
      writeNote(join(dir, 'Link.md'), args('Link.md', null, true), bytes('x'), new SelfWrites())
    ).kind,
    'alreadyExists'
  )
  assert.equal(text(abs), "somebody else's note\n")
})

test('a save with `create` creates', (t) => {
  const abs = join(tempDir(t), 'SavedAs.md')
  const r = writeNote(abs, args('SavedAs.md', null, true), bytes('mine\n'), new SelfWrites())
  assert.equal(text(abs), 'mine\n')
  assert.deepEqual(r, { mtimeMs: mtimeMs(stat(abs)), size: 5 })
})

test('a folder is not a note', (t) => {
  const abs = join(tempDir(t), 'Folder.md')
  mkdirSync(abs)
  for (const create of [false, true]) {
    assert.deepEqual(
      refusal(() => writeNote(abs, args('Folder.md', null, create), bytes('x'), new SelfWrites())),
      { kind: 'notADirectory', path: 'Folder.md' }
    )
  }
})

test('after an outside rename a save writes neither name, and Save As is the way out', (t) => {
  const dir = tempDir(t)
  const s = new SelfWrites()
  const { abs: old, base } = seed(dir, 'Misc.md', 'original\n')
  const moved = join(dir, 'Other.md')
  renameSync(old, moved)
  assert.equal(
    refusal(() => writeNote(old, args('Misc.md', base), bytes('dirty\n'), s)).kind,
    'notFound'
  )
  writeNote(join(dir, 'Rescued.md'), args('Rescued.md', null, true), bytes('dirty\n'), s)
  assert.equal(text(join(dir, 'Rescued.md')), 'dirty\n')
  assert.equal(
    refusal(() => writeNote(moved, args('Other.md', null, true), bytes('dirty\n'), s)).kind,
    'alreadyExists'
  )
  assert.equal(text(moved), 'original\n')
  assert.deepEqual(readdirSync(dir).sort(), ['Other.md', 'Rescued.md'])
})

test('a note whose folder was deleted does not come back', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'A/B'), { recursive: true })
  const { abs, base } = seed(join(dir, 'A/B'), 'n.md', 'open and dirty\n')
  rmSync(join(dir, 'A'), { recursive: true })
  for (const b of [base, null]) {
    assert.equal(
      refusal(() => writeNote(abs, args('A/B/n.md', b), bytes('typed\n'), new SelfWrites())).kind,
      'notFound'
    )
  }
  assert.deepEqual(readdirSync(dir), [])
})

/* ── a change made by another program ── */

test('an outside edit is never overwritten without asking', (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Misc.md', 'original\n')
  execFileSync(process.execPath, [
    '-e',
    `setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'their version\\n'), 20)`,
    abs,
  ])
  const disk = mtimeMs(stat(abs))
  assert.notEqual(disk, base, 'the fixture did not move the mtime')
  /* Refused every time, not only the first. */
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(
      refusal(() => writeNote(abs, args('Misc.md', base), bytes('mine\n'), new SelfWrites())),
      { kind: 'conflict', path: 'Misc.md', diskMtimeMs: disk }
    )
  }
  assert.equal(text(abs), 'their version\n')
  assert.deepEqual(readdirSync(dir), ['Misc.md'])
  /* "Keep mine": the person was asked. */
  const r = writeNote(abs, args('Misc.md', null), bytes('mine\n'), new SelfWrites())
  assert.equal(text(abs), 'mine\n')
  assert.deepEqual(r, { mtimeMs: mtimeMs(stat(abs)), size: 5 })
  assert.deepEqual(readdirSync(dir), ['Misc.md'])
})

test('a note dated before 1970 can still be saved', (t) => {
  const { abs } = seed(tempDir(t), 'Old.md', 'old\n')
  /* A `Date`, because a negative number means "now" to `utimes`. */
  utimesSync(abs, new Date(-1500), new Date(-1500))
  const base = mtimeMs(readNote(abs, 'Old.md').st)
  assert.equal(base, -1500)
  writeNote(abs, args('Old.md', base), bytes('new\n'), new SelfWrites())
  assert.equal(text(abs), 'new\n')
})

test('an in-place outside write during the save is a conflict', (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Misc.md', 'original\n')
  const later = Math.floor(Date.now() / 1000) + 3600
  seams.beforeRecheck = (p) => {
    writeFileSync(p, 'their edit, longer\n')
    utimesSync(p, later, later)
  }
  assert.deepEqual(
    refusal(() => writeNote(abs, args('Misc.md', base), bytes('mine\n'), new SelfWrites())),
    { kind: 'conflict', path: 'Misc.md', diskMtimeMs: later * 1000 }
  )
  assert.equal(text(abs), 'their edit, longer\n')
  assert.deepEqual(readdirSync(dir), ['Misc.md'])
})

test('a rename over the note during the save is a conflict even with equal time and size', (t) => {
  const dir = tempDir(t)
  const { abs } = seed(dir, 'Misc.md', 'original\n')
  utimesSync(abs, 1_700_000_000, 1_700_000_000)
  const base = mtimeMs(stat(abs))
  seams.beforeRecheck = (p) => replaceBy(p, 'REMOTE!!\n', 1_700_000_000)
  assert.deepEqual(
    refusal(() => writeNote(abs, args('Misc.md', base), bytes('mine\n'), new SelfWrites())),
    { kind: 'conflict', path: 'Misc.md', diskMtimeMs: base }
  )
  assert.equal(text(abs), 'REMOTE!!\n')
  assert.deepEqual(readdirSync(dir), ['Misc.md'])
})

test('a note deleted during the save is not recreated', (t) => {
  for (const guarded of [true, false]) {
    const dir = tempDir(t)
    const { abs, base } = seed(dir, 'Misc.md', 'original\n')
    seams.beforeRecheck = unlinkSync
    assert.deepEqual(
      refusal(() =>
        writeNote(abs, args('Misc.md', guarded ? base : null), bytes('mine\n'), new SelfWrites())
      ),
      { kind: 'notFound', path: 'Misc.md' }
    )
    assert.deepEqual(readdirSync(dir), [], `guarded=${guarded}: the save resurrected a note`)
  }
})

test('Save As does not replace a file that appeared during the save', (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'New.md')
  seams.beforeRecheck = (p) => writeFileSync(p, "somebody else's\n")
  assert.deepEqual(
    refusal(() => writeNote(abs, args('New.md', null, true), bytes('mine\n'), new SelfWrites())),
    { kind: 'alreadyExists', path: 'New.md' }
  )
  assert.equal(text(abs), "somebody else's\n")
  assert.deepEqual(readdirSync(dir), ['New.md'])
})

test('Keep mine still overwrites an outside change made during the save', (t) => {
  const { abs } = seed(tempDir(t), 'Misc.md', 'original\n')
  seams.beforeRecheck = (p) => writeFileSync(p, 'theirs, again\n')
  writeNote(abs, args('Misc.md', null), bytes('mine\n'), new SelfWrites())
  assert.equal(text(abs), 'mine\n')
})

test('the receipt names our write, not a replacement that landed after the rename', (t) => {
  const { abs, base } = seed(tempDir(t), 'Misc.md', 'original\n')
  const theirs = 'REMOTE EDIT, a different length\n'
  seams.afterRename = (p) => replaceBy(p, theirs, 1_700_000_000)
  const s = new SelfWrites()
  const r = writeNote(abs, args('Misc.md', base), bytes('mine\n'), s)
  assert.equal(r.size, 5, 'the receipt describes the replacement')
  assert.notEqual(r.mtimeMs, mtimeMs(stat(abs)), 'the receipt describes the replacement')
  assert.ok(!matchesOnDisk(s, abs), 'the replacement is suppressed as our echo')
  /* The next autosave uses the receipt as its base. */
  assert.equal(
    refusal(() => writeNote(abs, args('Misc.md', r.mtimeMs), bytes('mine 2\n'), s)).kind,
    'conflict'
  )
  assert.equal(text(abs), theirs)
})

test('Keep mine over a symlink replaces the link, not its target, and ignores its mode', (t) => {
  const outside = seed(tempDir(t), 'secret.md', 'secret\n').abs
  chmodSync(outside, 0o600)
  const abs = join(tempDir(t), 'Top.md')
  symlinkSync(outside, abs)
  writeNote(abs, args('Top.md', null), bytes('mine\n'), new SelfWrites())
  assert.ok(lstatSync(abs).isFile(), 'the link is still there')
  assert.equal(mode(abs), 0o644)
  assert.equal(text(abs), 'mine\n')
  assert.equal(text(outside), 'secret\n', 'it wrote through the link')
})

/* ── one save at a time ── */

test('of two saves with the same base only the first lands', (t) => {
  const abs = join(tempDir(t), 'Note.md')
  const s = new SelfWrites()
  for (let round = 0; round < 20; round++) {
    writeFileSync(abs, `start ${round}\n`)
    /* An old base, as after a stall: the new time can never equal it. */
    utimesSync(abs, 1_700_000_000, 1_700_000_000)
    const base = mtimeMs(stat(abs))
    const r = writeNote(abs, args('Note.md', base), bytes(`older ${round}\n`), s)
    assert.deepEqual(
      refusal(() => writeNote(abs, args('Note.md', base), bytes(`newer ${round}\n`), s)),
      { kind: 'conflict', path: 'Note.md', diskMtimeMs: r.mtimeMs }
    )
    assert.equal(text(abs), `older ${round}\n`)
    assert.deepEqual(r, { mtimeMs: mtimeMs(stat(abs)), size: Number(stat(abs).size) })
  }
})

/* Anything queued while a save runs must start after it. An `await` inside the
 * save would let it in between the check and the rename. */
test('a rename asked for during a save runs after it and carries the newest text', async (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Untitled.md', 'stale\n')
  let done: Promise<void> | undefined
  seams.beforeRecheck = (p) => {
    done = Promise.resolve().then(() => renameSync(p, join(dir, 'My title.md')))
  }
  writeNote(abs, args('Untitled.md', base), bytes('newest\n'), new SelfWrites())
  assert.equal(text(abs), 'newest\n', 'the rename ran inside the save')
  await done
  assert.deepEqual(readdirSync(dir), ['My title.md'])
  assert.equal(text(join(dir, 'My title.md')), 'newest\n')
})

test('a delete asked for during a save runs after it and the note stays deleted', async (t) => {
  const dir = tempDir(t)
  const { abs, base } = seed(dir, 'Misc.md', 'old\n')
  let done: Promise<void> | undefined
  seams.beforeRecheck = (p) => {
    done = Promise.resolve().then(() => unlinkSync(p))
  }
  writeNote(abs, args('Misc.md', base), bytes('new\n'), new SelfWrites())
  assert.equal(text(abs), 'new\n', 'the delete ran inside the save')
  await done
  assert.deepEqual(readdirSync(dir), [])
})

/* ── the bytes ── */

test('reading and saving with no edit is byte-identical', (t) => {
  const dir = tempDir(t)
  const s = new SelfWrites()
  const cjk = '你好世界 😀🇯🇵'
  const cases: Record<string, string> = {
    'lf.md': 'one\ntwo\nthree\n',
    'crlf.md': 'one\r\ntwo\r\nthree\r\n',
    'bom-lf.md': '\ufeffone\ntwo\n',
    'bom-crlf.md': '\ufeffone\r\ntwo\r\n',
    'bom-crlf-cjk.md': `\ufeff${cjk}\r\n${cjk}\r\n`,
    'cjk-200k.md': cjk.repeat(Math.floor((200 * 1024) / Buffer.byteLength(cjk))),
    'ascii-1m.md': 'the quick brown fox\n'.repeat(Math.floor((1024 * 1024) / 20)),
    'no-newline.md': 'no newline at eof',
    'empty.md': '',
    'bom-only.md': '\ufeff',
    'lone-cr.md': 'old mac\rendings\rhere',
    'utf8.md': 'héllo — 日本語 🎉\n',
  }
  for (const [name, original] of Object.entries(cases)) {
    const { abs } = seed(dir, name, original)
    const note = decodeNote(readNote(abs, name).framed)
    assert.ok(!/\ufeff|\r\n/.test(note.text), `${name}: BOM or CRLF in the text`)
    writeNote(abs, args(name, note.mtimeMs, false, note.flags), bytes(note.text), s)
    assert.ok(readFileSync(abs).equals(Buffer.from(original)), `${name} changed`)
  }
  assert.deepEqual(readdirSync(dir).sort(), Object.keys(cases).sort())
})

test('mixed line endings are unified on CRLF, never stripped', (t) => {
  const { abs } = seed(tempDir(t), 'mixed.md', 'crlf\r\nbare\nboth\r\n\nend')
  const s = new SelfWrites()
  for (let i = 0; i < 2; i++) {
    const note = decodeNote(readNote(abs, 'mixed.md').framed)
    writeNote(abs, args('mixed.md', note.mtimeMs, false, note.flags), bytes(note.text), s)
    assert.equal(text(abs), 'crlf\r\nbare\r\nboth\r\n\r\nend')
  }
})

test('a save over the limit is refused, counted as it would land on the disk', (t) => {
  const dir = tempDir(t)
  const { abs } = seed(dir, 'AtCap.md', 'x')
  const s = new SelfWrites()
  const tooLarge = (body: Uint8Array, flags: number, landed: number): void =>
    assert.deepEqual(
      refusal(() => writeNote(abs, args('AtCap.md', null, false, flags), body, s)),
      { kind: 'tooLarge', path: 'AtCap.md', bytes: landed, limit: MAX_NOTE_BYTES }
    )
  tooLarge(Buffer.alloc(MAX_NOTE_BYTES + 1, 'y'), 0, MAX_NOTE_BYTES + 1)
  tooLarge(Buffer.alloc(MAX_NOTE_BYTES, 'y'), FLAG_BOM, MAX_NOTE_BYTES + 3)
  const lines = Buffer.alloc(MAX_NOTE_BYTES, 'y').fill('\n', MAX_NOTE_BYTES - 4)
  tooLarge(lines, FLAG_CRLF, MAX_NOTE_BYTES + 4)
  assert.equal(text(abs), 'x')
  assert.deepEqual(readdirSync(dir), ['AtCap.md'])

  assert.equal(writeNote(abs, args('AtCap.md', null), lines, s).size, MAX_NOTE_BYTES)
  assert.equal(decodeNote(readNote(abs, 'AtCap.md').framed).text, lines.toString())
})

/* ── state.json ── */

test('atomicWrite creates or replaces, and answers with the metadata of the file', (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'state.json')
  const made = atomicWrite(abs, bytes('{}'), null)
  assert.equal(mode(abs), 0o644)
  assert.deepEqual([made.ino, made.mtimeNs, made.size], [stat(abs).ino, stat(abs).mtimeNs, 2n])

  atomicWrite(abs, bytes('{"a":1}'), 0o600)
  assert.equal(mode(abs), 0o600)
  assert.equal(text(abs), '{"a":1}')
  assert.deepEqual(readdirSync(dir), ['state.json'])

  const nowhere = join(dir, 'no such folder')
  const wire = refusal(() => atomicWrite(join(nowhere, 'state.json'), bytes('{}'), null))
  assert.equal(wire.kind, 'io', 'our own temp being unwritable is not "your note is missing"')
  assert.equal(wire.kind === 'io' && wire.path, nowhere)
})

/* ── killed in the middle, and read in the middle ── */

const WRITER = `
  import { seams, writeNote } from ${JSON.stringify(ATOMIC_WRITE_TS)}
  import { SelfWrites } from ${JSON.stringify(SELF_WRITES_TS)}
  import { writeSync } from 'node:fs'
  const abs = process.argv[1]
  const args = { rel: 'Note.md', flags: 0, baseMtimeMs: null, create: false }
  const save = (body) => writeNote(abs, args, body, new SelfWrites())
`

function leftovers(dir: string): string[] {
  return readdirSync(dir).filter((n) => parseTempPid(n) !== undefined)
}

test('killed between the write and the rename: the old text, and debris the sweep takes', (t) => {
  const dir = tempDir(t)
  const { abs } = seed(dir, 'Note.md', 'before\n')
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `${WRITER}
       seams.beforeRecheck = () => process.kill(process.pid, 'SIGKILL')
       save(Buffer.from('new text\\n'))`,
      abs,
    ],
    { encoding: 'utf8' }
  )
  assert.equal(child.signal, 'SIGKILL', child.stderr)
  assert.equal(text(abs), 'before\n')
  const left = leftovers(dir)
  assert.equal(left.length, 1)
  assert.ok(sweepTemp(join(dir, left[0] ?? '')))
  assert.deepEqual(readdirSync(dir), ['Note.md'])
})

/** On macOS a save starts `cp` with paths, and that goes on for a moment when the core
 *  is killed. It can make the temporary file anew after the sweep; the next open takes
 *  it. Here there is no next one. */
async function orphansEnded(dir: string): Promise<void> {
  if (process.platform !== 'darwin') return
  while (spawnSync('pgrep', ['-f', `/bin/cp .*${basename(dir)}`]).status === 0) await sleep(5)
}

test('killed at any moment: the note is the old text or the new, never torn', async (t) => {
  const before = Buffer.from('OLD '.repeat(256 * 1024))
  const after = Buffer.from('NEW '.repeat(1024 * 1024))
  let debris = 0
  let wrote = 0
  for (let round = 0; round < 8; round++) {
    const dir = tempDir(t)
    const abs = join(dir, 'Note.md')
    writeFileSync(abs, before)
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `${WRITER}
         const body = Buffer.from('NEW '.repeat(1024 * 1024))
         writeSync(1, 'ready')
         for (;;) save(body)`,
        abs,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve)
      child.once('exit', () => reject(new Error('the writer ended by itself')))
    })
    /* The first save, and a steady state of saves, are different moments. */
    await new Promise((resolve) => setTimeout(resolve, 1 + round * 7))
    child.removeAllListeners('exit')
    const gone = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGKILL')
    await gone
    await orphansEnded(dir)

    const now = readFileSync(abs)
    assert.ok(
      now.equals(before) || now.equals(after),
      `round ${round}: torn, ${now.length} bytes beginning ${now.subarray(0, 16).toString()}`
    )
    if (now.equals(after)) wrote += 1
    const left = leftovers(dir)
    if (left.length > 0) debris += 1
    for (const name of left) assert.ok(sweepTemp(join(dir, name)), `${name} survived the sweep`)
    assert.deepEqual(readdirSync(dir), ['Note.md'], `round ${round}`)
  }
  assert.ok(wrote > 0, 'no save finished, so nothing was killed in the middle of one')
  t.diagnostic(`8 kills: ${wrote} after a finished save, ${debris} with a temp on the disk`)
})

test('a save that returned is on the disk when the process ends', (t) => {
  const dir = tempDir(t)
  const { abs } = seed(dir, 'Note.md', 'before\n')
  execFileSync(process.execPath, [
    '--input-type=module',
    '-e',
    `${WRITER}
     save(Buffer.from('typed but not yet saved\\n'))
     process.exit(0)`,
    abs,
  ])
  assert.equal(text(abs), 'typed but not yet saved\n')
  assert.deepEqual(readdirSync(dir), ['Note.md'])
})

test('a concurrent reader never sees a partial note', async (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'Synced.md')
  const a = Buffer.from('OLD '.repeat(256 * 1024))
  const b = Buffer.from('NEW '.repeat(256 * 1024))
  writeFileSync(abs, a)
  const stop = new Int32Array(new SharedArrayBuffer(4))
  const reader = new Worker(
    `const { workerData: { abs, a, b, stop }, parentPort } = require('node:worker_threads')
     const fs = require('node:fs')
     parentPort.postMessage('ready')
     let reads = 0
     const torn = []
     while (Atomics.load(stop, 0) === 0) {
       const got = fs.readFileSync(abs)
       if (got.equals(a) || got.equals(b)) reads += 1
       else torn.push(got.length)
     }
     parentPort.postMessage({ reads, torn })`,
    { eval: true, workerData: { abs, a, b, stop } }
  )
  const next = (): Promise<unknown> =>
    new Promise((resolve, reject) => {
      reader.once('message', resolve)
      reader.once('error', reject)
    })
  await next()
  const s = new SelfWrites()
  for (let i = 0; i < 40; i++) {
    writeNote(abs, args('Synced.md', null), b, s)
    writeNote(abs, args('Synced.md', null), a, s)
  }
  const report = next()
  Atomics.store(stop, 0, 1)
  const { reads, torn } = (await report) as { reads: number; torn: number[] }
  assert.deepEqual(torn, [], 'a reader saw a partial note')
  assert.ok(reads > 0, 'the reader never read anything')
  assert.deepEqual(readdirSync(dir), ['Synced.md'])
})

/* ── extended attributes ── */

const IS_MAC = process.platform === 'darwin'

/** Node has no call for these. `false` when the tool or the disk refuses. */
function setAttribute(abs: string, name: string, value: string): boolean {
  const child = IS_MAC
    ? spawnSync('/usr/bin/xattr', ['-w', name, value, abs])
    : spawnSync('python3', [
        '-I',
        '-c',
        'import os, sys; os.setxattr(sys.argv[1], sys.argv[2], sys.argv[3].encode())',
        abs,
        name,
        value,
      ])
  return child.status === 0
}

function getAttribute(abs: string, name: string): string | undefined {
  const child = IS_MAC
    ? spawnSync('/usr/bin/xattr', ['-p', name, abs], { encoding: 'utf8' })
    : spawnSync(
        'python3',
        [
          '-I',
          '-c',
          'import os, sys; sys.stdout.write(os.getxattr(sys.argv[1], sys.argv[2]).decode())',
          abs,
          name,
        ],
        { encoding: 'utf8' }
      )
  return child.status === 0 ? child.stdout.trimEnd() : undefined
}

test('an extended attribute survives a save and the time still moves', (t) => {
  const dir = tempDir(t)
  /* An empty save too: with nothing to write, nothing else moves the time. */
  for (const body of ['edited\n', '']) {
    const { abs } = seed(dir, '-Tagged note.md', 'original text, longer\n')
    utimesSync(abs, 1_700_000_000, 1_700_000_000)
    if (!setAttribute(abs, 'user.cairn.tag', 'Red')) return t.skip('no extended attributes here')
    const base = mtimeMs(stat(abs))
    const r = writeNote(abs, args('-Tagged note.md', base), bytes(body), new SelfWrites())
    assert.equal(text(abs), body)
    assert.equal(getAttribute(abs, 'user.cairn.tag'), 'Red', 'the attribute was dropped')
    assert.notEqual(r.mtimeMs, base, 'the old time was carried onto the new bytes')
    assert.deepEqual(r, { mtimeMs: mtimeMs(stat(abs)), size: body.length })
    assert.deepEqual(readdirSync(dir), ['-Tagged note.md'])
  }
})

test('attributes are not taken through a symlink', (t) => {
  const outside = seed(tempDir(t), 'secret.md', 'secret\n').abs
  if (!setAttribute(outside, 'user.cairn.tag', 'Red')) return t.skip('no extended attributes here')
  const abs = join(tempDir(t), 'Top.md')
  symlinkSync(outside, abs)
  writeNote(abs, args('Top.md', null), bytes('mine\n'), new SelfWrites())
  assert.equal(getAttribute(abs, 'user.cairn.tag'), undefined)
})

test('a POSIX ACL survives a save', (t) => {
  if (process.platform !== 'linux' || !existsSync('/usr/bin/setfacl')) return t.skip('no setfacl')
  const { abs, base } = seed(tempDir(t), 'Shared.md', 'original\n')
  chmodSync(abs, 0o640)
  if (spawnSync('/usr/bin/setfacl', ['-m', 'u:65534:r,m:rw', abs]).status !== 0) {
    return t.skip('this filesystem refuses ACLs')
  }
  const acl = (): string => execFileSync('/usr/bin/getfacl', ['-cpn', abs], { encoding: 'utf8' })
  const before = acl()
  assert.match(before, /user:65534:r--/)
  assert.match(before, /mask::rw-/)
  const beforeMode = mode(abs)
  writeNote(abs, args('Shared.md', base), bytes('edited\n'), new SelfWrites())
  assert.equal(acl(), before, 'the ACL was dropped')
  assert.equal(mode(abs), beforeMode)
  assert.equal(text(abs), 'edited\n')
})

/** `cp` answers with a failure when `fails` says so for its arguments. */
function breakCp(t: TestContext, fails: (cpArgs: string) => boolean): void {
  const real = spawnSync
  patchBuiltin(t, childProcess, {
    spawnSync: ((command: string, cpArgs: string[], options: object) =>
      real(fails(cpArgs.join(' ')) ? '/bin/false' : command, cpArgs, options)) as typeof spawnSync,
  })
}

test('without cp a save lands, and the group gets no right that others lack', LINUX_ONLY, (t) => {
  breakCp(t, () => true)
  const dir = tempDir(t)
  const cases: [number, number][] = [
    [0o644, 0o644],
    [0o755, 0o755],
    [0o600, 0o600],
    [0o660, 0o600],
    [0o664, 0o644],
    [0o640, 0o600],
  ]
  for (const [before, after] of cases) {
    const { abs, base } = seed(dir, 'n.md', 'old\n')
    chmodSync(abs, before)
    writeNote(abs, args('n.md', base), bytes('new\n'), new SelfWrites())
    assert.equal(text(abs), 'new\n')
    assert.equal(mode(abs), after, `0${before.toString(8)} became 0${mode(abs).toString(8)}`)
    unlinkSync(abs)
  }
})

test('a save keeps the group of the note, or gives another one no right', (t) => {
  const { abs } = seed(tempDir(t), 'Shared.md', 'old\n')
  const own = statSync(abs).gid
  const other = process.getgroups?.().find((gid) => gid !== own)
  if (other === undefined) return t.skip('this user is in one group only')
  const save = (before: number, saveText: string): string => {
    chmodSync(abs, before)
    writeNote(abs, args('Shared.md', null), bytes(saveText), new SelfWrites())
    assert.equal(text(abs), saveText)
    return `${statSync(abs).gid === own ? 'own' : 'its'} 0${mode(abs).toString(8)}`
  }
  chownSync(abs, -1, other)
  for (const m of [0o640, 0o664, 0o600, 0o2750]) assert.equal(save(m, 'new\n'), `its 0${m.toString(8)}`)

  patchBuiltin(t, fs, {
    fchownSync: () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM', errno: -1 })
    },
  })
  assert.equal(save(0o640, 'newer\n'), 'own 0600')
  chownSync(abs, -1, other)
  assert.equal(save(0o664, 'newest\n'), 'own 0644')
})

test("an ACL's mask does not become group rights when the ACL is lost", LINUX_ONLY, (t) => {
  const { abs, base } = seed(tempDir(t), 'Private.md', 'old\n')
  chmodSync(abs, 0o600)
  if (spawnSync('/usr/bin/setfacl', ['-m', 'u:0:rw', abs]).status !== 0) {
    return t.skip('no setfacl, or no ACLs here')
  }
  assert.equal(mode(abs), 0o660, 'the group bits show the mask')
  breakCp(t, () => true)
  writeNote(abs, args('Private.md', base), bytes('new\n'), new SelfWrites())
  assert.equal(mode(abs), 0o600)
})

test('one failed cp costs the note neither its ACL nor its group', LINUX_ONLY, (t) => {
  const { abs, base } = seed(tempDir(t), 'Shared.md', 'old\n')
  chmodSync(abs, 0o660)
  const acl = (): string => execFileSync('/usr/bin/getfacl', ['-cpn', abs], { encoding: 'utf8' })
  if (spawnSync('/usr/bin/setfacl', ['-m', 'u:65534:r', abs]).status !== 0) {
    return t.skip('no setfacl, or no ACLs here')
  }
  const before = acl()
  breakCp(t, (cpArgs) => cpArgs.includes('xattr'))
  writeNote(abs, args('Shared.md', base), bytes('new\n'), new SelfWrites())
  assert.equal(mode(abs), 0o660)
  assert.equal(acl(), before)
})

test('a note that may be written but not read gives the group no right either', LINUX_ONLY, (t) => {
  if (IS_ROOT) return t.skip('root can read anything')
  const { abs, base } = seed(tempDir(t), 'Drop box.md', 'old\n')
  chmodSync(abs, 0o260)
  writeNote(abs, args('Drop box.md', base), bytes('new\n'), new SelfWrites())
  assert.equal(mode(abs), 0o200, `0${mode(abs).toString(8)}`)
})

/* What `spawnSync` answers for a `cp` that hangs, and for one that is not there. */
test('a cp that cannot finish is not started a second time', LINUX_ONLY, (t) => {
  const { abs } = seed(tempDir(t), 'Note.md', 'old\n')
  const real = spawnSync
  const broken: [string, string[]][] = [
    ['/usr/bin/sleep', ['60']],
    ['/no/such/cp', []],
  ]
  for (const [command, commandArgs] of broken) {
    let started = 0
    const restore = patchBuiltin(t, childProcess, {
      spawnSync: ((_: string, __: string[], options: { timeout?: number }) => {
        started += 1
        assert.ok(options.timeout !== undefined, 'cp may take for ever')
        return real(command, commandArgs, { ...options, timeout: 50 })
      }) as typeof spawnSync,
    })
    chmodSync(abs, 0o660)
    writeNote(abs, args('Note.md', null), bytes('new\n'), new SelfWrites())
    restore()
    cpRest.until = 0
    assert.equal(started, 1, command)
    assert.equal(mode(abs), 0o600, command)
  }
})

test('a cp that hung is left alone for five minutes', LINUX_ONLY, (t) => {
  const { abs } = seed(tempDir(t), 'Note.md', 'old\n')
  const real = spawnSync
  let started = 0
  let command = '/usr/bin/sleep'
  patchBuiltin(t, childProcess, {
    spawnSync: ((_: string, cpArgs: string[], options: object) => {
      started += 1
      return command === '/usr/bin/sleep'
        ? real(command, ['60'], { ...options, timeout: 50 })
        : real(command, cpArgs, options)
    }) as typeof spawnSync,
  })
  const save = (body: string): string => {
    chmodSync(abs, 0o640)
    writeNote(abs, args('Note.md', null), bytes(body), new SelfWrites())
    assert.equal(text(abs), body)
    return `${started} 0${mode(abs).toString(8)}`
  }
  assert.equal(save('1'), '1 0600')
  assert.equal(save('2'), '1 0600', 'every save waited for it')
  command = '/usr/bin/cp'
  t.mock.method(performance, 'now', () => cpRest.until - 1)
  assert.equal(save('3'), '1 0600')
  t.mock.method(performance, 'now', () => cpRest.until)
  assert.equal(save('4'), '2 0640')

  /* One that says no is asked at every save, and answers at once. */
  command = '/bin/false'
  assert.equal(save('5'), '4 0600')
  assert.equal(save('6'), '6 0600')
})

test('a broken cp is told once, in one line', LINUX_ONLY, (t) => {
  const { abs } = seed(tempDir(t), 'Note.md', 'old\n')
  const script = `
    import childProcess from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    const { spawnSync } = childProcess
    const fail = ['-c', 'echo first >&2; echo second >&2; exit 1']
    childProcess.spawnSync = (_, args, options) => spawnSync('/bin/sh', fail, options)
    syncBuiltinESMExports()
    const { writeNote } = await import(${JSON.stringify(ATOMIC_WRITE_TS)})
    const { SelfWrites } = await import(${JSON.stringify(SELF_WRITES_TS)})
    const args = { rel: 'Note.md', flags: 0, baseMtimeMs: null, create: false }
    for (const body of ['1', '2', '3']) writeNote(process.argv[1], args, Buffer.from(body), new SelfWrites())`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, abs], {
    encoding: 'utf8',
  })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(text(abs), '3')
  const told = child.stderr.split('\n').filter((line) => line.startsWith('cairn: '))
  assert.equal(told.length, 1, child.stderr)
  assert.match(told[0] ?? '', /attributes.*first second$/)
})

/* The rule for macOS, on this system's cp: there it gets the real paths. */
test('on macOS the line about a broken cp does not name the note', (t) => {
  if (IS_ROOT) return t.skip('root can read anything')
  const { abs } = seed(tempDir(t), 'My private plan.md', 'old\n')
  chmodSync(abs, 0o200)
  const script = `
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const { writeNote } = await import(${JSON.stringify(ATOMIC_WRITE_TS)})
    const { SelfWrites } = await import(${JSON.stringify(SELF_WRITES_TS)})
    const args = { rel: 'n.md', flags: 0, baseMtimeMs: null, create: false }
    writeNote(process.argv[1], args, Buffer.from('new'), new SelfWrites())`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, abs], {
    encoding: 'utf8',
  })
  assert.equal(child.status, 0, child.stderr)
  assert.match(child.stderr, /cairn: a save may lose attributes/)
  assert.doesNotMatch(child.stderr, /private plan/)
  chmodSync(abs, 0o600)
  assert.equal(text(abs), 'new')
})
