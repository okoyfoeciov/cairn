/* Two halves. First, what the operating system really does: the validators are
 * written the way they are because of it, and nothing else checks it. Then the
 * validators and the small name helpers themselves. */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { VaultError } from '../src/error.ts'
import {
  baseName,
  compareUtf8,
  displayName,
  epubExtCase,
  fileExt,
  fileStem,
  isEpub,
  isMd,
  joinRel,
  mdExtCase,
  parentRel,
  validateName,
  validateRelForLookup,
} from '../src/path.ts'

const onlyOnMac = process.platform === 'linux' && 'needs a case-insensitive APFS volume'

function inTempDir(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'cairn-path-'))
  try {
    fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/* ── what the system does ─────────────────────────────────────────────────── */

/* The whole defence against symlink loops and against a link out of the vault. */
test('a symlinked directory reports isSymbolicLink and not isDirectory', () => {
  inTempDir((root) => {
    mkdirSync(join(root, 'real'))
    symlinkSync('..', join(root, 'loop'))
    symlinkSync('/etc', join(root, 'escape'))
    writeFileSync(join(root, 'note.md'), '# n\n')

    const seen = Object.fromEntries(
      readdirSync(root, { withFileTypes: true }).map((e) => [
        e.name,
        [e.isSymbolicLink(), e.isDirectory(), e.isFile()],
      ])
    )
    assert.deepEqual(seen, {
      loop: [true, false, false],
      escape: [true, false, false],
      real: [false, true, false],
      'note.md': [false, false, true],
    })

    /* `stat` follows, so a walk written with it would go into /etc. */
    assert.ok(statSync(join(root, 'escape')).isDirectory())
    assert.ok(lstatSync(join(root, 'escape')).isSymbolicLink())
  })
})

/* Why a leading `/` and every `..` are refused before anything is joined. */
test('joining a relative path is not a containment check', () => {
  const root = '/Users/someone/Vault'
  assert.equal(join(root, '../../etc/passwd'), '/Users/etc/passwd', 'join walks out of the root')
  assert.equal(resolve(root, '/etc/passwd'), '/etc/passwd', 'resolve throws the root away')
  const glued = `${root}/../../etc/passwd`
  assert.ok(glued.startsWith(`${root}/`), 'a prefix test says yes to a path that escapes')
  assert.equal(resolve(glued), '/Users/etc/passwd')
})

test('apfs case insensitivity and the dev/ino test', { skip: onlyOnMac }, () => {
  inTempDir((root) => {
    writeFileSync(join(root, 'notes.md'), 'the user’s note\n')
    const lower = statSync(join(root, 'notes.md'), { bigint: true })
    const upper = statSync(join(root, 'NOTES.md'), { bigint: true })
    assert.deepEqual([lower.dev, lower.ino], [upper.dev, upper.ino], 'one file, two names')

    const tmp = join(root, `.notes.md.tmp-${process.pid}-0`)
    renameSync(join(root, 'notes.md'), tmp)
    renameSync(tmp, join(root, 'Notes.md'))
    assert.equal(readFileSync(join(root, 'Notes.md'), 'utf8'), 'the user’s note\n')
    assert.deepEqual(readdirSync(root), ['Notes.md'], 'one file, the new casing')
  })
})

test('a NUL byte never reaches the file system', () => {
  inTempDir((root) => {
    assert.throws(() => writeFileSync(join(root, 'a\0b.md'), 'x'), {
      code: 'ERR_INVALID_ARG_VALUE',
    })
    assert.deepEqual(readdirSync(root), [])
  })
})

test('a separator in a name is a path, not a name', () => {
  inTempDir((root) => {
    assert.throws(() => writeFileSync(join(root, 'sub/child.md'), 'x'), { code: 'ENOENT' })
    assert.deepEqual(readdirSync(root), [])
  })
})

/* Neither system refuses any of these, so `validateName` is the only guard for a
 * vault that is synced to Windows. */
test('the system happily creates every name validateName rejects for portability', () => {
  const portabilityOnly = [
    'back\\slash.md',
    'colon:name.md',
    'star*name.md',
    'question?.md',
    'quote".md',
    'less<than.md',
    'greater>than.md',
    'pipe|name.md',
    'ctrl\u0001char.md',
    ' leading-space.md',
    'trailing-space.md ',
    'trailing-dot.md.',
    'CON.md',
    'PRN',
    'AUX.md',
    'NUL.md',
    'COM1.md',
    'LPT9.md',
    'Archive ',
    'v1.',
  ]
  inTempDir((root) => {
    for (const name of portabilityOnly) {
      writeFileSync(`${root}/${name}`, 'x')
      assertInvalidName(name, 'portability')
    }
    assert.deepEqual(readdirSync(root).sort(), portabilityOnly.toSorted(), 'on disk, verbatim')
  })
})

/* The leading dot hides a temp file from the scan and from sync clients, `.tmp-`
 * is what the sweep looks for, and the pid tells it whether the owner is alive. */
test('the temp name convention is invisible, swept and pid-bearing', () => {
  inTempDir((root) => {
    const temp = `.Ideas.md.tmp-${process.pid}-0`
    writeFileSync(join(root, temp), 'half-written')
    writeFileSync(join(root, 'Ideas.md'), '# Ideas\n')
    assert.deepEqual(
      readdirSync(root).filter((n) => !n.startsWith('.')),
      ['Ideas.md']
    )

    /* A child that has been waited for, so its pid is gone and not a zombie. It
     * must fail with ESRCH: EPERM would mean that somebody else's process has it. */
    const dead = spawnSync(process.execPath, ['--version']).pid
    assert.ok(dead > 0)
    assert.throws(() => process.kill(dead, 0), { code: 'ESRCH' })
    assert.equal(process.kill(process.pid, 0), true)
  })
})

/* Names are never normalised, so two spellings of one name are two notes to this
 * app, even on a volume where both reach the same file. */
test(
  'unicode normalisation is not performed and that is the recorded limitation',
  { skip: onlyOnMac },
  () => {
    const nfc = 'caf\u00e9.md'
    const nfd = 'cafe\u0301.md'
    assert.notEqual(nfc, nfd)
    inTempDir((root) => {
      writeFileSync(join(root, nfc), 'one\n')
      const a = statSync(join(root, nfc), { bigint: true })
      const b = statSync(join(root, nfd), { bigint: true })
      assert.deepEqual([a.dev, a.ino], [b.dev, b.ino])
      assert.deepEqual(readdirSync(root), [nfc], 'the entry keeps the spelling it was created with')
    })
  }
)

/* ── the validators ───────────────────────────────────────────────────────── */

function assertInvalidName(name: string, why: string): void {
  assert.throws(
    () => validateName(name),
    (e: unknown) => {
      assert.ok(e instanceof VaultError && e.wire.kind === 'invalidName', why)
      assert.equal(e.wire.name, name)
      return true
    },
    `validateName(${JSON.stringify(name)}) must be refused: ${why}`
  )
}

function assertInvalidRel(rel: string, why: string): void {
  assert.throws(
    () => validateRelForLookup(rel),
    (e: unknown) => {
      assert.ok(e instanceof VaultError && e.wire.kind === 'invalidPath', why)
      assert.equal(e.wire.path, rel)
      return true
    },
    `validateRelForLookup(${JSON.stringify(rel)}) must be refused: ${why}`
  )
}

function reasonOf(fn: () => void): string {
  try {
    fn()
  } catch (e) {
    if (e instanceof VaultError && 'reason' in e.wire) return e.wire.reason
    throw e
  }
  return 'accepted'
}

test('validateName rejects case 11’s set', () => {
  for (const c of ['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
    assertInvalidName(`a${c}b.md`, 'the nine reserved characters')
  }
  for (let code = 0; code < 0x20; code++) {
    assertInvalidName(`a${String.fromCharCode(code)}b.md`, 'U+0000-U+001F')
  }
  assertInvalidName('', 'empty')
  assertInvalidName('   ', 'whitespace-only')
  assertInvalidName('\t', 'whitespace-only')
  assertInvalidName('.', 'the current directory')
  assertInvalidName('..', 'the parent directory')
  assertInvalidName(' leading.md', 'leading space')
  assertInvalidName('trailing.md ', 'trailing space')
  assertInvalidName('trailing.', 'trailing dot')
  const devices = ['CON', 'PRN', 'AUX', 'NUL']
  for (let i = 1; i <= 9; i++) devices.push(`COM${i}`, `LPT${i}`)
  for (const dev of [...devices, 'con', 'Con', 'CON.md', 'nul.txt', 'COM3.md', 'aux.tar.gz']) {
    assertInvalidName(dev, 'a Windows device name, with or without an extension')
  }
  assertInvalidName('a'.repeat(256), 'longer than 255 UTF-8 bytes')
  assertInvalidName('é'.repeat(128), '256 UTF-8 bytes from 128 characters')
  assertInvalidName('😀'.repeat(64), '256 UTF-8 bytes from 128 UTF-16 units')
})

test('validateName accepts ordinary names', () => {
  for (const name of [
    'Meeting notes.md',
    '日本語のノート.md',
    'v1.2.3.md',
    'COMET.md',
    'CONTRACT.md',
    'NULL.md',
    'LPT10.md',
    'COM0.md',
    'con .md',
    'a.md',
    '-.md',
    '.hidden',
    '100% done.md',
    'Archive',
    'del\u007f.md',
    'a'.repeat(255),
    '😀'.repeat(63),
  ]) {
    assert.doesNotThrow(() => validateName(name), JSON.stringify(name))
  }
})

/* The reason is shown under the name the user typed. */
test('validateName gives the reason of the first thing that is wrong', () => {
  const reason = (name: string): string => reasonOf(() => validateName(name))
  assert.equal(reason(''), 'a name cannot be empty')
  assert.equal(reason(`${'a'.repeat(255)}/`), 'a name cannot be longer than 255 bytes')
  assert.equal(reason('a/\u0001'), 'a name cannot contain \\ / : * ? " < > or |')
  assert.equal(reason('a\u0001/'), 'a name cannot contain control characters')
  assert.equal(reason('  '), 'a name cannot be only whitespace')
  assert.equal(reason('\u3000\u0085'), 'a name cannot be only whitespace')
  assert.equal(reason('\ufeff'), 'accepted', 'U+FEFF is not White_Space')
  assert.equal(reason('..'), '"." and ".." are not names')
  assert.equal(reason(' a.'), 'a name cannot start or end with a space')
  assert.equal(reason('CON.'), 'a name cannot end with a period')
  assert.equal(reason('CON.md'), 'this name is reserved on Windows')
})

/* A file that already exists with an awkward name must still open. One strict rule
 * for both would show it in the tree and refuse to open it. */
test('the two validators disagree and that is the ruling', () => {
  for (const name of ['Archive ', 'v1.', 'CON.md', 'star*name.md', 'trailing-dot.md.']) {
    assertInvalidName(name, 'creation is strict')
  }
  for (const rel of [
    'Archive /note.md',
    'v1./note.md',
    'CON.md',
    'star*name.md',
    'Archive /v1./deep/CON.md',
  ]) {
    assert.doesNotThrow(() => validateRelForLookup(rel), rel)
  }
})

test('validateRelForLookup rejects only the six', () => {
  const reason = (rel: string): string => reasonOf(() => validateRelForLookup(rel))
  assertInvalidRel('a\0b.md', 'NUL')
  assertInvalidRel('/a.md', 'leading slash')
  assertInvalidRel('a.md/', 'trailing slash')
  assertInvalidRel('a//b.md', 'empty component')
  assertInvalidRel('./a.md', 'a `.` component')
  assertInvalidRel('a/./b.md', 'a `.` component')
  assertInvalidRel('../a.md', 'a `..` component')
  assertInvalidRel('a/../../etc/passwd', 'a `..` component')
  assertInvalidRel('a/..', 'a trailing `..` component')
  assertInvalidRel(Array(256).fill('a').join('/'), 'more than 255 components')

  assert.equal(reason('/\0'), 'a path cannot contain a NUL byte')
  assert.equal(reason('/'), 'a path must be vault-relative, not absolute')
  assert.equal(reason('a/'), 'a path cannot end with a separator')
  assert.equal(reason('a//b'), 'a path cannot contain an empty component')
  assert.equal(reason('a/../b'), '"." and ".." are not allowed in a path')
  assert.equal(
    reason(`${'a/'.repeat(255)}..`),
    'a path cannot have more than 255 components',
    'the count is checked before the component'
  )
})

test('case 13: traversal inputs are all refused', () => {
  for (const rel of [
    '../../etc/passwd',
    '/etc/passwd',
    '..',
    '../',
    'loop/../../etc/passwd',
    'notes/../../../../../../etc/passwd',
  ]) {
    assertInvalidRel(rel, 'traversal')
  }
  for (const name of ['../b.md', '../x', '/etc/passwd']) {
    assertInvalidName(name, 'traversal through a name')
  }
})

test('validateRelForLookup accepts what the walk can produce', () => {
  for (const rel of [
    '',
    'note.md',
    'a b/日本 100%.md',
    'Archive /2024/notes.md',
    'deep/deep/deep/deep/note.md',
    'cafe\u0301.md',
    'caf\u00e9.md',
    'back\\slash.md',
    'tab\tnewline\n.md',
    '...',
    Array(255).fill('a').join('/'),
  ]) {
    assert.doesNotThrow(() => validateRelForLookup(rel), JSON.stringify(rel))
  }
})

test('neither validator normalises', () => {
  for (const name of ['caf\u00e9.md', 'cafe\u0301.md']) {
    assert.doesNotThrow(() => validateName(name))
    assert.doesNotThrow(() => validateRelForLookup(name))
  }
})

/* ── the helpers ──────────────────────────────────────────────────────────── */

test('path helpers', () => {
  for (const n of ['a.md', 'A.MD', 'x.Md']) assert.ok(isMd(n), n)
  for (const n of ['.md', 'md', 'a.mdx', 'caf\u00e9', 'a.md\n']) assert.ok(!isMd(n), n)
  for (const n of ['a.epub', 'A.EPUB', 'x.EpUb']) assert.ok(isEpub(n), n)
  for (const n of ['.epub', 'epub', 'a.epubx']) assert.ok(!isEpub(n), n)

  assert.equal(displayName('Book.epub', false), 'Book')
  assert.equal(displayName('Book.EPUB', false), 'Book')
  assert.equal(displayName('Book.EPUB', true), 'Book.EPUB')
  assert.equal(displayName('inner.MD', false), 'inner')
  assert.equal(displayName('Archive.md', true), 'Archive.md')
  assert.equal(displayName('photo.png', false), 'photo.png')

  assert.equal(epubExtCase('Book.epub'), 0)
  assert.equal(epubExtCase('Book.EPUB'), 0b1111)
  assert.equal(epubExtCase('Book.EpUb'), 0b0101)
  assert.equal(epubExtCase('Book.md'), 0, 'a note has no book extension case')
  assert.equal(mdExtCase('a.md'), 0)
  assert.equal(mdExtCase('a.Md'), 1)
  assert.equal(mdExtCase('a.mD'), 2)
  assert.equal(mdExtCase('a.MD'), 3)
  assert.equal(mdExtCase('a.txt'), 0)
  assert.equal(mdExtCase('.MD'), 0, 'not a note: it has no stem')
})

test('stem and extension split at the last dot, as the page does', () => {
  for (const [name, stem, ext] of [
    ['photo.png', 'photo', 'png'],
    ['Scan.PNG', 'Scan', 'PNG'],
    ['x.tar.gz', 'x.tar', 'gz'],
    ['README', 'README', ''],
    ['.bashrc', '.bashrc', ''],
    ['.x.md', '.x', 'md'],
    ['v1.', 'v1.', ''],
    ['a..b', 'a.', 'b'],
    ['.', '.', ''],
    ['..', '..', ''],
    ['', '', ''],
    ['note.md', 'note', 'md'],
    ['\u65e5\u672c.\u30c6\u30ad', '\u65e5\u672c', '\u30c6\u30ad'],
  ] as const) {
    assert.deepEqual([fileStem(name), fileExt(name)], [stem, ext], JSON.stringify(name))
  }
})

test('base name, parent and join', () => {
  for (const [rel, parent, base] of [
    ['a/b/note.md', 'a/b', 'note.md'],
    ['note.md', '', 'note.md'],
    ['Archive /v1./n.md', 'Archive /v1.', 'n.md'],
  ] as const) {
    assert.equal(parentRel(rel), parent)
    assert.equal(baseName(rel), base)
    assert.equal(joinRel(parent, base), rel)
  }
})

test('compareUtf8 is the order of the bytes', () => {
  const names = [
    '',
    'a',
    'a\u0000',
    'ab',
    'b',
    '\u007f',
    '\u0080',
    '\u07ff',
    '\u0800',
    '\ud7ff',
    '\ue000',
    '\uffff',
    '\u{10000}',
    '\u{1f600}',
    '\u{1f600}a',
    '\u{1f601}',
    '\u{10ffff}',
    'a\uffff',
    'a\u{10000}',
  ]
  for (const a of names) {
    for (const b of names) {
      assert.equal(
        Math.sign(compareUtf8(a, b)),
        Buffer.compare(Buffer.from(a), Buffer.from(b)),
        `${JSON.stringify(a)} and ${JSON.stringify(b)}`
      )
    }
  }
})
