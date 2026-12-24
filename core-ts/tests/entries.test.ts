import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs, {
  accessSync,
  appendFileSync,
  chmodSync,
  chownSync,
  constants,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { constants as os, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { writeNote } from '../src/atomic-write.ts'
import {
  canonicalRoot,
  createFolder,
  createNote,
  deleteEntry,
  importEpub,
  moveEntry,
  publishNoReplace,
  renameEntry,
  renameTarget,
  revealInOs,
} from '../src/entries.ts'
import { VaultError } from '../src/error.ts'
import type { VaultErrorKind } from '../src/error.ts'
import { MAX_BOOK_BYTES, readNote } from '../src/read.ts'
import { SelfWrites } from '../src/self-writes.ts'
import { parseTempPid, recoverRenameTmps } from '../src/temp-names.ts'
import { matchesOnDisk } from './matches-on-disk.ts'
import { decodeNote } from './decode-note.ts'
import { patchBuiltin } from './patch-builtin.ts'

const LINUX_ONLY = { skip: process.platform !== 'linux' }

function tempDir(t: TestContext, parent = tmpdir()): string {
  const dir = realpathSync(mkdtempSync(join(parent, 'cairn-entries-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const write = (abs: string, text = 'x'): void => writeFileSync(abs, text)
const read = (abs: string): string => readFileSync(abs, 'utf8')
const entries = (dir: string): string[] => readdirSync(dir).sort()

function refused(run: () => unknown): VaultError {
  try {
    run()
  } catch (e) {
    assert.ok(e instanceof VaultError, `not a VaultError: ${String(e)}`)
    return e
  }
  assert.fail('it was not refused')
}

function assertRefused(kind: VaultErrorKind, run: () => unknown, why?: string): void {
  assert.equal(refused(run).kind, kind, why)
}

/** Runs `run` while nothing can be added to `dir` or taken from it. */
function whileReadOnly<T>(dir: string, run: () => T): T {
  chmodSync(dir, 0o555)
  try {
    return run()
  } finally {
    chmodSync(dir, 0o755)
  }
}

const noTrash = (abs: string): void => assert.fail(`the trash was asked for ${abs}`)

function caseInsensitive(dir: string): boolean {
  const probe = join(dir, 'cAsE-probe')
  write(probe)
  const folded = existsSync(join(dir, 'CASE-PROBE'))
  unlinkSync(probe)
  return folded
}

/* ── the vault root ───────────────────────────────────────────────────────── */

test('the root is one spelling, however the vault was reached', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'vault'))
  symlinkSync(join(dir, 'vault'), join(dir, 'link'))
  assert.equal(canonicalRoot(join(dir, 'link')), join(dir, 'vault'))
  assert.equal(canonicalRoot(join(dir, 'vault/')), join(dir, 'vault'))
})

test('a root that is missing or is a file is refused under the name it was given', (t) => {
  const dir = tempDir(t)
  write(join(dir, 'file'))
  const missing = refused(() => canonicalRoot(join(dir, 'nope')))
  assert.deepEqual(missing.wire, { kind: 'notFound', path: join(dir, 'nope') })
  const file = refused(() => canonicalRoot(join(dir, 'file')))
  assert.deepEqual(file.wire, { kind: 'notADirectory', path: join(dir, 'file') })
})

/* ── create ───────────────────────────────────────────────────────────────── */

test('Untitled is the only thing that is numbered', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  const made = [1, 2, 3].map(() => createNote(dir, null, sw).name)
  assert.deepEqual(made, ['Untitled.md', 'Untitled 1.md', 'Untitled 2.md'])

  createNote(dir, 'Ideas', sw)
  assertRefused('alreadyExists', () => createNote(dir, 'Ideas', sw))
  assert.ok(!existsSync(join(dir, 'Ideas 1.md')))
})

test('a dangling symlink holds its name', (t) => {
  const dir = tempDir(t)
  symlinkSync(join(dir, 'gone'), join(dir, 'Untitled.md'))
  assert.equal(createNote(dir, null, new SelfWrites()).name, 'Untitled 1.md')
  assertRefused('alreadyExists', () => createNote(dir, 'Untitled', new SelfWrites()))
  assert.ok(!existsSync(join(dir, 'gone')), 'the note was created through the link')
})

test('a note gets .md only when it has none', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  assert.equal(createNote(dir, 'Plain', sw).name, 'Plain.md')
  assert.equal(createNote(dir, 'Kept.md', sw).name, 'Kept.md')
  assert.equal(createNote(dir, 'Upper.MD', sw).name, 'Upper.MD')
})

test('a new note is empty, 0644 at most, and recorded as our own', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  const { abs } = createNote(dir, 'n', sw)
  assert.equal(statSync(abs).size, 0)
  assert.equal(statSync(abs).mode & 0o7777 & ~0o644, 0)
  assert.ok(matchesOnDisk(sw, abs))
  const folder = createFolder(dir, 'F', sw)
  assert.ok(matchesOnDisk(sw, folder.abs))
})

