/* Guards of the file code that no other test would miss: disks that answer with
 * an error, disks without hard links, and the macOS branch, run here with this
 * system's cp. */

import assert from 'node:assert/strict'
import childProcess, { spawnSync } from 'node:child_process'
import fs, {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, test } from 'node:test'
import type { TestContext } from 'node:test'

import { seams, writeNote } from '../src/atomic-write.ts'
import { copyWhole } from '../src/copy-file.ts'
import { createNote, publishNoReplace, renameEntry } from '../src/entries.ts'
import { VaultError } from '../src/error.ts'
import type { VaultErrorWire } from '../src/error.ts'
import { SelfWrites } from '../src/self-writes.ts'
import { recoverRenameTmps, tempPath } from '../src/temp-names.ts'
import { trashWithMounts } from '../src/trash.ts'
import { patchBuiltin } from './patch-builtin.ts'

const LINUX_ONLY = { skip: process.platform !== 'linux' }

afterEach(() => {
  seams.beforeRecheck = undefined
  seams.afterRename = undefined
})

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-guards-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const read = (abs: string): string => readFileSync(abs, 'utf8')
const entries = (dir: string): string[] => readdirSync(dir).sort()
const osError = (code: string): Error => Object.assign(new Error(code), { code, errno: -5 })

function seed(dir: string, name: string, body: string): string {
  writeFileSync(join(dir, name), body)
  return join(dir, name)
}

function refusal(op: () => unknown): VaultErrorWire {
  try {
    op()
  } catch (e) {
    assert.ok(e instanceof VaultError, `expected a VaultError, got ${String(e)}`)
    return e.wire
  }
  assert.fail('it was not refused')
}

function onMac(t: TestContext): void {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')
  assert.ok(real)
  Object.defineProperty(process, 'platform', { ...real, value: 'darwin' })
  t.after(() => Object.defineProperty(process, 'platform', real))
}

const save = (abs: string, body: string, create = false, mayStartPrograms = true): unknown =>
  writeNote(
    abs,
    { rel: basename(abs), flags: 0, baseMtimeMs: null, create },
    Buffer.from(body),
    new SelfWrites(),
    mayStartPrograms
  )

/* ── a save on macOS, where cp also copies the old text ── */

test('on macOS a shorter text does not keep the end of the old one', (t) => {
  onMac(t)
  const abs = seed(tempDir(t), 'Note.md', 'a long old text that must be gone\n')
  save(abs, 'new\n')
  assert.equal(read(abs), 'new\n')
})

test('on macOS a temp file that was swapped never becomes the note', (t) => {
  onMac(t)
  const dir = tempDir(t)
  const abs = seed(dir, 'Note.md', 'old\n')
  patchBuiltin(t, childProcess, {
    spawnSync: ((_: string, [, tmp]: string[]) => {
      assert.ok(tmp !== undefined)
      /* A second file first, so that the inode cannot be the same one. */
      writeFileSync(join(dir, 'theirs'), 'old\n')
      unlinkSync(tmp)
      fs.renameSync(join(dir, 'theirs'), tmp)
      return { status: 0, signal: null, stderr: '' }
    }) as unknown as typeof spawnSync,
  })
  assert.equal(refusal(() => save(abs, 'new\n')).kind, 'io', 'a save that did not happen')
  assert.equal(read(abs), 'old\n')
})

test('on macOS a refused save leaves no copy of the text', (t) => {
  onMac(t)
  const dir = tempDir(t)
  const abs = seed(dir, 'Passwords.md', 'old\n')
  seams.beforeRecheck = (p) => unlinkSync(p)
  assert.equal(refusal(() => save(abs, 'hunter2\n')).kind, 'notFound')
  assert.deepEqual(entries(dir), [])
})

/* ── a save ── */

test('a save whose last look at the disk fails replaces nothing', (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'Copy.md')
  const { lstatSync } = fs
  let broken = false
  patchBuiltin(t, fs, {
    lstatSync: ((path: string, options: object) => {
      if (broken && path === abs) throw osError('EIO')
      return lstatSync(path, options)
    }) as typeof lstatSync,
  })
  seams.beforeRecheck = (p) => {
    writeFileSync(p, 'theirs\n')
    broken = true
  }
  const wire = refusal(() => save(abs, 'mine\n', true))
  broken = false
  assert.equal(wire.kind, 'io')
  assert.equal(read(abs), 'theirs\n')
  assert.deepEqual(entries(dir), ['Copy.md'])
})

