/* Which lines have a match is all that most of a vault is asked, and for that it
 * does not matter how the machine got to where it is. So the steps it is at are
 * one state, what a character does to a state is worked out once, and after that
 * a character costs one look into a table. */

import type { Machine, Places } from './regex-machine.ts'

/* A cell says where the row of the next state starts, or one of these. */
export const UNKNOWN = 0
export const MATCH = -1

/** Cells and steps of all the states together. When it is not enough, the states
 *  are forgotten and worked out again as they are needed. */
const MAX_SIZE = 1 << 18
const FIRST_WIDTH = 32

interface State {
  steps: Uint32Array
  /** What an assertion sees in front of the next character. */
  before: number
}

export class StateTable {
  /** `cells[row + kind]`. Another array after some calls. */
  cells = new Int32Array(0)
  readonly #machine: Machine
  readonly #out: Places
  /** Of a row: more than there are kinds of characters, so the next new one has
   *  a cell too. */
  #width = 0
  #states: State[] = []
  #rows = new Map<string, number>()
  #size = 0

  constructor(machine: Machine) {
    this.#machine = machine
    this.#out = machine.newPlaces()
    this.#forget(FIRST_WIDTH)
  }

  /** The row of the state at the start of a line. No row from before means
   *  anything afterwards. */
  start(): number {
    this.#fitKinds()
    return this.#lineStart
  }

  /** Fills in `cells[row + kind]` and returns it. `row` means nothing afterwards. */
  advance(row: number, kind: number): number {
    const state = this.#states[row / this.#width] as State
    this.#fitKinds()
    const next = this.#after(state, kind)
    if (this.#states[row / this.#width] === state) this.cells[row + kind] = next
    return next
  }

  /** The second row, because the start of the first is `UNKNOWN`. */
  get #lineStart(): number {
    return this.#width
  }

  /** The alphabet grows with the text, also where the table is not used. */
  #fitKinds(): void {
    let width = this.#width
    while (width <= this.#machine.alphabet.members.length) width *= 2
    if (width !== this.#width) this.#forget(width)
  }

  #forget(width: number): void {
    this.#width = width
    this.cells = new Int32Array(Math.max(MAX_SIZE, 3 * width))
    const { sides, end } = this.#machine.alphabet
    const lineStart = { steps: new Uint32Array(), before: sides[end] as number }
    this.#states = [lineStart, lineStart]
    this.#rows = new Map()
    this.#size = 2 * width
  }

  #after({ steps, before }: State, kind: number): number {
    const machine = this.#machine
    const out = this.#out
    out.count = 0
    machine.nextCharacter()
    for (const step of steps) if (machine.follow(step, 0, before, kind, out)) return MATCH
    /* A match may start at every character. */
    if (machine.follow(machine.start, 0, before, kind, out)) return MATCH
    const { lineFeed, end, sides } = machine.alphabet
    if (kind === lineFeed || kind === end) return this.#lineStart
    return this.#rowOf(out.steps.slice(0, out.count), sides[kind] as number)
  }

  #rowOf(steps: Uint32Array, before: number): number {
    const key = `${before}:${Buffer.from(steps.buffer).toString('latin1')}`
    const known = this.#rows.get(key)
    if (known !== undefined) return known
    const size = this.#width + steps.length
    if (this.#size + size > this.cells.length) this.#forget(this.#width)
    this.#size += size
    const row = (this.#states.push({ steps, before }) - 1) * this.#width
    this.#rows.set(key, row)
    return row
  }
}
