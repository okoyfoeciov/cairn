/**
 * src/reader-marks.ts
 * Owner: 03.  Spec: CONTRACT.md §0.55 E108 — find in the EPUB reader.
 *
 * The book's searchable text and the marks on it.  Both come from one string
 * per chapter, so a query cannot match in one and vanish in the other.  Where
 * the view scrolls is reader.ts's; this file only paints.
 */

import { chapterText, type ChapterText, type TextRun } from './booktext'
import { findMatches } from './find'

export interface BookMarks {
  /** Read the text of the chapters now in the document. */
  index(): void
  /** The whole book, `\n\n` between chapters; find's offsets index into it. */
  text(): string
  /** Where a book offset falls: its chapter, and how far down that text. */
  locate(at: number): { chapter: number; ratio: number }
  /** Mark every match in the chapter that holds book offset `from`, and
   *  strengthen the one there.  An empty query or a negative offset clears. */
  paint(query: string, caseSensitive: boolean, from: number): void
  /** The first mark of the current match, or null when nothing is painted. */
  current(): HTMLElement | null
  /** Forget the text and the marks. */
  reset(): void
}

/** Index of the last value <= `x` in an ascending list; 0 when there is none. */
export function lastAtOrBefore(sorted: readonly number[], x: number): number {
  let lo = 0
  let hi = sorted.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid]! <= x) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

/** `onSplit` runs before text nodes are split or re-joined: a Range into them
 *  would paint the wrong text. */