/* "Keep mine" puts the other version of the note in it. */
test('a conflict copy can be read by nobody who may not read the note', (t) => {
  const dir = tempDir(t)
  const make = (note: string, mode: number, copy: string): string => {
    writeFileSync(join(dir, note), 'text')
    chmodSync(join(dir, note), mode)
    const { abs, name } = createNote(dir, copy, new SelfWrites())
    assert.equal(name, `${copy}.md`)
    return (statSync(abs).mode & 0o777).toString(8)
  }
  const old = process.umask(0o022)
  try {
    assert.equal(make('Creds.md', 0o600, 'Creds.conflict-1798078268'), '600')
    assert.equal(make('Creds.md', 0o600, 'Creds.conflict-1798078268-1'), '600')
    assert.equal(make('Group.md', 0o640, 'Group.conflict-1'), '640')
    assert.equal(make('Plain.md', 0o664, 'Plain.conflict-1'), '644')
    assert.equal(make('Locked.md', 0o400, 'Locked.conflict-1'), '600')
    assert.equal(make('Upper.MD', 0o600, 'Upper.conflict-1'), '600')
    assert.equal(make('A.conflict-1.md', 0o600, 'A.conflict-1.conflict-2'), '600')
    /* Not such a copy, or the copy of nothing. */
    assert.equal(make('Creds.md', 0o600, 'Creds.conflict-x'), '644')
    assert.equal(make('Creds.md', 0o600, 'Other.conflict-1'), '644')
  } finally {
    process.umask(old)
  }

  const own = statSync(join(dir, 'Group.md')).gid
  const other = process.getgroups?.().find((gid) => gid !== own)
  if (other === undefined) return t.diagnostic('this user is in one group only')
  chownSync(join(dir, 'Group.md'), -1, other)
  const { abs } = createNote(dir, 'Group.conflict-2', new SelfWrites())
  assert.equal(statSync(abs).gid, other)
  assert.equal(statSync(abs).mode & 0o777, 0o640)
})

const SECRET = '---\ncairn-type: secrets\n---\n\n```secret\n```\n'

/* The app can end at any moment, and an empty file is an ordinary note. */
test('a secret file has its text from the moment it has its name', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  const abs = join(dir, 'Bank.md')
  const real = { ...fs }
  const seen: string[] = []
  const look = (): void => {
    const now = existsSync(abs) ? read(abs) : 'no file'
    if (seen.at(-1) !== now) seen.push(now)
  }
  const changes = ['openSync', 'writeSync', 'closeSync', 'fchmodSync', 'linkSync', 'renameSync', 'unlinkSync'] as const
  const watched = changes.map((name) => [
    name,
    (...args: never[]) => {
      const result = (real[name] as (...a: never[]) => unknown)(...args)
      look()
      return result
    },
  ])
  const restore = patchBuiltin(t, fs, Object.fromEntries(watched))
  const made = createNote(dir, 'Bank', sw, SECRET)
  restore()
  assert.deepEqual(seen, ['no file', SECRET])
  assert.deepEqual(made, { abs, name: 'Bank.md' })
  assert.equal(statSync(abs).mode & 0o7777, 0o600)
  assert.equal(statSync(abs).nlink, 1)
  assert.ok(matchesOnDisk(sw, abs))
  assert.deepEqual(entries(dir), ['Bank.md'])
  assert.deepEqual([1, 2].map(() => createNote(dir, null, sw, SECRET).name), ['Untitled.md', 'Untitled 1.md'])
})

test('a note made with a text has the rights of any new note, unless it is secret', (t) => {
  const dir = tempDir(t)
  const plain = statSync(createNote(dir, 'Empty', new SelfWrites()).abs).mode
  assert.equal(statSync(createNote(dir, 'Text', new SelfWrites(), 'text\n').abs).mode, plain)
})

test('a secret file never takes a name that something has, also not at the last moment', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  write(join(dir, 'Taken.md'), 'mine')
  symlinkSync(join(dir, 'gone'), join(dir, 'Link.md'))
  const before = entries(dir)
  for (const name of ['Taken', 'Taken.md', 'Link']) {
    const { wire } = refused(() => createNote(dir, name, sw, SECRET))
    assert.deepEqual(wire, refused(() => createNote(dir, name, sw)).wire, name)
  }
  assert.deepEqual([entries(dir), read(join(dir, 'Taken.md')), sw.size], [before, 'mine', 0])

  const restore = patchBuiltin(t, fs, {
    linkSync: (from, to) => {
      write(String(to), 'theirs')
      linkSync(from, to)
    },
  })
  const { wire } = refused(() => createNote(dir, 'Late', sw, SECRET))
  restore()
  assert.deepEqual(wire, { kind: 'alreadyExists', path: 'Late.md' })
  assert.deepEqual([entries(dir), read(join(dir, 'Late.md'))], [[...before, 'Late.md'].sort(), 'theirs'])
})

test('a secret file that cannot be written leaves nothing behind', (t) => {
  const dir = tempDir(t)
  const full = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC', errno: -os.errno.ENOSPC })
  const restore = patchBuiltin(t, fs, {
    writeSync: () => {
      throw full
    },
  })
  const { wire } = refused(() => createNote(dir, 'Bank', new SelfWrites(), SECRET))
  restore()
  assert.equal(wire.kind, 'io')
  assert.match(String((wire as { message?: string }).message), /^No space left on device/)
  assert.deepEqual(entries(dir), [])
})

test('folders do not get .md', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  const { abs, name } = createFolder(dir, null, sw)
  assert.equal(name, 'Untitled')
  assert.ok(statSync(abs).isDirectory())
  assert.equal(createFolder(dir, null, sw).name, 'Untitled 1')
})

test('create cannot be talked out of its folder', (t) => {
  const outer = tempDir(t)
  const dir = join(outer, 'vault')
  mkdirSync(dir)
  const sw = new SelfWrites()
  const bad = [
    '../escape', 'a/b', '..', '.', '', 'nul\0name',
    'CON', 'nul', 'trailing ', ' leading', 'trailing.',
    'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\\b',
    '.secret', '.DS_Store',
  ]
  for (const name of bad) {
    assertRefused('invalidName', () => createNote(dir, name, sw), JSON.stringify(name))
    assertRefused('invalidName', () => createFolder(dir, name, sw), JSON.stringify(name))
  }
  assert.deepEqual(entries(outer), ['vault'])
  assert.deepEqual(entries(dir), [])
})

