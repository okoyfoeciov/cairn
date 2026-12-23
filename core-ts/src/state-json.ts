/// <reference lib="es2024.string" />
/* The text of `state.json`: a strict reader and a printer.
 *
 * `JSON.parse` does not do here. It takes the last of two equal keys, accepts
 * half a surrogate pair and turns `1e999` into Infinity, so it would half-read a
 * damaged file that has to be kept aside whole; and it cannot tell `2` from
 * `2.0`. `JSON.stringify` prints a whole number without its `.0`, which would
 * change bytes that nobody edited. */

/** A number written with a point or an exponent. A plain `number` in a `Json` is
 *  one written as an integer: a field that counts takes only that. */
export class Float {
  readonly value: number
  constructor(value: number) {
    this.value = value
  }
}

export type Json = null | boolean | string | number | Float | Json[] | Map<string, Json>

/** Lists and objects inside each other, the outermost one included. */
const MAX_DEPTH = 127

/* All sticky. The text is one character per BYTE, so these see raw UTF-8. */
const SPACE = /[ \n\r\t]*/y
const STRING = /"[^"\\\x00-\x1f]*(?:\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4})[^"\\\x00-\x1f]*)*"/y
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y
const WORD = /null|true|false/y

const PLAIN = /^[\x20-\x5b\x5d-\x7e]*$/
const UTF8 = new TextDecoder('utf-8', { fatal: true })

class Reader {
  readonly #text: string
  #at = 0

  constructor(bytes: Uint8Array) {
    this.#text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  }

  fail(): never {
    throw new SyntaxError(`not usable JSON at byte ${this.#at}`)
  }

  /** The character after any whitespace; `''` at the end. */
  peek(): string {
    this.#token(SPACE)
    return this.#text.charAt(this.#at)
  }

  take(char: string): boolean {
    if (this.peek() !== char) return false
    this.#at += 1
    return true
  }

  #token(re: RegExp): string | undefined {
    re.lastIndex = this.#at
    const found = re.exec(this.#text)?.[0]
    if (found !== undefined) this.#at += found.length
    return found
  }

  /** The inside of a list or an object, both brackets included. */
  members(close: ']' | '}', member: () => void): void {
    this.#at += 1
    if (this.take(close)) return
    do member()
    while (this.take(','))
    if (!this.take(close)) this.fail()
  }

  key(): string {
    if (this.peek() !== '"') this.fail()
    const key = this.#string()
    if (!this.take(':')) this.fail()
    return key
  }

  value(depth: number): Json {
    const first = this.peek()
    if (first === '"') return this.#string()
    if (first === '[' || first === '{') {
      if (depth > MAX_DEPTH) this.fail()
      if (first === '[') {
        const list: Json[] = []
        this.members(']', () => list.push(this.value(depth + 1)))
        return list
      }
      const map = new Map<string, Json>()
      this.members('}', () => map.set(this.key(), this.value(depth + 1)))
      return map
    }
    const word = this.#token(WORD)
    if (word !== undefined) return word === 'null' ? null : word === 'true'
    return this.#number()
  }

  #number(): Json {
    const raw = this.#token(NUMBER) ?? this.fail()
    const n = Number(raw)
    if (!Number.isFinite(n)) this.fail()
    return /[.eE]/.test(raw) || Object.is(n, -0) ? new Float(n) : n
  }

  #string(): string {
    const raw = this.#token(STRING) ?? this.fail()
    if (PLAIN.test(raw)) return raw.slice(1, -1)
    const text = JSON.parse(UTF8.decode(Buffer.from(raw, 'latin1'))) as string
    return text.isWellFormed() ? text : this.fail()
  }

  /** Past one value of any depth, checking its syntax only: what a newer version
   *  stores under a key of its own is not this version's to judge. */
  skip(): void {
    const closers: string[] = []
    for (;;) {
      const open = this.peek()
      if (open === '[' || open === '{') {
        this.#at += 1
        const close = open === '[' ? ']' : '}'
        if (!this.take(close)) {
          closers.push(close)
          if (close === '}') this.#skipKey()
          continue
        }
      } else {
        this.#token(STRING) ?? this.#token(WORD) ?? this.#token(NUMBER) ?? this.fail()
      }
      while (closers.length > 0 && !this.take(',')) {
        if (!this.take(closers.pop() as string)) this.fail()
      }
      if (closers.length === 0) return
      if (closers.at(-1) === '}') this.#skipKey()
    }
  }

  #skipKey(): void {
    if (this.peek() !== '"') this.fail()
    this.#token(STRING) ?? this.fail()
    if (!this.take(':')) this.fail()
  }
}

