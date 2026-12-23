import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MAX_TOKENS,
  buildMatchers,
  findRanges,
  needleLength,
  parseQuery,
  smartCaseEngaged,
  trimQuery,
} from '../src/query.ts'
import { PatternError } from '../src/regex.ts'

const literal = (...tokens: string[]) => ({ kind: 'literal', tokens })
const smartCase = (raw: string): boolean => smartCaseEngaged(parseQuery(raw))
const count = (raw: string, text: string): number =>
  findRanges(buildMatchers(parseQuery(raw)).any, text, Infinity).length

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

test('the full mask is zero for a regex, so AND is satisfied by any line', () => {
  const regex = buildMatchers(parseQuery('/foo/'))
  assert.equal(regex.fullMask, 0)
  assert.equal(regex.tokens.length, 0)
  const words = buildMatchers(parseQuery('a b c'))
  assert.equal(words.fullMask, 0b111)
  assert.equal(words.tokens.length, 3)
})

test('a bad regex is a message of one line', () => {
  assert.throws(
    () => buildMatchers(parseQuery('/[/')),
    (e) => e instanceof PatternError && e.message !== '' && !e.message.includes('\n')
  )
})

test('literal mode escapes the whole pattern', () => {
  assert.equal(count('a.c', 'xxa.cxx'), 1)
  assert.equal(count('a.c', 'xxabcxx'), 0)
})

test('smart case matches the way ripgrep -S does', () => {
  const text = 'The Patient lab ... patient id ... config.toml and CONFIG.'
  assert.equal(count('patient', text), 2)
  assert.equal(count('Patient', text), 1)
  assert.equal(count('config', text), 2)
  assert.equal(count('CONFIG', text), 1)
})

test('one uppercase word makes the search exact, but not the other words', () => {
  const { any, tokens } = buildMatchers(parseQuery('Foo bar'))
  assert.deepEqual(findRanges(any, 'foo BAR bar Foo', 8), [[8, 11], [12, 15]])
  assert.deepEqual(tokens.map((t) => t.test('foo BAR')), [false, true])
})

test('empty matches: every position once, and none right behind a match', () => {
  const ranges = (pattern: string, text: string) =>
    findRanges(buildMatchers(parseQuery(`/${pattern}/`)).any, text, 8)
  assert.deepEqual(ranges('x*', 'axxb'), [[0, 0], [1, 3], [4, 4]])
  assert.deepEqual(ranges('x*', '😀x'), [[0, 0], [2, 3]])
  assert.deepEqual(ranges('x*', ''), [[0, 0]])
})