test('the name rules are checked on the typed name and on the final one', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  /* Only the final name is reserved: CON.md. */
  assertRefused('invalidName', () => createNote(dir, 'CON', sw))
  /* Only the typed name ends with a space: "Ideas .md". */
  assertRefused('invalidName', () => createNote(dir, 'Ideas ', sw))
  for (const good of ['CONTRACT', 'COMET', 'NULL', 'LPT10', 'Ideas']) createNote(dir, good, sw)
})

test('a parent that is not a folder is refused', (t) => {
  const dir = tempDir(t)
  write(join(dir, 'a.md'))
  const sw = new SelfWrites()
  for (const parent of [join(dir, 'a.md'), join(dir, 'nope')]) {
    assertRefused('notADirectory', () => createNote(parent, null, sw))
    assertRefused('notADirectory', () => createFolder(parent, null, sw))
  }
})

/* ── the target of a rename ───────────────────────────────────────────────── */

test('a rename cannot hide a note or change its extension', () => {
  const src = '/v/A/note.md'
  assertRefused('invalidName', () => renameTarget(src, '.hidden', true))
  assert.equal(renameTarget(src, 'notes.txt', true), '/v/A/notes.txt.md')
  assert.equal(renameTarget(src, 'v1.2 plan', true), '/v/A/v1.2 plan.md')
  assert.equal(renameTarget(src, 'Notes.MD', true), '/v/A/Notes.MD')
  assert.equal(renameTarget('/v/A', 'Renamed', false), '/v/Renamed')
})

test('the source says what kind of file a rename makes', () => {
  const note = '/v/A/note.md'
  assert.equal(renameTarget(note, 'Renamed', true), '/v/A/Renamed.md')
  assert.equal(renameTarget(note, 'Renamed.md', true), '/v/A/Renamed.md')
  assert.equal(renameTarget('/v/A', 'B', false), '/v/B')
  const book = '/v/A/Book.epub'
  assert.equal(renameTarget(book, 'Renamed', true), '/v/A/Renamed.epub')
  assert.equal(renameTarget(book, 'Renamed.EPUB', true), '/v/A/Renamed.EPUB')
  assert.equal(renameTarget(book, 'Trying.md', true), '/v/A/Trying.md.epub')
  assert.equal(renameTarget(note, 'Trying.epub', true), '/v/A/Trying.epub.md')
  assertRefused('invalidName', () => renameTarget(note, '../elsewhere', true))
  assertRefused('invalidName', () => renameTarget(note, 'sub/deeper', true))
})

test("an attachment keeps its extension in its on-disk case", () => {
  const png = '/v/A/photo.png'
  const cases: [string, string][] = [
    ['Renamed.png', 'Renamed.png'],
    ['Renamed', 'Renamed.png'],
    ['Renamed.PNG', 'Renamed.png'],
    ['Trying.md', 'Trying.md.png'],
    ['Trying.epub', 'Trying.epub.png'],
    ['v1.2 plan.png', 'v1.2 plan.png'],
    ['a.png.png', 'a.png.png'],
  ]
  for (const [typed, want] of cases) {
    assert.equal(renameTarget(png, typed, true), `/v/A/${want}`, typed)
  }
  assert.equal(renameTarget('/v/A/Scan.PNG', 'Renamed.PNG', true), '/v/A/Renamed.PNG')
  assert.equal(renameTarget('/v/A/Scan.PNG', 'Renamed.png', true), '/v/A/Renamed.PNG')
  assert.equal(renameTarget('/v/A/archive.tar.gz', 'y.tar.gz', true), '/v/A/y.tar.gz')
  assert.equal(renameTarget('/v/A/archive.tar.gz', 'y.gz', true), '/v/A/y.gz')

  assert.equal(renameTarget('/v/A/README', 'LICENSE', true), '/v/A/LICENSE')
  assert.equal(renameTarget('/v/A/README', 'x.md', true), '/v/A/x.md')
  assertRefused('invalidName', () => renameTarget('/v/A/README', '.hidden', true))
  assertRefused('invalidName', () => renameTarget(png, '.png', true), 'an empty stem hides the file')
  assertRefused('invalidName', () => renameTarget(png, '../elsewhere.png', true))
  /* U+212A folds to "k" in Unicode and is another letter to a file system. */
  assert.equal(renameTarget('/v/A/a.key', 'b.\u212aey', true), '/v/A/b.\u212aey.key')
})

/* ── rename ───────────────────────────────────────────────────────────────── */

test('a case-only rename keeps the file and its content', (t) => {
  const dir = tempDir(t)
  write(join(dir, 'notes.md'), 'important\n')
  const { ino } = statSync(join(dir, 'notes.md'))
  const dst = join(dir, 'Notes.md')
  assert.equal(renameEntry(join(dir, 'notes.md'), dst, new SelfWrites()), dst)
  assert.equal(read(dst), 'important\n')
  assert.equal(statSync(dst).ino, ino)
  assert.deepEqual(entries(dir), ['Notes.md'])
})

/* The branch a case-insensitive disk takes, on any disk: through a symlinked
 * folder the destination is there already and is the same file. */
test('a destination that is the source itself is a rename, not a collision', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'real'))
  symlinkSync(join(dir, 'real'), join(dir, 'link'))
  write(join(dir, 'real/n.md'), 'important\n')
  const { ino } = statSync(join(dir, 'real/n.md'))
  const sw = new SelfWrites()
  renameEntry(join(dir, 'real/n.md'), join(dir, 'link/n.md'), sw)
  assert.equal(read(join(dir, 'real/n.md')), 'important\n')
  assert.equal(statSync(join(dir, 'real/n.md')).ino, ino)
  assert.deepEqual(entries(join(dir, 'real')), ['n.md'], 'the intermediate is still there')
  assert.ok(matchesOnDisk(sw, join(dir, 'link/n.md')))
})

