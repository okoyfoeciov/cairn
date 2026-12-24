import assert from 'node:assert/strict'
import fs, { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Snippet } from '../../src/ipc-types.ts'
import { buildMatchers, parseQuery } from '../src/query.ts'
import {
  MAX_LINE_BYTES,
  MAX_RANGES_PER_LINE,
  MAX_SNIPPETS_PER_FILE,
  SNIPPET_WINDOW_CHARS,
  makeSnippet,
  searchNote,
  snippetWindow,
  withNote,
} from '../src/search-file.ts'
import type { NoteMatches } from '../src/search-file.ts'
import { patchBuiltin } from './patch-builtin.ts'

const dir = mkdtempSync(join(tmpdir(), 'cairn-search-file-'))
after(() => rmSync(dir, { recursive: true, force: true }))

let files = 0
function onDisk(bytes: string | Uint8Array): string {
  const path = join(dir, `${++files}.md`)
  writeFileSync(path, bytes)
  return path
}

const matchers = (query: string) => buildMatchers(parseQuery(query), () => false)

interface Matches extends Omit<NoteMatches, 'snippets'> {
  snippets: Snippet[]
}
type Result = Matches | 'skipped' | 'unreadable' | undefined
function searchPath(path: string, query: string): Result {
  return withNote(path, (note) => {
    if (typeof note === 'string') return note
    const found = searchNote(note, matchers(query), MAX_SNIPPETS_PER_FILE)
    return found && { ...found, snippets: found.snippets() }
  })
}
const search = (bytes: string | Uint8Array, query: string): Result =>
  searchPath(onDisk(bytes), query)

function matches(bytes: string | Uint8Array, query: string): Matches {
  const result = search(bytes, query)
  assert.ok(typeof result === 'object', `${query}: ${result}`)
  return result
}
const lines = (bytes: string | Uint8Array, query: string): number[] =>
  matches(bytes, query).snippets.map((s) => s.line)

const snippet = (query: string, text: string, line = 1): Snippet =>
  makeSnippet(text, line, matchers(query).any)
const marked = (s: Snippet): string[] => s.ranges.map(([a, b]) => s.text.slice(a, b))

const utf16 = (text: string, bigEndian: boolean): Buffer => {
  const bytes = Buffer.from(`\ufeff${text}`, 'utf16le')
  return bigEndian ? bytes.swap16() : bytes
}

/* ── snippets ─────────────────────────────────────────────────────────────── */

test('a line loses its CRLF or LF, but not a bare CR in the middle', () => {
  const text = (bytes: string) => matches(bytes, 'a').snippets.map((s) => s.text)
  assert.deepEqual(text('abc\n'), ['abc'])
  assert.deepEqual(text('abc\r\n'), ['abc'])
  assert.deepEqual(text('abc'), ['abc'])
  assert.deepEqual(text('a\rb\n'), ['a\rb'])
  assert.deepEqual(text('abc\r'), ['abc'])
  assert.deepEqual(text('abc\r\r\n'), ['abc\r'])
})

test('snippet offsets are UTF-16 units across astral planes', () => {
  const line = '🎉日本 needle tail'
  assert.deepEqual(snippet('needle', line, 7), {
    line: 7,
    text: line,
    ranges: [[5, 11]],
    col: 5,
    len: 6,
  })
})

test('a long line is windowed, and its ranges move past the ellipsis', () => {
  const s = snippet('needle', `${'x'.repeat(2000)}needle${'y'.repeat(2000)}`)
  assert.ok(s.text.startsWith('…') && s.text.endsWith('…'))
  assert.ok([...s.text].length <= SNIPPET_WINDOW_CHARS + 2)
  assert.equal(s.col, 2000, 'the column is the one in the whole line')
  assert.equal(s.ranges.length, 1)
  assert.deepEqual(marked(s), ['needle'])
})

test('a match that the window cuts is not marked', () => {
  const s = snippet('/a+/', `${'x'.repeat(300)}${'a'.repeat(300)}`)
  assert.deepEqual(s.ranges, [])
  assert.deepEqual([s.col, s.len], [300, 300])
})

