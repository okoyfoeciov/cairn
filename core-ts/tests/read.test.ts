import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'

import { VaultError } from '../src/error.ts'
import type { VaultErrorWire } from '../src/error.ts'
import { FLAG_BOM, FLAG_CRLF, MAX_NOTE_BYTES, decodeNote } from '../src/note-frame.ts'
import {
  FILE_FRAME_HEADER,
  FILE_FRAME_MAGIC,
  MAX_BOOK_BYTES,
  MAX_FILE_BYTES,
  frameFile,
  openRegular,
  readBook,
  readFile,
  readNote,
  readNoteFramed,
} from '../src/read.ts'
import { mtimeMs } from '../src/self-writes.ts'

const READ_TS = new URL('../src/read.ts', import.meta.url).href

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-read-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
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

function assertOwned(bytes: Uint8Array, what: string): void {
  assert.equal(bytes.byteOffset, 0, `${what}: starts inside a larger buffer`)
  assert.equal(bytes.byteLength, bytes.buffer.byteLength, `${what}: part of a larger buffer`)
}

/* ── notes ── */

test('a note is read as text, time and flags, in a buffer of its own', (t) => {
  const abs = join(tempDir(t), 'n.md')
  const cases: [string, string, number][] = [
    ['a\nb\n', 'a\nb\n', 0],
    ['a\r\nb\r\n', 'a\nb\n', FLAG_CRLF],
    ['\ufeffa\n', 'a\n', FLAG_BOM],
    ['\ufeffa\r\n', 'a\n', FLAG_BOM | FLAG_CRLF],
    ['', '', 0],
    ['\ufeff', '', FLAG_BOM],
    ['héllo — 日本語 🎉\n', 'héllo — 日本語 🎉\n', 0],
  ]
  for (const [raw, text, flags] of cases) {
    writeFileSync(abs, raw)
    const mtime = mtimeMs(statSync(abs, { bigint: true }))
    const got = readNote(abs, 'n.md')
    const what = JSON.stringify(raw)
    assert.equal(Buffer.from(got.text).toString(), text, what)
    assert.equal(got.flags, flags, what)
    assert.equal(got.mtimeMs, mtime, what)
    assertOwned(got.text, what)

    const framed = readNoteFramed(abs, 'n.md')
    assertOwned(framed, what)
    const back = decodeNote(framed)
    assert.deepEqual(
      [Buffer.from(back.text).toString(), back.flags, back.mtimeMs],
      [text, flags, mtime]
    )
  }
})

test('a note over the limit is refused, and one exactly at it is not', (t) => {
  const abs = join(tempDir(t), 'Big.md')
  writeFileSync(abs, Buffer.alloc(MAX_NOTE_BYTES + 1, 'a'))
  assert.deepEqual(
    refusal(() => readNote(abs, 'Big.md')),
    { kind: 'tooLarge', path: 'Big.md', bytes: MAX_NOTE_BYTES + 1, limit: MAX_NOTE_BYTES }
  )
  writeFileSync(abs, Buffer.alloc(MAX_NOTE_BYTES, 'a'))
  assert.equal(readNote(abs, 'Big.md').text.length, MAX_NOTE_BYTES)
})

test('a note that is not UTF-8 is refused and the file is untouched', (t) => {
  const abs = join(tempDir(t), 'Latin1.md')
  for (const raw of [
    Buffer.from('caf\xe9\r\nna\xefve\r\n', 'latin1'),
    Buffer.from([0x61, 0xed, 0xa0, 0x80]), // a surrogate
    Buffer.from([0x61, 0xc0, 0x80]), // an overlong NUL
    Buffer.from([0x61, 0xe2, 0x82]), // cut in the middle of a character
  ]) {
    writeFileSync(abs, raw)
    assert.deepEqual(
      refusal(() => readNote(abs, 'Latin1.md')),
      { kind: 'notUtf8', path: 'Latin1.md' }
    )
    assert.deepEqual(readFileSync(abs), raw)
  }
})

