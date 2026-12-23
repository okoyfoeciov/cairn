/* The regular expressions of a `/…/` query, read into a tree.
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
 *    ends of the line.
 *
 * One thing is not ripgrep's: with `(?-u)`, `.`, `\W` and `[^x]` still match a
 * character, where there they match one byte of it. So `(?-u)a.b` finds `aéb`. */

import {
  ASCII_WORD,
  BROKEN,
  CARRIAGE_RETURN,
  DIGITS,
  EDGE,
  LINE_FEED,
  SPACES,
  WORD,
  WORDS,
} from './regex-chars.ts'
import type { CharSet, Look } from './regex-chars.ts'
import { propertyClass } from './regex-properties.ts'

/** The message is shown to the person as it is. */
export class PatternError extends Error {}

export const tooBig = (): PatternError =>
  new PatternError('compiled regex exceeds size limit of 1048576')

export type Node =
  | { kind: 'set'; set: CharSet }
  | { kind: 'look'; look: Look }
  /** Without parts it matches the empty text. */
  | { kind: 'sequence'; parts: readonly Node[] }
  /** An earlier one is preferred. */
  | { kind: 'choice'; parts: readonly Node[] }
  | Repeat

export interface Repeat {
  kind: 'repeat'
  body: Node
  min: number
  max: number
  greedy: boolean
}

/** Groups, classes, repetitions, sequences and alternatives inside each other. */
const MAX_DEPTH = 250
const MAX_COUNT = 0xffff_ffff
/** All the classes of a pattern together, as JavaScript, in characters. V8 needs
 *  a while for a large one, and nothing can stop it in the middle. */
const MAX_CLASS_SOURCE = 1 << 15
/** Properties and negations in one class: V8's memory grows with the square of
 *  their number, and with these it is about 30 MB. */
