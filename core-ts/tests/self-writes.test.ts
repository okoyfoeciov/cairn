import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { SELF_WRITE_CAP, SELF_WRITE_TTL_MS, SelfWrites } from '../src/self-writes.ts'
import { lstatOrUndefined, mtimeMs } from '../src/stat.ts'
import { matchesOnDisk } from './matches-on-disk.ts'

/** Only the two fields a fingerprint is made of. */
const stat = (ns: bigint, size: bigint): BigIntStats => ({ mtimeNs: ns, size }) as BigIntStats

/** A clock the test moves by hand. */
function clock(): { now: number; read: () => number } {
  const c = { now: 1_000, read: () => c.now }
  return c
}

test('a fingerprint matches exactly', () => {
  const s = new SelfWrites()
  const isOurs = (path: string, st: BigIntStats | undefined): boolean => {
    s.recordExisting('/v/a.md', stat(42n, 7n))
    return s.matches(path, st)
  }
  assert.ok(!isOurs('/v/a.md', stat(42n, 8n)), 'a different length must NOT match')
  assert.ok(!isOurs('/v/a.md', stat(43n, 7n)), 'a different mtime must NOT match')
  assert.ok(!isOurs('/v/b.md', stat(42n, 7n)), 'a different path must NOT match')
  assert.ok(isOurs('/v/a.md', stat(42n, 7n)))
  assert.ok(!isOurs('/v/a.md', undefined), 'a vanished file is not the one we wrote')
})

/* One save raises several events with the same fingerprint, so the first match
 * must not use the entry up. */
test('matching survives the event burst', () => {
  const s = new SelfWrites()
  s.recordExisting('/v/a.md', stat(42n, 7n))
  for (let i = 0; i < 4; i++) {
    assert.ok(s.matches('/v/a.md', stat(42n, 7n)), `event ${i} of the burst was not suppressed`)
  }
})

test('a genuine later write is not swallowed', () => {
  const s = new SelfWrites()
  s.recordExisting('/v/a.md', stat(42n, 7n))
  assert.ok(s.matches('/v/a.md', stat(42n, 7n)), 'our own write')
  assert.ok(
    !s.matches('/v/a.md', stat(43n, 7n)),
    'an external edit of the same length, one nanosecond later, was swallowed'
  )
})

test('a delete matches only a path that is still gone', () => {
  const s = new SelfWrites()
  s.recordRemoved('/v/gone.md')
  assert.ok(s.matches('/v/gone.md', undefined))
  assert.ok(!s.matches('/v/gone.md', stat(0n, 0n)), 'the path came back, as an empty file')
})

/* Another program undoes our work and then does it itself. */
test('what the disk has moved on from is forgotten', () => {
  const s = new SelfWrites()
  s.recordExisting('/v/a.md', stat(42n, 7n))
  s.recordExisting('/v/b.md', stat(42n, 7n))
  assert.ok(!s.matches('/v/a.md', undefined), 'moved away')
  assert.ok(!s.matches('/v/a.md', stat(42n, 7n)), 'and back, which keeps the time and the size')
  assert.ok(s.matches('/v/b.md', stat(42n, 7n)), 'the others stay')

  s.recordRemoved('/v/c.md')
  assert.ok(!s.matches('/v/c.md', stat(5n, 1n)), 'restored')
  assert.ok(!s.matches('/v/c.md', undefined), 'and deleted again')
})

/* A sync client restores a version, or a backup puts one back, with its old time. */
test('an older version of ours that comes back is news', () => {
  const s = new SelfWrites()
  s.recordExisting('/v/a.md', stat(42n, 7n))
  assert.ok(!s.matches('/v/a.md', stat(50n, 9n)), 'another program’s version')
  assert.ok(!s.matches('/v/a.md', stat(42n, 7n)), 'ours again, long after it was replaced')

  s.recordExisting('/v/a.md', stat(60n, 7n))
  s.recordExisting('/v/a.md', stat(61n, 7n))
  assert.ok(!s.matches('/v/a.md', stat(60n, 7n)), 'the save before the last one')
  assert.ok(!s.matches('/v/a.md', stat(61n, 7n)), 'which is no longer what is there')
})

