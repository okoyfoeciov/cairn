import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { VaultError, errnoName, osError } from '../src/error.ts'

/** A Node system error, as `node:fs` throws it. */
function sysError(code: string, errno: number): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: something, open 'p'`), { code, errno: -errno })
}

function caught(fn: () => unknown): unknown {
  try {
    fn()
  } catch (e) {
    return e
  }
  return assert.fail('nothing was thrown')
}

/* The page reads these exact keys, so the whole object is compared. */
test('wire shape is camel case', () => {
  assert.equal(
    JSON.stringify(VaultError.conflict('A/b.md', 1_700_000_000_123).wire),
    '{"kind":"conflict","path":"A/b.md","diskMtimeMs":1700000000123}'
  )
  assert.equal(
    JSON.stringify(VaultError.tooLarge('big.md', 9_000_000, 8_388_608).wire),
    '{"kind":"tooLarge","path":"big.md","bytes":9000000,"limit":8388608}'
  )
  assert.equal(
    JSON.stringify(VaultError.notADirectory('x').wire),
    '{"kind":"notADirectory","path":"x"}'
  )
  assert.equal(
    JSON.stringify(VaultError.io('p', sysError('EACCES', 13)).wire),
    '{"kind":"io","path":"p","code":13,"message":"Permission denied (os error 13)"}'
  )
  assert.equal(
    JSON.stringify(VaultError.trashUnavailable('p', 'm').wire),
    '{"kind":"trashUnavailable","path":"p","message":"m"}'
  )
  assert.equal(
    JSON.stringify(VaultError.originalLeft('p', 'm').wire),
    '{"kind":"originalLeft","path":"p","message":"m"}'
  )
  assert.equal(
    JSON.stringify(VaultError.invalidName('n', 'r').wire),
    '{"kind":"invalidName","name":"n","reason":"r"}'
  )
})

test('mtimes are integers on the wire', () => {
  const j = JSON.stringify(VaultError.conflict('a', 1_700_000_000_123).wire)
  assert.ok(j.includes('1700000000123'), j)
  assert.ok(!j.includes('.'), j)
})

test('kind matches the wire tag', () => {
  const all: [VaultError, string][] = [
    [VaultError.notFound('p'), 'notFound'],
    [VaultError.alreadyExists('p'), 'alreadyExists'],
    [VaultError.notADirectory('p'), 'notADirectory'],
    [VaultError.notUtf8('p'), 'notUtf8'],
    [VaultError.tooLarge('p', 1, 2), 'tooLarge'],
    [VaultError.invalidName('n', 'r'), 'invalidName'],
    [VaultError.invalidPath('p', 'r'), 'invalidPath'],
    [VaultError.conflict('p', 1), 'conflict'],
    [VaultError.trashUnavailable('p', 'm'), 'trashUnavailable'],
    [VaultError.originalLeft('p', 'm'), 'originalLeft'],
    [VaultError.io('p', new Error('m')), 'io'],
  ]
  assert.equal(all.length, 11)
  for (const [e, kind] of all) {
    assert.equal(e.wire.kind, kind)
    assert.equal(e.kind, kind)
  }
})

/* Only two errnos have a kind of their own. A permission problem shown as "no
 * longer exists" would send the user looking for a note that is still there. */
test('io mapping', () => {
  assert.equal(VaultError.fromIo('p', sysError('ENOENT', 2)).kind, 'notFound')
  assert.equal(VaultError.fromIo('p', sysError('EEXIST', 17)).kind, 'alreadyExists')
  assert.equal(VaultError.fromIo('p', sysError('EACCES', 13)).kind, 'io')
  assert.equal(VaultError.fromIo('p', sysError('ENOTEMPTY', 39)).kind, 'io')
  assert.equal(VaultError.fromIo('p', sysError('ENOTDIR', 20)).kind, 'io')

  assert.equal(VaultError.io('p', sysError('ENOENT', 2)).kind, 'io')
  assert.equal(VaultError.io('p', sysError('EEXIST', 17)).kind, 'io')
  const { wire } = VaultError.io('p', sysError('EACCES', 13))
  assert.ok(wire.kind === 'io')
  assert.equal(wire.code, 13)
})

test('display is a sentence, not a debug dump', () => {
  assert.equal(
    VaultError.notFound('Notes/Misc.md').message,
    '\u201cNotes/Misc.md\u201d no longer exists.'
  )
  assert.equal(
    VaultError.tooLarge('big.md', 49_283_072, 8 * 1024 * 1024).message,
    '\u201cbig.md\u201d is 47 MB \u2014 too large to open (the limit is 8 MB).'
  )
  assert.equal(
    VaultError.io('p', sysError('ENOSPC', 28)).message,
    '\u201cp\u201d: No space left on device (os error 28)'
  )
  assert.equal(
    VaultError.io('', sysError('ENOSPC', 28)).message,
    'No space left on device (os error 28)',
    'no empty quotes when there is no path'
  )
})

test('sizes are in binary units, rounded down', () => {
  const size = (n: number): string =>
    /is (.*) \u2014/.exec(VaultError.tooLarge('x', n, 1).message)?.[1] ?? ''
  assert.equal(size(0), '0 bytes')
  assert.equal(size(1023), '1023 bytes')
  assert.equal(size(1024), '1 KB')
  assert.equal(size(1024 * 1024 - 1), '1023 KB')
  assert.equal(size(1024 * 1024), '1 MB')
  assert.equal(size(8 * 1024 * 1024 + 1), '8 MB')
  assert.equal(size(8 * 1024 * 1024 + 104_858), '8.1 MB')
  assert.equal(size(9 * 1024 * 1024 - 1), '8.9 MB')
})

test('a real file system error keeps its number and gets the system’s words', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-error-'))
  try {
    const missing = caught(() => lstatSync(join(dir, 'nope')))
    assert.equal(errnoName(missing), 'ENOENT')
    assert.deepEqual(osError(missing), { code: 2, message: 'No such file or directory (os error 2)' })
    assert.equal(VaultError.fromIo('nope', missing).kind, 'notFound')

    assert.equal(VaultError.fromIo('d', caught(() => mkdirSync(dir))).kind, 'alreadyExists')

    const notDir = caught(() => readdirSync(process.execPath))
    assert.deepEqual(osError(notDir), { code: 20, message: 'Not a directory (os error 20)' })
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('an error with no errno has code 0 and its own message', () => {
  assert.deepEqual(osError(new Error('made up')), { code: 0, message: 'made up' })
  assert.deepEqual(osError('a string'), { code: 0, message: 'a string' })
  assert.deepEqual(osError(null), { code: 0, message: 'null' })
  assert.equal(errnoName(null), undefined)
  assert.equal(errnoName(new Error('x')), undefined)
  /* A refusal of our own carries the name of an errno and no number. */
  const own = Object.assign(new Error('not a regular file'), { code: 'ENOENT' })
  assert.equal(VaultError.fromIo('p', own).kind, 'notFound')
})

test('an errno that libuv has no name for still gets the system’s words', () => {
  const { EDQUOT, ESTALE } = constants.errno
  const mac = process.platform === 'darwin'
  assert.equal(
    osError(sysError('UNKNOWN', EDQUOT)).message,
    `${mac ? 'Disc' : 'Disk'} quota exceeded (os error ${EDQUOT})`
  )
  assert.equal(
    osError(sysError('UNKNOWN', ESTALE)).message,
    `Stale ${mac ? 'NFS ' : ''}file handle (os error ${ESTALE})`
  )
})