const MAX_LARGE_SETS = 1 << 8
const LARGE_SET = /\\p\{|\[\^/g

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

interface Part {
  node: Node
  depth: number
  /** It never takes a character. */
  empty: boolean
  /** It can only match with a line feed. */
  lineFeed: boolean
}

/** What a repetition cannot apply to. */
const FLAGS_ONLY = Symbol('(?flags)')
type Item = Part | typeof FLAGS_ONLY

type Primitive =
  | { kind: 'char'; c: string }
  | { kind: 'class'; src: string }
  | { kind: 'assertion'; look: Look }

type Char = Extract<Primitive, { kind: 'char' }>

/** The inside of a class. */
interface Members {
  src: string
  /** Has the line feed and nothing else. */
  lineFeed: boolean
}

const EMPTY: Part = {
  node: { kind: 'sequence', parts: [] },
  depth: 0,
  empty: true,
  lineFeed: false,
}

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

/* ── assertions ───────────────────────────────────────────────────────────── */

const isEdge = (side: number): boolean => (side & EDGE) !== 0

const LINE_START: Look = (before) => isEdge(before)
const LINE_END: Look = (_, after) => isEdge(after)
/* With `R` there is no end between a `\r` and its `\n`. */
const betweenCrLf: Look = (before, after) =>
  before === CARRIAGE_RETURN && (after & LINE_FEED) !== 0
const CRLF_START: Look = (before, after) =>
  isEdge(before) || (before === CARRIAGE_RETURN && !betweenCrLf(before, after))
const CRLF_END: Look = (before, after) =>
  after === CARRIAGE_RETURN || (isEdge(after) && !betweenCrLf(before, after))

/** `word` is the side of a word character. Next to `broken` the ones that ask
 *  for something that is NOT a word character do not hold. */
function wordLooks(word: number, broken: number) {
  const isWord = (side: number): boolean => (side & word) !== 0
  const isOther = (side: number): boolean => (side & (word | broken)) === 0
  const looks: Record<'start' | 'end' | 'either' | 'neither' | 'startHalf' | 'endHalf', Look> = {
    start: (before, after) => !isWord(before) && isWord(after),
    end: (before, after) => isWord(before) && !isWord(after),
    either: (before, after) => isWord(before) !== isWord(after),
    neither: (before, after) =>
      (isWord(before) && isWord(after)) || (isOther(before) && isOther(after)),
    startHalf: (before) => isOther(before),
    endHalf: (_, after) => isOther(after),
  }
  return looks
}
const UNICODE_LOOKS = wordLooks(WORD, BROKEN)
const ASCII_LOOKS = wordLooks(ASCII_WORD, 0)

/* ── characters ───────────────────────────────────────────────────────────── */

const isSpace = (c: string): boolean => /^\p{White_Space}$/u.test(c)
const isUpper = (c: string): boolean => /^\p{Uppercase}$/u.test(c)
const isHex = (c: string): boolean => /^[0-9a-fA-F]$/.test(c)
const code = (c: string): number => c.codePointAt(0) as number

/** Safe anywhere in a `v` class. */
function escapeChar(c: string): string {
  return /^[0-9A-Za-z]$/.test(c) ? c : `\\u{${code(c).toString(16)}}`
}

const rangeSource = (from: string, to: string): string =>
  from === to ? escapeChar(from) : `${escapeChar(from)}-${escapeChar(to)}`

/** One character that stands for itself. */
export function literal(c: string, ignoreCase: boolean): Node {
  const src = escapeChar(c)
  const cased = c.toLowerCase() !== c || c.toUpperCase() !== c
  const set = ignoreCase && cased ? { src, ignoreCase } : { src, ignoreCase: false, only: code(c) }
  return { kind: 'set', set }
}

/* ── the parser ───────────────────────────────────────────────────────────── */

class Parser {
  readonly #chars: string[]
  #at = 0
  #flags: Flags
  #open = 0
  #classSource = 0
  readonly #names = new Set<string>()
  hasLiteral = false
  hasUpper = false

  constructor(pattern: string, ignoreCase: boolean) {
    this.#chars = Array.from(pattern)
    this.#flags = { i: ignoreCase, m: false, s: false, U: false, u: true, R: false, x: false }
  }

  parse(): Part {
    const part = this.#alternation()
    if (!this.#eof() || part.depth > MAX_DEPTH) throw this.#error()
    return part
  }

  #error(): PatternError {
    return new PatternError('regex parse error:')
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
          branches.push(sequence(items))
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
    branches.push(sequence(items))
    return combine('choice', branches, branches.length > 1 ? 1 : 0)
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
    return { ...inner, depth: inner.depth + 1 }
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
    /* More rounds of nothing add nothing, and there may be billions of them. */
    if (body.empty) {
      min = Math.min(min, 1)
      max = Math.min(max, 1)
    }
    if (max === 0) return { ...EMPTY, depth }
    const greedy = lazy === this.#flags.U
    return { ...body, node: { kind: 'repeat', body: body.node, min, max, greedy }, depth }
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
    const { m, s, R } = this.#flags
    if (c === '\\') {
      const p = this.#escape()
      if (p.kind === 'char') return this.#char(p.c)
      return p.kind === 'class' ? this.#set({ src: p.src, lineFeed: false }) : assertion(p.look)
    }
    this.#at += 1
    switch (c) {
      case '^':
        return assertion(m && R ? CRLF_START : LINE_START)
      case '$':
        return assertion(m && R ? CRLF_END : LINE_END)
      case '.':
        return this.#set({ src: R && !s ? '^\\r' : '^', lineFeed: false })
      default:
        return this.#char(c)
    }
  }

  #char(c: string): Part {
    this.#noteLiteral(c)
    const { u, i } = this.#flags
    const lineFeed = c === '\n'
    if (!u && c <= '\x7f') return this.#set({ src: this.#asciiRange(c, c), lineFeed })
    return { ...EMPTY, node: literal(c, u && i), empty: false, lineFeed }
  }

  /** Smart case looks at the literals only: the `S` of `\S` is not a capital. */
  #noteLiteral(c: string): void {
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
    const named = lower === 'd' ? DIGITS : lower === 's' ? SPACES : lower === 'w' ? WORDS : undefined
    if (named !== undefined) {
      const src = this.#flags.u ? named.unicode : named.ascii
      return { kind: 'class', src: c === lower ? src : `[^${src}]` }
    }
    const special = ESCAPES[c]
    if (special !== undefined) return { kind: 'char', c: special }
    if (/^[\0-\x7f]$/.test(c) && !/^[0-9A-Za-z<>]$/.test(c)) return { kind: 'char', c }
    return { kind: 'assertion', look: this.#look(c) }
  }

  #look(c: string): Look {
    const word = this.#flags.u ? UNICODE_LOOKS : ASCII_LOOKS
    switch (c) {
      case 'A':
        return LINE_START
      case 'z':
        return LINE_END
      case '<':
        return word.start
      case '>':
        return word.end
      case 'B':
        return word.neither
      case 'b':
        switch (this.#peek() === '{' ? this.#boundaryName() : undefined) {
          case undefined:
            return word.either
          case 'start':
            return word.start
          case 'end':
            return word.end
          case 'start-half':
            return word.startHalf
          case 'end-half':
            return word.endHalf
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
    return { kind: 'class', src: negated ? `[^${src}]` : src }
  }

  /* ── classes ────────────────────────────────────────────────────────────── */

  #countSource(src: string): void {
    this.#classSource += src.length
    if (this.#classSource > MAX_CLASS_SOURCE) throw tooBig()
  }

  /** Without `u`, case has been ignored already where the class was written. */
  #set({ src, lineFeed }: Members): Part {
    this.#countSource(src)
    if ((src.match(LARGE_SET)?.length ?? 0) > MAX_LARGE_SETS) throw tooBig()
    const set = { src, ignoreCase: this.#flags.u && this.#flags.i }
    return { ...EMPTY, node: { kind: 'set', set }, empty: false, lineFeed }
  }

  #bracket(): Part {
    const { depth, ...members } = this.#brackets()
    return { ...this.#set(members), depth }
  }

  #brackets(): Members & { depth: number } {
    if (++this.#open > MAX_DEPTH) throw this.#error()
    this.#next()
    const negated = this.#here() === '^'
    if (negated) this.#next()

    let items: Members[] = []
    let depth = 0
    const addChar = (c: string): void => {
      this.#noteLiteral(c)
      items.push({ src: escapeChar(c), lineFeed: false })
    }
    /* What is on the left of a set operation, and which one. */
    let left: string | undefined
    let op = ''
    const union = (): string => {
      if (items.length > 1) depth += 1
      return items.map((item) => item.src).join('')
    }
    const closeOperation = (): void => {
      const right = `[${union()}]`
      items = []
      if (left === undefined) left = right
      else {
        depth += 1
        /* JavaScript has no `~~`, so both sides are written twice. */
        if (op === '~~') left = `[[${left}--${right}][${right}--${left}]]`
        else left = `[${left}${op}${right}]`
        this.#countSource(left)
      }
    }

    for (; this.#here() === '-'; this.#next()) addChar('-')
    if (items.length === 0 && this.#here() === ']') {
      addChar(']')
      this.#next()
    }
    for (;;) {
      this.#skipSpace()
      const c = this.#here()
      if (c === ']') break
      if (c === '[') {
        const named = this.#asciiClass()
        if (named !== undefined) items.push(named)
        else {
          const inner = this.#brackets()
          items.push(inner)
          depth = Math.max(depth, inner.depth)
        }
      } else if ((c === '&' || c === '-' || c === '~') && this.#peek(1) === c) {
        closeOperation()
        op = c + c
        this.#at += 2
      } else items.push(this.#range())
    }
    this.#at += 1
    this.#open -= 1
    /* Said of plain lists only: what an operation leaves is not worked out. */
    const lineFeed = left === undefined && !negated && items.every((item) => item.lineFeed)
    if (left !== undefined) closeOperation()
    const src = left ?? union()
    return { src: `[${negated ? '^' : ''}${src}]`, lineFeed, depth: depth + 1 }
  }

  #range(): Members {
    const from = this.#classItem()
    this.#skipSpace()
    const next = this.#here() === '-' ? this.#peekPastSpace() : ']'
    if (next === ']' || next === '-') {
      if (from.kind === 'assertion') throw this.#error()
      if (from.kind === 'class') return { src: from.src, lineFeed: false }
      return this.#between(from, from)
    }
    this.#next()
    const to = this.#classItem()
    if (from.kind !== 'char' || to.kind !== 'char' || code(from.c) > code(to.c)) throw this.#error()
    return this.#between(from, to)
  }

  #classItem(): Primitive {
    const c = this.#here()
    if (c === '\\') return this.#escape()
    this.#at += 1
    return { kind: 'char', c }
  }

  #between(from: Char, to: Char): Members {
    this.#noteLiteral(from.c)
    this.#noteLiteral(to.c)
    const lineFeed = from.c === '\n' && to.c === '\n'
    const src = this.#flags.u ? rangeSource(from.c, to.c) : this.#asciiRange(from.c, to.c)
    return { src, lineFeed }
  }

  /** Without `u`. Case is folded here, since JavaScript would also fold `s` and
   *  `k` to `ſ` and the Kelvin sign. */
  #asciiRange(from: string, to: string): string {
    if (to > '\x7f') throw this.#error()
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
  #asciiClass(): Members | undefined {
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
    return { src: `[${not}${src}]`, lineFeed: false }
  }
}