/* A save is recorded before its rename, and the rename can still be refused. */
test('a save that did not land leaves the one before it ours', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-self-writes-')))
  try {
    const s = new SelfWrites()
    const note = join(root, 'a.md')
    writeFileSync(note, 'saved\n')
    s.recordExisting(note, lstatSync(note, { bigint: true }))
    s.recordExisting(note, stat(42n, 7n))
    assert.ok(matchesOnDisk(s, note))
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('one path made and deleted at once is ours in both states', () => {
  const s = new SelfWrites()
  s.recordRemoved('/v/a.md')
  s.recordExisting('/v/a.md', stat(42n, 7n))
  assert.ok(s.matches('/v/a.md', stat(42n, 7n)), 'deleted and made again')
  s.recordRemoved('/v/a.md')
  assert.ok(s.matches('/v/a.md', undefined), 'made and deleted again')
})

test('the ring is capped and drops the oldest', () => {
  const s = new SelfWrites()
  const last = SELF_WRITE_CAP + 3
  for (let i = 0; i <= last; i++) s.recordExisting(`/v/${i}.md`, stat(BigInt(i), BigInt(i)))
  const held = (i: number): boolean => s.matches(`/v/${i}.md`, stat(BigInt(i), BigInt(i)))
  assert.equal(s.size, SELF_WRITE_CAP)
  assert.ok(!held(3))
  assert.ok(held(4))
  assert.ok(held(last))
})

/* A time window would also swallow a real edit made inside it. */
test('the deadline is gc only and never the matching rule', () => {
  const c = clock()
  const s = new SelfWrites(c.read)
  s.recordExisting('/v/a.md', stat(1n, 1n))
  c.now += SELF_WRITE_TTL_MS * 12
  assert.ok(s.matches('/v/a.md', stat(1n, 1n)), 'matching must not read the deadline')
  s.recordExisting('/v/b.md', stat(2n, 2n))
  assert.ok(s.matches('/v/b.md', stat(2n, 2n)), 'a live entry stopped matching')
})

test('expired entries are collected on the next record', () => {
  const c = clock()
  const s = new SelfWrites(c.read)
  s.recordExisting('/v/old.md', stat(1n, 1n))
  c.now += SELF_WRITE_TTL_MS - 1
  s.recordExisting('/v/new.md', stat(2n, 2n))
  assert.equal(s.size, 2, 'not expired yet')
  c.now += 1
  s.recordExisting('/v/new.md', stat(2n, 2n))
  assert.equal(s.size, 1)
  assert.ok(!s.matches('/v/old.md', stat(1n, 1n)))
  assert.ok(s.matches('/v/new.md', stat(2n, 2n)))
})

/* Every save is recorded before and after its rename. */
test('recording the same fingerprint twice takes one slot', () => {
  const s = new SelfWrites()
  s.recordExisting('/v/a.md', stat(7n, 7n))
  s.recordExisting('/v/a.md', stat(7n, 7n))
  assert.equal(s.size, 1)
  s.recordRemoved('/v/a.md')
  s.recordRemoved('/v/a.md')
  assert.equal(s.size, 1, 'and what was there before the delete takes none')
})

/* A late event for our own save (a sync client's attribute change, a chmod) must
 * not reload the open note and drop its undo history. */
test('an expired fingerprint still matches while the file is unchanged', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-self-writes-')))
  try {
    const c = clock()
    const s = new SelfWrites(c.read)
    const note = join(root, 'a.md')
    const tmp = join(root, '.selftest.tmp')
    writeFileSync(tmp, 'ours\n')
    s.recordExisting(note, lstatSync(tmp, { bigint: true }))
    renameSync(tmp, note)
    const other = join(root, 'b.md')
    writeFileSync(other, 'other\n')
    const otherStat = lstatSync(other, { bigint: true })

    c.now += SELF_WRITE_TTL_MS * 12
    assert.ok(matchesOnDisk(s, note), 'matching must not read the deadline')

    s.recordExisting(other, otherStat)
    assert.ok(matchesOnDisk(s, note), 'gc dropped a fingerprint still on disk')

    writeFileSync(note, 'somebody else\n')
    assert.ok(!matchesOnDisk(s, note), 'an external edit was swallowed')
    s.recordExisting(other, otherStat)
    assert.equal(s.size, 1, 'a dead, expired entry survived gc')
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('an expired delete is kept only while the path is still gone', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-self-writes-')))
  try {
    const c = clock()
    const s = new SelfWrites(c.read)
    const gone = join(root, 'gone.md')
    s.recordRemoved(gone)
    c.now += SELF_WRITE_TTL_MS + 1
    s.recordRemoved(join(root, 'x.md'))
    assert.ok(matchesOnDisk(s, gone))
    writeFileSync(gone, 'back\n')
    s.recordRemoved(join(root, 'x.md'))
    assert.equal(s.size, 1)
    assert.ok(!matchesOnDisk(s, gone))
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('one nanosecond is a difference, except before 1970', () => {
  const s = new SelfWrites()
  s.recordExisting('/v/a.md', stat(1_700_000_000_123_456_789n, 0n))
  assert.ok(s.matches('/v/a.md', stat(1_700_000_000_123_456_789n, 0n)))
  assert.ok(!s.matches('/v/a.md', stat(1_700_000_000_123_456_790n, 0n)))
  s.recordExisting('/v/old.md', stat(-1n, 0n))
  assert.ok(s.matches('/v/old.md', stat(-2n, 0n)))
})

test('milliseconds truncate toward 1970', () => {
  assert.equal(mtimeMs(stat(1_700_000_000_123_999_999n, 0n)), 1_700_000_000_123)
  assert.equal(mtimeMs(stat(-1_500_000n, 0n)), -1)
  assert.equal(mtimeMs(stat(-86_400_000_000_000n, 0n)), -86_400_000)
})

test('lstat looks at the link itself, and a missing path is not an error', () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-self-writes-'))
  try {
    symlinkSync('/nowhere/at/all', join(root, 'link'))
    assert.ok(lstatOrUndefined(join(root, 'link'))?.isSymbolicLink())
    assert.equal(lstatOrUndefined(join(root, 'nope')), undefined)
    assert.equal(lstatOrUndefined(join(root, 'nul\0')), undefined)
  } finally {
    rmSync(root, { recursive: true })
  }
})