test('a missing note is not found and a directory is not a note', (t) => {
  const dir = tempDir(t)
  assert.deepEqual(
    refusal(() => readNote(join(dir, 'nope.md'), 'nope.md')),
    { kind: 'notFound', path: 'nope.md' }
  )
  mkdirSync(join(dir, 'Folder'))
  assert.equal(refusal(() => readNote(join(dir, 'Folder'), 'Folder')).kind, 'notFound')
})

test('an unreadable note is an io error that names the relative path', (t) => {
  if (process.getuid?.() === 0) return t.skip('root can read everything')
  const abs = join(tempDir(t), 'locked.md')
  writeFileSync(abs, 'x', { mode: 0 })
  assert.deepEqual(
    refusal(() => readNote(abs, 'A/locked.md')),
    { kind: 'io', path: 'A/locked.md', code: 13, message: 'Permission denied (os error 13)' }
  )
})

test('a note never gives more than the limit while a writer grows it', async (t) => {
  const BIG = 64 * 1024 * 1024
  const abs = join(tempDir(t), 'Grow.md')
  writeFileSync(abs, 'small\n')
  const stop = new Int32Array(new SharedArrayBuffer(4))
  /* Large for long enough to read past the limit, small often enough for a
   * read to see it small just before it grows. */
  const grower = new Worker(
    `const { workerData: { abs, stop, BIG }, parentPort } = require('node:worker_threads')
     const fs = require('node:fs')
     const fd = fs.openSync(abs, 'r+')
     parentPort.postMessage('ready')
     while (Atomics.load(stop, 0) === 0) {
       fs.ftruncateSync(fd, 6)
       Atomics.wait(stop, 0, 0, 1)
       fs.ftruncateSync(fd, BIG)
       Atomics.wait(stop, 0, 0, 10)
     }`,
    { eval: true, workerData: { abs, stop, BIG } }
  )
  await new Promise((resolve, reject) => {
    grower.once('message', resolve)
    grower.once('error', reject)
  })
  let calls = 0
  let grewInside = 0
  const over: number[] = []
  const end = performance.now() + 2_000
  while (performance.now() < end && over.length < 3) {
    calls += 1
    try {
      readNote(abs, 'Grow.md')
    } catch (e) {
      assert.ok(e instanceof VaultError && e.wire.kind === 'tooLarge', String(e))
      if (e.wire.bytes === BIG) continue
      if (e.wire.bytes === MAX_NOTE_BYTES + 1) grewInside += 1
      else over.push(e.wire.bytes)
    }
  }
  Atomics.store(stop, 0, 1)
  Atomics.notify(stop, 0)
  await new Promise((resolve) => grower.once('exit', resolve))
  assert.deepEqual(over, [], `read more than the limit (${calls} calls)`)
  t.diagnostic(`${calls} reads, ${grewInside} of them grew over the limit after the size check`)
})

/* A /proc file says its size is 0, so all of it is "growth". */
test('a file longer than its size said is read to the end', (t) => {
  const proc = '/proc/kallsyms'
  if (!existsSync(proc)) return t.skip(`no ${proc}`)
  const whole = readFileSync(proc)
  if (whole.length < 200_000) return t.skip(`${proc} is too short`)
  const got = readBook(proc, 'x.epub')
  assertOwned(got, proc)
  assert.ok(whole.equals(got), `${got.length} of ${whole.length} bytes`)
  if (whole.length > MAX_NOTE_BYTES) {
    assert.deepEqual(
      refusal(() => readNote(proc, 'x.md')),
      { kind: 'tooLarge', path: 'x.md', bytes: MAX_NOTE_BYTES + 1, limit: MAX_NOTE_BYTES }
    )
  }
})

/* ── books ── */

test('a book is raw, and a path that is not an EPUB is refused', (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'Book.epub')
  const raw = Buffer.from('PK\x03\x04not-utf8-\xff\r\n', 'latin1')
  writeFileSync(abs, raw)
  const got = readBook(abs, 'Book.epub')
  assert.ok(raw.equals(got))
  assertOwned(got, 'Book.epub')

  writeFileSync(join(dir, 'Note.md'), 'text')
  assert.deepEqual(
    refusal(() => readBook(join(dir, 'Note.md'), 'Note.md')),
    { kind: 'invalidPath', path: 'Note.md', reason: 'not an EPUB book' }
  )
  assert.equal(refusal(() => readBook(join(dir, 'nope.epub'), 'nope.epub')).kind, 'notFound')
})

