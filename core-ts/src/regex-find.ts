/* Goes over a text of many lines to the first match. It learns where that ends
 * and not where it starts, which is enough to tell the line. */

import type { Machine } from './regex-machine.ts'
import { MATCH, StateTable } from './regex-table.ts'

export class Finder {
  readonly #machine: Machine
  readonly #table: StateTable

  constructor(machine: Machine) {
    this.#machine = machine
    this.#table = new StateTable(machine)
  }

  /** A byte on the first line of UTF-8 text that has a match, or its line feed,
   *  or `to`; -1 when there is none. `from` is the start of a line. */
  find(bytes: Uint8Array, from: number, to: number): number {
    this.#machine.checkStopped()
    const { alphabet } = this.#machine
    const { kinds, end } = alphabet
    const table = this.#table
    let row = table.start()
    let { cells } = table
    for (let at = from; at < to; ) {
      /* Nearly every character is done by this loop, which calls nothing. */
      while (at < to) {
        const byte = bytes[at] as number
        if (byte >= 0x80) break
        const next = cells[row + (kinds[byte] as number)] as number
        if (next <= 0) break
        /* Not `row = next`: then the processor waits for the table each time. */
        if (next !== row) row = next
        at += 1
      }
      if (at === to) break
      const code = decode(bytes, at)
      const kind = code < 0 ? alphabet.broken : alphabet.kindOf(code)
      const next = cells[row + kind] || table.advance(row, kind)
      if (next === MATCH) return at
      cells = table.cells
      row = next
      at += sizeOf(code)
    }
    return (cells[row + end] || table.advance(row, end)) === MATCH ? to : -1
  }
}

/* ── UTF-8 ────────────────────────────────────────────────────────────────── */

/** The character that starts at `at`; -1 for a byte that belongs to none. */
function decode(bytes: Uint8Array, at: number): number {
  const lead = bytes[at] as number
  if (lead < 0x80) return lead
  const low = (offset: number): number => {
    const byte = bytes[at + offset] ?? 0
    return (byte & 0xc0) === 0x80 ? byte & 0x3f : -1
  }
  const b1 = low(1)
  if (b1 < 0 || lead < 0xc2 || lead > 0xf4) return -1
  if (lead < 0xe0) return ((lead & 0x1f) << 6) | b1
  const b2 = low(2)
  if (b2 < 0) return -1
  if (lead < 0xf0) {
    const code = ((lead & 0xf) << 12) | (b1 << 6) | b2
    return code < 0x800 || (code >= 0xd800 && code <= 0xdfff) ? -1 : code
  }
  const b3 = low(3)
  const code = ((lead & 7) << 18) | (b1 << 12) | (b2 << 6) | b3
  return b3 < 0 || code < 0x1_0000 || code > 0x10_ffff ? -1 : code
}

/** Bytes of what `decode` has found. */
function sizeOf(code: number): number {
  if (code < 0x80) return 1
  return code < 0x800 ? 2 : code < 0x1_0000 ? 3 : 4
}
