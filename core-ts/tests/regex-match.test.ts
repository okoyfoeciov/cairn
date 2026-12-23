import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import { buildMatchers, parseQuery } from '../src/query.ts'
import { Stopped } from '../src/regex-machine.ts'
import type { Line, Matcher } from '../src/regex-match.ts'

const matcher = (query: string, stopped = () => false): Matcher =>
  buildMatchers(parseQuery(query), stopped).any

const wholeOf = (bytes: Buffer): Line => ({ start: 0, end: bytes.length })

/** The numbers of the lines that match, from 1, when each is asked about alone. */
function lines(query: string, text: string | Buffer): number[] {
  const bytes = Buffer.from(text)
  const m = matcher(query)
  const numbers: number[] = []
  let number = 1
  for (let start = 0; start < bytes.length; number++) {
    const lf = bytes.indexOf(0x0a, start)
    const end = lf < 0 ? bytes.length : lf
    if (m.isOn(bytes, { start, end })) numbers.push(number)
    start = end + 1
  }
  return numbers
}

/** The same, when the lines are looked for in the whole text. */
function foundLines(query: string, text: string): number[] {
  const bytes = Buffer.from(text)
  const m = matcher(query)
  const numbers: number[] = []
  for (let from = 0; ; ) {
    const line = m.nextLine(bytes, from)
    if (line === undefined) return numbers
    numbers.push(bytes.subarray(0, line.start).toString().split('\n').length)
    from = line.end + 1
  }
}

const randomText = (length: number, letters: string): string => {
  let seed = 1
  return Array.from({ length }, () => {
    seed = (seed * 48271) % 0x7fff_ffff
    return letters.charAt(seed % letters.length)
  }).join('')
}

test('a whole text gives the same lines as one at a time', () => {
  const text = 'ab\n\nthe fox \r\nécole 日本 😀\nfoo42\n  \nlast'
  const queries = [
    'fox', 'last', 'zz', '/^$/', '/\\bfox\\s+$/', '/^\\s+$/', '/\\w+ 日/', '/😀$/', '/[a-z]\\d+$/', '/t$/',
    '/\\Bx/', '/(?mR)x $/', '/\\S{5}/', '/^.{12}$/', '/\\W$/',
  ]
  for (const query of queries) {
    assert.deepEqual(foundLines(query, text), lines(query, text), query)
  }
  assert.deepEqual(foundLines('/^$/', text), [2])
  assert.deepEqual(foundLines('/t$/', text), [7])
  assert.deepEqual(foundLines('/^/', 'a\n\n'), [1, 2], 'there is no line after the last line feed')
  assert.deepEqual(foundLines('/^/', ''), [])
})

test('a count is exact, though lines are sorted out without it first', () => {
  const text = 'ab\naxb\naxxb\naxxxb\naxxxxb axb\nxxxx\n\naxbaxxb'
  const cases: [string, number[]][] = [
    ['/a.{2,3}b/', [3, 4, 8]],
    ['/ax{2}b/', [3, 8]],
    ['/ax{3,}b/', [4, 5]],
    ['/ax{0,1}b/', [1, 2, 5, 8]],
    ['/^.{0,4}$/', [1, 2, 3, 6, 7]],
    ['/^(ax{1,2}b){2}$/', [8]],
    ['/\\bx{4}\\b/', [6]],
    ['/^x{0,3}$/', [7]],
    ['/x{5}/', []],
  ]
  for (const [query, want] of cases) assert.deepEqual(foundLines(query, text), want, query)
})

test('a match never goes past the end of a line', () => {
  for (const query of ['/a\\s+b/', '/a[^x]b/', '/a(?s:.)b/', '/a\\W*b/']) {
    assert.deepEqual(lines(query, 'a\nb'), [], query)
    assert.deepEqual(foundLines(query, 'a\nb'), [], query)
  }
})

