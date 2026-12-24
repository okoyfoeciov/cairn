/* Every test runs with XDG_DATA_HOME in a temp folder, so nothing here can reach
 * the trash of the person who runs it. */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs, {
  appendFileSync,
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
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { deleteEntry } from '../src/entries.ts'
import { VaultError } from '../src/error.ts'
import { SelfWrites } from '../src/self-writes.ts'
import { encodePath, parseMounts, trashOnLinux, trashWithMounts } from '../src/trash.ts'
import { patchBuiltin } from './patch-builtin.ts'

const UID = String(process.getuid?.())
const LINUX_ONLY = { skip: process.platform !== 'linux' }
/** Not valid UTF-8. */
const ODD_NAME = Buffer.concat([Buffer.from('odd-'), Buffer.from([0xff])])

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
/** What lies in the two folders of a trash. */
const contents = (trash: string): string[] =>
  ['files', 'info'].flatMap((dir) => entries(join(trash, dir)).map((name) => join(dir, name)))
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

test('a relative XDG_DATA_HOME is ignored', (t) => {
  const { dir, vault } = fixture(t)
  const home = process.env['HOME']
  t.after(() => {
    if (home !== undefined) process.env['HOME'] = home
  })
  process.env['XDG_DATA_HOME'] = 'data'
  process.env['HOME'] = join(dir, 'home')
  writeFileSync(join(vault, 'a.md'), 'a')
  trashWithMounts(join(vault, 'a.md'), ['/'])
  assert.equal(read(join(dir, 'home/.local/share/Trash/files/a.md')), 'a')

  process.env['HOME'] = 'home'
  writeFileSync(join(vault, 'b.md'), 'b')
  assert.throws(() => trashWithMounts(join(vault, 'b.md'), ['/']), /neither XDG_DATA_HOME nor HOME/)
  assert.ok(existsSync(join(vault, 'b.md')))
})

test('nobody else can look into a trash made here', (t) => {
  const { dir, vault, trash } = fixture(t)
  const usb = join(dir, 'usb')
  mkdirSync(usb)
  writeFileSync(join(vault, 'n.md'), 'x')
  writeFileSync(join(usb, 'n.md'), 'x')
  trashWithMounts(join(vault, 'n.md'), ['/', usb])
  trashWithMounts(join(usb, 'n.md'), ['/', usb])
  const own = join(usb, `.Trash-${UID}`)
  for (const made of [trash, own, join(own, 'files'), join(own, 'info')]) {
    assert.equal(statSync(made).mode & 0o777, 0o700, made)
  }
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

test('a refused trash keeps the note where it was and leaves nothing in the trash', (t) => {
  const { vault, trash } = fixture(t)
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
  assert.deepEqual(contents(trash), [])

  mkdirSync(join(vault, 'Notes/Sub'))
  assert.throws(
    () => whileReadOnly(join(vault, 'Notes'), () => trashWithMounts(join(vault, 'Notes/Sub'), ['/'])),
    /Permission denied/
  )
  assert.deepEqual(entries(join(vault, 'Notes')), ['Deep.md', 'Sub'])
  assert.deepEqual(contents(trash), [])
})

/* A limit on the size of a written file stands in for a disk that fills up. */
test('a record that cannot be written is not left behind', LINUX_ONLY, (t) => {
  const { vault, trash } = fixture(t)
  writeFileSync(join(vault, 'n.md'), 'kept')
  const script = `
    import { trashWithMounts } from ${JSON.stringify(new URL('../src/trash.ts', import.meta.url).href)}
    try {
      trashWithMounts(process.argv[1], ['/'])
    } catch (e) {
      console.log(e.message)
    }`
  const args = ['-c', 'ulimit -f 0; exec "$0" "$@"', process.execPath]
  args.push('--input-type=module', '-e', script, join(vault, 'n.md'))
  assert.match(execFileSync('bash', args, { encoding: 'utf8' }), /File too large/)
  assert.equal(read(join(vault, 'n.md')), 'kept')
  assert.deepEqual(contents(trash), [])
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

test('a folder that is a disk itself is refused, and nothing is made on it', (t) => {
  const { dir, vault, trash } = fixture(t)
  const share = join(vault, 'Share')
  mkdirSync(share)
  writeFileSync(join(share, 'n.md'), 'x')
  assert.throws(() => trashWithMounts(share, ['/', dir, share]), /^Error: it is a disk of its own/)
  assert.deepEqual(entries(share), ['n.md'])
  assert.ok(!existsSync(trash))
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
  writeFileSync(Buffer.concat([Buffer.from(join(vault, 'A/')), ODD_NAME]), 'odd')
  trashWithMounts(join(vault, 'A'), ['/'])
  assert.deepEqual(entries(vault), [])
  assert.equal(read(join(trash, 'files/A/B/n.md')), 'nested')
  assert.equal(readlinkSync(join(trash, 'files/A/link')), 'B/n.md')
  const copied = Buffer.concat([Buffer.from(join(trash, 'files/A/')), ODD_NAME])
  assert.equal(readFileSync(copied, 'utf8'), 'odd')

  /* A copy that cannot be finished: the original must still be complete. */
  mkdirSync(join(vault, 'C'))
  writeFileSync(join(vault, 'C/a.md'), 'readable')
  writeFileSync(join(vault, 'C/b.md'), 'not readable')
  chmodSync(join(vault, 'C/b.md'), 0o000)
  assert.throws(() => trashWithMounts(join(vault, 'C'), ['/']), /Permission denied/)
  assert.deepEqual(entries(join(vault, 'C')), ['a.md', 'b.md'])
  assert.ok(!existsSync(join(trash, 'info/C.trashinfo')))
  assert.ok(!existsSync(join(trash, 'files/C')), 'half a copy is still in the trash')
})

/** Every rename answers as if the trash were on another disk. */
function pretendOtherDisk(t: TestContext): void {
  patchBuiltin(t, fs, {
    renameSync: () => {
      throw Object.assign(new Error('EXDEV'), { code: 'EXDEV', errno: -18 })
    },
  })
}

test('a note that changes while it is copied is refused, whichever way', (t) => {
  const { vault, trash } = fixture(t)
  const note = join(vault, 'n.md')
  pretendOtherDisk(t)
  const changes: [string, () => void][] = [
    ['longer', () => appendFileSync(note, 'THE LAST LINE')],
    ['shorter', () => truncateSync(note, 1_000)],
    ['as long as before', () => writeFileSync(note, Buffer.alloc(3_000_000, 'b'))],
  ]
  for (const [how, change] of changes) {
    writeFileSync(note, Buffer.alloc(3_000_000, 'a'))
    /* Long ago: two writes in the same few milliseconds can get one time. */
    utimesSync(note, 1_700_000_000, 1_700_000_000)
    const { readSync } = fs
    const restore = patchBuiltin(t, fs, {
      readSync: ((...args: Parameters<typeof readSync>) => {
        const got = readSync(...args)
        restore()
        change()
        return got
      }) as typeof readSync,
    })
    assert.throws(() => trashWithMounts(note, ['/']), /changed while it was being copied/, how)
    assert.ok(statSync(note).size > 0, how)
    assert.deepEqual(contents(trash), [], how)
  }
})

test('a note that grows as fast as it is read is refused, and not copied for ever', (t) => {
  const { vault, trash } = fixture(t)
  const note = join(vault, 'log.md')
  writeFileSync(note, 'one line\n')
  pretendOtherDisk(t)
  const { readSync } = fs
  let reads = 0
  patchBuiltin(t, fs, {
    readSync: ((...args: Parameters<typeof readSync>) => {
      reads += 1
      if (reads > 100) assert.fail('it is still reading')
      appendFileSync(note, 'one line\n')
      return readSync(...args)
    }) as typeof readSync,
  })
  assert.throws(() => trashWithMounts(note, ['/']), /changed while it was being copied/)
  assert.deepEqual(contents(trash), [])
})

test('when the disk of the trash is full, the message names the trash', LINUX_ONLY, (t) => {
  const { vault, trash } = fixture(t)
  const note = join(vault, 'n.md')
  writeFileSync(note, 'text')
  pretendOtherDisk(t)
  const copy = join(trash, 'files/n.md')
  const { writeSync } = fs
  patchBuiltin(t, fs, {
    writeSync: ((...args: Parameters<typeof writeSync>) => {
      if (readlinkSync(`/proc/self/fd/${args[0]}`) !== copy) return writeSync(...args)
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC', errno: -28 })
    }) as typeof writeSync,
  })
  assert.throws(
    () => trashWithMounts(note, ['/']),
    (e: Error) => e.message === `“${copy}”: No space left on device (os error 28)`
  )
  assert.equal(read(note), 'text')
  assert.deepEqual(contents(trash), [])
})

/* Both would go round for ever, and every later save would wait. */
test('a disk that never says yes gets an error, and the note stays', (t) => {
  const { vault, trash } = fixture(t)
  const note = join(vault, 'n.md')
  writeFileSync(note, 'text')
  const noFolder = patchBuiltin(t, fs, {
    mkdirSync: (() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT', errno: -2 })
    }) as typeof mkdirSync,
  })
  assert.throws(() => trashWithMounts(note, ['/']), /No such file or directory/)
  noFolder()
  const noBytes = patchBuiltin(t, fs, { writeSync: () => 0 })
  assert.throws(() => trashWithMounts(note, ['/']), /the disk took no more bytes/)
  noBytes()
  assert.equal(read(note), 'text')
  assert.deepEqual(contents(trash), [])
})

test('a folder that changes while it is copied is refused', LINUX_ONLY, (t) => {
  const { vault, trash } = fixture(t)
  const folder = join(vault, 'A')
  pretendOtherDisk(t)
  /* The first note whose copy is finished: its turn does not come again. */
  const changes: [string, (copied: string) => void][] = [
    ['another text', (copied) => writeFileSync(join(folder, copied), 'new')],
    ['a new note', () => writeFileSync(join(folder, 'late.md'), 'new')],
  ]
  for (const [how, change] of changes) {
    mkdirSync(folder, { recursive: true })
    for (const name of ['a.md', 'b.md']) writeFileSync(join(folder, name), 'old')
    for (const path of ['a.md', 'b.md', '']) utimesSync(join(folder, path), 1_700_000_000, 1_700_000_000)
    const { fsyncSync } = fs
    const restore = patchBuiltin(t, fs, {
      fsyncSync: (fd) => {
        fsyncSync(fd)
        const copied = basename(readlinkSync(`/proc/self/fd/${fd}`))
        if (!/^[ab]\.md$/.test(copied)) return
        restore()
        change(copied)
      },
    })
    assert.throws(() => trashWithMounts(folder, ['/']), /changed while it was being copied/, how)
    assert.ok(entries(folder).some((name) => read(join(folder, name)) === 'new'), how)
    assert.deepEqual(contents(trash), [], how)
  }
})

test('the original goes only after the record and every part of the copy are on the disk', LINUX_ONLY, (t) => {
  const { vault, trash } = fixture(t)
  mkdirSync(join(vault, 'A/B'), { recursive: true })
  writeFileSync(join(vault, 'A/B/n.md'), 'x')
  pretendOtherDisk(t)
  const { fsyncSync, unlinkSync } = fs
  const steps: string[] = []
  patchBuiltin(t, fs, {
    fsyncSync: (fd) => {
      steps.push(`fsync ${readlinkSync(`/proc/self/fd/${fd}`)}`)
      fsyncSync(fd)
    },
    unlinkSync: (path) => {
      steps.push(`unlink ${basename(String(path))}`)
      unlinkSync(path)
    },
  })
  trashWithMounts(join(vault, 'A'), ['/'])
  assert.deepEqual(steps, [
    `fsync ${join(trash, 'info/A.trashinfo')}`,
    `fsync ${join(trash, 'files/A/B/n.md')}`,
    `fsync ${join(trash, 'files/A/B')}`,
    `fsync ${join(trash, 'files/A')}`,
    `fsync ${join(trash, 'files')}`,
    'unlink n.md',
  ])
})

/* A program that ignores the rules of the trash can take the name after it was
 * found free. */
test('a copy never deletes what somebody else put in the trash', (t) => {
  const { vault, trash } = fixture(t)
  mkdirSync(join(vault, 'folder'))
  writeFileSync(join(vault, 'folder/ours.md'), 'ours')
  writeFileSync(join(vault, 'file'), 'ours')
  symlinkSync('ours', join(vault, 'link'))
  for (const name of ['folder', 'file', 'link']) {
    const theirs = join(trash, 'files', name)
    patchBuiltin(t, fs, {
      renameSync: () => {
        mkdirSync(theirs)
        writeFileSync(join(theirs, 'theirs.md'), 'precious')
        throw Object.assign(new Error('EXDEV'), { code: 'EXDEV', errno: -18 })
      },
    })
    assert.throws(() => trashWithMounts(join(vault, name), ['/']), {
      message: `“${theirs}”: File exists (os error 17)`,
    })
    assert.equal(read(join(theirs, 'theirs.md')), 'precious')
  }
  assert.deepEqual(entries(vault), ['file', 'folder', 'link'])
  assert.deepEqual(entries(join(vault, 'folder')), ['ours.md'])
  assert.deepEqual(entries(join(trash, 'info')), [])
})

/* The person must be told both halves: the copy that is there to put back, and the
 * original that is still in the vault. */
test('a full copy stays when the original will not go, and the error says so', (t) => {
  if (process.getuid?.() === 0) return t.skip('root can delete anything')
  const { vault, trash } = fixture(t)
  for (const name of ['a', 'b', 'c']) {
    mkdirSync(join(vault, 'part', name), { recursive: true })
    writeFileSync(join(vault, 'part', name, 'n.md'), name)
  }
  pretendOtherDisk(t)
  const sw = new SelfWrites()
  whileReadOnly(join(vault, 'part/b'), () =>
    assert.throws(
      () => deleteEntry(join(vault, 'part'), 'part', false, sw, (abs) => trashWithMounts(abs, ['/'])),
      (e) => {
        assert.ok(e instanceof VaultError)
        assert.deepEqual(e.wire, {
          kind: 'originalLeft',
          path: 'part',
          message: 'Permission denied (os error 13)',
        })
        return true
      }
    )
  )
  assert.ok(existsSync(join(vault, 'part/b/n.md')))
  assert.equal(sw.size, 0, 'a folder that is still there was recorded as gone')
  assert.deepEqual(contents(trash), ['files/part', 'info/part.trashinfo'])
  assert.equal(info(trash, 'part').path, join(vault, 'part'))
  for (const name of ['a', 'b', 'c']) {
    assert.equal(read(join(trash, 'files/part', name, 'n.md')), name)
  }
})

test('a copied folder is no more open than it was, and a link stays a link', LINUX_ONLY, (t) => {
  const { vault, trash } = fixture(t)
  mkdirSync(join(vault, 'Private'))
  chmodSync(join(vault, 'Private'), 0o700)
  symlinkSync(ODD_NAME, join(vault, 'link'))
  pretendOtherDisk(t)
  trashWithMounts(join(vault, 'Private'), ['/'])
  trashWithMounts(join(vault, 'link'), ['/'])
  assert.equal(statSync(join(trash, 'files/Private')).mode & 0o777, 0o700)
  assert.deepEqual(readlinkSync(join(trash, 'files/link'), 'buffer'), ODD_NAME)
  assert.deepEqual(entries(vault), [])
})

test('nobody else can read a copy that is not finished', (t) => {
  const { vault, trash } = fixture(t)
  writeFileSync(join(vault, 'n.md'), 'x')
  chmodSync(join(vault, 'n.md'), 0o600)
  pretendOtherDisk(t)
  const { readSync } = fs
  const modes = new Set<number>()
  patchBuiltin(t, fs, {
    readSync: ((...args: Parameters<typeof readSync>) => {
      modes.add(statSync(join(trash, 'files/n.md')).mode & 0o777)
      return readSync(...args)
    }) as typeof readSync,
  })
  trashWithMounts(join(vault, 'n.md'), ['/'])
  assert.deepEqual([...modes], [0o600])
})

test('a pipe in a folder is refused, not waited for', (t) => {
  const { vault, trash } = fixture(t)
  mkdirSync(join(vault, 'A'))
  writeFileSync(join(vault, 'A/a.md'), 'x')
  execFileSync('mkfifo', [join(vault, 'A/pipe')])
  pretendOtherDisk(t)
  assert.throws(() => trashWithMounts(join(vault, 'A'), ['/']), /pipe.*not a file, a folder or a link/)
  assert.deepEqual(entries(join(vault, 'A')), ['a.md', 'pipe'])
  assert.deepEqual(contents(trash), [])
})
