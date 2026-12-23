/* A program (`regex-program.ts`) run on text: the machine is at many steps at
 * once and goes over every character one time, so it needs the length of the text
 * times the size of the pattern at most, whatever the two are. */

import { Alphabet } from './regex-chars.ts'
import type { Program, Step } from './regex-program.ts'

/** Thrown out of the middle of a search that nobody waits for any more. */
export class Stopped extends Error {}

/** The steps that the machine is at, the preferred ones first. */
export class Places {
  readonly steps: Uint32Array
  /** Where in the text the match of each one started. */
  readonly starts: Uint32Array
  count = 0

  constructor(max: number) {
    this.steps = new Uint32Array(max)
    this.starts = new Uint32Array(max)
  }

  add(step: number, start: number): void {
    this.steps[this.count] = step
    this.starts[this.count] = start
    this.count += 1
  }
}

/** Steps between two looks at `stopped`. They take about a millisecond. */
const STEPS_PER_LOOK = 1 << 14

export class Machine {
  readonly alphabet: Alphabet
  readonly start: number
  readonly #steps: readonly Step[]
  readonly #stopped: () => boolean
  #stepsSinceLook = 0
  /** The character that each step was last used for, by its number. */
  readonly #usedFor: Uint32Array
  #character = 0
  readonly #todo: Uint32Array

  constructor({ steps, start, sets }: Program, stopped: () => boolean) {
    this.alphabet = new Alphabet(sets, steps.some((step) => step.kind === 'look'))
    this.start = start
    this.#steps = steps
    this.#stopped = stopped
    this.#usedFor = new Uint32Array(steps.length)
    /* A step is used once for a character, and adds two at most. */
    this.#todo = new Uint32Array(2 * steps.length + 1)
  }

  newPlaces(): Places {
    return new Places(this.#steps.length + 1)
  }

  checkStopped(): void {
    if (this.#stopped()) throw new Stopped()
  }

  /** Comes before the `follow` calls for one character. */
  nextCharacter(): void {
    this.#character += 1
    if (this.#stepsSinceLook < STEPS_PER_LOOK) return
    this.#stepsSinceLook = 0
    this.checkStopped()
  }

  /** Goes on from `step` over a character of `kind`, and adds the steps after it
   *  to `out`. `before` is what an assertion sees on the other side. True when the
   *  pattern ends in front of the character: the steps not tried yet are not
   *  preferred to that. */
  follow(step: number, start: number, before: number, kind: number, out: Places): boolean {
    const members = this.alphabet.members[kind] as Set<number>
    const after = this.alphabet.sides[kind] as number
    const todo = this.#todo
    let left = 0
    todo[left++] = step
    while (left > 0) {
      const at = todo[--left] as number
      if (this.#usedFor[at] === this.#character) continue
      this.#usedFor[at] = this.#character
      this.#stepsSinceLook += 1
      const here = this.#steps[at] as Step
      switch (here.kind) {
        case 'match':
          return true
        case 'take':
          if (members.has(here.set)) out.add(here.next, start)
          break
        case 'look':
          if (here.look(before, after)) todo[left++] = here.next
          break
        case 'split':
          todo[left++] = here.second
          todo[left++] = here.first
      }
    }
    return false
  }
}
