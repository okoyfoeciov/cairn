/**
 * src/reader.ts
 * Owner: 03.  Spec: CONTRACT.md §0.55 E108 — the EPUB reader surface.
 *
 * THE TAKEOVER SHAPE IS MEMOIR'S, not a second editor.  This module mounts one
 * `#reader` host beside `#ed` inside `main.editor` and toggles `.is-reader` on
 * the pane, which hides the CodeMirror host while the book is up.  It owns ONE
 * rendered scroller: the book itself.  Mod-F mounts the NOTE VIEWER'S OWN
 * find bar (`find.ts`/find.css) as an overlay, never a second view and never a
 * third scroller (§5.12.4's two-scroller ceiling; the explanation band below
 * is the one exception: E109's third, and E110's fourth while it is split).
 * There is no visible search button; the shortcut is the only way in.
 *
 * WHAT LIVES ELSEWHERE.  Click-to-explain (§0.56 E109, §0.57 E110) is
 * `reader-pick.ts`: this file mounts it, tells it when the text scrolls or a
 * text node is about to split, and passes it Esc once the find bar is closed.
 * Find's text and marks are `reader-marks.ts`; where the view goes to show one
 * is decided here.  The book's markup goes through `reader-render.ts`'s
 * allow-list, never into the document another way and never as `innerHTML`
 * (§6.1).
 *
 * The transport arrives from `main.ts` (§6.4): this file never imports
 * `ipc.ts`.  Progress leaves through `onProgress`, so `main.ts` owns the
 * per-vault bookmark map and `state.json` owns the bytes.
 */

import { EpubError, imageSize, openEpub, type EpubBook } from './epub'
import { mountFind, type FindPanel } from './find'
import type { EpubBookmark } from './ipc'
import type { MountExplain } from './explain-types'
import { createBookMarks, lastAtOrBefore } from './reader-marks'
import { mountPick, type BookPick, type ReaderProbe } from './reader-pick'
import { RASTER, imagePaths, renderChapters, type BookImages, type LoadedImage } from './reader-render'

export interface ReaderTransport {
  readEpub(path: string): Promise<ArrayBuffer>
  openExternal(url: string): Promise<void>
}

export interface ReaderDeps {
  transport: ReaderTransport
  /** Save one position.  `main.ts` debounces the corresponding `save_ui_state`. */
  onProgress(path: string, bookmark: EpubBookmark): void
  onError(err: unknown, context: string): void
  /** §0.56 E109: the explanation band's factory, bound by `main.ts`.  Absent,
   *  the book has no word picking at all. */
  mountExplain?: MountExplain
  /** Test seam: the layout a pick asks for (reader-pick.ts). */
  probe?: ReaderProbe
}

export interface ReaderView {
  /** Load and show a book.  `false` means the read failed and the previous
   *  surface is still showing; a malformed book returns `true` and draws its
   *  own error page, because the row IS open. */
  open(path: string, position: EpubBookmark | null): Promise<boolean>
  /** Cancel an in-flight open without touching the book already showing. */
  cancelOpen(): void
  show(): void
  hide(): void
  close(): void
  reset(): void
  visible(): boolean
  path(): string | null
  /** Save now (vault switch, quit, tab change). */
  flushProgress(): void
  /** Mod-F while the reader is up; starts in the book, never the vault search. */
  toggleSearch(): void
  /** Adopt a rename/move of the open book. */
  adoptPath(path: string): void
  /** The row vanished from the tree: keep the text, stop pretending it saves. */
  lost(): void
  destroy(): void
}

/** `loading` shows neither the book nor the message: a blank pane. */
type Mode = 'read' | 'error' | 'loading'

const SAVE_DEBOUNCE_MS = 600

type Place = Pick<EpubBookmark, 'chapter' | 'offset' | 'progress'>
const TOP: Place = { chapter: 0, offset: 0, progress: 0 }

