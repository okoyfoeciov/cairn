import assert from 'node:assert/strict'
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, uptime } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'

import {
  parseRenameTmp,
  parseTempPid,
  pidIsLive,
  recoverRenameTmps,
  renameTmpPath,
  shouldSweep,
  sweepTemp,
  tempPath,
} from '../src/temp-names.ts'
import { patchBuiltin } from './patch-builtin.ts'

/** Above every real pid limit, so no such process can exist. */
const DEAD_PID = 4_000_000_000
const HOUR_MS = 3_600_000

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-temp-names-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('temp names are hidden, carry the pid and are unique', () => {
  const dir = '/v/A'
  const a = tempPath(dir, 'Misc.md')
  const b = tempPath(dir, 'Misc.md')
  assert.notEqual(a, b, 'two temps in the same directory collided')
  for (const p of [a, b]) {
    const name = basename(p)
    assert.ok(name.startsWith('.Misc.md.'), `${name} is visible or lost its label`)
    assert.equal(dirname(p), dir, "the temp left the destination's directory")
    assert.equal(parseTempPid(name), process.pid, name)
  }
})

test('a second worker of the same process never picks the same names', async () => {
  const url = new URL('../src/temp-names.ts', import.meta.url).href
  const worker = new Worker(
    `import(${JSON.stringify(url)}).then(({ tempPath, renameTmpPath }) => {
       const names = []
       for (let i = 0; i < 200; i++) names.push(tempPath('/v', 'n.md'), renameTmpPath('/v', 'n.md'))
       require('node:worker_threads').parentPort.postMessage(names)
     })`,
    { eval: true }
  )
  const theirs = await new Promise<string[]>((resolve, reject) => {
    worker.once('message', resolve)
    worker.once('error', reject)
  })
  await worker.terminate()
  const ours = new Set<string>()
  for (let i = 0; i < 200; i++) ours.add(tempPath('/v', 'n.md')).add(renameTmpPath('/v', 'n.md'))
  assert.equal(theirs.length, 400)
  assert.deepEqual(
    theirs.filter((n) => ours.has(n)),
    []
  )
})

test('a temp name is cut to 255 bytes, on a whole character, however large the counter', () => {
  for (const stem of ['a'.repeat(252), '日'.repeat(84), '🎉'.repeat(63)]) {
    const name = `${stem}.md`
    let longest = 0
    for (let i = 0; i < 20_000; i++) {
      const tmp = basename(tempPath('/v', name))
      const bytes = Buffer.byteLength(tmp)
      assert.ok(bytes <= 255, `${bytes} bytes`)
      longest = Math.max(longest, bytes)
      if (i % 5_000 === 0) {
        assert.ok(tmp.startsWith('.') && !tmp.includes('\ufffd'), tmp)
        assert.equal(parseTempPid(tmp), process.pid)
      }
    }
    assert.ok(longest > 251, 'the label was cut more than it had to be')
  }
})

test('parseTempPid matches only our form', () => {
  assert.equal(parseTempPid('.Misc.md.tmp-1234-7'), 1234)
  assert.equal(parseTempPid('.x.tmp-0-0'), 0)
  for (const n of [
    'Misc.md.tmp-1234-7', // no leading dot
    '.Misc.md.tmp-1234', // no counter
    '.Misc.md.tmp--7', // empty pid
    '.Misc.md.tmp-12a4-7',
    '.Misc.md.tmp-1234-x',
    '.Misc.md.tmp-1234-7\n',
    '.Misc.md.tmp-1234-7-8',
    '.Misc.md.tmp-4294967296-1', // not a 32-bit pid
    '.Misc.md.tmp-\u0661\u0662-1', // digits, but not ASCII
    '.hidden.tmp-notes',
    '.DS_Store',
    '.obsidian',
  ]) {
    assert.equal(parseTempPid(n), undefined, `${n} was treated as crash debris`)
  }
  /* A note whose own name contains ".tmp-" still resolves to the LAST one. */
  assert.equal(parseTempPid('.weird.tmp-1.md.tmp-99-1'), 99)
})

test('pid zero is never asked about and never live', () => {
  const real = process.kill
  const asked: number[] = []
  process.kill = ((pid: number, signal?: string | number) => {
    asked.push(pid)
    return real.call(process, pid, signal)
  }) as typeof process.kill
  try {
    assert.equal(pidIsLive(0), false)
    assert.equal(pidIsLive(DEAD_PID), false)
    assert.deepEqual(asked, [], 'kill() was called with a pid that is not one process')
    assert.equal(pidIsLive(process.pid), true, 'our own pid must read as live')
  } finally {
    process.kill = real
  }
})

