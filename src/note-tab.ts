/**
 * src/note-tab.ts
 * Owner: 01.  Spec: CONTRACT.md §7.4 (the two tabs), §9.2 (flush first), §0.55
 * E108 (books), §0.59 E112 (previews), §4.3 (its part of a vault switch).
 *
 * WHICH DOCUMENT IS OPEN, and every switch between the four surfaces of the
 * pane: the editor (a note), the reader (a book), the preview (any other file)
 * and the Memoir page.
 *
 * ONE ANSWER IN SEVEN PLACES.  Three hold the document itself:
 *
 *   the note        `currentPath()`       editor.ts
 *   the book        `reader.path()`       reader.ts, kept while it is stepped aside
 *   the file        `preview.path()`      preview.ts, the same
 *
 * and four only say which one it is:
 *
 *   the tab label   `tabs.path`
 *   the tree's row  `tree.setActivePath`
 *   `lastNote`      `patchLastNote`: what the next start opens
 *   Memoir on top   `memoir.visible()`, `is-memoir` on the pane, the lit tab
 *
 * THIS MODULE sets the last four when the first three change.  Elsewhere they are
 * touched twice only: a click in the tree moves the row before the open is known
 * to succeed, so a refused open puts it back here; and `main.ts` empties them
 * around a vault switch.
 */

import { bookmarkOf } from './bookmarks'
import {
  cancelOpen as cancelNoteOpen,
  currentNoteState,
  currentPath,
  findDocText,
  flushNow as editorFlush,
  isDirty,
  lastNoteError,
  markDetached,
  openNote,
  rememberCursor,
  returnFromDetached,
  showAgain,
  showEmpty,
} from './editor'
import type { FindPanel } from './find'
import { isBookPath, isNotePath, isUnderPath, kindOf, rebasePath } from './inline-edit'
import type { MemoirView } from './memoir'
import type { PreviewView } from './preview'
import type { ReaderView } from './reader'
import { isLost, isSwitching, reportError, stillIn, vaultRoot } from './session'
import { flushUi, patchUi } from './state'
import type { TabId, TabStrip } from './tabstrip'
import { MEMOIR_PATH, type TreeController } from './tree'

/** Getters, because `boot()` builds these after the note tab, and nothing here
 *  runs before a click or an event. */
export interface NoteTabDeps {
  tree(): TreeController
  tabs(): TabStrip
  find(): FindPanel | null
  /** The journal has come in front of the note tab, or has left it. */
  journalMoved(): void
}

/** What `boot()` mounts beside `#ed`, and the pane they all sit in. */
export interface Surfaces {
  pane: HTMLElement
  memoir: MemoirView
  reader: ReaderView
  preview: PreviewView
}

export interface NoteTab {
  takeSurfaces(s: Surfaces): void

  /** The one route to a document, whatever its type.  FALSE when it did not open. */
  openNoteAt(path: string): Promise<boolean>
  openMemoir(): Promise<boolean>
  switchTab(which: TabId): void
  hideFind(): void
  toggleFind(): void

  noteTabPath(): string | null
  /** Does any of the three hold `path`, on screen or not? */
  holds(path: string): boolean
  nameNoteTab(path: string | null): void

  adoptReaderPath(oldPath: string, newPath: string): void
  closeDeleted(path: string): void
  vanished(path: string): void
  /** After every new tree: is the open note's file in it? */
  checkNote(): void

  /** The page, for the flows of `main.ts` that must not lose its text: a quit, a
   *  reload, a crash, a change from outside. */
  memoir(): MemoirView | null
  /** Queue the reader's position for `state.json`. */
  flushProgress(): void

  /* §4.3's four moments, in this order.  They are four calls because the steps
     of `releaseVault` between them can still abort. */
  cancelOpens(): void
  releaseSurfaces(): Promise<void>
  dropSurfaces(): void
  seedLastNote(path: string | null | undefined): void
}