/* Between the two renames the note has a hidden name, which no tree shows. */
test('a case-only rename that fails halfway gives the old name back', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'real'))
  symlinkSync(join(dir, 'real'), join(dir, 'link'))
  const note = join(dir, 'real/n.md')
  const dst = join(dir, 'link/n.md')
  write(note, 'important\n')
  const { renameSync } = fs
  let refusals = 0
  patchBuiltin(t, fs, {
    renameSync: (from, to) => {
      if (to !== dst) return renameSync(from, to)
      refusals += 1
      assert.deepEqual([existsSync(note), basename(String(from)).startsWith('.n.md.rn-')], [false, true])
      throw Object.assign(new Error('refused'), { code: 'EACCES', errno: -13 })
    },
  })
  const sw = new SelfWrites()
  const e = refused(() => renameEntry(note, dst, sw))
  assert.deepEqual([e.kind, refusals], ['io', 1])
  assert.deepEqual(entries(join(dir, 'real')), ['n.md'])
  assert.equal(read(note), 'important\n')
  assert.equal(sw.size, 0, 'a rename that did not happen is not one of ours')
})

/* A rename between two hard links of one file does nothing and reports success. */
test('a rename onto another hard link of the note leaves one name', (t) => {
  const dir = tempDir(t)
  write(join(dir, 'draft.md'), 'text\n')
  linkSync(join(dir, 'draft.md'), join(dir, 'twin.md'))
  const sw = new SelfWrites()
  const twin = join(dir, 'twin.md')
  assert.equal(renameEntry(join(dir, 'draft.md'), twin, sw), twin)
  assert.deepEqual(entries(dir), ['twin.md'])
  assert.equal(read(twin), 'text\n')

  /* A second name that stayed would become a note again at the next open. */
  deleteEntry(twin, 'twin.md', true, sw, noTrash)
  assert.equal(recoverRenameTmps(dir), 0)
  assert.deepEqual(entries(dir), [])
})

test('on a case-insensitive disk a case collision with another file is refused', (t) => {
  const dir = tempDir(t)
  if (!caseInsensitive(dir)) {
    t.skip('this disk tells notes.md and Notes.md apart')
    return
  }
  const sw = new SelfWrites()
  write(join(dir, 'Notes.md'), "the user's writing\n")
  write(join(dir, 'OTHER.md'), 'a different note\n')
  const dst = renameTarget(join(dir, 'Notes.md'), 'other', true)
  assertRefused('alreadyExists', () => renameEntry(join(dir, 'Notes.md'), dst, sw))
  assert.equal(read(join(dir, 'OTHER.md')), 'a different note\n')
  assert.equal(read(join(dir, 'Notes.md')), "the user's writing\n")
})

test('a rename onto another file is refused and touches neither', (t) => {
  const dir = tempDir(t)
  write(join(dir, 'a.md'), 'a\n')
  write(join(dir, 'b.md'), 'b\n')
  const sw = new SelfWrites()
  const e = refused(() => renameEntry(join(dir, 'a.md'), join(dir, 'b.md'), sw))
  assert.deepEqual(e.wire, { kind: 'alreadyExists', path: 'b.md' })
  assert.equal(read(join(dir, 'a.md')), 'a\n')
  assert.equal(read(join(dir, 'b.md')), 'b\n')
  assert.equal(sw.size, 0, 'a refused rename left a record that would hide a real change')
})

/* rename(2) replaces both of these without a word. */
test('a rename does not replace a dangling symlink or an empty folder', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  write(join(dir, 'a.md'))
  symlinkSync(join(dir, 'gone'), join(dir, 'link.md'))
  assertRefused('alreadyExists', () => renameEntry(join(dir, 'a.md'), join(dir, 'link.md'), sw))
  mkdirSync(join(dir, 'F'))
  mkdirSync(join(dir, 'empty'))
  assertRefused('alreadyExists', () => renameEntry(join(dir, 'F'), join(dir, 'empty'), sw))
  assert.deepEqual(entries(dir), ['F', 'a.md', 'empty', 'link.md'])
})

test('a rename records both halves', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  write(join(dir, 'old.md'), 'x\n')
  renameEntry(join(dir, 'old.md'), join(dir, 'new.md'), sw)
  assert.ok(sw.matches(join(dir, 'old.md'), undefined), 'the delete half was not recorded')
  assert.ok(matchesOnDisk(sw, join(dir, 'new.md')), 'the create half was not recorded')
})

test('a rename to the same path does nothing', (t) => {
  const dir = tempDir(t)
  const p = join(dir, 'a.md')
  write(p, 'x\n')
  const sw = new SelfWrites()
  assert.equal(renameEntry(p, p, sw), p)
  assert.equal(read(p), 'x\n')
  assert.equal(sw.size, 0)
})

test('a rename of a missing note is notFound, under its own name', (t) => {
  const dir = tempDir(t)
  const e = refused(() => renameEntry(join(dir, 'a.md'), join(dir, 'b.md'), new SelfWrites()))
  assert.deepEqual(e.wire, { kind: 'notFound', path: 'a.md' })
})

test('accented names are answered as the folder holds them', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  const { abs, name } = createNote(dir, 'caf\u{e9}.md', sw)
  assert.equal(name, 'caf\u{e9}.md')
  const { ino } = statSync(abs)
  assert.equal(statSync(join(dir, name)).ino, ino)
  const final = renameEntry(abs, renameTarget(abs, 'cr\u{e8}me', true), sw)
  assert.equal(basename(final), 'cr\u{e8}me.md')
  assert.equal(statSync(final).ino, ino)
  assert.deepEqual(entries(dir), ['cr\u{e8}me.md'])
})

/* A lone surrogate is a typed name that no disk stores as typed, so here the
 * answer can only come from the inode. */
test('a name the disk spells differently is found by its inode', (t) => {
  const dir = tempDir(t)
  const { abs, name } = createNote(dir, 'a\ud800', new SelfWrites())
  assert.equal(name, 'a\ufffd.md')
  assert.equal(abs, join(dir, 'a\ufffd.md'))
})

