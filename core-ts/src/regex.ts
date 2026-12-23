/* The regular expressions of a `/…/` query, turned into JavaScript ones.
 *
 * The syntax is ripgrep's (https://docs.rs/regex/#syntax), and the differences
 * from JavaScript are the reason for this file:
 *
 *  - no lookaround and no backreferences: an error, as is every escape or flag
 *    that the syntax does not have;
 *  - `\d \w \s \b` are Unicode, `(?-u)` makes them ASCII;
 *  - flags at the start, in the middle and on a group, `i m s x U u R`;
 *  - `\A \z \a \x{…} \u{…} \U{…} (?P<n>…) \b{start} \< \>`, `[[:alpha:]]`, and
 *    classes combined with `&&`, `--` and `~~`;
 *  - no match ever contains a line feed. A class quietly loses it, and a
 *    pattern that asks for one is an error. `^`, `$`, `\A` and `\z` all mean the
 *    ends of the line, so one expression serves a line and a whole file alike.
 *
 * The result needs the `v` flag, whose set operations and case folding are the
 * ones this syntax defines. */

import { propertyClass } from './unicode-properties.ts'

/** The message is shown to the person as it is. */
export class PatternError extends Error {}

const SYNTAX_ERROR = 'regex parse error:'
const LINE_FEED_ERROR = 'the literal "\\n" is not allowed in a regex'

/** V8 needs about 0.3 s to compile a pattern of this size. */
const MAX_SIZE = 1 << 16
/** A Unicode property is a list of hundreds of ranges behind a short name. */
const PROPERTY_SIZE = 64
/** With every counted repetition written out. Even an empty text takes one step
 *  for each, so `(((a?){1000}){1000}){1000}` must not get as far as V8. */
const MAX_STEPS = 1 << 17
/** Groups, classes, repetitions, sequences and alternatives inside each other. */
const MAX_DEPTH = 250
const MAX_COUNT = 0xffff_ffff

interface Flags {
  /** Ignore case. */
  i: boolean
  /** `^` and `$` at every line. */
  m: boolean
  /** `.` matches `\n`, which here changes only what `R` says about `\r`. */
  s: boolean
  /** Swap greedy and lazy. */
  U: boolean
  u: boolean
  /** `\r\n` ends a line. */
  R: boolean
  /** Ignore white space and `#` comments in the pattern. */
  x: boolean
}

/** A translated piece. */
interface Part {
  src: string
  /** Whether it matches with case ignored; `undefined` when that makes no
   *  difference. */
  fold: boolean | undefined
  depth: number
  steps: number
  /** It can only match with a line feed. */
  lineFeed: boolean
}

/** What a repetition cannot apply to. */
const FLAGS_ONLY = Symbol('(?flags)')
type Item = Part | typeof FLAGS_ONLY

type Primitive =
  | { kind: 'char'; c: string }
  | { kind: 'class'; src: string; cased: boolean }
  | { kind: 'assertion'; src: string }

const EMPTY: Part = { src: '', fold: undefined, depth: 0, steps: 1, lineFeed: false }

const UNICODE = {
  d: '\\p{Nd}',
  s: '\\p{White_Space}',
  w: '\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}',
}
const ASCII = { d: '0-9', s: '\\t-\\r\\u{20}', w: '0-9A-Z_a-z' }

const ASCII_CLASSES: Readonly<Record<string, readonly string[]>> = {
  alnum: ['09', 'AZ', 'az'],
  alpha: ['AZ', 'az'],
  ascii: ['\0\x7f'],
  blank: ['\t\t', '  '],
  cntrl: ['\0\x1f', '\x7f\x7f'],
  digit: ['09'],
  graph: ['!~'],
  lower: ['az'],
  print: [' ~'],
  punct: ['!/', ':@', '[`', '{~'],
  space: ['\t\r', '  '],
  upper: ['AZ'],
  word: ['09', 'AZ', '__', 'az'],
  xdigit: ['09', 'AF', 'af'],
}

const ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  f: '\f',
  t: '\t',
  n: '\n',
  r: '\r',
  v: '\v',
}

/* Each says what must be there, never what must not: V8 also tries the middle of
 * a surrogate pair, where "no such character here" is true. */
const START = '(?<=^|\\n)'
const END = '(?=\\n|$)'
const START_CRLF = '(?:(?<=^|\\n)|(?<=\\r)(?=[^\\n]|$))'
const END_CRLF = '(?:(?=\\r|$)|(?<=^|[^\\r])(?=\\n))'