export function createNoteTab({ tree, tabs, find, journalMoved }: NoteTabDeps): NoteTab {
  /** The pane and the three surfaces beside `#ed`.  Null until boot has mounted
   *  them, and in a test that boots without a pane. */
  let pane: HTMLElement | null = null
  let memoir: MemoirView | null = null
  let reader: ReaderView | null = null
  let preview: PreviewView | null = null
  /** Raised by every surface change; an open still in flight may not apply stale. */
  let surfaceSeq = 0
  /** The last `lastNote` this page sent for the open vault; at the open it is
   *  `info.lastNote`, which the core has already made its open note.  `undefined`
   *  while no vault is applied. */
  let lastNoteSent: string | null | undefined

  function takeSurfaces(s: Surfaces): void {
    ({ pane, memoir, reader, preview } = s)
  }

  /** What the note tab currently holds, whichever surface owns it.  The editor's
   *  `currentPath()` is null while a book or a preview is up, and several
   *  cross-module flows (delete, restore, tab switching) need one answer. */
  function openDocumentPath(): string | null {
    if (reader?.visible()) return reader.path()
    if (preview?.visible()) return preview.path()
    return currentPath()
  }

  /** What the note tab holds, shown or not: a book or a file stepped aside
   *  for Memoir keeps its path, which `openDocumentPath` does not count. */
  function noteTabPath(): string | null {
    return reader?.path() ?? preview?.path() ?? currentPath()
  }

  const journalInFront = (): boolean => memoir?.visible() === true

  /** Every `lastNote` goes through here, so the page knows what it last told the
   *  core (`save_ui_state` makes it the core's open note). */
  function patchLastNote(path: string | null): void {
    lastNoteSent = path
    if (journalInFront()) reassertOpenDocument()
    else patchUi({ lastNote: path })
  }

  /** The note tab now holds `path`: its label, the tree's active row and
   *  `lastNote`, always all three.  Which tab is lit is the caller's.  A note can
   *  arrive after the user has gone on to the journal, which marks no row. */
  function nameNoteTab(path: string | null): void {
    tabs().setNote(path)
    tree().setActivePath(journalInFront() ? null : path)
    patchLastNote(path)
  }

  /** Commands 28 and 30 claim the core's open note when their read lands, and a
   *  read already sent cannot be called back.  An open the page then abandons
   *  (a newer surface won, or a later step failed) re-sends the page's own
   *  `lastNote` at once, so the note left in the editor keeps its §1.4
   *  external changes.  Never across a vault switch: the callers check.
   *
   *  The core has ONE open note, and what it was told last wins.  With the journal
   *  in front that has to be the journal, or it hears of no outside change. */
  function reassertOpenDocument(): void {
    if (lastNoteSent === undefined) return
    patchUi({ lastNote: lastNoteSent })
    void flushUi()
    if (journalInFront()) memoir?.reclaim()
  }

  function holds(path: string): boolean {
    return currentPath() === path || reader?.path() === path || preview?.path() === path
  }

  /** Follow a renamed/moved book or attachment, or one inside a renamed/moved
   *  folder: the reader and the preview hold the note tab's document the same
   *  way, and only one of them holds it at a time. */
  function adoptReaderPath(oldPath: string, newPath: string): void {
    for (const view of [reader, preview]) {
      if (!view) continue
      const current = view.path()
      if (current === null || !isUnderPath(current, oldPath)) continue
      const next = rebasePath(current, oldPath, newPath)
      view.adoptPath(next)
      tabs().setNote(next)
      patchLastNote(next)
      if (view.visible()) tree().setActivePath(next)
    }
  }

  /** A deleted book or file, or the folder it was in, leaves the note tab empty. */
  function closeDeleted(path: string): void {
    for (const view of [reader, preview]) {
      const shown = view?.path() ?? null
      if (!view || shown === null || !isUnderPath(shown, path)) continue
      view.close()
      // The note tab's document is gone: what `showEmpty`'s `onEmpty` does for
      // a note, so the tab does not go on naming a deleted file.
      nameNoteTab(null)
    }
  }

  /** The tree's active row, `path`, is gone: removed outside the app, or deleted
   *  here while its note was open again with new text.  F54: a clicked row becomes
   *  the active one before its open is known to succeed, so only the document that
   *  is really open may be marked. */
  function vanished(path: string): void {
    const book = reader?.path() ?? null
    const file = preview?.path() ?? null
    if (book !== null && isUnderPath(book, path)) {
      reader?.lost()
      patchLastNote(null)
    } else if (file !== null && isUnderPath(file, path)) {
      // E112: no external-change reload; what is shown stays, the next
      // open reads again, and the vanished path is not restored at launch.
      preview?.lost()
      patchLastNote(null)
    } else if (path === currentPath()) markDetached()
  }

  /**
   * §7.3 case 5, in both directions, whatever is in front: with the journal there
   * the tree has no active row to miss.  Some programs save by deleting the file
   * first, so a file that is gone in one tree can be back in the next.
   */
  function checkNote(): void {
    const path = currentPath()
    const blob = tree().blob()
    if (path === null || !blob || isLost()) return
    const detached = currentNoteState() === 'detached'
    if (blob.hasFile(path) !== detached) return
    if (detached) void returnFromDetached().catch((e: unknown) => reportError(e, 'note-back'))
    else markDetached()
  }

  function hideFind(): void {
    find()?.hide()
  }

  /**
   * In-note find is NOTE VIEWER ONLY (user clarification on X-13): Mod-F opens
   * the overlay bar over the CodeMirror note and never over the Memoir page,
   * which is a plain textarea outside the editor.  The toggle is refused while
   * the page is visible, and every route to the page hides the bar.
   *
   * SHOW-OR-FOCUS, never a close: with the bar open and the caret in the note,
   * a second Mod-F hands the focus back to the field (the query selected) rather
   * than dismissing the bar it just opened.  Esc and × are the closes.
   */
  function toggleFind(): void {
    if (isLost()) return
    if (reader !== null && reader.visible()) {
      reader.toggleSearch()
      return
    }
    // E112: a preview has no find; its text is the engine's to select.
    if (preview?.visible()) return
    if (memoir !== null && memoir.visible()) return
    if (currentPath() === null) return
    if (findDocText() === null) return
    find()?.toggle()
  }

  /** The one route into the editor.  `openNote` FLUSHES FIRST and ABORTS on a
   *  rejection (§9.2), so the buffer is never dropped to open something else, and
   *  what is left to do here is to report the failure.
   *
   *  `Memoir.md` never reaches the editor: it opens as the Memoir page.  From
   *  inside Memoir every route here (tree click, search hit, link, restore) steps
   *  the page aside first, not a click on the note tab alone. */
  async function openNoteAt(path: string): Promise<boolean> {
    if (isLost()) return false
    if (isSwitching()) {
      // F54: put the row back, or the next vault marks its row of the same name.
      tree().setActivePath(openDocumentPath())
      return false
    }
    if (path === MEMOIR_PATH) return openMemoir()
    if (isBookPath(path)) return openBookAt(path)
    // E112: the one gate in front of the editor.  A path that is not a note
    // never reaches `openNote`, whose autosave would otherwise own the file.
    if (!isNotePath(path)) return openPreviewAt(path)
    const seq = ++surfaceSeq
    const here = stillIn()
    // A note replaces any book or preview, including one still being read;
    // cancel the in-flight read first so it cannot paint over the note later.
    reader?.cancelOpen()
    preview?.cancelOpen()
    hideFind()
    const fromJournal = journalInFront()
    if (fromJournal) await closeMemoir()
    if (!here()) return false
    // A book is only stepped aside AFTER the note read succeeds, so a failed
    // open leaves the reader exactly where it was.
    const r = await openNote(path)
    if (!r.ok) {
      reportError(r.err, 'open-note')
      if (!here()) return false
      // The note that is still in the editor was asked for, and its file is gone.
      if (path === currentPath() && kindOf(r.err) === 'notFound') markDetached()
      // The journal has stepped aside, so that note is what the pane shows.
      if (fromJournal && currentPath() !== null && !journalInFront()) tabs().setActive('note')
      // F54: the tree already moved its active row to the clicked note —
      // put it back on the note that is actually open, or a later
      // disappearance of the clicked row detaches a healthy note.
      tree().setActivePath(journalInFront() ? null : noteTabPath())
      reassertOpenDocument()
      return false
    }
    // Step aside a reader that holds a book: this note has been applied and has
    // the tab, even when a newer click came while it was read.  And one that is
    // up with no path: a book that failed to open shows its error page with
    // none.  A path-less reader that a newer surface put up (a book still
    // loading) is that surface's, so only a current call closes one.  A first
    // open this note cancelled has given the pane back already (cancelOpen).
    if (reader !== null && (reader.path() !== null || (seq === surfaceSeq && reader.visible()))) reader.close()
    // The preview never shows without a path, so one that holds a file is the
    // only one to step aside — the same late-note rule as the reader's.
    if (preview && preview.path() !== null) preview.close()
    return true
  }

  /** Write the note on screen before a book or a file takes its place.  FALSE, with
   *  the reason reported, when it is not written: the note must stay up.  A flush
   *  that resolves is no proof of a write, so the dirty flag is asked too. */
  async function noteIsWritten(context: string): Promise<boolean> {
    try {
      await editorFlush('switch')
    } catch (err) {
      reportError(err, context + '-flush')
      return false
    }
    if (!isDirty()) return true
    reportError(lastNoteError() ?? { kind: 'conflict', message: 'the note was not saved' }, context)
    return false
  }

  /**
   * §0.55 E108 — the note tab's OTHER document type.  The same flush-first rule
   * as `openNote`: a dirty buffer is written before the book replaces it, and a
   * refused write aborts with the buffer still on screen.
   *
   * The reader itself has no dirty buffer — its position is written through
   * `patchUi`, which is persisted by `state.json` — so the only data-loss edge is
   * the editor's.
   */
  async function openBookAt(path: string): Promise<boolean> {
    if (isLost() || reader === null) return false
    const seq = ++surfaceSeq
    const here = stillIn()
    preview?.cancelOpen()
    hideFind()
    if (memoir?.visible()) await closeMemoir()
    if (!(await noteIsWritten('open-book'))) {
      tree().setActivePath(openDocumentPath())
      return false
    }
    if (!here()) return false
    rememberCursor()
    let ok = false
    try {
      ok = await reader.open(path, bookmarkOf(path))
    } catch (err) {
      reportError(err, 'open-book')
    }
    if (seq !== surfaceSeq || !here()) {
      // A note, another book, a vault switch or a close won the race while the
      // book was being read.  The surface that won owns the reader slot now;
      // this request must not close whatever it put there.  Its read may have
      // landed and claimed the core's open note all the same.
      if (here()) reassertOpenDocument()
      return false
    }
    if (!ok) {
      reassertOpenDocument()
      tree().setActivePath(openDocumentPath())
      return false
    }
    // The note was still on screen during the read.  Text typed since the first
    // flush must be written before `showEmpty()` drops the buffer.
    if (!(await noteIsWritten('open-book'))) {
      if (reader.path() === path) reader.close()
      reassertOpenDocument()
      tree().setActivePath(openDocumentPath())
      return false
    }
    // The book replaces the editor in the ONE fixed note tab.  `showEmpty()`
    // clears the editor's open-note state (it is already flushed) and its
    // `onEmpty` hook clears the tab/active row; the lines after give
    // the tab to the book.
    showEmpty()
    preview?.close()
    nameNoteTab(path)
    tabs().setActive('note')
    return true
  }

  /**
   * E112 — the note tab's THIRD document type: a file that is neither a note
   * nor a book, shown by the preview.  `openBookAt`'s shape, with no bookmark:
   * a dirty note is written before the preview replaces it and a refused write
   * aborts with the buffer still on screen.  The preview itself writes nothing.
   */
  async function openPreviewAt(path: string): Promise<boolean> {
    if (isLost() || !preview) return false
    const seq = ++surfaceSeq
    const here = stillIn()
    reader?.cancelOpen()
    hideFind()
    if (memoir?.visible()) await closeMemoir()
    if (!(await noteIsWritten('open-file'))) {
      tree().setActivePath(openDocumentPath())
      return false
    }
    if (!here()) return false
    rememberCursor()
    let ok = false
    try {
      ok = await preview.open(path)
    } catch (err) {
      reportError(err, 'open-file')
    }
    if (seq !== surfaceSeq || !here()) {
      // Another surface or a vault switch won the race; it owns the pane now.
      // The read may have landed and claimed the core's open note all the same.
      if (here()) reassertOpenDocument()
      return false
    }
    if (!ok) {
      if (preview.path() === path && !preview.visible() && openDocumentPath() === null) {
        // The file the note tab kept behind Memoir cannot be read again (it is
        // gone): nothing is left to show, so the tab empties as for a delete
        // rather than leaving a blank pane under a lit Memoir tab.
        preview.close()
        tabs().setNote(null)
        tabs().setActive('note')
        patchLastNote(null)
      } else reassertOpenDocument()
      tree().setActivePath(openDocumentPath())
      return false
    }
    // Text typed into the note during the read is written before `showEmpty()`
    // drops the buffer.
    if (!(await noteIsWritten('open-file'))) {
      if (preview.path() === path) preview.close()
      reassertOpenDocument()
      tree().setActivePath(openDocumentPath())
      return false
    }
    showEmpty()
    if (reader !== null && (reader.path() !== null || reader.visible())) reader.close()
    nameNoteTab(path)
    tabs().setActive('note')
    return true
  }

  /**
   * THE MEMOIR PAGE.  Vault-root `Memoir.md` is shown ONLY in the fixed second tab,
   * and as the journal page — never as a CodeMirror note.  The sidebar never holds
   * its row (tree.ts's MEMOIR_PATH); search results and `[[Memoir]]` links resolve
   * through the intact blob and land here through `openNoteAt`'s intercept.
   *
   * LAZY, and that is load-bearing: nothing on the vault-open path writes, so a
   * fresh vault gains no file until the user first selects the tab.  The page
   * itself owns the create (exact-or-throw `createNote`, `alreadyExists` is the
   * lost race with a watcher refresh).
   */
  async function openMemoir(): Promise<boolean> {
    ++surfaceSeq
    reader?.cancelOpen()
    preview?.cancelOpen()
    if (isLost() || vaultRoot() === null || memoir === null || pane === null) return false
    if (memoir.visible()) return true
    const here = stillIn()
    hideFind()
    // The book keeps its position and its rendered text; switching to the journal
    // must not make it save or re-read.
    if (reader !== null && reader.visible()) {
      reader.flushProgress()
      reader.hide()
    }
    // A preview steps aside and lets go of its media: a clip must not keep
    // playing behind the journal.  The note tab keeps its path, and coming back
    // reads the file again.
    if (preview?.visible()) preview.hide()
    try {
      await editorFlush('switch')
    } catch {
      return false
    }
    if (isDirty() || !here()) return false
    rememberCursor()
    pane.classList.add('is-memoir')
    tabs().setActive('memoir')
    tree().setActivePath(null)
    // A `lastNote` that still waits for its second would take the core's open note
    // away from the journal again.
    void flushUi()
    memoir.show()
    journalMoved()
    return true
  }

  /** Step the page aside for the note tab: every opener's first move, and half of
   *  a tab switch.  The page is flushed, and leaves even if the write is refused. */
  async function closeMemoir(): Promise<boolean> {
    if (memoir === null || pane === null) return false
    if (!memoir.visible()) return true
    // F47: a journal that will not save (an outside edit conflicted it) must not
    // trap the user on the page with no visible reason.  The buffer stays in the
    // page — nothing is discarded by leaving — and the quit handshake (F26) still
    // refuses to exit over it.  `releaseVault` stays strict: its `reset()` would
    // drop the buffer, so a vault switch still aborts.
    try {
      await memoir.flush()
    } catch {
      /* the buffer stays dirty in the hidden page; leaving is safe */
    }
    memoir.hide()
    pane.classList.remove('is-memoir')
    journalMoved()
    showAgain()
    return true
  }

  /**
   * A tab click, or Mod-1 / Mod-2.  Nothing waits for it: success moves the tab.
   * On the way INTO Memoir a note that cannot be written keeps the note tab; on the
   * way out the journal steps aside even when its write is refused (`closeMemoir`).
   * `tabs.path` is the note tab's document and survives a Memoir visit, so coming
   * back reopens it.
   */
  function switchTab(which: TabId): void {
    void (async () => {
      if (isLost() || vaultRoot() === null || memoir === null) return
      const cur: TabId = memoir.visible() ? 'memoir' : 'note'
      if (cur === which) return
      if (which === 'memoir') {
        await openMemoir()
        return
      }
      if (!(await closeMemoir())) return
      const p = tabs().path
      if (p !== null) await openNoteAt(p)
    })()
  }

  function flushProgress(): void {
    reader?.flushProgress()
  }

  /** Before the first `await` of a release: a read that lands during it must not
   *  take the pane.  The release can still abort, so the tree's row goes back to
   *  the document that is open. */
  function cancelOpens(): void {
    ++surfaceSeq
    reader?.cancelOpen()
    preview?.cancelOpen()
    tree().setActivePath(openDocumentPath())
  }

  /** The surfaces' part of step 1, once the editor is clean.  REJECTS when the
   *  journal cannot be written, and then nothing here has been dropped. */
  async function releaseSurfaces(): Promise<void> {
    // The Memoir page holds its own dirty buffer outside the editor: flush it
    // under the same abort rule.
    await memoir?.flush().catch((err) => {
      reportError(err, 'flush-memoir')
      throw lastNoteError() ?? { kind: 'conflict', message: 'the journal was not saved' }
    })
    dropSurfaces()
  }

  /**
   * The three surfaces, empty, and nothing on its way into one.  THROWS, with
   * nothing dropped, while the journal holds text that is not written.
   *
   * TWICE IN A RELEASE.  Before `state.json` is written, so that the position in an
   * open book is in it; and after that wait, with nothing left to wait for, because
   * a click during it opened another document of the vault that is closing.
   */
  function dropSurfaces(): void {
    if (memoir !== null) {
      if (memoir.unsaved()) {
        throw { kind: 'conflict', message: 'the journal was not saved' }
      }
      // Its session belongs to the outgoing vault and must not survive into the
      // next one.
      memoir.reset()
      pane?.classList.remove('is-memoir')
      journalMoved()
    }
    // The reader has no unsaved text, only a position.  It is queued under the
    // OUTGOING vault, before the parsed book goes.
    reader?.flushProgress()
    reader?.reset()
    preview?.reset()
    cancelNoteOpen()
  }

  /** What the core has as `lastNote` for the vault being applied; `undefined`
   *  once a vault is released, so that nothing of it is ever sent again. */
  function seedLastNote(path: string | null | undefined): void {
    lastNoteSent = path
  }

  return {
    takeSurfaces,
    openNoteAt,
    openMemoir,
    switchTab,
    hideFind,
    toggleFind,
    noteTabPath,
    holds,
    nameNoteTab,
    adoptReaderPath,
    closeDeleted,
    vanished,
    checkNote,
    memoir: () => memoir,
    flushProgress,
    cancelOpens,
    releaseSurfaces,
    dropSurfaces,
    seedLastNote,
  }
}