test('a hard link beside it does not change what a new name is', (t) => {
  const dir = tempDir(t)
  write(join(dir, 'm.md'))
  for (const twin of ['a.md', 'z.md']) linkSync(join(dir, 'm.md'), join(dir, twin))
  const final = renameEntry(join(dir, 'm.md'), join(dir, 'n.md'), new SelfWrites())
  assert.equal(final, join(dir, 'n.md'))
})

/* ── move ─────────────────────────────────────────────────────────────────── */

test('a move into a folder lands inside it', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'F'))
  write(join(root, 'a.md'))
  const sw = new SelfWrites()
  const dst = moveEntry(join(root, 'a.md'), join(root, 'F'), false, sw)
  assert.equal(dst, join(root, 'F/a.md'))
  assert.ok(!existsSync(join(root, 'a.md')))
  assert.equal(read(dst), 'x')
  assert.ok(sw.matches(join(root, 'a.md'), undefined))
  assert.ok(matchesOnDisk(sw, dst))
})

test('a move takes the next free name instead of refusing', (t) => {
  const root = tempDir(t)
  mkdirSync(join(root, 'F'))
  write(join(root, 'a.md'), 'root')
  write(join(root, 'F/a.md'), 'inner')
  const sw = new SelfWrites()
  const dst = moveEntry(join(root, 'F/a.md'), root, false, sw)
  assert.equal(dst, join(root, 'a 1.md'))
  assert.equal(read(dst), 'inner')
  assert.equal(read(join(root, 'a.md')), 'root')

  assert.equal(moveEntry(join(root, 'F'), root, true, sw), join(root, 'F'))
  mkdirSync(join(root, 'G/F'), { recursive: true })
  assert.equal(moveEntry(join(root, 'G/F'), root, true, sw), join(root, 'F 1'))
})

test('the number goes before the last dot of a file and at the end of a folder', (t) => {
  const root = tempDir(t)
  const from = join(root, 'from')
  mkdirSync(from)
  const cases: [string, boolean, string][] = [
    ['v1.2 plan.md', false, 'v1.2 plan 1.md'],
    ['README', false, 'README 1'],
    ['v1.2', true, 'v1.2 1'],
  ]
  for (const [name, isDir, want] of cases) {
    for (const parent of [root, from]) {
      if (isDir) mkdirSync(join(parent, name))
      else write(join(parent, name))
    }
    assert.equal(moveEntry(join(from, name), root, isDir, new SelfWrites()), join(root, want))
  }
})

test('a move onto itself does nothing', (t) => {
  const root = tempDir(t)
  write(join(root, 'a.md'), 'x\n')
  assert.equal(moveEntry(join(root, 'a.md'), root, false, new SelfWrites()), join(root, 'a.md'))
  assert.equal(read(join(root, 'a.md')), 'x\n')
})

test('a move to something that is no folder is refused', (t) => {
  const root = tempDir(t)
  write(join(root, 'a.md'))
  write(join(root, 'b.md'))
  assertRefused('notADirectory', () =>
    moveEntry(join(root, 'a.md'), join(root, 'b.md'), false, new SelfWrites())
  )
  assert.deepEqual(entries(root), ['a.md', 'b.md'])
})

/* ── import ───────────────────────────────────────────────────────────────── */

const BOOK = 'PK\x03\x04book'

/** A folder for downloads, which may be on another disk, and a vault folder. */
function importFixture(t: TestContext, downloads = tempDir(t)): { src: string; dst: string } {
  const dst = join(tempDir(t), 'Vault/Books')
  mkdirSync(dst, { recursive: true })
  return { src: downloads, dst }
}

test('an import moves the book, numbers it, and leaves a refused source alone', (t) => {
  const { src, dst } = importFixture(t)
  const sw = new SelfWrites()
  const source = join(src, 'Holes.epub')
  write(source, BOOK)
  const first = importEpub(source, dst, sw)
  assert.equal(first, join(dst, 'Holes.epub'))
  assert.equal(read(first), BOOK)
  assert.ok(!existsSync(source), 'an import moves, it does not copy')

  write(source, 'PK\x03\x04second')
  assert.equal(importEpub(source, dst, sw), join(dst, 'Holes 1.epub'))
  assert.ok(!existsSync(source))

  write(join(src, 'Holes.md'))
  assertRefused('invalidPath', () => importEpub(join(src, 'Holes.md'), dst, sw))
  write(join(src, '.Hidden.epub'), BOOK)
  assertRefused('invalidName', () => importEpub(join(src, '.Hidden.epub'), dst, sw))
  assert.deepEqual(entries(src), ['.Hidden.epub', 'Holes.md'])
})

test('an import refuses a symlink, a pipe, a folder, a huge file and a relative path', (t) => {
  const { src, dst } = importFixture(t)
  const sw = new SelfWrites()
  write(join(src, 'Real.epub'), BOOK)
  symlinkSync(join(src, 'Real.epub'), join(src, 'Link.epub'))
  mkdirSync(join(src, 'Folder.epub'))
  execFileSync('mkfifo', [join(src, 'Pipe.epub')])
  write(join(src, 'Huge.epub'), '')
  truncateSync(join(src, 'Huge.epub'), MAX_BOOK_BYTES + 1)

  assertRefused('invalidPath', () => importEpub(join(src, 'Link.epub'), dst, sw))
  assertRefused('notFound', () => importEpub(join(src, 'Pipe.epub'), dst, sw))
  assertRefused('notFound', () => importEpub(join(src, 'Folder.epub'), dst, sw))
  assertRefused('notFound', () => importEpub(join(src, 'Nope.epub'), dst, sw))
  assertRefused('tooLarge', () => importEpub(join(src, 'Huge.epub'), dst, sw))
  assertRefused('invalidPath', () => importEpub('Real.epub', dst, sw))
  assertRefused('notADirectory', () => importEpub(join(src, 'Real.epub'), join(dst, 'nope'), sw))
  assert.deepEqual(entries(src), ['Folder.epub', 'Huge.epub', 'Link.epub', 'Pipe.epub', 'Real.epub'])
  assert.deepEqual(entries(dst), [])
})

