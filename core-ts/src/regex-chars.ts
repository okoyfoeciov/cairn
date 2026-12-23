/* What a pattern can see in a character: which of its sets it is in, and whether
 * it is one that `\b` or `$` ask about. Two characters that agree on all of this
 * are of one kind, and a kind is all that the matching works with.
 *
 * V8 answers the questions, one character at a time, so there are no Unicode
 * tables here. */

export interface CharSet {
  /** The inside of a JavaScript class, for the `v` flag. */
  src: string
  ignoreCase: boolean
  /** The code point, when it is the only member. */
  only?: number
}

/* ── the two characters around an assertion ───────────────────────────────── */

/** Before the first character of a line and after the last one. */
export const EDGE = 1
/** The edge is a line feed. */
export const LINE_FEED = 2
export const CARRIAGE_RETURN = 4
export const WORD = 8
export const ASCII_WORD = 16
/** A byte that is not UTF-8. */
export const BROKEN = 32

/** Whether an assertion holds between two characters. Both are sums of the above. */
export type Look = (before: number, after: number) => boolean

/* ── characters ───────────────────────────────────────────────────────────── */

export const DIGITS = { unicode: '\\p{Nd}', ascii: '0-9' }
export const SPACES = { unicode: '\\p{White_Space}', ascii: '\\t-\\r\\u{20}' }
export const WORDS = {
  unicode: '\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}',
  ascii: '0-9A-Z_a-z',
}
const isWord = new RegExp(`[${WORDS.unicode}]`, 'v')
const isAsciiWord = new RegExp(`[${WORDS.ascii}]`, 'v')

function sidesOf(char: string): number {
  if (char === '\r') return CARRIAGE_RETURN
  return (isWord.test(char) ? WORD : 0) | (isAsciiWord.test(char) ? ASCII_WORD : 0)
}

export class Alphabet {
  /** The kinds of the characters below U+10000; 0 for one that is new. */
  readonly kinds = new Uint16Array(0x1_0000)
  readonly #above = new Map<number, number>()
  /** By kind: the indices of the sets that its characters are in. */
  readonly members: Set<number>[] = [new Set()]
  /** By kind: what an assertion sees of it. */
  readonly sides: number[] = [0]
  readonly #known = new Map<string, number>()
  readonly #single = new Map<number, number>()
  readonly #classes: { index: number; regex: RegExp }[] = []
  readonly #assertions: boolean

  /* What is not a character has a kind too. */
  readonly lineFeed: number
  readonly end: number
  readonly broken: number

  /** Without `assertions`, characters that differ for them only are one kind. */
  constructor(sets: readonly CharSet[], assertions: boolean) {
    this.#assertions = assertions
    for (const [index, { src, ignoreCase, only }] of sets.entries()) {
      if (only !== undefined) this.#single.set(only, index)
      else this.#classes.push({ index, regex: new RegExp(`[${src}]`, ignoreCase ? 'iv' : 'v') })
    }
    this.end = this.#kind([], EDGE)
    this.broken = this.#kind([], assertions ? BROKEN : 0)
    /* No set has the line feed, whatever the pattern says. */
    this.lineFeed = this.#kind([], EDGE | LINE_FEED)
    this.kinds[0x0a] = this.lineFeed
  }

  kindOf(code: number): number {
    const known = code < 0x1_0000 ? this.kinds[code] : this.#above.get(code)
    return known || this.#look(code)
  }

  #look(code: number): number {
    const char = String.fromCodePoint(code)
    const sets = this.#classes.filter((c) => c.regex.test(char)).map((c) => c.index)
    const single = this.#single.get(code)
    if (single !== undefined) sets.push(single)
    const kind = this.#kind(sets, this.#assertions ? sidesOf(char) : 0)
    if (code < 0x1_0000) this.kinds[code] = kind
    else this.#above.set(code, kind)
    return kind
  }

  #kind(sets: number[], sides: number): number {
    const key = `${sides}:${sets.join()}`
    let kind = this.#known.get(key)
    if (kind === undefined) {
      kind = this.members.push(new Set(sets)) - 1
      this.sides.push(sides)
      this.#known.set(key, kind)
    }
    return kind
  }
}