test('a short line is never windowed', () => {
  assert.deepEqual(snippetWindow('hello', 0), { from: 0, to: 5 })
  const full = '😀'.repeat(SNIPPET_WINDOW_CHARS)
  assert.deepEqual(snippetWindow(full, 0), { from: 0, to: full.length })
})

test('the window never cuts a character in half', () => {
  const text = 'a' + '😀'.repeat(1000)
  const { from, to } = snippetWindow(text, 1001)
  assert.ok(from > 0 && to < text.length)
  const shown = text.slice(from, to)
  assert.ok(shown.isWellFormed())
  assert.equal([...shown].length, SNIPPET_WINDOW_CHARS)
})

test('ranges are capped per line', () => {
  assert.equal(snippet('a', 'a'.repeat(50)).ranges.length, MAX_RANGES_PER_LINE)
})

test('the regex sees a CR at the end of the line, the snippet does not', () => {
  const s = matches('foo \r\n', '/foo\\s+$/').snippets[0]
  assert.deepEqual([s?.text, s?.ranges], ['foo ', [[0, 4]]])
  assert.deepEqual(lines('bar\r\nbar\n', '/^bar$/'), [2])
  assert.deepEqual(matches('a\r\n', '/\\r/').snippets, [{ line: 1, text: 'a', ranges: [], col: 0, len: 0 }])
})

/* ── lines ────────────────────────────────────────────────────────────────── */

test('line numbers count every line, and there is none after the last line feed', () => {
  assert.deepEqual(lines('a\n\nb a\n\n\na', 'a'), [1, 3, 6])
  assert.deepEqual(lines('a\n\nb\n', '/^$/'), [2])
  assert.deepEqual(lines('a\n\n', '/^$/'), [2])
  assert.deepEqual(matches('', '/^/').snippets, [])
  assert.deepEqual(lines('\n', '/^/'), [1])
  assert.deepEqual(lines('one\rtwo\r', 'two'), [1], 'a CR alone does not end a line here')
})

test('lines with more of the words come first, then in order', () => {
  const { snippets, matchCount, complete } = matches('aa\nbb\naa bb\nbb\n', 'aa bb')
  assert.deepEqual(snippets.map((s) => s.line), [3, 1, 2, 4])
  assert.equal(matchCount, 4)
  assert.equal(complete, true)
  assert.equal(matches('aa\naa\n', 'aa bb').complete, false)
})

test('the search goes on after eight lines while a word is missing', () => {
  const some = 'aa\n'.repeat(20)
  assert.deepEqual(
    [matches(some, 'aa').matchCount, matches(some, 'aa').snippets.length],
    [MAX_SNIPPETS_PER_FILE, MAX_SNIPPETS_PER_FILE]
  )
  const last = matches(`${some}bb\n${some}`, 'aa bb')
  assert.equal(last.complete, true)
  assert.equal(last.matchCount, 21)
  assert.equal(last.snippets.length, MAX_SNIPPETS_PER_FILE)
})

test('only as many snippets are made as are asked for, the best ones', () => {
  const note = { bytes: Buffer.from('aa\nbb\naa bb\nbb\n'), tooLong: false }
  const found = searchNote(note, matchers('aa bb'), 2)
  assert.deepEqual(found?.snippets().map((s) => s.line), [3, 1])
  assert.equal(found?.matchCount, 4)
})

test('what the matchers have met in one note does not change the next one', () => {
  /* The line with the whole query matches at its start, so the characters after
   * that are first met while the match is marked. */
  const word = Array.from({ length: 40 }, (_, i) => String.fromCodePoint(0x4e00 + i))
  const query = `ab ${word.join('')}`
  for (const last of word) {
    const used = matchers(query)
    const matchCounts = ['ab', query, last, query].map(
      (text) => searchNote({ bytes: Buffer.from(text), tooLong: false }, used, 2)?.matchCount
    )
    assert.deepEqual(matchCounts, [1, 1, 0, 1], last)
  }
})

