import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MAX_TOKENS,
  buildMatchers,
  compileQuery,
  needleLength,
  parseQuery,
  smartCaseEngaged,
  trimQuery,
} from '../src/query.ts'
import type { Matcher } from '../src/regex-match.ts'
import { PatternError } from '../src/regex.ts'

const literal = (...tokens: string[]) => ({ kind: 'literal', tokens })
const smartCase = (raw: string): boolean => smartCaseEngaged(parseQuery(raw))
const matchers = (raw: string) => buildMatchers(parseQuery(raw), () => false)
const count = (raw: string, text: string): number => matchers(raw).any.ranges(text, 100).length
const has = (matcher: Matcher, text: string): boolean =>
  matcher.isOn(Buffer.from(text), { start: 0, end: Buffer.byteLength(text) })

test('parse is the whole query language', () => {
  assert.deepEqual(parseQuery(''), { kind: 'empty' })
  assert.deepEqual(parseQuery('   \t '), { kind: 'empty' })
  assert.deepEqual(parseQuery('alpha'), literal('alpha'))
  assert.deepEqual(parseQuery('  alpha   beta '), literal('alpha', 'beta'))
  assert.deepEqual(parseQuery('/ab.c/'), { kind: 'regex', pattern: 'ab.c' })
  assert.deepEqual(parseQuery('/'), literal('/'))
  assert.deepEqual(parseQuery('//'), literal('//'))
  assert.deepEqual(parseQuery('/a/'), { kind: 'regex', pattern: 'a' })
})

test('white space is the Unicode kind, so a byte order mark is a character', () => {
  assert.deepEqual(parseQuery('\u0085a\u2003b\u00a0'), literal('a', 'b'))
  assert.deepEqual(parseQuery('\ufeffa'), literal('\ufeffa'))
  assert.equal(trimQuery(' \u3000a b\u2028'), 'a b')
})

test('parse caps tokens at the maximum silently', () => {
  assert.deepEqual(
    parseQuery('a b c d e f g h i j k'),
    literal('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h')
  )
  assert.equal(MAX_TOKENS, 8)
})

test('smart case engages only on an uppercase letter', () => {
  assert.equal(smartCase('md'), false)
  assert.equal(smartCase('MD'), true)
  assert.equal(smartCase('Md'), true)
  assert.equal(smartCase('/a.b/'), false)
  assert.equal(smartCase('/A.b/'), true)
  assert.equal(smartCase('2024-01'), false)
  assert.equal(smartCase('Éa'), true)
})

test('the length of a needle is in characters', () => {
  assert.equal(needleLength(parseQuery('😀')), 1)
  assert.equal(needleLength(parseQuery('a b')), 3)
  assert.equal(needleLength(parseQuery('/a/')), 1)
})

test('the words are looked for one by one only when there are several', () => {
  assert.equal(matchers('/foo/').words.length, 0)
  assert.equal(matchers('foo').words.length, 0)
  assert.equal(matchers('a b c').words.length, 3)
})

test('a bad regex is a message of one line', () => {
  assert.throws(
    () => compileQuery(parseQuery('/[/')),
    (e) => e instanceof PatternError && e.message !== '' && !e.message.includes('\n')
  )
})

test('a word is not a pattern', () => {
  assert.equal(count('a.c', 'xxa.cxx'), 1)
  assert.equal(count('a.c', 'xxabcxx'), 0)
  const text = 'a.b*c[d]{2}(e)|f^g$h\\i/j-k&&l~m#n é😀'
  assert.equal(count(text.replace(' ', ''), text.replace(' ', '')), 1)
})

test('smart case matches the way ripgrep -S does', () => {
  const text = 'The Patient lab ... patient id ... config.toml and CONFIG.'
  assert.equal(count('patient', text), 2)
  assert.equal(count('Patient', text), 1)
  assert.equal(count('config', text), 2)
  assert.equal(count('CONFIG', text), 1)
})

test('one uppercase word makes the search exact, but not the other words', () => {
  const { any, words } = matchers('Foo bar')
  assert.deepEqual(any.ranges('foo BAR bar Foo', 8), [[8, 11], [12, 15]])
  assert.deepEqual(words.map((word) => has(word, 'foo BAR')), [false, true])
})

test('the first word of the query is preferred where several start', () => {
  assert.deepEqual(matchers('ab abc').any.ranges('abc', 8), [[0, 2]])
  assert.deepEqual(matchers('abc ab').any.ranges('abc', 8), [[0, 3]])
})

test('empty matches: every position once, and none right behind a match', () => {
  const ranges = (pattern: string, text: string) => matchers(`/${pattern}/`).any.ranges(text, 8)
  assert.deepEqual(ranges('x*', 'axxb'), [[0, 0], [1, 3], [4, 4]])
  assert.deepEqual(ranges('x*', '😀x'), [[0, 0], [2, 3]])
  assert.deepEqual(ranges('x*', ''), [[0, 0]])
})

test('a query of any size is read and compiled at once', () => {
  const queries = [
    `a${' '.repeat(1_000_000)}b`,
    ' '.repeat(1_000_000),
    `${' '.repeat(500_000)}\ufeff${' '.repeat(500_000)}\ufeff`,
    'word '.repeat(200_000),
    'z'.repeat(30_000),
    'z'.repeat(1_000_000),
  ]
  for (const query of queries) {
    const t0 = performance.now()
    const parsed = parseQuery(query)
    needleLength(parsed)
    smartCaseEngaged(parsed)
    try {
      compileQuery(parsed)
    } catch (e) {
      assert.ok(e instanceof PatternError)
    }
    const ms = performance.now() - t0
    assert.ok(ms < 100, `${query.length} characters: ${ms} ms`)
  }
})

test('a word may be as long as a line', () => {
  const word = Array.from({ length: 5000 }, (_, i) => i.toString(36)).join('-')
  assert.ok(has(matchers(word).any, `a${word}b`))
  assert.ok(!has(matchers(word).any, word.slice(1)))
})
