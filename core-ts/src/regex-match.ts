/* The two questions a search has: which lines match, and what to mark on them. */

import { Finder } from './regex-find.ts'
import { Machine } from './regex-machine.ts'
import type { Places } from './regex-machine.ts'
import type { Program } from './regex-program.ts'

const LF = 0x0a

/** A line of a text, without its line feed. */
export interface Line {
  start: number
  end: number
}

export class Matcher {
  readonly #machine: Machine
  readonly #exact: Finder
  /** Where counts can make the exact one slow, this sorts out most lines first. */
  readonly #loose: Finder | undefined
  /** Kept for all matches: threads that allocate arrays wait for each other in
   *  Electron. */
  readonly #places: Places
  readonly #next: Places

  /** Throws `Stopped` from its methods, soon after `stopped` says so. */
  constructor(program: Program, stopped: () => boolean) {
    this.#machine = new Machine(program, stopped)
    this.#exact = new Finder(this.#machine)
    this.#loose = program.loose && new Finder(new Machine(program.loose, stopped))
    this.#places = this.#machine.newPlaces()
    this.#next = this.#machine.newPlaces()
  }

  /** The first line of UTF-8 text that has a match. `from` is the start of a line. */
  nextLine(bytes: Buffer, from: number): Line | undefined {
    const finder = this.#loose ?? this.#exact
    for (let next = from; next < bytes.length; ) {
      const at = finder.find(bytes, next, bytes.length)
      if (at < 0) return undefined
      const line = lineAt(bytes, at)
      /* After the last line feed there is no line. */
      if (line.start === bytes.length) return undefined
      if (finder === this.#exact || this.isOn(bytes, line)) return line
      next = line.end + 1
    }
    return undefined
  }

  isOn(bytes: Buffer, { start, end }: Line): boolean {
    return this.#exact.find(bytes, start, end) >= 0
  }

  /** The first `limit` matches on one line, as UTF-16 offsets. */
  ranges(text: string, limit: number): [number, number][] {
    const found: [number, number][] = []
    let from = 0
    let lastEnd = -1
    while (found.length < limit && from <= text.length) {
      const match = this.#first(text, from)
      if (match === undefined) break
      const [start, end] = match
      if (start === end && end === lastEnd) {
        /* An empty match right behind the last one does not count. */
        from += (text.codePointAt(from) ?? 0) > 0xffff ? 2 : 1
        continue
      }
      found.push(match)
      from = end
      lastEnd = end
    }
    return found
  }

  /** The first match that starts at `from` or later. */
  #first(text: string, from: number): [number, number] | undefined {
    const machine = this.#machine
    const { alphabet } = machine
    const kindBefore = from === 0 ? alphabet.end : alphabet.kindOf(codeBefore(text, from))
    let before = alphabet.sides[kindBefore] as number
    let places = this.#places
    let next = this.#next
    places.count = 0
    next.count = 0
    let found: [number, number] | undefined
    for (let at = from; ; ) {
      /* The leftmost match wins, so a later start is only for want of one. */
      if (found === undefined) places.add(machine.start, at)
      const code = text.codePointAt(at)
      const kind = code === undefined ? alphabet.end : alphabet.kindOf(code)
      machine.nextCharacter()
      for (let i = 0; i < places.count; i++) {
        const start = places.starts[i] as number
        if (machine.follow(places.steps[i] as number, start, before, kind, next)) {
          found = [start, at]
          break
        }
      }
      if (code === undefined || (found !== undefined && next.count === 0)) return found
      ;[places, next] = [next, places]
      next.count = 0
      before = alphabet.sides[kind] as number
      at += code > 0xffff ? 2 : 1
    }
  }
}

function codeBefore(text: string, at: number): number {
  const unit = text.charCodeAt(at - 1)
  const isLow = unit >= 0xdc00 && unit <= 0xdfff
  return isLow && at > 1 ? (text.codePointAt(at - 2) as number) : unit
}

function lineAt(bytes: Buffer, at: number): Line {
  const start = at === 0 ? 0 : bytes.lastIndexOf(LF, at - 1) + 1
  const lf = bytes.indexOf(LF, at)
  return { start, end: lf < 0 ? bytes.length : lf }
}