test('a wide gap in a pattern costs little in lines as long as a paragraph', () => {
  const words = 'the of and answer Bottle under that was in question yellow near every little'.split(' ')
  let seed = 1
  const word = (): string => words[(seed = (seed * 48271) % 0x7fff_ffff) % words.length] as string
  const paragraph = (): string => `${Array.from({ length: 100 }, word).join(' ')}.\n\n`
  const bytes = Buffer.from(Array.from({ length: 1500 }, paragraph).join(''))
  const queries = [
    '/[a-m].{100}#/', '/\\w+ .{20,200} needle/', '/(the|of) .{0,80}needle/', '/the.{0,100}\\?$/',
    '/a.{50}\\d/', '/(\\w+ ){10,40}needle/',
  ]
  for (const query of queries) {
    const t0 = performance.now()
    assert.equal(searchNote({ bytes, tooLong: false }, matchers(query), 2)?.matchCount, 0)
    const ms = performance.now() - t0
    assert.ok(ms < 200, `${query}: ${ms} ms`)
  }
})

/* ── what is not searched ─────────────────────────────────────────────────── */

test('a line of 64 KiB or more loses the whole note', () => {
  assert.equal(MAX_LINE_BYTES, 65536)
  const longest = 'x'.repeat(MAX_LINE_BYTES - 1)
  assert.deepEqual(lines(`aa\n${longest}\naa\n`, 'aa'), [1, 3])
  assert.deepEqual(lines(`aa\n${longest}`, 'aa'), [1])
  for (const text of [`aa\n${longest}x\naa\n`, `aa\n${longest}x`, `${longest}x\naa\n`]) {
    assert.equal(search(text, 'aa'), undefined)
    assert.equal(search(text, 'zz'), undefined, 'whether it matches or not')
  }
  /* The limit is in bytes. */
  assert.equal(search(`aa\n${'é'.repeat(MAX_LINE_BYTES / 2)}\n`, 'aa'), undefined)
  assert.deepEqual(lines(`aa\n${'é'.repeat(MAX_LINE_BYTES / 2 - 1)}\n`, 'aa'), [1])
})

test('a long line after enough matches is never reached', () => {
  const long = 'x'.repeat(70_000)
  assert.equal(matches(`${'aa\n'.repeat(8)}${long}\n`, 'aa').matchCount, 8)
  assert.equal(search(`${'aa\n'.repeat(7)}${long}\n`, 'aa'), undefined)
  assert.equal(search(`${'aa\n'.repeat(8)}${long}\n`, 'aa bb'), undefined)
})

test('a note whose close fails is searched all the same', (t) => {
  const path = onDisk('needle\n')
  const { closeSync } = fs
  let failed = 0
  patchBuiltin(t, fs, {
    closeSync: (fd) => {
      closeSync(fd)
      failed += 1
      throw Object.assign(new Error('EIO'), { code: 'EIO', errno: -5 })
    },
  })
  assert.equal(typeof searchPath(path, 'needle'), 'object')
  assert.equal(failed, 1)
})

test('a credentials note is never searched', () => {
  for (const text of [
    '---\ncairn-type: secrets\n---\nneedle\n',
    '\ufeff---\r\ncairn-type: secrets\r\n---\r\nneedle\r\n',
    utf16('---\r\ncairn-type: secrets\r\n---\r\nneedle\r\n', false),
    utf16('---\r\ncairn-type: secrets\r\n---\r\nneedle\r\n', true),
    `---\n${Array.from({ length: 40 }, (_, i) => `k${i}: ${'x'.repeat(120)}\n`).join('')}cairn-type: secrets\n---\nneedle\n`,
  ]) {
    assert.equal(search(text, 'needle'), 'skipped')
  }
  assert.deepEqual(lines('---\ntitle: x\n---\nneedle\n', 'needle'), [4])
})

test('only a regular file of at most 8 MB is opened', () => {
  const path = onDisk('needle\n')
  const link = join(dir, 'link.md')
  symlinkSync(path, link)
  assert.equal(searchPath(link, 'needle'), 'skipped')
  assert.equal(searchPath(dir, 'needle'), 'skipped')
  assert.equal(searchPath(join(dir, 'gone.md'), 'needle'), 'skipped')

  const line = 'needle and some padding\n'
  const full = Buffer.alloc(8 * 1024 * 1024, line)
  assert.equal(matches(full, 'needle').matchCount, 8)
  assert.equal(search(Buffer.concat([full, Buffer.from('x')]), 'needle'), 'skipped')
})