test('importing a book that is already in the folder does nothing', (t) => {
  const { dst } = importFixture(t)
  const book = join(dst, 'Holes.epub')
  write(book, BOOK)
  assert.equal(importEpub(book, dst, new SelfWrites()), book)
  assert.deepEqual(entries(dst), ['Holes.epub'])
})

/** A temp folder on a disk other than the usual one, or `undefined`. */
function otherDisk(t: TestContext): string | undefined {
  const here = statSync(tmpdir()).dev
  for (const dir of ['/dev/shm', process.env['XDG_RUNTIME_DIR'], '/var/tmp']) {
    try {
      if (dir === undefined || statSync(dir).dev === here) continue
      accessSync(dir, constants.W_OK)
    } catch {
      continue
    }
    return tempDir(t, dir)
  }
  t.skip('there is no second disk here')
  return undefined
}

test('an import from another disk copies the book whole and then deletes the source', (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  /* More than two chunks, so a lost or repeated piece shows. */
  const body = Buffer.alloc(2 * 1024 * 1024 + 12_345)
  for (let i = 0; i < body.length; i++) body[i] = (i * 31 + (i >> 12)) & 0xff
  writeFileSync(source, body)
  chmodSync(source, 0o640)
  write(join(dst, 'Holes.epub'), 'already here')

  const sw = new SelfWrites()
  const during = new Set<number>()
  const { writeSync } = fs
  const restore = patchBuiltin(t, fs, {
    writeSync: ((...args: Parameters<typeof writeSync>) => {
      during.add(fs.fstatSync(args[0]).mode & 0o777)
      return writeSync(...args)
    }) as typeof writeSync,
  })
  const placed = importEpub(source, dst, sw)
  restore()
  assert.deepEqual([...during], [0o600], 'others can read a book that is not whole yet')
  assert.equal(placed, join(dst, 'Holes 1.epub'))
  assert.ok(readFileSync(placed).equals(body))
  assert.equal(statSync(placed).mode & 0o7777, 0o640)
  assert.equal(statSync(placed).nlink, 1)
  assert.equal(read(join(dst, 'Holes.epub')), 'already here')
  assert.deepEqual(entries(dst), ['Holes 1.epub', 'Holes.epub'])
  assert.deepEqual(entries(src), [])
  assert.ok(sw.matches(source, undefined))
  assert.ok(matchesOnDisk(sw, placed))
})

test('the source goes only after the book and its name are on the disk', LINUX_ONLY, (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  write(source, BOOK)
  const { fsyncSync, unlinkSync } = fs
  const steps: string[] = []
  patchBuiltin(t, fs, {
    fsyncSync: (fd) => {
      const path = readlinkSync(`/proc/self/fd/${fd}`)
      steps.push(`fsync ${dirname(path) === dst ? 'the copy' : path}`)
      fsyncSync(fd)
    },
    unlinkSync: (path) => {
      if (path === source) steps.push('unlink the source')
      unlinkSync(path)
    },
  })
  importEpub(source, dst, new SelfWrites())
  assert.deepEqual(steps, ['fsync the copy', `fsync ${dst}`, 'unlink the source'])
})

test('a failed import from another disk keeps the source and leaves nothing behind', (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  write(source, BOOK)
  const sw = new SelfWrites()

  whileReadOnly(dst, () => assertRefused('io', () => importEpub(source, dst, sw)))
  assert.equal(read(source), BOOK)
  assert.deepEqual(entries(dst), [])

  chmodSync(source, 0o000)
  assertRefused('io', () => importEpub(source, dst, sw))
  chmodSync(source, 0o644)
  assert.equal(read(source), BOOK)
  assert.deepEqual(entries(dst), [])

  /* The copy is in place and the source will not go: both stay, and it says so. */
  const e = whileReadOnly(src, () => refused(() => importEpub(source, dst, sw)))
  assert.equal(e.wire.kind === 'io' && e.wire.path, source)
  assert.equal(read(source), BOOK)
  assert.equal(read(join(dst, 'Holes.epub')), BOOK)
  assert.deepEqual(entries(dst), ['Holes.epub'])
  assert.equal(sw.size, 0)
})

test('a book that is still being downloaded is refused, not cut', (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  write(source, BOOK)
  const { readSync } = fs
  const restore = patchBuiltin(t, fs, {
    readSync: ((...args: Parameters<typeof readSync>) => {
      const got = readSync(...args)
      restore()
      appendFileSync(source, 'the rest')
      return got
    }) as typeof readSync,
  })
  const e = refused(() => importEpub(source, dst, new SelfWrites()))
  assert.deepEqual(e.wire, {
    kind: 'io',
    path: source,
    code: 0,
    message: 'it changed while it was being copied',
  })
  assert.equal(read(source), `${BOOK}the rest`)
  assert.deepEqual(entries(dst), [])
})

test('a book that is swapped for a huge file after the check is refused', (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  write(source, BOOK)
  const { openSync } = fs
  const restore = patchBuiltin(t, fs, {
    openSync: (...args) => {
      restore()
      truncateSync(source, MAX_BOOK_BYTES + 1)
      return openSync(...args)
    },
  })
  assertRefused('tooLarge', () => importEpub(source, dst, new SelfWrites()))
  assert.deepEqual(entries(dst), [])
})