export function mountReader(pane: HTMLElement, deps: ReaderDeps): ReaderView {
  const doc = pane.ownerDocument

  const root = doc.createElement('section')
  root.setAttribute('id', 'reader')
  root.className = 'ep-reader'
  root.hidden = true
  root.setAttribute('aria-label', 'EPUB reader')

  const scroller = doc.createElement('div')
  scroller.className = 'ep-scroller'
  scroller.tabIndex = 0
  const content = doc.createElement('article')
  content.className = 'ep-content'
  scroller.append(content)

  const message = doc.createElement('div')
  message.className = 'ep-message'
  message.hidden = true
  const messageTitle = doc.createElement('h1')
  messageTitle.className = 'ep-message-title'
  const messageDetail = doc.createElement('p')
  messageDetail.className = 'ep-message-detail'
  message.append(messageTitle, messageDetail)

  root.append(scroller, message)
  pane.append(root)

  /* ── state ────────────────────────────────────────────────────────────── */

  let book: EpubBook | null = null
  let bookPath: string | null = null
  let mode: Mode = 'read'
  let pendingPosition: EpubBookmark | null = null
  /** The current book's chapters are in the DOM.  Between the parse and the
   *  render (the picture preload) a book has its path but nothing on screen. */
  let rendered = false
  let objectUrls = new Map<string, LoadedImage>()
  let resourceSeq = 0
  let chapterTops: number[] = []
  let chapterHeights: number[] = []
  /** Snapshotted in `measure()`; `scrollHeight` on every scroll frame forces a
   *  layout and was part of the reader's ~30 fps scroll. */
  let maxScroll = 0
  /** The last position read or restored. */
  let last: Place = TOP
  let restoring = false
  let frame = 0
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let find: FindPanel | null = null
  /** The `from` offset last revealed by find, or null when no find is live. */
  let findTarget: number | null = null
  /** Bumped by every open/close/reset; an older open aborts after its awaits. */
  let openSeq = 0
  /** The row vanished externally: keep the text, stop pretending it saves. */
  let orphaned = false

  let pick: BookPick | null = null
  const marks = createBookMarks(content, () => pick?.drop())

  function clearChildren(node: Element | HTMLElement): void {
    node.textContent = ''
  }

  function showMode(next: Mode, takeFocus = true): void {
    mode = next
    const read = next === 'read'
    scroller.hidden = !read
    message.hidden = next !== 'error'
    if (read && takeFocus) scroller.focus()
  }

  /* ── resources ────────────────────────────────────────────────────────── */

  async function resourceUrl(path: string): Promise<LoadedImage | null> {
    const hit = objectUrls.get(path)
    if (hit !== undefined) return hit
    if (!book) return null
    // Check the declared type BEFORE inflating: an `<img src=huge.bin>` must
    // not make the reader decompress a non-raster resource just to reject it.
    if (!RASTER.test(book.mimeOf(path))) return null
    const seq = resourceSeq
    try {
      const resource = await book.resource(path)
      if (!resource || !RASTER.test(resource.mime)) return null
      if (seq !== resourceSeq) return null
      const size = imageSize(resource.bytes)
      const url = URL.createObjectURL(new Blob([resource.bytes], { type: resource.mime }))
      if (seq !== resourceSeq) {
        // The book was closed while the bytes were in flight; a URL created
        // after the revoke pass would leak for the life of the renderer.
        URL.revokeObjectURL(url)
        return null
      }
      const loaded: LoadedImage = { url, width: size?.width ?? 0, height: size?.height ?? 0 }
      objectUrls.set(path, loaded)
      return loaded
    } catch (err) {
      deps.onError(err, 'epub-resource')
      return null
    }
  }

  function revokeResources(): void {
    ++resourceSeq
    for (const loaded of objectUrls.values()) URL.revokeObjectURL(loaded.url)
    objectUrls = new Map<string, LoadedImage>()
  }

  async function preloadImages(): Promise<void> {
    if (!book) return
    for (const path of imagePaths(book)) await resourceUrl(path)
  }

  const images: BookImages = {
    cached: (path) => objectUrls.get(path),
    load: resourceUrl,
  }

  function renderBook(): void {
    clearChildren(content)
    forgetGeometry()
    if (book) content.append(...renderChapters(doc, book, images))
  }

  /* ── position ─────────────────────────────────────────────────────────── */

  function forgetGeometry(): void {
    chapterTops = []
    chapterHeights = []
    maxScroll = 0
    last = TOP
  }

  function measure(): void {
    // A hidden reader has no layout; measuring it collapses every chapter to
    // the same top and silently zeroes the bookmark on the next save.
    if (root.hidden || scroller.clientHeight === 0) return
    chapterTops = []
    chapterHeights = []
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop
    for (const section of content.querySelectorAll<HTMLElement>('.ep-chapter')) {
      const rect = section.getBoundingClientRect()
      chapterTops.push(rect.top - base)
      chapterHeights.push(rect.height)
    }
    maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  }

  /** The chapter at a scroll position; 8px of slack for a jump's rounding. */
  function chapterAt(top: number): number {
    return lastAtOrBefore(chapterTops, top + 8)
  }

  function readPosition(): EpubBookmark | null {
    if (!book || chapterTops.length !== book.chapters.length) return null
    const top = scroller.scrollTop
    const chapter = chapterAt(top)
    const start = chapterTops[chapter] ?? 0
    const height = Math.max(1, chapterHeights[chapter] ?? 1)
    const offset = Math.max(0, Math.min(1, (top - start) / height))
    const progress = maxScroll > 0 ? Math.max(0, Math.min(1, top / maxScroll)) : 0
    return {
      chapter,
      href: book.chapters[chapter]?.href ?? '',
      offset,
      progress,
    }
  }

  function updateFromScroll(): void {
    if (!book || restoring || concealed()) return
    const pos = readPosition()
    if (!pos) return
    last = pos
    if (saveTimer !== null) clearTimeout(saveTimer)
    saveTimer = setTimeout(saveProgress, SAVE_DEBOUNCE_MS)
  }

  function saveProgress(): void {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    // `hide()` and `close()` call this BEFORE the box goes away, so a visible
    // reader is the only one with a measurable position.  A concealed render
    // is not at its bookmark yet, and the stored one is still right.
    if (!bookPath || !book || orphaned || root.hidden || scroller.clientHeight === 0 || concealed()) return
    const pos = readPosition()
    if (!pos) return
    last = pos
    deps.onProgress(bookPath, pos)
  }

  function scrollToPosition(pos: EpubBookmark): void {
    if (!book) return
    const byHref =
      pos.href === '' ? -1 : book.chapters.findIndex((c) => c.href === pos.href)
    const valid = Number.isInteger(pos.chapter) && pos.chapter >= 0 && pos.chapter < book.chapters.length
    let chapter = valid ? pos.chapter : 0
    let useProgress = false
    if (byHref >= 0) {
      // The file was replaced and the spine moved: the href is the stable
      // identity, even when the old index still happens to be in range.
      chapter = byHref
    } else if (!valid) {
      useProgress = true
    }
    const start = chapterTops[chapter] ?? 0
    const height = chapterHeights[chapter] ?? 0
    const offset = Number.isFinite(pos.offset) ? Math.max(0, Math.min(1, pos.offset)) : 0
    const fallback = Number.isFinite(pos.progress) ? Math.max(0, Math.min(1, pos.progress)) : 0
    if (useProgress || height <= 0) {
      scroller.scrollTop = fallback * maxScroll
    } else {
      scroller.scrollTop = start + offset * height
    }
    last = { chapter, offset, progress: maxScroll > 0 ? scroller.scrollTop / maxScroll : 0 }
  }

  function restore(pos: EpubBookmark | null): void {
    restoring = true
    measure()
    if (pos) scrollToPosition(pos)
    else {
      scroller.scrollTop = 0
      last = TOP
    }
    requestAnimationFrame(() => {
      restoring = false
      updateFromScroll()
    })
  }

  /* A fresh render is laid out but not painted (`.ep-restoring`) until its
   * first restore has scrolled it to its bookmark, so no frame shows the top
   * of the book on the way to where the reader left off.  Laid out, because
   * a scroller with no box can be neither measured nor scrolled. */
  function concealed(): boolean {
    return scroller.classList.contains('ep-restoring')
  }

  /** Scroll a concealed render to its bookmark, then let it paint.  A hidden
   *  reader has no layout to scroll; the way back to it reveals it instead
   *  (a reopen of the same book, which is main.ts's way, or `show()`). */
  function reveal(): void {
    if (!concealed() || !book || root.hidden) return
    restore(pendingPosition)
    scroller.classList.remove('ep-restoring')
  }

  function goToId(id: string): void {
    if (!book) return
    showMode('read')
    measure()
    const target = content.querySelector<HTMLElement>('[id="' + id + '"]')
    if (target) {
      const base = scroller.getBoundingClientRect().top - scroller.scrollTop
      scroller.scrollTop = Math.max(0, target.getBoundingClientRect().top - base)
      updateFromScroll()
    }
    scroller.focus()
  }

  /* ── find ─────────────────────────────────────────────────────────────── */

  /** Set the scroller so the current mark is vertically centred.  Returns
   *  false when there is no painted mark to measure. */
  function centerOnMark(): boolean {
    const current = marks.current()
    if (!current || !content.contains(current)) return false
    const mark = current.getBoundingClientRect()
    const box = scroller.getBoundingClientRect()
    const top =
      scroller.scrollTop + (mark.top - box.top) - (scroller.clientHeight - mark.height) / 2
    scroller.scrollTop = Math.max(0, top)
    return true
  }

  /** Re-centre after LATE LAYOUT.  Lazy images (and a font or a window resize)
   *  can change the height above the mark after the reveal has run; the match
   *  then sits at the bottom of the viewport instead of the middle.  Called
   *  from the image-load and resize paths only while the find bar is open. */
  function recenterFind(): void {
    if (findTarget === null || !find?.isOpen) return
    if (!centerOnMark()) return
    updateFromScroll()
  }

  /** Centre the current match explicitly.  `scrollIntoView` is not used: it
   *  was a no-op in one real session, which left every match in the chapter
   *  that holds the cover parked on the cover, while the first match in the
   *  NEXT spine file appeared to work only because moving chapters scrolled to
   *  that file's top.  Setting `scrollTop` from the mark's measured rect is
   *  deterministic and does not depend on the browser choosing the scroller. */
  function revealFind(from: number, _to: number): void {
    if (!book) return
    showMode('read', false)
    findTarget = from
    if (!centerOnMark()) {
      // No painted mark (a shim, or text the renderer had to drop): fall back
      // to the match's proportional position in its chapter, never the top.
      const { chapter, ratio } = marks.locate(from)
      measure()
      const start = chapterTops[chapter] ?? 0
      const height = chapterHeights[chapter] ?? 0
      scroller.scrollTop = Math.max(0, start + ratio * height)
    }
    updateFromScroll()
    // The mark's box can still settle after this frame; one more pass is
    // cheap and idempotent.  Image loads later than that use the load path.
    requestAnimationFrame(() => recenterFind())
  }

  /* ── open / close ─────────────────────────────────────────────────────── */

  function showMessage(title: string, detail: string): void {
    messageTitle.textContent = title
    messageDetail.textContent = detail
    showMode('error')
  }

  function fail(err: unknown): void {
    const e = err instanceof EpubError ? err : null
    const detail = e
      ? e.message
      : err !== null && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err)
    showMessage(
      e?.code === 'drm' ? 'This book is protected' : 'This EPUB could not be opened',
      detail + (e?.code === 'drm' ? ' DRM-protected books are not supported.' : '')
    )
  }

  function clearBook(): void {
    // Leaving the book forgets its explanation; the pick's Ranges point into
    // DOM that is about to go.
    pick?.close()
    revokeResources()
    if (book) book.destroy()
    book = null
    findTarget = null
    orphaned = false
    marks.reset()
    clearChildren(content)
    forgetGeometry()
    pendingPosition = null
    rendered = false
    scroller.classList.remove('ep-restoring')
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  }

  async function open(path: string, position: EpubBookmark | null): Promise<boolean> {
    const seq = ++openSeq
    if (book && rendered && bookPath === path && !orphaned) {
      // Already laid out: keep the live position.  `show()` is the path back
      // from another tab, and it must not rewind to the position the book had
      // when it was first opened.  Only once rendered: a book still preloading
      // its pictures is an open in flight, and the open below supersedes it
      // (this one bumped openSeq, so the older open would drop the book).
      show()
      return true
    }
    // Read BEFORE clearing the current book.  A failed read leaves the old
    // book exactly where it was, which is also what the tree's active row is
    // put back to; only a successful read earns the replacement.
    let buffer: ArrayBuffer
    try {
      buffer = await deps.transport.readEpub(path)
    } catch (err) {
      if (seq !== openSeq) return false
      deps.onError(err, 'read-epub')
      if (!book) {
        hide()
        bookPath = null
      }
      return false
    }
    // The user may have clicked a note, another book, or closed the tab while
    // the bytes were in flight.  A stale open must not touch any shared state.
    if (seq !== openSeq) return false
    if (book && bookPath !== null && bookPath !== path) {
      // The 600 ms scroll debounce would otherwise die with clearBook().
      saveProgress()
    }
    // A first open takes the pane at once but shows it blank until the text is
    // in: the parse is short, and any message would only flash.  A replacement
    // keeps the previous page up while the new container is parsed, so a
    // corrupt book cannot destroy the book that is already readable.
    if (!book) {
      takePane()
      clearChildren(content)
      showMode('loading')
    }
    let next: EpubBook
    try {
      next = await openEpub(buffer)
    } catch (err) {
      if (seq !== openSeq) return false
      if (!book) {
        fail(err)
        return true
      }
      deps.onError(err, 'open-epub')
      return false
    }
    if (seq !== openSeq) {
      next.destroy()
      return false
    }
    if (book && bookPath !== null && bookPath !== path) saveProgress()
    find?.hide()
    clearBook()
    bookPath = path
    pendingPosition = position
    takePane()
    book = next
    orphaned = false
    try {
      await preloadImages()
      if (seq !== openSeq) {
        // Only clean up this request's book; a newer open may already own the
        // shared `book`/`bookPath` slots.
        if (book === next) {
          clearBook()
          bookPath = null
        }
        return false
      }
      renderBook()
      rendered = true
      marks.index()
      scroller.classList.add('ep-restoring')
      showMode('read')
    } catch (err) {
      if (seq !== openSeq) return false
      fail(err)
      // Do not leave a half-open book behind: the error page is the surface,
      // and a second click on the row should retry the read.
      if (book === next) {
        revokeResources()
        next.destroy()
        book = null
        bookPath = null
        findTarget = null
        rendered = false
      }
      return true
    }
    // Two frames: the first lets the chapter boxes lay out, the second lets
    // images that arrived in that layout settle their boxes.  Keyed to the
    // book, not to this open: a later open that failed, was cancelled or
    // reopened this same book leaves this one showing, still owed its place.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (book === next) reveal()
      })
    })
    return true
  }

  function hide(): void {
    if (root.hidden) return
    find?.hide()
    // Before the band closes: its height changes the box the position is read in.
    saveProgress()
    pick?.close()
    root.hidden = true
    pane.classList.remove('is-reader')
    if (mode !== 'read') showMode('read')
  }

  function takePane(): void {
    root.hidden = false
    pane.classList.add('is-reader')
  }

  function show(): void {
    if (!bookPath) return
    takePane()
    if (book) showMode('read')
    else showMode('error')
    requestAnimationFrame(() => {
      // A render whose own frames passed while the reader was hidden.
      if (concealed()) reveal()
      else measure()
      recenterFind()
    })
  }

  function close(): void {
    ++openSeq
    hide()
    clearBook()
    bookPath = null
  }

  function reset(): void {
    close()
  }

  /* ── events ───────────────────────────────────────────────────────────── */

  function onScroll(): void {
    pick?.scrolled()
    if (frame !== 0) return
    frame = requestAnimationFrame(() => {
      frame = 0
      updateFromScroll()
    })
  }
  scroller.addEventListener('scroll', onScroll, { passive: true })

  /** The book's boxes moved: measure again and keep the place. */
  function relaid(): void {
    measure()
    recenterFind()
    if (mode === 'read') updateFromScroll()
  }
  // An image that lands after the first measurement moves every chapter below
  // it; re-measure rather than saving a position against stale offsets.
  content.addEventListener(
    'load',
    () => {
      if (!root.hidden) relaid()
    },
    true
  )
  function onResize(): void {
    if (root.hidden) return
    relaid()
    pick?.relayout()
  }
  window.addEventListener('resize', onResize)
  // The sidebar resize rewrites a CSS variable and fires no window resize.
  const resizeObserver =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize)
  resizeObserver?.observe(scroller)

  root.addEventListener('click', (ev) => {
    const e = ev as MouseEvent
    const target = e.target as HTMLElement | null
    const anchor = target?.closest?.('a[data-ep-external], a[data-ep-chapter]') as
      | HTMLAnchorElement
      | null
    if (!anchor) return
    const external = anchor.getAttribute('data-ep-external')
    if (external) {
      e.preventDefault()
      void deps.transport.openExternal(external).catch((err: unknown) => deps.onError(err, 'open-external'))
      return
    }
    e.preventDefault()
    goToId(anchor.getAttribute('data-ep-target-id') ?? '')
  })

  function onKeyDown(ev: Event): void {
    const e = ev as KeyboardEvent
    if (e.defaultPrevented) return
    const k = e.key.toLowerCase()
    const mod = e.metaKey || e.ctrlKey
    if (mod && !e.altKey && !e.shiftKey && k === 'f') {
      e.preventDefault()
      find?.toggle()
      return
    }
    const target = e.target as HTMLElement | null
    if (target && target.tagName === 'INPUT') return
    if (e.key !== 'Escape') return
    // One layer per press: a held key must not close the next layer too.
    if (e.repeat) return
    if (find?.isOpen) {
      e.preventDefault()
      find.close()
      return
    }
    if (pick?.escape()) e.preventDefault()
  }
  root.addEventListener('keydown', onKeyDown)

  // The band goes in after the message page and before the find bar, so the
  // find overlay still stacks above it.
  if (deps.mountExplain) {
    try {
      pick = mountPick({
        root,
        scroller,
        content,
        book: () => (mode === 'read' ? book : null),
        mountExplain: deps.mountExplain,
        ...(deps.probe ? { probe: deps.probe } : {}),
      })
    } catch (err) {
      deps.onError(err, 'explain-mount')
    }
  }

  find = mountFind(root, {
    placeholder: 'Find in book',
    getText: () => (book ? marks.text() : null),
    // Book text is not selectable (E109), so there is nothing to prefill:
    // Ctrl-F opens empty.
    getSelection: () => '',
    reveal: revealFind,
    setHighlight: (query, caseSensitive, from) => marks.paint(book ? query : '', caseSensitive, from),
    focusEditor: () => scroller.focus(),
    // Book content is static for the life of an open book.
    onDocChanged: () => () => {},
  })

  function lost(): void {
    // The rendered text and the last saved bookmark survive; further scrolls
    // must not write a bookmark for a path that no longer exists.
    orphaned = true
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  }

  showMode('read')

  return {
    open,
    cancelOpen: () => {
      ++openSeq
      // An open that has taken the pane but has nothing on it yet (a first
      // open's blank page, or a replacement between dropping the old book and
      // rendering the new one) gives the pane back now: the surface that
      // cancelled it is about to show, whether or not it then opens.  A
      // rendered book and a finished open's error page stay.
      if (!root.hidden && !rendered && mode !== 'error') hide()
    },
    show,
    hide,
    close,
    reset,
    visible: () => !root.hidden,
    path: () => bookPath,
    flushProgress: () => {
      if (!root.hidden && book) saveProgress()
    },
    toggleSearch: () => {
      if (root.hidden) return
      find?.toggle()
    },
    adoptPath: (path: string) => {
      orphaned = false
      const old = bookPath
      bookPath = path
      if (old !== path && book) {
        // The old key is gone from the vault; write the same position under the
        // new one so a rename does not lose the bookmark.  A concealed render
        // is not at its place yet: its place is the bookmark it opened with.
        const pos = concealed()
          ? pendingPosition
          : {
              chapter: last.chapter,
              href: book.chapters[last.chapter]?.href ?? '',
              offset: last.offset,
              progress: last.progress,
            }
        if (pos) deps.onProgress(path, pos)
      }
    },
    lost,
    destroy: () => {
      ++openSeq
      reset()
      resizeObserver?.disconnect()
      find?.destroy()
      find = null
      pick?.destroy()
      pick = null
      root.remove()
    },
  }
}
