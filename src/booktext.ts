/**
 * src/booktext.ts
 * Owner: 03.  Spec: CONTRACT.md §0.55 E108 and §0.56 E109.
 *
 * A rendered chapter as one string, and the way back from an offset in it to
 * the DOM.  Find and the word pick both read this one, so neither has its own
 * idea of where a word or a block ends.  Reads the DOM, never writes it.
 */

/** Block-level elements for the paint run builder.  Text inside the same block
 *  is one continuous inline run even if spans split it. */
export const BLOCK_FLOW = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
])

/** A position inside one of the book's text nodes. */
export interface TextPoint {
  node: Text
  offset: number
}

export interface TextSpan {
  start: TextPoint
  end: TextPoint
}

export interface ChapterText {
  text: string
  runs: TextRun[]
}

export interface TextRun {
  node: Text
  /** Offset of this run's first normalized character in the chapter text. */
  start: number
  end: number
  /** normalized-local index -> raw index in `node.data`. */
  map: number[]
}

/** Normalize a section exactly the way the reader will search it: collapse
 *  whitespace, insert a non-searchable separator at block boundaries and
 *  `<br>`, and keep a map from every normalized character back to its text
 *  node offset.  The chapter string and the paint ranges are the same bytes. */
export function chapterText(section: HTMLElement): ChapterText {
  let text = ''
  const runs: TextRun[] = []
  const sep = (): void => {
    if (text.length > 0 && !text.endsWith('\n')) text += '\n'
  }
  const add = (node: Text): void => {
    const raw = node.data
    if (raw === '') return
    let norm = ''
    const map: number[] = []
    let i = 0
    while (i < raw.length) {
      if (/\s/.test(raw[i]!)) {
        const at = i
        while (i < raw.length && /\s/.test(raw[i]!)) i++
        norm += ' '
        map.push(at)
      } else {
        norm += raw[i]
        map.push(i)
        i++
      }
    }
    if (norm === '') return
    const at = text.length
    text += norm
    runs.push({ node, start: at, end: text.length, map })
  }
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) add(child as Text)
      else if (child.nodeType === 1) {
        const el = child as Element
        const tag = el.tagName.toLowerCase()
        if (tag === 'br') {
          sep()
          continue
        }
        const block = BLOCK_FLOW.has(tag)
        if (block) sep()
        walk(el)
        if (block) sep()
      }
    }
  }
  walk(section)
  let lead = 0
  while (lead < text.length && text[lead] === '\n') lead++
  if (lead > 0) {
    text = text.slice(lead)
    for (const run of runs) {
      run.start -= lead
      run.end -= lead
    }
  }
  while (text.endsWith('\n')) text = text.slice(0, -1)
  return { text, runs }
}

/** `ct.text` with every character inside a `selector` element made a space.
 *  Same length, so the runs' offsets still hold. */
export function blankOut(ct: ChapterText, selector: string): string {
  let out = ''
  let at = 0
  for (const run of ct.runs) {
    if (!run.node.parentElement?.closest(selector)) continue
    out += ct.text.slice(at, run.start) + ' '.repeat(run.end - run.start)
    at = run.end
  }
  return out + ct.text.slice(at)
}

/** Normalized offset of raw offset `raw` in `run`: the last character that
 *  starts at or before it. */
export function runIndex(run: TextRun, raw: number): number {
  let k = 0
  while (k + 1 < run.map.length && run.map[k + 1]! <= raw) k++
  return run.start + k
}

/** The DOM endpoints of `[from, to)` in a chapterText string. */
export function spanOf(runs: TextRun[], from: number, to: number): TextSpan | null {
  const a = runs.find((r) => r.start <= from && from < r.end)
  const b = runs.find((r) => r.start < to && to <= r.end)
  const start = a?.map[from - a.start]
  const last = b?.map[to - 1 - b.start]
  if (!a || !b || start === undefined || last === undefined) return null
  return { start: { node: a.node, offset: start }, end: { node: b.node, offset: last + 1 } }
}