test('a temp name that is taken is left alone, and the save uses another', (t) => {
  const dir = tempDir(t)
  const abs = seed(dir, 'Note.md', 'old\n')
  const victim = seed(tempDir(t), 'victim.txt', 'keep me\n')
  /* The names that the save will try first. */
  const numberOf = (tmp: string): number => Number(/\d+$/.exec(tmp)?.[0])
  const [one, two] = [tempPath(dir, 'Note.md'), tempPath(dir, 'Note.md')]
  const step = numberOf(two) - numberOf(one)
  const next = (n: number): string => two.replace(/\d+$/, String(numberOf(two) + step * n))
  const [link, file] = [next(1), next(2)]
  symlinkSync(victim, link)
  writeFileSync(file, 'theirs\n')
  save(abs, 'new\n')
  assert.equal(read(abs), 'new\n')
  assert.equal(read(victim), 'keep me\n')
  assert.equal(read(file), 'theirs\n')
  assert.deepEqual(entries(dir), ['Note.md', basename(link), basename(file)].sort())
})

test("without cp an ACL's mask does not become group rights", LINUX_ONLY, (t) => {
  const abs = seed(tempDir(t), 'Private.md', 'old\n')
  chmodSync(abs, 0o600)
  if (spawnSync('/usr/bin/setfacl', ['-m', 'u:0:rw', abs]).status !== 0) {
    return t.skip('no setfacl, or no ACLs here')
  }
  assert.equal(statSync(abs).mode & 0o777, 0o660, 'the group bits show the mask')
  save(abs, 'new\n', false, false)
  assert.equal(statSync(abs).mode & 0o777, 0o600)
})

/* ── a copy, whose source is deleted next ── */

function copy(t: TestContext, body: string): { src: string; dst: string; run: () => void } {
  const dir = tempDir(t)
  const src = seed(dir, 'src', body)
  const dst = join(dir, 'dst')
  const run = (): void => {
    const [from, to] = [openSync(src, 'r'), openSync(dst, 'wx')]
    try {
      const before = fs.fstatSync(from, { bigint: true })
      copyWhole({ fd: from, path: src, before }, { fd: to, path: dst })
    } finally {
      closeSync(from)
      closeSync(to)
    }
  }
  return { src, dst, run }
}

test('a disk that takes a few bytes at a time still gets all of them', (t) => {
  const body = 'abcdefghij'.repeat(1_000)
  const { dst, run } = copy(t, body)
  const { writeSync } = fs
  patchBuiltin(t, fs, {
    writeSync: ((fd: number, chunk: Buffer, from: number, length: number) =>
      writeSync(fd, chunk, from, Math.min(length, 777))) as typeof writeSync,
  })
  run()
  assert.equal(read(dst), body)
})

test('a source that ends before its size says is not a whole copy', (t) => {
  const { run } = copy(t, 'x'.repeat(5_000))
  const { readSync } = fs
  let reads = 0
  patchBuiltin(t, fs, {
    readSync: ((fd: number, chunk: Buffer, at: number, _length: number, from: null) =>
      reads++ === 0 ? readSync(fd, chunk, at, 1_000, from) : 0) as typeof readSync,
  })
  assert.equal(refusal(run).kind, 'io')
})

test('a source that is edited in place, to the same size, is not a whole copy', (t) => {
  const { src, run } = copy(t, 'old text\n')
  const { readSync } = fs
  patchBuiltin(t, fs, {
    readSync: ((...args: Parameters<typeof readSync>) => {
      const got = readSync(...args)
      writeFileSync(src, 'new text\n')
      utimesSync(src, 1_000_000_000, 1_000_000_000)
      return got
    }) as typeof readSync,
  })
  assert.equal(refusal(run).kind, 'io')
})

/* ── a rename that only changes capitals ── */

test('a case-only rename that fails halfway puts the note back', (t) => {
  const dir = tempDir(t)
  const src = seed(dir, 'draft.md', 'text\n')
  /* One file under both names is what a disk without case shows. */
  const dst = join(dir, 'Draft.md')
  if (!existsSync(dst)) linkSync(src, dst)
  const { renameSync } = fs
  patchBuiltin(t, fs, {
    renameSync: (from, to) => {
      if (to === dst) throw osError('EIO')
      renameSync(from, to)
    },
  })
  assert.equal(refusal(() => renameEntry(src, dst, new SelfWrites())).kind, 'io')
  assert.equal(read(src), 'text\n')
  assert.ok(!entries(dir).some((name) => name.startsWith('.')), entries(dir).join())
})