/* ── putting parts together ───────────────────────────────────────────────── */

const assertion = (look: Look): Part => ({ ...EMPTY, node: { kind: 'look', look } })

const isCharacter = ({ node, lineFeed }: Part): boolean =>
  node.kind === 'set' && (node.set.only !== undefined || lineFeed)

function combine(kind: 'sequence' | 'choice', parts: readonly Part[], extraDepth: number): Part {
  const only = parts.length === 1 ? parts[0] : undefined
  /* `\r|\n` is a class, and a class only loses the line feed. */
  const isClass = kind === 'choice' && parts.every(isCharacter)
  return {
    node: only?.node ?? { kind, parts: parts.map((p) => p.node) },
    depth: parts.reduce((deepest, p) => Math.max(deepest, p.depth), 0) + extraDepth,
    empty: parts.every((p) => p.empty),
    lineFeed: isClass ? parts.every((p) => p.lineFeed) : parts.some((p) => p.lineFeed),
  }
}

const sequence = (items: readonly Item[]): Part =>
  combine('sequence', items.filter((i) => i !== FLAGS_ONLY), items.length > 1 ? 1 : 0)

/** Smart case: a pattern with at least one literal character and no capital
 *  among them ignores case. */
export function parsePattern(pattern: string): Node {
  /* The brackets are part of the syntax, not decoration: `a)(b` is two groups,
   * and an `(?x)` comment at the end hides the closing one, which is an error. */
  const wrapped = `(?:${pattern})`
  const exact = new Parser(wrapped, false)
  let part = exact.parse()
  if (exact.hasLiteral && !exact.hasUpper) part = new Parser(wrapped, true).parse()
  if (part.lineFeed) throw new PatternError('the literal "\\n" is not allowed in a regex')
  return part.node
}