test('a process of another user is live', (t) => {
  if (process.getuid?.() === 0) return t.skip('root may signal everything')
  assert.equal(pidIsLive(1), true)
})

test('the sweep takes dead-pid debris on sight and spares live ones', (t) => {
  const root = tempDir(t)
  const dead = join(root, `.Misc.md.tmp-${DEAD_PID}-1`)
  const live = join(root, `.Other.md.tmp-${process.pid}-2`)
  const innocent = join(root, '.DS_Store')
  const note = join(root, 'Misc.md')
  for (const p of [dead, live, innocent, note]) writeFileSync(p, 'x')

  const now = Date.now()
  assert.ok(shouldSweep(dead, now), 'dead-PID debris survived')
  assert.ok(!shouldSweep(live, now), "a live instance's in-flight write was swept")
  assert.ok(!shouldSweep(innocent, now))
  assert.ok(!shouldSweep(note, now))

  /* The one-hour rule applies ONLY to a live pid. The start of the computer is
   * given, because the time here is not the real one. */
  const started = now - HOUR_MS
  assert.ok(!shouldSweep(live, now + HOUR_MS - 1_000, started))
  assert.ok(shouldSweep(live, now + HOUR_MS + 1_000, started))

  assert.deepEqual([dead, live, innocent, note].map(sweepTemp), [true, false, false, false])
  assert.deepEqual(readdirSync(root).sort(), ['.DS_Store', basename(live), 'Misc.md'].sort())

  const old = new Date(now - HOUR_MS - 1_000)
  utimesSync(live, old, old)
  assert.ok(sweepTemp(live), 'an hour-old temp of a live pid stays for ever')
  assert.ok(!shouldSweep(live) && !sweepTemp(live), 'a file that is gone was counted as swept')
})

/* After a power cut the number in the name can belong to any program. */
test('the sweep takes what is older than the start of the computer, whatever its pid', (t) => {
  const root = tempDir(t)
  const live = join(root, `.Misc.md.tmp-${process.pid}-1`)
  const rename = join(root, `.notes.md.rn-${process.pid}-1`)
  for (const p of [live, rename]) writeFileSync(p, 'x')
  const now = Date.now()
  assert.ok(shouldSweep(live, now, now + 61_000))
  assert.ok(!shouldSweep(live, now, now + 50_000), 'the time of the start is not exact')
  assert.ok(!shouldSweep(rename, now, now + HOUR_MS), 'the only copy is sweepable')

  /* The rule for an hour of age would take it as well. */
  if (uptime() * 1_000 > HOUR_MS - 120_000) return t.diagnostic('the computer runs for long')
  const before = new Date(now - uptime() * 1_000 - 70_000)
  utimesSync(live, before, before)
  assert.ok(sweepTemp(live))
})

test('the sweep never deletes a folder', (t) => {
  const root = tempDir(t)
  const dir = join(root, `.Work.tmp-${DEAD_PID}-1`)
  mkdirSync(dir)
  assert.ok(!sweepTemp(dir))
  assert.ok(existsSync(dir))
})

test('a rename intermediate is hidden, not sweepable and recoverable', () => {
  const p = renameTmpPath('/v/A', 'notes.md')
  const name = basename(p)
  assert.ok(name.startsWith('.'), `${name} is visible`)
  assert.equal(dirname(p), '/v/A')
  assert.equal(parseTempPid(name), undefined, 'it must never match the temp sweep')
  assert.deepEqual(parseRenameTmp(name), { pid: process.pid, dest: 'notes.md' })
  assert.equal(parseRenameTmp('.notes.md.tmp-1-2'), undefined)
  assert.equal(parseRenameTmp('.DS_Store'), undefined)
  assert.equal(parseRenameTmp('.rn-1-2'), undefined)
  assert.equal(parseRenameTmp('..rn-1-2'), undefined, 'an empty destination')
  const long = 'n'.repeat(250)
  assert.equal(parseRenameTmp(basename(renameTmpPath('/v', long)))?.dest, long, 'it was cut')
})

test('a rename intermediate is never swept and recovers into place', (t) => {
  const root = tempDir(t)
  /* A crash between the two renames: the only copy is here. */
  const tmp = join(root, `.notes.md.rn-${DEAD_PID}-0`)
  writeFileSync(tmp, 'body\n')
  assert.ok(!shouldSweep(tmp), 'the only copy is sweepable')
  assert.ok(!sweepTemp(tmp), 'the sweep took the only copy')
  assert.ok(existsSync(tmp), 'the sweep took the only copy')
  assert.equal(recoverRenameTmps(root), 1)
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), 'body\n')
  assert.deepEqual(readdirSync(root), ['notes.md'])
})