/** The outermost record, by field name; a list is one too, in field order.
 *  Throws for anything that is not exactly one well-formed record: no field may
 *  appear twice, and unknown ones only have to be well-formed. */
export function parseRecord(bytes: Uint8Array, fields: readonly string[]): Map<string, Json> {
  const r = new Reader(bytes)
  const out = new Map<string, Json>()
  const first = r.peek()
  if (first === '{') {
    r.members('}', () => {
      const key = r.key()
      if (!fields.includes(key)) r.skip()
      else if (out.has(key)) r.fail()
      else out.set(key, r.value(2))
    })
  } else if (first === '[') {
    r.members(']', () => out.set(fields[out.size] ?? r.fail(), r.value(2)))
  } else {
    r.fail()
  }
  return r.peek() === '' ? out : r.fail()
}

/** `parseRecord`'s rule for a record inside a parsed value. */
export function asRecord(
  json: Json | undefined,
  fields: readonly string[]
): Map<string, Json> | undefined {
  if (json instanceof Map) return json
  if (!Array.isArray(json) || json.length > fields.length) return undefined
  return new Map(json.map((v, i) => [fields[i] as string, v]))
}

/** A value from the page, in the shape the same field readers take. A property
 *  that is `undefined` counts as absent. Throws for what JSON cannot hold: NaN
 *  and infinities included. */
export function fromPage(value: unknown): Json {
  switch (typeof value) {
    case 'boolean':
      return value
    case 'string':
      return value.toWellFormed()
    case 'number':
      if (!Number.isFinite(value)) break
      return Number.isInteger(value) ? value + 0 : new Float(value)
    case 'object': {
      if (value === null) return null
      if (Array.isArray(value)) return Array.from(value, fromPage)
      const map = new Map<string, Json>()
      for (const [k, v] of Object.entries(value)) {
        /* Half a surrogate pair is in no file's name, so such a key names nothing. */
        if (v !== undefined && k.isWellFormed()) map.set(k, fromPage(v))
      }
      return map
    }
  }
  throw new TypeError(`${String(value)} is not a JSON value`)
}

/** Two-space indentation, no newline at the end. A map prints in its own order. */
export function printJson(value: Json, indent = ''): string {
  if (value instanceof Float) return printFloat(value.value)
  const inner = `${indent}  `
  if (Array.isArray(value)) {
    return block('[', value.map((v) => printJson(v, inner)), ']', indent)
  }
  if (value instanceof Map) {
    const rows = Array.from(value, ([k, v]) => `${JSON.stringify(k)}: ${printJson(v, inner)}`)
    return block('{', rows, '}', indent)
  }
  return JSON.stringify(value)
}

function block(open: string, rows: string[], close: string, indent: string): string {
  if (rows.length === 0) return open + close
  return `${open}\n${indent}  ${rows.join(`,\n${indent}  `)}\n${indent}${close}`
}

/** The shortest digits that read back as the same number, always with a point or
 *  an exponent. */
function printFloat(n: number): string {
  const size = Math.abs(n)
  if (size !== 0 && (size < 1e-5 || size >= 1e16)) return n.toExponential()
  const digits = Object.is(n, -0) ? '-0' : String(n)
  return Number.isInteger(n) ? `${digits}.0` : digits
}