const isSpace = (c: string): boolean => /^\p{White_Space}$/u.test(c)
const isUpper = (c: string): boolean => /^\p{Uppercase}$/u.test(c)
const isHex = (c: string): boolean => /^[0-9a-fA-F]$/.test(c)
const code = (c: string): number => c.codePointAt(0) as number

/** Safe anywhere in a `v` pattern, in a class or out of it. */
function escapeChar(c: string): string {
  return /^[0-9A-Za-z]$/.test(c) ? c : `\\u{${code(c).toString(16)}}`
}

export function escapeLiteral(text: string): string {
  return Array.from(text, escapeChar).join('')
}

class Translator {
  readonly #chars: string[]
  #at = 0
  #flags: Flags
  #open = 0
  readonly #names = new Set<string>()
  hasLiteral = false
  hasUpper = false

  constructor(pattern: string, ignoreCase: boolean) {
    this.#chars = Array.from(pattern)
    this.#flags = { i: ignoreCase, m: false, s: false, U: false, u: true, R: false, x: false }
  }

  translate(): Part {
    const part = this.#alternation()
    if (!this.#eof() || part.depth > MAX_DEPTH) throw this.#error()
    return part
  }

  #error(): PatternError {
    return new PatternError(SYNTAX_ERROR)
  }

  /* ── the cursor ─────────────────────────────────────────────────────────── */