test('rename recovery never overwrites an existing destination', (t) => {
  const root = tempDir(t)
  const tmp = join(root, `.notes.md.rn-${DEAD_PID}-0`)
  writeFileSync(tmp, 'stale\n')
  writeFileSync(join(root, 'notes.md'), 'live\n')
  assert.equal(recoverRenameTmps(root), 0)
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), 'live\n')
  assert.equal(readFileSync(tmp, 'utf8'), 'stale\n')
})

test('rename recovery leaves a name alone when the disk cannot say whether it is taken', (t) => {
  const root = tempDir(t)
  const tmp = join(root, `.notes.md.rn-${DEAD_PID}-0`)
  writeFileSync(tmp, 'stale\n')
  writeFileSync(join(root, 'notes.md'), 'live\n')
  const { lstatSync } = fs
  const restore = patchBuiltin(t, fs, {
    lstatSync: (() => {
      throw Object.assign(new Error('EIO'), { code: 'EIO', errno: -5 })
    }) as typeof lstatSync,
  })
  assert.equal(recoverRenameTmps(root), 0)
  restore()
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), 'live\n')
  assert.equal(readFileSync(tmp, 'utf8'), 'stale\n')
})

test('rename recovery does not replace a dangling symlink', (t) => {
  const root = tempDir(t)
  const tmp = join(root, `.notes.md.rn-${DEAD_PID}-0`)
  writeFileSync(tmp, 'body\n')
  symlinkSync('nowhere', join(root, 'notes.md'))
  assert.equal(recoverRenameTmps(root), 0)
  assert.equal(readFileSync(tmp, 'utf8'), 'body\n')
})

test('rename recovery completes an interrupted case-only folder rename', (t) => {
  const root = tempDir(t)
  const tmp = join(root, `.Work.rn-${DEAD_PID}-0`)
  mkdirSync(join(tmp, 'sub'), { recursive: true })
  writeFileSync(join(tmp, 'plan.md'), 'important\n')
  writeFileSync(join(tmp, 'sub/deep.md'), 'deep\n')
  assert.equal(recoverRenameTmps(root), 1)
  assert.equal(readFileSync(join(root, 'Work/plan.md'), 'utf8'), 'important\n')
  assert.equal(readFileSync(join(root, 'Work/sub/deep.md'), 'utf8'), 'deep\n')
  assert.ok(!existsSync(tmp))
})

test('a nested intermediate inside a recovered folder is recovered', (t) => {
  const root = tempDir(t)
  const tmp = join(root, `.Work.rn-${DEAD_PID}-0`)
  mkdirSync(tmp)
  writeFileSync(join(tmp, `.x.md.rn-${DEAD_PID}-1`), 'x\n')
  assert.equal(recoverRenameTmps(root), 2)
  assert.equal(readFileSync(join(root, 'Work/x.md'), 'utf8'), 'x\n')
})

test('folder recovery never replaces an existing folder', (t) => {
  const root = tempDir(t)
  const tmp = join(root, `.Work.rn-${DEAD_PID}-0`)
  mkdirSync(tmp)
  writeFileSync(join(tmp, 'plan.md'), 'important\n')
  /* Empty: a rename would replace it without an error. */
  mkdirSync(join(root, 'Work'))
  assert.equal(recoverRenameTmps(root), 0)
  assert.equal(readFileSync(join(tmp, 'plan.md'), 'utf8'), 'important\n')
  assert.deepEqual(readdirSync(join(root, 'Work')), [])
})

test('rename recovery descends into folders but does not follow symlinks', (t) => {
  const root = tempDir(t)
  const outside = tempDir(t)
  mkdirSync(join(root, 'A/B'), { recursive: true })
  writeFileSync(join(root, `A/B/.deep.md.rn-${DEAD_PID}-0`), 'deep\n')
  writeFileSync(join(outside, `.other.md.rn-${DEAD_PID}-0`), 'not in the vault\n')
  symlinkSync('..', join(root, 'A/loop'))
  symlinkSync(outside, join(root, 'out'))
  /* Never one of ours: only a real file or folder is renamed that way. */
  symlinkSync(outside, join(root, `.link.rn-${DEAD_PID}-0`))
  assert.equal(recoverRenameTmps(root), 1)
  assert.ok(!existsSync(join(root, 'link')))
  assert.equal(readFileSync(join(root, 'A/B/deep.md'), 'utf8'), 'deep\n')
  assert.deepEqual(readdirSync(outside), [`.other.md.rn-${DEAD_PID}-0`])
})