test('a book over the limit is refused without being read', (t) => {
  const abs = join(tempDir(t), 'Huge.epub')
  writeFileSync(abs, '')
  truncateSync(abs, MAX_BOOK_BYTES + 1)
  assert.deepEqual(
    refusal(() => readBook(abs, 'Huge.epub')),
    { kind: 'tooLarge', path: 'Huge.epub', bytes: MAX_BOOK_BYTES + 1, limit: MAX_BOOK_BYTES }
  )
})

/* ── any other file, framed ── */

interface Frame {
  magic: number
  header: number
  size: number
  mtime: number
  payload: Buffer
}

function frame(raw: Uint8Array): Frame {
  assertOwned(raw, 'a file frame')
  const b = Buffer.from(raw.buffer)
  const header = b.readUInt32LE(4)
  return {
    magic: b.readUInt32LE(0),
    header,
    size: Number(b.readBigUInt64LE(8)),
    mtime: Number(b.readBigInt64LE(16)),
    payload: b.subarray(header),
  }
}

test('readFile frames the head of any file that is not a note', (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'photo.png')
  const raw = Buffer.from('\x89PNG\r\n\x1a\n\x00\xff', 'latin1')
  writeFileSync(abs, raw)

  const got = readFile(abs, 'photo.png', 1 << 20)
  assert.equal(Buffer.from(got.subarray(0, 4)).toString(), 'CRF1')
  assert.deepEqual(frame(got), {
    magic: FILE_FRAME_MAGIC,
    header: 24,
    size: raw.length,
    mtime: mtimeMs(statSync(abs, { bigint: true })),
    payload: raw,
  })
  assert.equal(FILE_FRAME_HEADER, 24)
  assert.equal(got.length, 24 + raw.length)

  /* The head only: the size is still the whole file's. */
  const head = frame(readFile(abs, 'photo.png', 4))
  assert.deepEqual([head.size, head.payload], [raw.length, raw.subarray(0, 4)])

  /* A book is accepted too, and so is a file without an extension. */
  for (const [name, text] of [
    ['Book.epub', 'PK\x03\x04'],
    ['README', 'read me\n'],
  ] as const) {
    writeFileSync(join(dir, name), text)
    assert.equal(frame(readFile(join(dir, name), name, 64)).payload.toString(), text)
  }
})

test('readFile with maxBytes 0 is a stat', (t) => {
  const dir = tempDir(t)
  const abs = join(dir, 'clip.mp4')
  writeFileSync(abs, Buffer.alloc(5000, 7))
  const got = readFile(abs, 'clip.mp4', 0)
  assert.equal(got.length, 24)
  assert.equal(frame(got).size, 5000)

  const empty = join(dir, 'empty.bin')
  writeFileSync(empty, '')
  const none = readFile(empty, 'empty.bin', 1 << 20)
  assert.deepEqual([none.length, frame(none).size], [24, 0])
})

test('readFile cuts maxBytes to the limit', (t) => {
  const abs = join(tempDir(t), 'huge.iso')
  writeFileSync(abs, '')
  truncateSync(abs, MAX_FILE_BYTES + 4096)
  const got = frame(readFile(abs, 'huge.iso', Number.MAX_SAFE_INTEGER))
  assert.equal(got.size, MAX_FILE_BYTES + 4096, "the size is the file's, not the limit")
  assert.equal(got.payload.length, MAX_FILE_BYTES, 'the payload is the limit')
  assert.equal(MAX_FILE_BYTES, MAX_BOOK_BYTES, 'the same guard as a book')
})

