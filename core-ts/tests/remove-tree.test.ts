import assert from 'node:assert/strict'
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { errnoName } from '../src/error.ts'
import { removeTree } from '../src/remove-tree.ts'
import { patchBuiltin } from './patch-builtin.ts'

const LINUX_ONLY = { skip: process.platform !== 'linux' }

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-remove-tree-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const entries = (dir: string): string[] => readdirSync(dir).sort()

function refusal(run: () => void): unknown {
  try {
    run()
  } catch (e) {
    return e
  }
  assert.fail('it was not refused')
}

/** Runs `then` once, right after the next file is deleted: another program that
 *  works in the same folder at the same time. */
function afterNextUnlink(t: TestContext, then: () => void): void {
  const { unlinkSync } = fs
  const restore = patchBuiltin(t, fs, {
    unlinkSync: (path) => {
      unlinkSync(path)
      restore()
      then()
    },
  })
}

/** `big` is moved away, and a link to `outside` takes its place. */
function swapForLink(dir: string): void {
  renameSync(join(dir, 'big'), join(dir, 'moved'))
  symlinkSync(join(dir, 'outside'), join(dir, 'big'))
}

/** Runs `then` once, just before a folder called `name` is opened. */
function beforeOpenOf(t: TestContext, name: string, then: () => void): void {
  const { openSync } = fs
  const restore = patchBuiltin(t, fs, {
    openSync: (path, ...rest) => {
      if (basename(String(path)) === name) {
        restore()
        then()
      }
      return openSync(path, ...rest)
    },
  })
}

/** The rule for macOS is a check on the path, which works on Linux as well. */
function onPlatform(t: TestContext, name: string): void {
  const real = process.platform
  t.after(() => Object.defineProperty(process, 'platform', { value: real }))
  Object.defineProperty(process, 'platform', { value: name })
}

test('a file, a link and a folder with everything in it', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'outside'))
  writeFileSync(join(dir, 'outside/keep.md'), 'x')
  mkdirSync(join(dir, 'A/B/.hidden'), { recursive: true })
  writeFileSync(join(dir, 'A/B/n.md'), 'x')
  symlinkSync(join(dir, 'outside'), join(dir, 'A/link'))
  symlinkSync(join(dir, 'outside'), join(dir, 'link'))
  writeFileSync(join(dir, 'file'), 'x')

  for (const name of ['A', 'link', 'file']) removeTree(join(dir, name))
  assert.deepEqual(entries(dir), ['outside'])
  assert.deepEqual(entries(join(dir, 'outside')), ['keep.md'])
  assert.equal(errnoName(refusal(() => removeTree(join(dir, 'A')))), 'ENOENT')
})

/* macOS has no such names. */
test('a file whose name is not valid UTF-8 goes too', LINUX_ONLY, (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'A'))
  writeFileSync(Buffer.concat([Buffer.from(join(dir, 'A/bad-')), Buffer.from([0xff])]), 'x')
  removeTree(join(dir, 'A'))
  assert.deepEqual(entries(dir), [])
})

