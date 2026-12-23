/* Every test runs with XDG_DATA_HOME in a temp folder, so nothing here can reach
 * the trash of the person who runs it. */

import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { deleteEntry } from '../src/entries.ts'
import { VaultError } from '../src/error.ts'
import { SelfWrites } from '../src/self-writes.ts'
import { encodePath, parseMounts, trashOnLinux, trashWithMounts } from '../src/trash.ts'

const UID = String(process.getuid?.())
const LINUX_ONLY = { skip: process.platform !== 'linux' }

interface Fixture {
  dir: string
  vault: string
  /** Where the home trash is during this test. */
  trash: string
}

function fixture(t: TestContext): Fixture {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-trash-')))
  const before = process.env['XDG_DATA_HOME']
  t.after(() => {
    if (before === undefined) delete process.env['XDG_DATA_HOME']
    else process.env['XDG_DATA_HOME'] = before
    rmSync(dir, { recursive: true, force: true })
  })
  process.env['XDG_DATA_HOME'] = join(dir, 'data')
  const vault = join(dir, 'vault')
  mkdirSync(vault)
  return { dir, vault, trash: join(dir, 'data/Trash') }
}

const entries = (dir: string): string[] => readdirSync(dir).sort()
const read = (abs: string): string => readFileSync(abs, 'utf8')