  #eof(): boolean {
    return this.#at >= this.#chars.length
  }

  #peek(offset = 0): string | undefined {
    return this.#chars[this.#at + offset]
  }

  /** The current character; the end of the pattern is an error. */
  #here(): string {
    const c = this.#chars[this.#at]
    if (c === undefined) throw this.#error()
    return c
  }

  #take(text: string): boolean {
    if (this.#chars.slice(this.#at, this.#at + text.length).join('') !== text) return false
    this.#at += text.length
    return true
  }

  /** With `x`: past white space and comments. */
  #skipSpace(): void {
    if (!this.#flags.x) return
    for (let c = this.#peek(); c !== undefined; c = this.#peek()) {
      if (c === '#') {
        while (!this.#eof() && this.#peek() !== '\n') this.#at += 1
      } else if (!isSpace(c)) return
      this.#at += 1
    }
  }

  #next(): void {
    this.#at += 1
    this.#skipSpace()
  }

  /** What follows the current character, without moving. A comment counts from
   *  its second character on, which is how ripgrep reads `[a - #b` too. */
  #peekPastSpace(): string | undefined {
    if (!this.#flags.x) return this.#peek(1)
    let comment = false
    for (let i = this.#at + 1; i < this.#chars.length; i++) {
      const c = this.#chars[i] as string
      if (isSpace(c)) continue
      if (comment || c !== '#') return c
      comment = true
    }
    return undefined
  }

  /* ── sequences, alternatives, groups ────────────────────────────────────── */

  /** Up to a `)` or the end. */
  #alternation(): Part {
    const branches: Part[] = []
    let items: Item[] = []
    for (;;) {
      this.#skipSpace()
      const c = this.#peek()
      if (c === undefined || c === ')') break
      switch (c) {
        case '|':
          branches.push(concat(items))
          items = []
          this.#at += 1
          break
        case '(':
          items.push(this.#group())
          break
        case '[':
          items.push(this.#bracket())
          break
        case '?':
        case '*':
        case '+':
        case '{':
          items.push(this.#repetition(items.pop()))
          break
        default:
          items.push(this.#primitive())
      }
    }
    branches.push(concat(items))
    if (branches.length === 1) return branches[0] as Part
    return combine(branches, '|', 1)
  }

  #group(): Item {
    if (++this.#open > MAX_DEPTH) throw this.#error()
    this.#next()
    if (['?=', '?!', '?<=', '?<!'].some((s) => this.#take(s))) throw this.#error()
    const outer = this.#flags
    if (this.#take('?P<') || this.#take('?<')) this.#captureName()
    else if (this.#take('?')) {
      const { flags, any } = this.#parseFlags()
      if (this.#here() === ')') {
        if (!any) throw this.#error()
        this.#at += 1
        this.#open -= 1
        this.#flags = flags
        return FLAGS_ONLY
      }
      this.#at += 1
      this.#flags = flags
    }
    const inner = this.#alternation()
    if (this.#here() !== ')') throw this.#error()
    this.#at += 1
    this.#open -= 1
    this.#flags = outer
    return { ...inner, src: `(?:${inner.src})`, depth: inner.depth + 1 }
  }

  #captureName(): void {
    let name = ''
    for (; this.#here() !== '>'; this.#at += 1) {
      const allowed = name === '' ? /^[\p{Alphabetic}_]$/u : /^[\p{Alphabetic}\p{N}_.[\]]$/u
      if (!allowed.test(this.#here())) throw this.#error()
      name += this.#here()
    }
    if (name === '' || this.#names.has(name)) throw this.#error()
    this.#names.add(name)
    this.#at += 1
  }

  #parseFlags(): { flags: Flags; any: boolean } {
    const flags = { ...this.#flags }
    const seen = new Set<string>()
    let on = true
    let last = ''
    for (let c = this.#here(); c !== ':' && c !== ')'; c = this.#here()) {
      if (seen.has(c)) throw this.#error()
      seen.add(c)
      if (c === '-') on = false
      else if (Object.hasOwn(flags, c)) flags[c as keyof Flags] = on
      else throw this.#error()
      last = c
      this.#at += 1
    }
    if (last === '-') throw this.#error()
    return { flags, any: seen.size > 0 }
  }

  #repetition(body: Item | undefined): Part {
    if (body === undefined || body === FLAGS_ONLY) throw this.#error()
    const c = this.#here()
    let min = c === '+' ? 1 : 0
    let max = c === '?' ? 1 : Infinity
    if (c === '{') {
      ;({ min, max } = this.#counts())
      this.#next()
    } else this.#at += 1
    const lazy = this.#peek() === '?'
    if (lazy) this.#at += 1

    const depth = body.depth + 1
    if (max === 0) return { ...EMPTY, depth }
    const count = c !== '{' ? c : `{${min},${max === Infinity ? '' : max}}`
    const src = `(?:${body.src})${count}${lazy === this.#flags.U ? '' : '?'}`
    const steps = body.steps * Math.max(1, max === Infinity ? min : max)
    return { ...body, src, depth, steps }
  }

  /** From `{` to the closing `}`, without passing it. */
  #counts(): { min: number; max: number } {
    this.#next()
    const min = this.#decimal()
    let max = min
    if (this.#here() === ',') {
      this.#next()
      max = this.#here() === '}' ? Infinity : this.#decimal()
    }
    if (this.#here() !== '}' || min > max) throw this.#error()
    return { min, max }
  }

  /** White space around it is allowed, whatever the `x` flag says. */
  #decimal(): number {
    const skip = (): void => {
      while (!this.#eof() && isSpace(this.#here())) this.#at += 1
      this.#skipSpace()
    }
    skip()
    let digits = ''
    for (; /^[0-9]$/.test(this.#here()); this.#next()) digits += this.#here()
    skip()
    if (digits === '' || Number(digits) > MAX_COUNT) throw this.#error()
    return Number(digits)
  }

  /* ── single characters, escapes, assertions ─────────────────────────────── */

  #primitive(): Part {
    const c = this.#here()
    const { u, m, s, R } = this.#flags
    if (c === '\\') {
      const p = this.#escape()
      if (p.kind === 'char') return this.#char(p.c)
      if (p.kind === 'class') return this.#class(`[${p.src}]`, p.cased)
      /* An ASCII `\b` must not let `ſ` count as `s`. */
      return { ...EMPTY, src: p.src, fold: u ? undefined : false }
    }
    this.#at += 1
    switch (c) {
      case '^':
        return { ...EMPTY, src: m && R ? START_CRLF : START }
      case '$':
        return { ...EMPTY, src: m && R ? END_CRLF : END }
      case '.':
        return { ...EMPTY, src: `[^\\n${R && !s ? '\\r' : ''}\\u{d800}-\\u{dfff}]` }
      default:
        return this.#char(c)
    }
  }

  #char(c: string): Part {
    this.#literal(c)
    const { u } = this.#flags
    if (!u) return { ...EMPTY, src: `[${this.#asciiRange(c, c)}]`, fold: false, lineFeed: c === '\n' }
    const cased = c.toLowerCase() !== c || c.toUpperCase() !== c
    return {
      ...EMPTY,
      src: escapeChar(c),
      fold: cased ? this.#flags.i : undefined,
      lineFeed: c === '\n',
    }
  }

  /** Smart case looks at the literals only: the `S` of `\S` is not a capital. */
  #literal(c: string): void {
    this.hasLiteral = true
    this.hasUpper ||= isUpper(c)
  }

  #escape(): Primitive {
    this.#at += 1
    const c = this.#here()
    switch (c) {
      case 'x':
      case 'u':
      case 'U':
        return this.#hex(c === 'x' ? 2 : c === 'u' ? 4 : 8)
      case 'p':
      case 'P':
        return this.#property(c === 'P')
    }
    this.#at += 1
    const lower = c.toLowerCase()
    if (lower === 'd' || lower === 's' || lower === 'w') {
      const src = (this.#flags.u ? UNICODE : ASCII)[lower]
      return { kind: 'class', src: c === lower ? src : `[^${src}]`, cased: false }
    }
    const special = ESCAPES[c]
    if (special !== undefined) return { kind: 'char', c: special }
    if (/^[\0-\x7f]$/.test(c) && !/^[0-9A-Za-z<>]$/.test(c)) return { kind: 'char', c }
    return { kind: 'assertion', src: this.#assertion(c) }
  }

  #assertion(c: string): string {
    const { u } = this.#flags
    const w = `[${(u ? UNICODE : ASCII).w}]`
    const start = `(?<!${w})(?=${w})`
    const end = `(?<=${w})(?!${w})`
    /* Next to a byte that is not UTF-8 these do not match. */
    const other = `[^${w}${u ? '\\u{d800}-\\u{dfff}' : ''}]`
    const startHalf = `(?<=^|${other})`
    const endHalf = `(?=${other}|$)`
    switch (c) {
      case 'A':
        return START
      case 'z':
        return END
      case '<':
        return start
      case '>':
        return end
      case 'B':
        return `(?:(?<=${w})(?=${w})|${startHalf}${endHalf})`
      case 'b':
        switch (this.#peek() === '{' ? this.#boundaryName() : undefined) {
          case undefined:
            return `(?:${start}|${end})`
          case 'start':
            return start
          case 'end':
            return end
          case 'start-half':
            return startHalf
          case 'end-half':
            return endHalf
        }
    }
    throw this.#error()
  }

  /** The name in `\b{name}`; `undefined`, not having moved, for a count. */
  #boundaryName(): string | undefined {
    const from = this.#at
    const isNamePart = (c: string): boolean => /^[A-Za-z-]$/.test(c)
    this.#next()
    if (!isNamePart(this.#here())) {
      this.#at = from
      return undefined
    }
    let name = ''
    for (; isNamePart(this.#here()); this.#next()) name += this.#here()
    if (this.#here() !== '}') throw this.#error()
    this.#at += 1
    return name
  }

  #hex(digits: number): Primitive {
    this.#next()
    let hex = ''
    const braced = this.#here() === '{'
    if (braced) {
      for (this.#next(); this.#here() !== '}'; this.#next()) hex += this.#hexDigit()
      this.#next()
    } else {
      for (; hex.length < digits; this.#next()) hex += this.#hexDigit()
    }
    const n = parseInt(hex, 16)
    if (!(n <= 0x10_ffff) || (n >= 0xd800 && n <= 0xdfff)) throw this.#error()
    /* Without `u`, `\xff` is a byte and not a character. Text is searched as
     * characters, so there is nothing for it to match. */
    if (!this.#flags.u && digits === 2 && !braced && n > 0x7f) throw this.#error()
    return { kind: 'char', c: String.fromCodePoint(n) }
  }

  #hexDigit(): string {
    if (!isHex(this.#here())) throw this.#error()
    return this.#here()
  }

  #property(negated: boolean): Primitive {
    this.#next()
    let name = this.#here()
    if (name === '\\') throw this.#error()
    if (name === '{') {
      name = ''
      for (this.#next(); this.#here() !== '}'; this.#next()) name += this.#here()
      this.#at += 1
    } else this.#next()

    const op = ['!=', ':', '='].find((o) => name.includes(o))
    if (op === '!=') negated = !negated
    const cut = op === undefined ? name.length : name.indexOf(op)
    const value = op === undefined ? undefined : name.slice(cut + op.length)
    const src = this.#flags.u ? propertyClass(name.slice(0, cut), value) : undefined
    if (src === undefined) throw this.#error()
    return { kind: 'class', src: negated ? `[^${src}]` : src, cased: true }
  }

  /* ── classes ────────────────────────────────────────────────────────────── */

  /** A class on its own. `cased`: ignoring case could change it. */
  #class(src: string, cased: boolean): Part {
    const { u, i } = this.#flags
    const fold = u ? (cased ? i : undefined) : false
    const flags = fold === true ? 'vi' : 'v'
    const matches = (cls: string, text: string): boolean => new RegExp(cls, flags).test(text)
    checkSize(src)
    /* Bytes that are not UTF-8 are searched as lone surrogates (`search-file.ts`), and
     * no class may match one. */
    const hasLineFeed = matches(src, '\n')
    if (!hasLineFeed && !matches(src, '\ud800')) return { ...EMPTY, src, fold }
    const rest = `[${src}--[\\n\\u{d800}-\\u{dfff}]]`
    const lineFeed = hasLineFeed && !matches(rest, ASCII_TEXT) && !matches(rest, allCharacters())
    return { ...EMPTY, src: rest, fold, lineFeed }
  }

  #bracket(): Part {
    const { src, cased, depth } = this.#brackets()
    return { ...this.#class(src, cased), depth }
  }

  #brackets(): { src: string; cased: boolean; depth: number } {
    if (++this.#open > MAX_DEPTH) throw this.#error()
    this.#next()
    const negated = this.#here() === '^'
    if (negated) this.#next()

    let items: string[] = []
    let cased = false
    let depth = 0
    const push = (src: string, itemCased: boolean, itemDepth = 0): void => {
      items.push(src)
      cased ||= itemCased
      depth = Math.max(depth, itemDepth)
    }
    const literal = (c: string): void => {
      this.#literal(c)
      push(escapeChar(c), false)
    }
    /* What is on the left of a set operation, and which one. */
    let left: string | undefined
    let op = ''
    const union = (): string => {
      if (items.length > 1) depth += 1
      return items.join('')
    }
    const closeOperation = (): void => {
      const right = `[${union()}]`
      items = []
      if (left === undefined) left = right
      else {
        depth += 1
        left =
          op === '~~' ? `[[${left}--${right}][${right}--${left}]]` : `[${left}${op}${right}]`
        checkSize(left)
      }
    }

    for (; this.#here() === '-'; this.#next()) literal('-')
    if (items.length === 0 && this.#here() === ']') {
      literal(']')
      this.#next()
    }
    for (;;) {
      this.#skipSpace()
      const c = this.#here()
      if (c === ']') break
      if (c === '[') {
        const named = this.#asciiClass()
        if (named !== undefined) push(named, true)
        else {
          const inner = this.#brackets()
          push(inner.src, inner.cased, inner.depth)
        }
      } else if ((c === '&' || c === '-' || c === '~') && this.#peek(1) === c) {
        closeOperation()
        op = c + c
        this.#at += 2
      } else {
        const item = this.#range()
        push(item.src, item.cased)
      }
    }
    this.#at += 1
    this.#open -= 1
    let src: string
    if (left === undefined) src = union()
    else {
      closeOperation()
      src = left
    }
    return { src: `[${negated ? '^' : ''}${src}]`, cased, depth: depth + 1 }
  }

  #range(): { src: string; cased: boolean } {
    const from = this.#classItem()
    this.#skipSpace()
    const next = this.#here() === '-' ? this.#peekPastSpace() : ']'
    if (next === ']' || next === '-') {
      if (from.kind === 'assertion') throw this.#error()
      if (from.kind === 'class') return from
      return this.#members(from, from)
    }
    this.#next()
    const to = this.#classItem()
    if (from.kind !== 'char' || to.kind !== 'char' || code(from.c) > code(to.c)) throw this.#error()
    return this.#members(from, to)
  }

  #classItem(): Primitive {
    const c = this.#here()
    if (c === '\\') return this.#escape()
    this.#at += 1
    return { kind: 'char', c }
  }

  #members(from: Char, to: Char): { src: string; cased: boolean } {
    this.#literal(from.c)
    this.#literal(to.c)
    if (this.#flags.u) return { src: rangeSource(from.c, to.c), cased: true }
    if (to.c > '\x7f') throw this.#error()
    return { src: this.#asciiRange(from.c, to.c), cased: true }
  }

  /** Without `u`. Case is folded here, since JavaScript would also fold `s` and
   *  `k` to `ſ` and the Kelvin sign. */
  #asciiRange(from: string, to: string): string {
    let src = rangeSource(from, to)
    if (!this.#flags.i) return src
    for (const [a, z, shift] of [['A', 'Z', 32], ['a', 'z', -32]] as const) {
      const lo = Math.max(code(from), code(a))
      const hi = Math.min(code(to), code(z))
      if (lo <= hi) src += rangeSource(String.fromCharCode(lo + shift), String.fromCharCode(hi + shift))
    }
    return src
  }

  /** `[:name:]` or `[:^name:]`; `undefined`, not having moved, for anything else. */
  #asciiClass(): string | undefined {
    const text = this.#chars.slice(this.#at, this.#at + 11).join('')
    const [whole, not, name] = /^\[:(\^?)([a-z]+):\]/.exec(text) ?? []
    if (whole === undefined || !Object.hasOwn(ASCII_CLASSES, name as string)) return undefined
    this.#at += whole.length
    const ranges = ASCII_CLASSES[name as string] as readonly string[]
    const src = ranges
      .map((r) =>
        this.#flags.u
          ? rangeSource(r.charAt(0), r.charAt(1))
          : this.#asciiRange(r.charAt(0), r.charAt(1))
      )
      .join('')
    return `[${not}${src}]`
  }
}

type Char = Extract<Primitive, { kind: 'char' }>

const rangeSource = (from: string, to: string): string =>
  from === to ? escapeChar(from) : `${escapeChar(from)}-${escapeChar(to)}`

function checkSize(src: string): void {
  if (src.length + PROPERTY_SIZE * (src.split('\\p{').length - 1) > MAX_SIZE) throw tooBig()
}

const tooBig = (): PatternError =>
  new PatternError('compiled regex exceeds size limit of 1048576')

function wrap(part: Part): string {
  return part.fold === undefined ? part.src : `(?${part.fold ? '' : '-'}i:${part.src})`
}

function combine(parts: readonly Part[], separator: string, extraDepth: number): Part {
  const folds = new Set(parts.map((p) => p.fold).filter((f) => f !== undefined))
  return {
    src: parts.map(folds.size > 1 ? wrap : (p) => p.src).join(separator),
    fold: folds.size === 1 ? [...folds][0] : undefined,
    depth: Math.max(0, ...parts.map((p) => p.depth)) + extraDepth,
    steps: parts.reduce((n, p) => n + p.steps, 1),
    lineFeed: parts.some((p) => p.lineFeed),
  }
}

function concat(items: readonly Item[]): Part {
  const parts = items.filter((i) => i !== FLAGS_ONLY)
  return combine(parts, '', items.length > 1 ? 1 : 0)
}

/** Smart case: a pattern with at least one literal character and no capital
 *  among them ignores case. */
export function compilePattern(pattern: string, extraFlags: string): RegExp {
  /* The brackets are part of the syntax, not decoration: `a)(b` is two groups,
   * and an `(?x)` comment at the end hides the closing one, which is an error. */
  const wrapped = `(?:${pattern})`
  const exact = new Translator(wrapped, false)
  let part = exact.translate()
  if (exact.hasLiteral && !exact.hasUpper) part = new Translator(wrapped, true).translate()
  if (part.lineFeed) throw new PatternError(LINE_FEED_ERROR)
  checkSize(part.src)
  if (part.steps > MAX_STEPS) throw tooBig()
  try {
    const compiled = new RegExp(part.src, extraFlags + (part.fold === true ? 'iv' : 'v'))
    /* V8 compiles at the first use, and only then says that it is too big. */
    compiled.test('')
    return compiled
  } catch {
    throw tooBig()
  }
}

const ASCII_TEXT = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)).join('')

/** Every character that is not ASCII. */
function allCharacters(): string {
  const units = new Uint16Array(2 * 0x11_0000)
  let n = 0
  for (let c = 0x80; c < 0xd800; c++) units[n++] = c
  for (let c = 0xe000; c < 0x1_0000; c++) units[n++] = c
  for (let c = 0; c < 0x10_0000; c++) {
    units[n++] = 0xd800 + (c >> 10)
    units[n++] = 0xdc00 + (c & 0x3ff)
  }
  return Buffer.from(units.buffer, 0, 2 * n).toString('utf16le')
}