test('readFile refuses a note and a folder', (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'Note.MD'), 'text')
  assert.deepEqual(
    refusal(() => readFile(join(dir, 'Note.MD'), 'Note.MD', 64)),
    { kind: 'invalidPath', path: 'Note.MD', reason: 'a note is read through read_note' }
  )
  mkdirSync(join(dir, 'Folder'))
  assert.equal(refusal(() => readFile(join(dir, 'Folder'), 'Folder', 64)).kind, 'notFound')
  assert.equal(refusal(() => readFile(join(dir, 'gone.png'), 'gone.png', 64)).kind, 'notFound')
})

test('readFile reads what is there when the file shrank or grew', (t) => {
  const abs = join(tempDir(t), 'log.txt')

  /** Open, change the file behind the handle, then read. */
  const readAfter = (before: string, after: string): Frame => {
    writeFileSync(abs, before)
    const fd = openSync(abs, 'r')
    try {
      const st = fstatSync(fd, { bigint: true })
      writeFileSync(abs, after)
      return frame(frameFile(fd, st, 'log.txt', 1 << 20))
    } finally {
      closeSync(fd)
    }
  }
  const shrank = readAfter('a'.repeat(100), 'short')
  assert.deepEqual([shrank.size, shrank.payload.toString()], [100, 'short'])
  const grew = readAfter('tiny', 'z'.repeat(10_000))
  assert.deepEqual([grew.size, grew.payload.length], [4, 4], 'never more than the first size')
})

/* ── something else was put in the file's place ── */

const READS: [string, (abs: string, rel: string) => unknown][] = [
  ['a.md', (abs, rel) => readNote(abs, rel)],
  ['a.md', (abs, rel) => readNoteFramed(abs, rel)],
  ['a.epub', (abs, rel) => readBook(abs, rel)],
  ['a.png', (abs, rel) => readFile(abs, rel, 1 << 20)],
]

test('no read follows a symlink out of the vault', (t) => {
  const secret = join(tempDir(t), 'id_rsa')
  writeFileSync(secret, 'PRIVATE KEY')
  const dir = tempDir(t)
  for (const [rel, read] of READS) {
    const abs = join(dir, rel)
    rmSync(abs, { force: true })
    symlinkSync(secret, abs)
    assert.deepEqual(
      refusal(() => read(abs, rel)),
      { kind: 'notFound', path: rel }
    )
  }
})

/* In another process with a time limit: a read that blocks would hang this one
 * for good. */
test('no read blocks on a FIFO', (t) => {
  const dir = tempDir(t)
  for (const [call, rel] of [
    [`readNote(abs, rel)`, 'a.md'],
    [`readNoteFramed(abs, rel)`, 'b.md'],
    [`readBook(abs, rel)`, 'a.epub'],
    [`readFile(abs, rel, 1 << 20)`, 'a.png'],
  ] as const) {
    const abs = join(dir, rel)
    execFileSync('mkfifo', [abs])
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { readNote, readNoteFramed, readBook, readFile } from ${JSON.stringify(READ_TS)}
         const [abs, rel] = process.argv.slice(1)
         try { ${call}; console.log('read it') } catch (e) { console.log(JSON.stringify(e.wire)) }`,
        abs,
        rel,
      ],
      { timeout: 5_000, killSignal: 'SIGKILL', encoding: 'utf8' }
    )
    assert.equal(child.error, undefined, `${call} blocked on a FIFO`)
    assert.equal(child.stdout.trim(), JSON.stringify({ kind: 'notFound', path: rel }), child.stderr)
  }
})

test('openRegular answers ENOENT for anything but a regular file, and leaks no handle', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'folder'))
  writeFileSync(join(dir, 'real'), 'x')
  symlinkSync('real', join(dir, 'link'))
  symlinkSync('loop', join(dir, 'loop'))
  const handles = existsSync('/proc/self/fd') ? () => readdirSync('/proc/self/fd').length : () => 0
  const before = handles()
  for (let i = 0; i < 20; i++) {
    for (const name of ['folder', 'link', 'loop', 'nothing']) {
      assert.throws(() => openRegular(join(dir, name)), { code: 'ENOENT' }, name)
    }
  }
  assert.equal(handles(), before)

  const { fd, st } = openRegular(join(dir, 'real'))
  closeSync(fd)
  assert.equal(st.size, 1n)
})