function info(trash: string, name: string): { path: string; date: string } {
  const text = read(join(trash, 'info', `${name}.trashinfo`))
  const m = /^\[Trash Info\]\nPath=(.*)\nDeletionDate=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\n$/.exec(text)
  assert.ok(m, `not a .trashinfo: ${JSON.stringify(text)}`)
  return { path: m[1] ?? '', date: m[2] ?? '' }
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

/* First, because every other test relies on it. */
test('the trash is where XDG_DATA_HOME says, and not in the home folder', LINUX_ONLY, (t) => {
  const { vault, trash } = fixture(t)
  assert.ok(!trash.startsWith(homedir()), 'this fixture is inside the real home folder')
  const note = join(vault, 'Misc.md')
  writeFileSync(note, 'before\n')
  trashOnLinux(note)
  assert.deepEqual(entries(join(trash, 'files')), ['Misc.md'])
  assert.deepEqual(entries(join(trash, 'info')), ['Misc.md.trashinfo'])
})

test('a trashed note is the same file, with a record of where it was', (t) => {
  const { vault, trash } = fixture(t)
  const note = join(vault, 'Misc.md')
  writeFileSync(note, 'before\n')
  const { ino } = statSync(note)
  const from = Math.floor(Date.now() / 1000) * 1000
  trashWithMounts(note, ['/'])
  const to = Date.now()

  assert.deepEqual(entries(vault), [])
  assert.equal(read(join(trash, 'files/Misc.md')), 'before\n')
  assert.equal(statSync(join(trash, 'files/Misc.md')).ino, ino, 'it was copied, not moved')
  const { path, date } = info(trash, 'Misc.md')
  assert.equal(path, note)
  /* Without a zone, as here, a date string is read as local time. */
  const at = new Date(date).getTime()
  assert.ok(at >= from && at <= to, `${date} is not now`)
})

test('without XDG_DATA_HOME it is in HOME, and without both it is refused', (t) => {
  const { dir, vault } = fixture(t)
  const home = process.env['HOME']
  t.after(() => {
    if (home !== undefined) process.env['HOME'] = home
  })
  process.env['XDG_DATA_HOME'] = ''
  process.env['HOME'] = join(dir, 'home')
  writeFileSync(join(vault, 'a.md'), 'a')
  trashWithMounts(join(vault, 'a.md'), ['/'])
  assert.ok(existsSync(join(dir, 'home/.local/share/Trash/files/a.md')))

  process.env['HOME'] = ''
  writeFileSync(join(vault, 'b.md'), 'b')
  assert.throws(() => trashWithMounts(join(vault, 'b.md'), ['/']), /neither XDG_DATA_HOME nor HOME/)
  assert.ok(existsSync(join(vault, 'b.md')))
})

test('a folder goes whole', (t) => {
  const { vault, trash } = fixture(t)
  mkdirSync(join(vault, 'A/B'), { recursive: true })
  writeFileSync(join(vault, 'A/B/n.md'), 'nested')
  trashWithMounts(join(vault, 'A'), ['/'])
  assert.deepEqual(entries(vault), [])
  assert.equal(read(join(trash, 'files/A/B/n.md')), 'nested')
  assert.equal(info(trash, 'A').path, join(vault, 'A'))
})

test('a second item with the same name is numbered, and the first is untouched', (t) => {
  const { vault, trash } = fixture(t)
  for (const text of ['one', 'two', 'three']) {
    writeFileSync(join(vault, 'n.md'), text)
    trashWithMounts(join(vault, 'n.md'), ['/'])
  }
  mkdirSync(join(vault, 'n.md'))
  trashWithMounts(join(vault, 'n.md'), ['/'])
  assert.deepEqual(entries(join(trash, 'files')), ['n.md', 'n.md.2', 'n.md.3', 'n.md.4'])
  assert.equal(read(join(trash, 'files/n.md')), 'one')
  assert.equal(read(join(trash, 'files/n.md.2')), 'two')
  assert.equal(read(join(trash, 'files/n.md.3')), 'three')
  assert.ok(statSync(join(trash, 'files/n.md.4')).isDirectory())
  for (const name of entries(join(trash, 'files'))) {
    assert.equal(info(trash, name).path, join(vault, 'n.md'))
  }
})

/* Another program may have left half of a pair. rename(2) would replace a file,
 * a dangling symlink or an empty folder here. */
test('nothing in the trash is ever replaced, with a record or without', (t) => {
  const { vault, trash } = fixture(t)
  mkdirSync(join(trash, 'files/empty.md'), { recursive: true })
  mkdirSync(join(trash, 'info'))
  writeFileSync(join(trash, 'files/file.md'), 'older')
  symlinkSync('gone', join(trash, 'files/link.md'))
  writeFileSync(join(trash, 'info/record.md.trashinfo'), 'older')

  for (const name of ['file.md', 'link.md', 'record.md']) {
    writeFileSync(join(vault, name), 'newer')
    trashWithMounts(join(vault, name), ['/'])
    assert.equal(read(join(trash, 'files', `${name}.2`)), 'newer')
    assert.equal(info(trash, `${name}.2`).path, join(vault, name))
  }
  mkdirSync(join(vault, 'empty.md'))
  trashWithMounts(join(vault, 'empty.md'), ['/'])

  assert.equal(read(join(trash, 'files/file.md')), 'older')
  assert.equal(readlinkSync(join(trash, 'files/link.md')), 'gone')
  assert.equal(read(join(trash, 'info/record.md.trashinfo')), 'older')
  /* A record is only for something that is really there. */
  assert.deepEqual(entries(join(trash, 'info')), [
    'empty.md.2.trashinfo',
    'file.md.2.trashinfo',
    'link.md.2.trashinfo',
    'record.md.2.trashinfo',
    'record.md.trashinfo',
  ])
})

test('a symlink is trashed itself and its target stays', (t) => {
  const { vault, trash } = fixture(t)
  writeFileSync(join(vault, 'target.md'), 'kept')
  symlinkSync(join(vault, 'target.md'), join(vault, 'link.md'))
  symlinkSync('gone', join(vault, 'dangling.md'))
  trashWithMounts(join(vault, 'link.md'), ['/'])
  trashWithMounts(join(vault, 'dangling.md'), ['/'])
  assert.deepEqual(entries(vault), ['target.md'])
  assert.ok(lstatSync(join(trash, 'files/link.md')).isSymbolicLink())
  assert.equal(readlinkSync(join(trash, 'files/dangling.md')), 'gone')
})

test('the record holds the real folder of an item reached through a symlink', (t) => {
  const { dir, vault, trash } = fixture(t)
  symlinkSync(vault, join(dir, 'link'))
  writeFileSync(join(vault, 'a.md'), 'a')
  trashWithMounts(join(dir, 'link/a.md'), ['/'])
  assert.equal(info(trash, 'a.md').path, join(vault, 'a.md'))
})

test('a path is percent-encoded byte by byte', (t) => {
  assert.equal(encodePath('/v/AZaz09-._~'), '/v/AZaz09-._~')
  assert.equal(encodePath("/a b/!*'();:@&=+$,?#[]%"), '/a%20b/%21%2A%27%28%29%3B%3A%40%26%3D%2B%24%2C%3F%23%5B%5D%25')
  assert.equal(encodePath('/\n\t'), '/%0A%09')
  assert.equal(encodePath('/caf\u{e9} \u{1f642}'), '/caf%C3%A9%20%F0%9F%99%82')

  const { vault, trash } = fixture(t)
  const name = "50% (it's caf\u{e9}).md"
  writeFileSync(join(vault, name), 'x')
  trashWithMounts(join(vault, name), ['/'])
  assert.equal(decodeURIComponent(info(trash, name).path), join(vault, name))
})

test('a refused trash keeps the note where it was, byte for byte', (t) => {
  const { vault } = fixture(t)
  mkdirSync(join(vault, 'Notes'))
  const note = join(vault, 'Notes/Deep.md')
  writeFileSync(note, 'deep\n')
  const sw = new SelfWrites()
  assert.throws(
    () =>
      whileReadOnly(join(vault, 'Notes'), () =>
        deleteEntry(note, 'Notes/Deep.md', false, sw, (abs) => trashWithMounts(abs, ['/']))
      ),
    (e) => {
      assert.ok(e instanceof VaultError)
      assert.deepEqual(e.wire, {
        kind: 'trashUnavailable',
        path: 'Notes/Deep.md',
        message: `“${note}”: Permission denied (os error 13)`,
      })
      return true
    }
  )
  assert.equal(read(note), 'deep\n')
  assert.equal(sw.size, 0)
})

test('a trash that cannot be made is refused, and the note stays', (t) => {
  const { dir, vault } = fixture(t)
  writeFileSync(join(dir, 'data'), 'a file where the data folder should be')
  writeFileSync(join(vault, 'a.md'), 'a')
  assert.throws(() => trashWithMounts(join(vault, 'a.md'), ['/']), /Not a directory/)
  assert.equal(read(join(vault, 'a.md')), 'a')
})

test('trashing something that is gone leaves no record', (t) => {
  const { vault, trash } = fixture(t)
  assert.throws(() => trashWithMounts(join(vault, 'nope.md'), ['/']), /No such file/)
  assert.deepEqual(entries(join(trash, 'info')), [])
  assert.deepEqual(entries(join(trash, 'files')), [])
})

/* ── an item on another disk ──────────────────────────────────────────────── */

test('an item on another disk goes to the trash at the top of that disk', (t) => {
  const { dir, trash } = fixture(t)
  const usb = join(dir, 'usb')
  mkdirSync(join(usb, 'deep/Vault'), { recursive: true })
  const mounts = [usb, '/', join(dir, 'us'), dir, join(usb, 'deep/Va')]
  const own = join(usb, `.Trash-${UID}`)
  for (const text of ['one', 'two']) {
    writeFileSync(join(usb, 'deep/Vault/n.md'), text)
    trashWithMounts(join(usb, 'deep/Vault/n.md'), mounts)
  }
  assert.equal(read(join(own, 'files/n.md')), 'one')
  assert.equal(read(join(own, 'files/n.md.2')), 'two')
  assert.equal(info(own, 'n.md').path, join(usb, 'deep/Vault/n.md'))
  assert.ok(!existsSync(trash), 'the home trash was used')
})

test('a shared .Trash is used only when it is sticky, real, and has our folder', (t) => {
  const { dir } = fixture(t)
  const cases: [string, (shared: string) => void, boolean][] = [
    ['good', (shared) => {
      mkdirSync(join(shared, UID), { recursive: true })
      chmodSync(shared, 0o1777)
    }, true],
    ['not-sticky', (shared) => {
      mkdirSync(join(shared, UID), { recursive: true })
      chmodSync(shared, 0o777)
    }, false],
    ['no-folder', (shared) => {
      mkdirSync(shared)
      chmodSync(shared, 0o1777)
    }, false],
    ['symlink', (shared) => {
      const real = `${shared}-real`
      mkdirSync(join(real, UID), { recursive: true })
      chmodSync(real, 0o1777)
      symlinkSync(real, shared)
    }, false],
  ]
  for (const [name, setUp, used] of cases) {
    const disk = join(dir, name)
    mkdirSync(disk)
    setUp(join(disk, '.Trash'))
    writeFileSync(join(disk, 'n.md'), 'x')
    trashWithMounts(join(disk, 'n.md'), ['/', disk])
    const where = used ? join(disk, '.Trash', UID) : join(disk, `.Trash-${UID}`)
    assert.ok(existsSync(join(where, 'files/n.md')), name)
    assert.equal(existsSync(join(disk, `.Trash-${UID}`)), !used, name)
  }
})

test('the mount table is read with its escapes', () => {
  const table = [
    'sysfs /sys sysfs rw,nosuid 0 0',
    '/dev/sda1 / ext4 rw 0 0',
    '/dev/sdb1 /media/me/My\\040Disk\\011\\134x vfat rw 0 0',
    '# a comment',
    '',
    '/dev/sdc1\t/mnt/caf\u{e9} ext4 rw 0 0',
  ].join('\n')
  assert.deepEqual(parseMounts(table), ['/sys', '/', '/media/me/My Disk\t\\x', '/mnt/caf\u{e9}'])
})

/* The mount table of this test says "one disk" and the kernel says two, which is
 * how a bind mount or a btrfs subvolume looks. */
test('a copy to another disk is whole before the original goes', LINUX_ONLY, (t) => {
  const { dir, trash } = fixture(t)
  const here = statSync(dir).dev
  const other = ['/dev/shm', process.env['XDG_RUNTIME_DIR'], '/var/tmp'].find((d) => {
    try {
      return d !== undefined && statSync(d).dev !== here
    } catch {
      return false
    }
  })
  if (other === undefined) {
    t.skip('there is no second disk here')
    return
  }
  const vault = realpathSync(mkdtempSync(join(other, 'cairn-trash-')))
  t.after(() => rmSync(vault, { recursive: true, force: true }))

  writeFileSync(join(vault, 'n.md'), 'note')
  chmodSync(join(vault, 'n.md'), 0o600)
  trashWithMounts(join(vault, 'n.md'), ['/'])
  assert.equal(read(join(trash, 'files/n.md')), 'note')
  assert.equal(statSync(join(trash, 'files/n.md')).mode & 0o777, 0o600)

  mkdirSync(join(vault, 'A/B'), { recursive: true })
  writeFileSync(join(vault, 'A/B/n.md'), 'nested')
  symlinkSync('B/n.md', join(vault, 'A/link'))
  const odd = Buffer.concat([Buffer.from(join(vault, 'A/odd-')), Buffer.from([0xff])])
  writeFileSync(odd, 'odd')
  trashWithMounts(join(vault, 'A'), ['/'])
  assert.deepEqual(entries(vault), [])
  assert.equal(read(join(trash, 'files/A/B/n.md')), 'nested')
  assert.equal(readlinkSync(join(trash, 'files/A/link')), 'B/n.md')
  const copied = Buffer.concat([Buffer.from(join(trash, 'files/A/odd-')), Buffer.from([0xff])])
  assert.equal(readFileSync(copied, 'utf8'), 'odd')

  /* A copy that cannot be finished: the original must still be complete. */
  mkdirSync(join(vault, 'C'))
  writeFileSync(join(vault, 'C/a.md'), 'readable')
  writeFileSync(join(vault, 'C/b.md'), 'not readable')
  chmodSync(join(vault, 'C/b.md'), 0o000)
  assert.throws(() => trashWithMounts(join(vault, 'C'), ['/']), /Permission denied/)
  assert.deepEqual(entries(join(vault, 'C')), ['a.md', 'b.md'])
  assert.ok(!existsSync(join(trash, 'info/C.trashinfo')))
})
