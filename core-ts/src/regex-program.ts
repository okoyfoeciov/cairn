/* A pattern as the steps of a machine that is in many places at once. Every
 * repetition is written out, so a step is only ever `take a character`, `check an
 * assertion` or `go on in two places`, and the time a line needs grows with its
 * length and never faster. */

import type { CharSet, Look } from './regex-chars.ts'
import { tooBig } from './regex.ts'
import type { Node, Repeat } from './regex.ts'

export type Step =
  | { kind: 'match' }
  /** Takes one character of `sets[set]`. */
  | { kind: 'take'; set: number; next: number }
  | { kind: 'look'; look: Look; next: number }
  /** What `first` finds is preferred. */
  | { kind: 'split'; first: number; second: number }

export interface Program {
  steps: readonly Step[]
  start: number
  sets: readonly CharSet[]
  /** The same without its counts: it has a match on every line that this one has a
   *  match on, and maybe on some more. */
  loose?: Program
}

/** Each one can cost time at every character of every note. */
const MAX_STEPS = 1 << 15

/** Throws `PatternError`. */
export function compile(node: Node): Program {
  const size = stepCount(node)
  if (size > MAX_STEPS) throw tooBig()
  const loose = withoutCounts(node)
  const program = assemble(node)
  return stepCount(loose) < size ? { ...program, loose: assemble(loose) } : program
}

function assemble(node: Node): Program {
  const compiler = new Compiler()
  const match = compiler.add({ kind: 'match' })
  const start = compiler.compile(node, match)
  return { steps: compiler.steps, start, sets: compiler.sets }
}

/** `.{20,200}` becomes `.+`, which is one step. The machine can be at any selection
 *  of 200 steps, so in a long line nearly every character leads to a new state,
 *  and the state table is of no use. */
function withoutCounts(node: Node): Node {
  switch (node.kind) {
    case 'set':
    case 'look':
      return node
    case 'sequence':
    case 'choice':
      return { ...node, parts: node.parts.map(withoutCounts) }
    case 'repeat': {
      const { min, max } = node
      const body = withoutCounts(node.body)
      return { ...node, body, min: Math.min(min, 1), max: max > 1 ? Infinity : max }
    }
  }
}

function stepCount(node: Node): number {
  switch (node.kind) {
    case 'set':
    case 'look':
      return 1
    case 'sequence':
      return node.parts.reduce((n, part) => n + stepCount(part), 0)
    case 'choice':
      return node.parts.reduce((n, part) => n + stepCount(part) + 1, -1)
    case 'repeat': {
      const { min, max } = node
      const [copies, splits] = max === Infinity ? [Math.max(min, 1), 2] : [max, max - min]
      return copies * stepCount(node.body) + splits
    }
  }
}

function canBeEmpty(node: Node): boolean {
  switch (node.kind) {
    case 'set':
      return false
    case 'look':
      return true
    case 'sequence':
      return node.parts.every(canBeEmpty)
    case 'choice':
      return node.parts.some(canBeEmpty)
    case 'repeat':
      return node.min === 0 || canBeEmpty(node.body)
  }
}

class Compiler {
  readonly steps: Step[] = []
  readonly sets: CharSet[] = []
  readonly #setIndex = new Map<string, number>()

  add(step: Step): number {
    return this.steps.push(step) - 1
  }

  /** From the end to the start: `next` is what follows `node`. */
  compile(node: Node, next: number): number {
    switch (node.kind) {
      case 'set':
        return this.add({ kind: 'take', set: this.#indexOf(node.set), next })
      case 'look':
        return this.add({ kind: 'look', look: node.look, next })
      case 'sequence':
        return node.parts.reduceRight((after, part) => this.compile(part, after), next)
      case 'choice':
        return node.parts
          .map((part) => this.compile(part, next))
          .reduceRight((second, first) => this.add({ kind: 'split', first, second }))
      case 'repeat':
        return this.#repeat(node, next)
    }
  }

  #repeat({ body, min, max, greedy }: Repeat, next: number): number {
    const again = (round: number): Step =>
      greedy
        ? { kind: 'split', first: round, second: next }
        : { kind: 'split', first: next, second: round }
    let start = next
    let copies = min
    if (max === Infinity) {
      const loop = this.add({ kind: 'match' })
      start = this.compile(body, loop)
      this.steps[loop] = again(start)
      /* A first round that takes nothing leads to the loop. If it had also started
       * there, that would count as visited and end this way. */
      if (min === 0) start = canBeEmpty(body) ? this.add(again(start)) : loop
      copies = min - 1
    } else {
      for (let i = min; i < max; i++) start = this.add(again(this.compile(body, start)))
    }
    for (; copies > 0; copies--) start = this.compile(body, start)
    return start
  }

  #indexOf(set: CharSet): number {
    const key = `${set.ignoreCase ? 'i' : ''}:${set.src}`
    let index = this.#setIndex.get(key)
    if (index === undefined) {
      index = this.sets.push(set) - 1
      this.#setIndex.set(key, index)
    }
    return index
  }
}