test('and when it cannot be put back, the next open does it', (t) => {
  const dir = tempDir(t)
  const src = seed(dir, 'draft.md', 'text\n')
  const dst = join(dir, 'Draft.md')
  if (!existsSync(dst)) linkSync(src, dst)
  const { renameSync } = fs
  const restore = patchBuiltin(t, fs, {
    renameSync: (from, to) => {
      if (basename(String(from)).startsWith('.')) throw osError('EIO')
      renameSync(from, to)
    },
  })
  assert.equal(refusal(() => renameEntry(src, dst, new SelfWrites())).kind, 'io')
  restore()
  rmSync(dst, { force: true })
  assert.equal(recoverRenameTmps(dir), 1)
  assert.deepEqual(entries(dir), ['Draft.md'])
  assert.equal(read(dst), 'text\n')
})

/* ── a book on a disk without hard links: exFAT, many network shares ── */

for (const code of ['EPERM', 'ENOTSUP']) {
  test(`publishing without hard links (${code}) moves the file and replaces nothing`, (t) => {
    const dir = tempDir(t)
    patchBuiltin(t, fs, {
      linkSync: () => {
        throw osError(code)
      },
    })
    const tmp = seed(dir, 'Book.epub.tmp', 'new')
    const dst = seed(dir, 'Book.epub', 'old')
    assert.equal(publishNoReplace(tmp, dst), false)
    assert.deepEqual([read(tmp), read(dst)], ['new', 'old'])

    unlinkSync(dst)
    assert.equal(publishNoReplace(tmp, dst), true)
    assert.equal(read(dst), 'new')
    assert.deepEqual(entries(dir), ['Book.epub'])

    const secret = '---\ncairn-type: secrets\n---\n'
    const { abs } = createNote(dir, 'Bank', new SelfWrites(), secret)
    assert.deepEqual([read(abs), statSync(abs).mode & 0o777], [secret, 0o600])
    assert.deepEqual(entries(dir), ['Bank.md', 'Book.epub'])
  })
}

/* An empty `Bank.md` would be an ordinary note under the name of a secret one. */
test('a publish that fails takes back the empty file that held the name', (t) => {
  const dir = tempDir(t)
  const { linkSync, renameSync } = fs
  const make = (): unknown =>
    refusal(() => createNote(dir, 'Bank', new SelfWrites(), '---\ncairn-type: secrets\n---\n')).kind
  /* Another computer that shares the folder can delete it: it does not know our pid. */
  let restore = patchBuiltin(t, fs, {
    linkSync: (from, to) => {
      unlinkSync(from)
      linkSync(from, to)
    },
  })
  assert.equal(make(), 'io')
  assert.deepEqual(entries(dir), [])
  restore()

  let theirs = ''
  restore = patchBuiltin(t, fs, {
    linkSync: () => {
      throw osError('EPERM')
    },
    renameSync: (from, to) => {
      if (to !== join(dir, 'Bank.md')) return renameSync(from, to)
      writeFileSync(to, theirs)
      throw osError('EIO')
    },
  })
  assert.equal(make(), 'io')
  assert.deepEqual(entries(dir), [])
  theirs = 'theirs'
  assert.equal(make(), 'io')
  assert.deepEqual(entries(dir), ['Bank.md'])
  assert.equal(read(join(dir, 'Bank.md')), 'theirs')
  restore()
})

test('publishing without hard links into a folder that refuses is an error, not a success', (t) => {
  if (process.getuid?.() === 0) return t.skip('root can write anywhere')
  const dir = tempDir(t)
  const tmp = seed(dir, 'Book.epub.tmp', 'new')
  const closed = join(dir, 'closed')
  mkdirSync(closed, 0o555)
  patchBuiltin(t, fs, {
    linkSync: () => {
      throw osError('EPERM')
    },
  })
  assert.equal(refusal(() => publishNoReplace(tmp, join(closed, 'Book.epub'))).kind, 'io')
  assert.equal(read(tmp), 'new')
})

/* ── the trash ── */

test('a trash that takes no record is refused at once, and the note stays', (t) => {
  const dir = tempDir(t)
  const abs = seed(dir, 'Note.md', 'text\n')
  const real = process.env['XDG_DATA_HOME']
  process.env['XDG_DATA_HOME'] = join(dir, 'data')
  t.after(() => {
    if (real === undefined) delete process.env['XDG_DATA_HOME']
    else process.env['XDG_DATA_HOME'] = real
  })
  const { openSync } = fs
  let tries = 0
  patchBuiltin(t, fs, {
    openSync: ((path: string, ...rest: [string]) => {
      /* The disk works again after a while, so that a loop ends here. */
      if (String(path).endsWith('.trashinfo') && ++tries < 100) throw osError('EROFS')
      return openSync(path, ...rest)
    }) as typeof openSync,
  })
  assert.equal(refusal(() => trashWithMounts(abs, ['/'])).kind, 'io')
  assert.equal(tries, 1)
  assert.equal(read(abs), 'text\n')
})