test('an import works in a folder that one may write to but not list', (t) => {
  if (process.getuid?.() === 0) return t.skip('root can list anything')
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  write(join(src, 'Holes.epub'), BOOK)
  chmodSync(dst, 0o300)
  try {
    assert.equal(
      importEpub(join(src, 'Holes.epub'), dst, new SelfWrites()),
      join(dst, 'Holes.epub')
    )
  } finally {
    chmodSync(dst, 0o700)
  }
  assert.deepEqual(entries(src), [])
  assert.equal(read(join(dst, 'Holes.epub')), BOOK)
})

/* A limit on the size of a written file stands in for a disk that fills up. Node
 * must run in a child for it, and the limit is in units of 1024 bytes. */
test('an import that runs out of room keeps the source and removes its copy', (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  writeFileSync(source, Buffer.alloc(200 * 1024, 7))
  const script = `
    import { importEpub } from ${JSON.stringify(new URL('../src/entries.ts', import.meta.url).href)}
    import { SelfWrites } from ${JSON.stringify(new URL('../src/self-writes.ts', import.meta.url).href)}
    try {
      importEpub(process.argv[1], process.argv[2], new SelfWrites())
      console.log('imported')
    } catch (e) {
      console.log(e.wire.kind, e.wire.code, e.wire.path)
    }`
  const args = ['-c', 'ulimit -f 100; exec "$0" "$@"', process.execPath]
  args.push('--input-type=module', '-e', script, source, dst)
  const said = execFileSync('bash', args, { encoding: 'utf8' })
  assert.ok(said.startsWith(`io 27 ${dst}/`), `it names another disk: ${said}`)
  assert.equal(statSync(source).size, 200 * 1024)
  assert.deepEqual(entries(dst), [])
})

test('an import whose copy cannot be closed is refused like any other', (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  write(source, BOOK)
  const { closeSync, openSync } = fs
  let copy = -1
  patchBuiltin(t, fs, {
    openSync: (path, flags, mode) => {
      const fd = openSync(path, flags, mode)
      if (flags === 'wx') copy = fd
      return fd
    },
    closeSync: (fd) => {
      closeSync(fd)
      if (fd === copy) throw Object.assign(new Error('EIO'), { code: 'EIO', errno: -5 })
    },
  })
  assert.throws(() => importEpub(source, dst, new SelfWrites()), VaultError)
  assert.equal(existsSync(source), true)
  assert.deepEqual(entries(dst), [])
})

test('an import whose folder is renamed meanwhile leaves no copy behind', LINUX_ONLY, (t) => {
  const downloads = otherDisk(t)
  if (downloads === undefined) return
  const { src, dst } = importFixture(t, downloads)
  const source = join(src, 'Holes.epub')
  write(source, BOOK)
  const { readSync } = fs
  const restore = patchBuiltin(t, fs, {
    readSync: ((...args: Parameters<typeof readSync>) => {
      restore()
      renameSync(dst, `${dst}-moved`)
      return readSync(...args)
    }) as typeof readSync,
  })
  assertRefused('io', () => importEpub(source, dst, new SelfWrites()))
  assert.equal(read(source), BOOK)
  assert.deepEqual(entries(`${dst}-moved`), [])
})

test('a disk that cannot say whether a name is taken is not taken for a yes or a no', (t) => {
  const dir = tempDir(t)
  const [a, b, sub] = [join(dir, 'a.md'), join(dir, 'b.md'), join(dir, 'Sub')]
  const book = join(tempDir(t), 'Book.epub')
  mkdirSync(sub)
  write(a, 'a')
  write(b, 'the note that must stay')
  write(book, 'new')
  write(join(sub, 'a.md'), 'the other a')
  write(join(sub, 'Book.epub'), 'the other book')
  const sw = new SelfWrites()
  const attempts: [string, () => unknown][] = [
    [b, () => renameEntry(a, b, sw)],
    [join(sub, 'a.md'), () => moveEntry(a, sub, false, sw)],
    [join(sub, 'Book.epub'), () => importEpub(book, sub, sw)],
  ]
  for (const [taken, attempt] of attempts) {
    const { lstatSync } = fs
    const before = read(taken)
    const restore = patchBuiltin(t, fs, {
      lstatSync: ((...args: Parameters<typeof lstatSync>) => {
        if (args[0] !== taken) return lstatSync(...args)
        restore()
        throw Object.assign(new Error('EIO'), { code: 'EIO', errno: -5 })
      }) as typeof lstatSync,
    })
    assert.deepEqual(refused(attempt).wire, {
      kind: 'io',
      path: basename(taken),
      code: 5,
      message: 'Input/output error (os error 5)',
    })
    restore()
    assert.equal(read(taken), before)
  }
  assert.deepEqual([read(a), read(book), sw.size], ['a', 'new', 0])
})

test('publishing never replaces what is there', (t) => {
  const dir = tempDir(t)
  const tmp = join(dir, 'Book.epub.tmp')
  const dst = join(dir, 'Book.epub')
  write(tmp, 'new')
  write(dst, 'old')
  assert.equal(publishNoReplace(tmp, dst), false)
  assert.equal(read(dst), 'old')
  assert.ok(existsSync(tmp), 'the temp file is untouched when it refuses')

  unlinkSync(dst)
  assert.equal(publishNoReplace(tmp, dst), true)
  assert.equal(read(dst), 'new')
  assert.deepEqual(entries(dir), ['Book.epub'])
})

/* ── delete ───────────────────────────────────────────────────────────────── */

test('a permanent delete removes a file, and a folder with everything in it', (t) => {
  const dir = tempDir(t)
  const sw = new SelfWrites()
  write(join(dir, 'a.md'))
  deleteEntry(join(dir, 'a.md'), 'a.md', true, sw, noTrash)
  mkdirSync(join(dir, 'A/B'), { recursive: true })
  write(join(dir, 'A/B/n.md'))
  write(join(dir, 'A/B/.hidden'))
  deleteEntry(join(dir, 'A'), 'A', true, sw, noTrash)
  assert.deepEqual(entries(dir), [])
})