test('nothing matches a byte that is not UTF-8', () => {
  const broken = [
    [0xff], [0x80], [0xc3], [0xe2, 0x82], [0xf0, 0x9f, 0x98], [0xc0, 0xaf], [0xed, 0xa0, 0x80],
    [0xf4, 0x90, 0x80, 0x80], [0xe0, 0x80, 0x80],
  ]
  for (const bytes of broken) {
    const text = Buffer.concat([Buffer.from('a'), Buffer.from(bytes), Buffer.from('b')])
    const queries = [
      '/a.b/', '/a(?s:.)b/', '/a[^x]b/', '/a\\Wb/', '/a\\PLb/', '/a.{1,4}b/',
      '/a[\\x{0}-\\x{10ffff}]+b/', '/ab/', '/\\B/',
    ]
    for (const query of queries) {
      assert.deepEqual(lines(query, text), [], `${query} ${bytes}`)
    }
    assert.deepEqual(lines('/^a\\b/', text), [1])
    assert.deepEqual(lines('/b$/', text), [1])
  }
})

test('a character that the search meets late has its place too', () => {
  /* More kinds of characters than the table starts with, and more states than
   * it holds. Every other character is a line of its own that matches. */
  const cjk = Array.from({ length: 3000 }, (_, i) => String.fromCodePoint(0x4e00 + i))
  const text = cjk.join('\n')
  for (const odd of [0, 1]) {
    const words = cjk.map((c, i) => (i % 2 === odd ? c : `${c}x`))
    const want = cjk.flatMap((_, i) => (i % 2 === odd ? [i + 1] : []))
    assert.deepEqual(lines(`/^(${words.join('|')})$/`, text), want)
  }
})

test('the time grows with the text, not with what the pattern could try', () => {
  const word = 'x'.repeat(60_000)
  const base64 = randomText(60_000, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/')
  for (const query of ['/(x+x+)+#/', '/\\S+@\\S+/', '/\\S+\\.md/', '/(a*|b*){40}c#/', '/(\\w+\\s?)+$#/']) {
    for (const line of [word, base64]) {
      const t0 = performance.now()
      const m = matcher(query)
      assert.equal(m.nextLine(Buffer.from(line), 0), undefined, query)
      assert.deepEqual(m.ranges(line, 8), [], query)
      assert.ok(performance.now() - t0 < 500, `${query}: ${performance.now() - t0} ms`)
    }
  }
})

test('it stops in the middle of a line when it is told to', () => {
  const line = randomText(4_000_000, 'abcdefghijklmnopqrstuvwxyz')
  const bytes = Buffer.from(line)
  let asked = 0
  const m = matcher('/[a-m].{300}#/', () => ++asked > 20)
  assert.throws(() => m.isOn(bytes, wholeOf(bytes)), Stopped)
  asked = 0
  assert.throws(() => m.ranges(line, 8), Stopped)
})

test('nothing is allocated for each match or each state', () => {
  const lines = Array.from({ length: 4000 }, (_, i) => `the plan and the budget of year ${i}`)
  const text = Buffer.from(lines.join('\n'))
  /* Many states: they fill the table some twenty times. */
  const counted = matcher('/[a-m].{50}\\d{5}/')
  const words = matcher('the and of budget')
  const search = (): void => {
    counted.nextLine(text, 0)
    for (const line of lines) words.ranges(line, 8)
  }
  search()
  const { arrayBuffers } = process.memoryUsage()
  search()
  const kilobytes = (process.memoryUsage().arrayBuffers - arrayBuffers) / 1000
  assert.ok(kilobytes < 100, `${kilobytes} kB`)
})

test('what is remembered about a pattern has a limit', () => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  const memory = (): number => {
    gc()
    const { heapUsed, arrayBuffers } = process.memoryUsage()
    return heapUsed + arrayBuffers
  }
  /* Every letter leads to a new state, and a state has thousands of steps: that
   * would be 100 MB. */
  const bytes = Buffer.from(randomText(6000, 'abcdefghijklmnopqrstuvwxyz'))
  const before = memory()
  const m = matcher('/[a-m].{5000}#/')
  assert.equal(m.isOn(bytes, wholeOf(bytes)), false)
  const megabytes = (memory() - before) / 1e6
  assert.ok(megabytes < 25, `${megabytes} MB`)
  assert.equal(m.isOn(bytes, { start: 0, end: 1 }), false)
})
