/* The query language of the search box: words, or one `/regular expression/`.
 * There is no option and no setting for it anywhere. */

import { Matcher } from './regex-match.ts'
import { compile } from './regex-program.ts'
import type { Program } from './regex-program.ts'
import { PatternError, literal, parsePattern, tooBig } from './regex.ts'
import type { Node } from './regex.ts'

export const MAX_TOKENS = 8
/** Compiled in well under 100 ms, whatever it is: that is done on the thread that
 *  also saves the notes. */
const MAX_LENGTH = 1 << 16

export type Query =
  | { kind: 'empty' }
  /** AND across the file, OR on a line. */
  | { kind: 'literal'; tokens: string[] }
  | { kind: 'regex'; pattern: string }

const isSpace = (c: string): boolean => /^\p{White_Space}/u.test(c)

/** Unicode White_Space at both ends, which is not what `trim` removes. */
export function trimQuery(raw: string): string {
  let from = 0
  let to = raw.length
  while (from < to && isSpace(raw.charAt(from))) from += 1
  while (to > from && isSpace(raw.charAt(to - 1))) to -= 1
  return raw.slice(from, to)
}

/** A regular expression has at least one character between its slashes, so `/`
 *  and `//` are words. */
export function parseQuery(raw: string): Query {
  const q = trimQuery(raw)
  if (q === '') return { kind: 'empty' }
  if (q.length >= 3 && q.startsWith('/') && q.endsWith('/')) {
    return { kind: 'regex', pattern: q.slice(1, -1) }
  }
  return { kind: 'literal', tokens: q.split(/\p{White_Space}+/u, MAX_TOKENS) }
}

function needle(q: Query): string {
  switch (q.kind) {
    case 'empty':
      return ''
    case 'literal':
      return q.tokens.join(' ')
    case 'regex':
      return q.pattern
  }
}

const hasUpper = (s: string): boolean => /\p{Uppercase}/u.test(s)

/** In characters, not in UTF-16 units. */
export function needleLength(q: Query): number {
  return [...needle(q)].length
}

/** What the count line reports as "case-sensitive". For a regular expression
 *  this looks at the whole text, so `/\S+/` reports it too. */
export function smartCaseEngaged(q: Query): boolean {
  return hasUpper(needle(q))
}

/** One of `T` for the whole query and, when it has several words, one for each. */
export interface ForQuery<T> {
  /** Finds the lines, and what to mark on them. */
  any: T
  /** Which words are on such a line. Each has its own smart case. */
  words: T[]
}

function wordsNode(words: readonly string[]): Node {
  const ignoreCase = !words.some(hasUpper)
  const parts = words.map((word): Node => ({
    kind: 'sequence',
    parts: Array.from(word, (c) => literal(c, ignoreCase)),
  }))
  return { kind: 'choice', parts }
}

/** Throws `PatternError` with the message for the person. */
export function compileQuery(q: Query): ForQuery<Program> {
  if (needle(q).length > MAX_LENGTH) throw tooBig()
  switch (q.kind) {
    case 'empty':
      throw new PatternError('empty query')
    case 'regex':
      return { any: compile(parsePattern(q.pattern)), words: [] }
    case 'literal':
      return {
        any: compile(wordsNode(q.tokens)),
        words: q.tokens.length === 1 ? [] : q.tokens.map((word) => compile(wordsNode([word]))),
      }
  }
}

/** Throws `PatternError`, and later `Stopped` when `stopped` says so. */
export function buildMatchers(q: Query, stopped: () => boolean): ForQuery<Matcher> {
  const { any, words } = compileQuery(q)
  return { any: new Matcher(any, stopped), words: words.map((word) => new Matcher(word, stopped)) }
}