export function createBookMarks(content: HTMLElement, onSplit: () => void): BookMarks {
  const doc = content.ownerDocument
  let bookText = ''
  let chapterStarts: number[] = []
  let chapterTexts: ChapterText[] = []
  let paintKey = ''
  let paintGroups: { from: number; marks: HTMLElement[] }[] = []
  let currentMark: HTMLElement | null = null

  /** The search projection is the RENDERED DOM, not the XML text.  Both the
   *  count (`bookText`) and the marks then come from one string with one set of
   *  offsets, so a query cannot match in one and vanish in the other. */
  function buildSearchIndex(): void {
    chapterStarts = []
    chapterTexts = []
    const parts: string[] = []
    let at = 0
    for (const section of content.querySelectorAll<HTMLElement>('.ep-chapter')) {
      const ct = chapterText(section)
      chapterTexts.push(ct)
      chapterStarts.push(at)
      parts.push(ct.text)
      at += ct.text.length + 2
    }
    bookText = parts.join('\n\n')
  }

  function chapterForOffset(at: number): number {
    return lastAtOrBefore(chapterStarts, at)
  }

  function clearMarks(): void {
    currentMark = null
    paintKey = ''
    paintGroups = []
    const marks = content.querySelectorAll<HTMLElement>('mark.cm-find-match')
    if (marks.length > 0) onSplit()
    const split = new Set<Node>()
    for (const mark of marks) {
      if (mark.parentNode) split.add(mark.parentNode)
      const text = doc.createTextNode(mark.textContent)
      try {
        mark.replaceWith(text)
      } catch {
        mark.remove()
      }
    }
    // Text left in pieces is drawn a fraction of a pixel off.
    for (const parent of split) parent.normalize?.()
  }

  /** Wrap one occurrence, one segment per text node.  Segments are processed
   *  right-to-left so earlier offsets stay valid as nodes split. */
  function wrapOccurrence(
    runs: TextRun[],
    from: number,
    to: number
  ): HTMLElement[] {
    const marks: HTMLElement[] = []
    for (let i = runs.length - 1; i >= 0; i--) {
      const run = runs[i]!
      if (run.end <= from) break
      if (run.start >= to) continue
      const node = run.node
      if (!node.parentNode) continue
      const normStart = Math.max(0, from - run.start)
      const normEnd = Math.min(run.map.length, to - run.start)
      if (normEnd <= normStart) continue
      const rawStart = run.map[normStart] ?? node.data.length
      const rawEnd =
        normEnd < run.map.length ? run.map[normEnd]! : node.data.length
      if (rawEnd <= rawStart) continue
      try {
        // Asked before the first split, which shortens `node`.
        const textAfter = rawEnd < node.data.length
        const mid = rawStart === 0 ? node : node.splitText(rawStart)
        if (textAfter) mid.splitText(rawEnd - rawStart)
        const mark = doc.createElement('mark')
        mark.className = 'cm-find-match'
        mid.replaceWith(mark)
        mark.appendChild(mid)
        marks.unshift(mark)
      } catch {
        /* a detached node: the other segments still paint */
      }
    }
    return marks
  }

  /** Paint every match in one chapter with the note viewer's own mark classes,
   *  and strengthen the one at `localFrom` (the FindModel's current match). */
  function paintMarks(
    chapter: number,
    rawQuery: string,
    caseSensitive: boolean,
    localFrom: number
  ): void {
    if (rawQuery === '') {
      clearMarks()
      return
    }
    const key = chapter + '\u0000' + rawQuery + '\u0000' + String(caseSensitive)
    let painted = paintGroups
    if (key !== paintKey) {
      clearMarks()
      onSplit()
      const section =
        content.querySelector<HTMLElement>('[id="ep-chapter-' + chapter + '"]') ??
        content.querySelectorAll<HTMLElement>('.ep-chapter')[chapter] ??
        null
      if (section) {
        // Merge the text the renderer left in pieces, and rebuild THIS
        // chapter's normalized index so its node references are live.
        section.normalize?.()
        chapterTexts[chapter] = chapterText(section)
      }
      const ct = chapterTexts[chapter]
      if (!ct) return
      const found = findMatches(ct.text, rawQuery, caseSensitive).matches
      const groups: HTMLElement[][] = new Array(found.length)
      for (let i = found.length - 1; i >= 0; i--) {
        groups[i] = wrapOccurrence(ct.runs, found[i]!.from, found[i]!.to)
      }
      painted = []
      for (let i = 0; i < groups.length; i++) {
        if (groups[i]!.length > 0) painted.push({ from: found[i]!.from, marks: groups[i]! })
      }
      paintKey = key
      paintGroups = painted
    }
    if (painted.length === 0) return
    for (const group of painted) {
      for (const mark of group.marks) mark.classList.remove('cm-find-current')
    }
    // The model and the paint use the same normalized string, so the exact
    // `from` is normally present.  If a case fold or an edited DOM broke that,
    // take the nearest painted match rather than nothing.
    let pick = painted.find((p) => p.from === localFrom)
    if (!pick) {
      let best = 0
      let distance = Number.MAX_SAFE_INTEGER
      for (let i = 0; i < painted.length; i++) {
        const d = Math.abs(painted[i]!.from - localFrom)
        if (d < distance) {
          distance = d
          best = i
        }
      }
      pick = painted[best]!
    }
    for (const mark of pick!.marks) mark.classList.add('cm-find-current')
    currentMark = pick!.marks[0] ?? null
  }

  return {
    index: buildSearchIndex,
    text: () => bookText,
    locate(at) {
      const chapter = chapterForOffset(at)
      const text = chapterTexts[chapter]?.text ?? ''
      const local = Math.max(0, at - (chapterStarts[chapter] ?? 0))
      return { chapter, ratio: text.length > 0 ? Math.min(1, local / text.length) : 0 }
    },
    paint(query, caseSensitive, from) {
      if (query === '' || from < 0) {
        clearMarks()
        return
      }
      const chapter = chapterForOffset(from)
      paintMarks(chapter, query, caseSensitive, from - (chapterStarts[chapter] ?? 0))
    },
    current: () => currentMark,
    reset() {
      bookText = ''
      chapterStarts = []
      chapterTexts = []
      clearMarks()
    },
  }
}