test('the memory that a note was read into is wiped', (t) => {
  const used = new Set<ArrayBufferLike>()
  const { fstatSync, readSync } = fs
  let grows = false
  patchBuiltin(t, fs, {
    readSync: ((fd: number, into: Uint8Array, ...rest: [number, number, null]) => {
      used.add(into.buffer)
      return readSync(fd, into, ...rest)
    }) as typeof readSync,
    fstatSync: ((...args: Parameters<typeof fstatSync>) => {
      const st = fstatSync(...args)
      return grows ? Object.assign(st as object, { size: 1n }) : st
    }) as typeof fstatSync,
  })
  const left = (): boolean => [...used].some((memory) => Buffer.from(memory).includes('needle'))
  const small = 'a needle\n'
  const large = small.repeat(60_000)
  for (const text of [small, large, `---\ncairn-type: secrets\n---\n${small}`]) {
    for (grows of [false, true]) {
      const path = onDisk(text)
      const wasThere = withNote(path, (note) => typeof note === 'string' || left())
      assert.equal(wasThere, true)
      assert.equal(left(), false, `${text.length} bytes, grows: ${grows}`)
    }
  }
  assert.ok(used.size > 3, 'one for all small notes, and more for the large ones')
  assert.throws(() => withNote(onDisk(small), () => { throw new Error('stopped') }), /stopped/)
  assert.equal(left(), false)
})

test('a note is not read to its end when the search is over', (t) => {
  let reads = 0
  const { readSync } = fs
  patchBuiltin(t, fs, {
    readSync: ((...args: Parameters<typeof readSync>) => {
      reads += 1
      return readSync(...args)
    }) as typeof readSync,
  })
  const path = onDisk('needle\n'.repeat(60_000))
  // Only the kind of the answer: a report about a whole note of this size fills the memory.
  assert.equal(withNote(path, (note) => typeof note, () => reads === 1), 'string')
  assert.equal(reads, 1)
})

/* ── bytes ────────────────────────────────────────────────────────────────── */

test('a byte order mark is no part of the first line', () => {
  assert.deepEqual(matches('\ufeffneedle\n', '/^needle/').snippets[0]?.ranges, [[0, 6]])
  for (const bigEndian of [false, true]) {
    const s = matches(utf16('one\n日本 needle\n', bigEndian), 'needle').snippets[0]
    assert.deepEqual([s?.line, s?.text, s?.col], [2, '日本 needle', 3])
  }
  assert.deepEqual(matches(Buffer.from([0xff, 0xfe]), '/.*/').snippets, [])
})

test('broken bytes are shown as U+FFFD and match nothing', () => {
  const bytes = Buffer.concat([
    Buffer.from([0xff, 0xfe, 0x78]),
    Buffer.from('\n ok '),
    Buffer.from([0xff]),
    Buffer.from('\n\ufffd real\nna'),
    Buffer.from([0xef, 0x76, 0x65]),
  ]).subarray(1)
  const ok = matches(bytes, 'ok').snippets[0]
  assert.deepEqual([ok?.line, ok?.text, ok?.ranges], [2, ' ok \ufffd', [[1, 3]]])
  assert.deepEqual(lines(bytes, '\ufffd real'), [3])
  assert.deepEqual(lines(bytes, '/^./'), [2, 3, 4])
  assert.deepEqual(lines(bytes, '/na.ve/'), [])
  assert.deepEqual(matches(bytes, 'na').snippets[0]?.text, 'na\ufffdve')
})

test('a sequence cut at the end of the file is broken too', () => {
  const s = matches(Buffer.from('needle 日本').subarray(0, -1), 'needle').snippets[0]
  assert.equal(s?.text, 'needle 日\ufffd')
})

test('a NUL byte ends the search in the block it is in', () => {
  assert.deepEqual(lines('needle\nneedle\0\nneedle\n', 'needle'), [])
  /* 64 KiB later the lines before it have been searched already. */
  const block = `needle${'x'.repeat(93)}\n`
  const { snippets } = matches(`${block.repeat(700)}\0needle\n`, 'needle')
  assert.equal(snippets.length, MAX_SNIPPETS_PER_FILE)
  assert.deepEqual(lines(`${'x'.repeat(99)}\n`.repeat(700) + 'needle\0\n', 'needle'), [])
})