for (const platform of ['linux', 'darwin']) {
  const options = { skip: platform === 'linux' && process.platform !== 'linux' }

  test(`${platform}: a subfolder that becomes a link is not followed`, options, (t) => {
    const dir = tempDir(t)
    mkdirSync(join(dir, 'outside'))
    writeFileSync(join(dir, 'outside/n.md'), 'precious')
    mkdirSync(join(dir, 'big/zz'), { recursive: true })
    writeFileSync(join(dir, 'big/a.md'), 'x')
    writeFileSync(join(dir, 'big/zz/n.md'), 'x')
    onPlatform(t, platform)
    afterNextUnlink(t, () => {
      renameSync(join(dir, 'big/zz'), join(dir, 'moved'))
      symlinkSync(join(dir, 'outside'), join(dir, 'big/zz'))
    })
    refusal(() => removeTree(join(dir, 'big')))
    assert.deepEqual(entries(join(dir, 'outside')), ['n.md'], 'it left the folder')
    assert.deepEqual(entries(join(dir, 'moved')), ['n.md'])
  })

  test(`${platform}: the folder itself can become a link halfway`, options, (t) => {
    const dir = tempDir(t)
    for (const folder of ['outside', 'big']) {
      mkdirSync(join(dir, folder))
      for (const name of ['a.md', 'b.md', 'c.md']) writeFileSync(join(dir, folder, name), 'x')
    }
    onPlatform(t, platform)
    afterNextUnlink(t, () => swapForLink(dir))
    refusal(() => removeTree(join(dir, 'big')))
    assert.deepEqual(entries(join(dir, 'outside')), ['a.md', 'b.md', 'c.md'], 'it left the folder')
  })

  test(`${platform}: the folder can become a link just before a subfolder is opened`, options, (t) => {
    const dir = tempDir(t)
    mkdirSync(join(dir, 'outside/zz/deep'), { recursive: true })
    writeFileSync(join(dir, 'outside/zz/a.md'), 'precious')
    writeFileSync(join(dir, 'outside/zz/deep/b.md'), 'precious')
    mkdirSync(join(dir, 'big/zz'), { recursive: true })
    onPlatform(t, platform)
    beforeOpenOf(t, 'zz', () => swapForLink(dir))
    refusal(() => removeTree(join(dir, 'big')))
    assert.deepEqual(entries(join(dir, 'outside/zz')), ['a.md', 'deep'], 'it left the folder')
    assert.deepEqual(entries(join(dir, 'outside/zz/deep')), ['b.md'], 'it left the folder')
  })

  test(`${platform}: the folder can become a link while a subfolder is emptied`, options, (t) => {
    const dir = tempDir(t)
    mkdirSync(join(dir, 'outside/zz'), { recursive: true })
    mkdirSync(join(dir, 'big/zz'), { recursive: true })
    writeFileSync(join(dir, 'big/zz/n.md'), 'x')
    onPlatform(t, platform)
    afterNextUnlink(t, () => swapForLink(dir))
    refusal(() => removeTree(join(dir, 'big')))
    assert.deepEqual(entries(join(dir, 'outside')), ['zz'], 'it left the folder')
  })
}

test('a file that another program deletes meanwhile is no error', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'A'))
  for (const name of ['a.md', 'b.md', 'c.md']) writeFileSync(join(dir, 'A', name), 'x')
  afterNextUnlink(t, () => {
    for (const name of entries(join(dir, 'A'))) rmSync(join(dir, 'A', name))
  })
  removeTree(join(dir, 'A'))
  assert.deepEqual(entries(dir), [])
})

/** `levels` folders inside each other, made from the inside out, so that no
 *  call needs the whole path. */
function nest(dir: string, name: string, levels: number): string {
  const top = join(dir, 'top')
  const outer = join(dir, 'outer')
  mkdirSync(top)
  writeFileSync(join(top, 'n.md'), 'x')
  for (let i = 0; i < levels; i++) {
    mkdirSync(outer)
    renameSync(top, join(outer, name))
    renameSync(outer, top)
  }
  return top
}

test('a tree whose paths are too long for any call', LINUX_ONLY, (t) => {
  const top = nest(tempDir(t), 'z'.repeat(250), 20)
  removeTree(top)
  assert.ok(!existsSync(top))
})

/* A path has room for 2,047 levels, and one handle is open for each. */
test('a tree deeper than any path, and every handle is closed again', LINUX_ONLY, (t) => {
  const top = nest(tempDir(t), 'z', 3_000)
  const handles = (): number => readdirSync('/proc/self/fd').length
  const before = handles()
  removeTree(top)
  assert.ok(!existsSync(top))
  assert.equal(handles(), before)
})

test('it stops at what cannot be deleted, and closes its handles', (t) => {
  if (process.getuid?.() === 0) return t.skip('root can delete anything')
  const dir = tempDir(t)
  const locked = join(dir, 'A/B/locked')
  mkdirSync(locked, { recursive: true })
  writeFileSync(join(locked, 'n.md'), 'x')
  chmodSync(locked, 0o555)
  const handles = (): number => (process.platform === 'linux' ? readdirSync('/proc/self/fd').length : 0)
  const before = handles()
  const e = refusal(() => removeTree(join(dir, 'A')))
  chmodSync(locked, 0o755)
  assert.equal(errnoName(e), 'EACCES')
  assert.deepEqual(entries(locked), ['n.md'])
  assert.equal(handles(), before)
})