test('a permanent delete removes a symlink and never what it points at', (t) => {
  const dir = tempDir(t)
  const outside = join(dir, 'outside')
  mkdirSync(outside)
  write(join(outside, 'keep.md'))
  mkdirSync(join(dir, 'A'))
  symlinkSync(outside, join(dir, 'A/link'))
  symlinkSync(outside, join(dir, 'top'))
  deleteEntry(join(dir, 'A'), 'A', true, new SelfWrites(), noTrash)
  deleteEntry(join(dir, 'top'), 'top', true, new SelfWrites(), noTrash)
  assert.deepEqual(entries(dir), ['outside'])
  assert.deepEqual(entries(outside), ['keep.md'])
})

test('a refused permanent delete says why, in the words of the system', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'A/B'), { recursive: true })
  write(join(dir, 'A/B/n.md'))
  const sw = new SelfWrites()
  const e = whileReadOnly(join(dir, 'A/B'), () =>
    refused(() => deleteEntry(join(dir, 'A'), 'A', true, sw, noTrash))
  )
  assert.deepEqual(e.wire, {
    kind: 'io',
    path: 'A',
    code: 13,
    message: 'Permission denied (os error 13)',
  })
  assert.ok(existsSync(join(dir, 'A/B/n.md')))
  assert.equal(sw.size, 0, 'nothing is gone, so nothing may be recorded as gone')
})

test('deleting something that is gone is notFound', (t) => {
  const dir = tempDir(t)
  for (const permanent of [true, false]) {
    const e = refused(() =>
      deleteEntry(join(dir, 'nope.md'), 'nope.md', permanent, new SelfWrites(), noTrash)
    )
    assert.deepEqual(e.wire, { kind: 'notFound', path: 'nope.md' })
  }
})

test('a delete records that the path is gone', (t) => {
  const dir = tempDir(t)
  const f = join(dir, 'a.md')
  for (const permanent of [true, false]) {
    write(f)
    const sw = new SelfWrites()
    deleteEntry(f, 'a.md', permanent, sw, unlinkSync)
    assert.ok(sw.matches(f, undefined))
  }
})

test('a refused trash is trashUnavailable and leaves the note alone', (t) => {
  const dir = tempDir(t)
  const f = join(dir, 'Deep.md')
  write(f, 'deep\n')
  const sw = new SelfWrites()
  const e = refused(() =>
    deleteEntry(f, 'Notes/Deep.md', false, sw, () => {
      throw new Error('the disk is full')
    })
  )
  assert.deepEqual(e.wire, {
    kind: 'trashUnavailable',
    path: 'Notes/Deep.md',
    message: 'the disk is full',
  })
  assert.equal(read(f), 'deep\n')
  assert.equal(sw.size, 0, 'a note that is still there was recorded as gone')
})

/* ── a deleted note does not come back ────────────────────────────────────── */

test('no late save brings back a deleted note, or the folder it was in', (t) => {
  const root = tempDir(t)
  const sw = new SelfWrites()
  mkdirSync(join(root, 'A/B'), { recursive: true })
  const cases: [string, string][] = [
    ['Misc.md', 'Misc.md'],
    ['A/B/n.md', 'A'],
  ]
  for (const [note, victim] of cases) {
    const abs = join(root, note)
    write(abs, 'before\n')
    const { mtimeMs } = decodeNote(readNote(abs, note).framed)
    deleteEntry(join(root, victim), victim, true, sw, noTrash)
    for (const baseMtimeMs of [mtimeMs, null]) {
      const args = { rel: note, flags: 0, baseMtimeMs, create: false }
      assertRefused('notFound', () => writeNote(abs, args, Buffer.from('typed\n'), sw))
    }
  }
  assert.deepEqual(entries(root), [])
})

/* ── a whole session ──────────────────────────────────────────────────────── */

test('a whole session leaves exactly the notes and folders that were asked for', (t) => {
  const root = tempDir(t)
  const sw = new SelfWrites()
  const folder = createFolder(root, 'Projects', sw)
  const note = createNote(folder.abs, null, sw)
  assert.equal(note.name, 'Untitled.md')
  const args = { rel: 'Projects/Untitled.md', flags: 0, baseMtimeMs: null, create: false }
  writeNote(note.abs, args, Buffer.from('# Ideas\n'), sw)
  renameEntry(note.abs, renameTarget(note.abs, 'Ideas', true), sw)
  const scratch = createNote(root, 'Scratch', sw)
  deleteEntry(scratch.abs, 'Scratch.md', true, sw, noTrash)

  assert.deepEqual(entries(root), ['Projects'])
  assert.deepEqual(entries(folder.abs), ['Ideas.md'])
  assert.equal(read(join(folder.abs, 'Ideas.md')), '# Ideas\n')
  assert.equal(entries(folder.abs).filter((n) => parseTempPid(n) !== undefined).length, 0)
})

/* ── reveal ───────────────────────────────────────────────────────────────── */

/* Success is not tested: it opens a window on the machine that runs this. */
test('reveal refuses a missing path before it starts anything', (t) => {
  const dir = tempDir(t)
  const e = refused(() => revealInOs(join(dir, 'nope.md'), 'nope.md'))
  assert.deepEqual(e.wire, { kind: 'notFound', path: 'nope.md' })
})

test('reveal is an error on Linux', { skip: process.platform === 'darwin' }, (t) => {
  const dir = tempDir(t)
  write(join(dir, 'a.md'))
  const e = refused(() => revealInOs(join(dir, 'a.md'), 'a.md'))
  assert.deepEqual(e.wire, { kind: 'io', path: 'a.md', code: 0, message: 'Reveal is macOS-only' })
})
