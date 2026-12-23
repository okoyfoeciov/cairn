/* The query language of the search box: words, or one `/regular expression/`.
 * There is no option and no setting for it anywhere. */

import { PatternError, escapeLiteral, compilePattern } from './regex.ts'

export const MAX_TOKENS = 8

export type Query =
  | { kind: 'empty' }
  /** AND across the file, OR on a line. */
  | { kind: 'literal'; tokens: string[] }
  | { kind: 'regex'; pattern: string }

/** Unicode White_Space at both ends, which is not what `trim` removes. */
export function trimQuery(raw: string): string {
  return raw.replace(/^\p{White_Space}+/u, '').replace(/\p{White_Space}+$/u, '')
}

/** A regular expression has at least one character between its slashes, so `/`
 *  and `//` are words. */
export function parseQuery(raw: string): Query {
  const q = trimQuery(raw)
  if (q === '') return { kind: 'empty' }
  if (q.length >= 3 && q.startsWith('/') && q.endsWith('/')) {
    return { kind: 'regex', pattern: q.slice(1, -1) }
  }
  return { kind: 'literal', tokens: q.split(/\p{White_Space}+/u).slice(0, MAX_TOKENS) }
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

export interface Matchers {
  /** Finds the lines. Global: the caller sets `lastIndex`. */
  any: RegExp
  /** Which words are on a line that `any` found. Each has its own smart case. */
  tokens: RegExp[]
  /** One bit per word; 0 for a regular expression. */
  fullMask: number
}

function literalMatcher(tokens: readonly string[], global: string): RegExp {
  const flags = tokens.some(hasUpper) ? 'v' : 'iv'
  return new RegExp(tokens.map(escapeLiteral).join('|'), global + flags)
}

/** Throws `PatternError` with the message for the person. */
export function buildMatchers(q: Query): Matchers {
  switch (q.kind) {
    case 'empty':
      throw new PatternError('empty query')
    case 'regex':
      return { any: compilePattern(q.pattern, 'g'), tokens: [], fullMask: 0 }
    case 'literal':
      return {
        any: literalMatcher(q.tokens, 'g'),
        tokens: q.tokens.map((t) => literalMatcher([t], '')),
        fullMask: (1 << q.tokens.length) - 1,
      }
  }
}

/** The first `limit` matches in `text`, as UTF-16 offsets. */
export function findRanges(any: RegExp, text: string, limit: number): [number, number][] {
  const found: [number, number][] = []
  let from = 0
  let lastEnd = -1
  while (found.length < limit && from <= text.length) {
    any.lastIndex = from
    const m = any.exec(text)
    if (m === null) break
    const start = m.index
    const end = start + m[0].length
    if (start === end && end === lastEnd) {
      /* An empty match right behind the last one does not count. */
      from += (text.codePointAt(from) ?? 0) > 0xffff ? 2 : 1
      continue
    }
    found.push([start, end])
    from = end
    lastEnd = end
  }
  return found
}
