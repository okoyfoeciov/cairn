/**
 * src/main.ts
 * Owner: 01.  Spec: CONTRACT.md §7.5 (first run, M65), §7.6 (state.json),
 * §4.3 (vault-switch ordering), §1.4 (the event table), §1.6 (flush-on-quit),
 * §5.11 (the probe kick-off), §6.1 (`visible: false`, shown by the frontend on
 * first paint), §2.2 (the mandatory IPC-degradation hook).
 *
 * THE ENTRY POINT: it boots, wires the modules together, and OWNS NO
 * BEHAVIOUR.  Every rule below is enforced in some other owner's module; what
 * lives here is the ORDER those modules are called in and the small number of
 * flows that genuinely span three of them at once (create, rename, delete, the
 * vault switch, the quit handshake).  If a function here grows a rule, it has
 * been written in the wrong file.
 *
 * FOUR ORDERING FACTS THAT ARE LOAD-BEARING AND LOOK ARBITRARY:
 *
 *   1. `tree.setExpanded(...)` runs BEFORE the first snapshot and
 *      `tree.setScrollTop(...)` AFTER it (see both in `TreeController`).
 *      Before, because `restore()` then applies the persisted set in the same
 *      pass that resolves the cursor instead of flattening twice; after,
 *      because the clamp needs a real content height rather than 0.
 *   2. The vault is applied from `nc://vault-opened` and from NOWHERE ELSE,
 *      even though `open_vault` and `rescan_all` also RETURN the `VaultInfo`.
 *      Both emit the event on success, so one application point means a startup
 *      open, a user switch and a refresh all land on the same code.
 *   3. §4.3's six steps run in `releaseVault` in the printed order, and step 1
 *      REJECTING ABORTS THE SWITCH.  Never resolve on a failed flush: the
 *      buffer is the user's text and the outgoing vault is where it belongs.
 *   4. §1.6's quit handshake flushes the EDITOR BUFFER FIRST and `state.json`
 *      SECOND, then answers `confirm_close`.  Rust closes the moment it gets a
 *      `true`, so anything not written before that call is lost.
 */

import {
  clearWatchDegraded,
  mountChrome,
  runGeometryProbe,
  setCapBanners,
  setWatchDegraded,
  wireChrome,
  type ChromeHandle,
} from './chrome'
import {
  adoptRenamedPath,
  configureEditor,
  currentNoteState,
  currentPath,
  findDocText,
  findReveal,
  findSelectionText,
  focusEditor,
  forgetCursor,
  guardDeleteOfOpenNote,
  fillEmptyNote,
  isDirty,
  keepMine,
  lastNoteError,
  markDetached,
  markVaultLost,
  mountEditor,
  noteExternalChange,
  onFindDocChanged,
  onFlushAndClose as editorFlushAndClose,
  openNote,
  reloadFromDisk,
  restoreDraft,
  resumeAfterVaultRestored,
  runOnWriteChain,
  saveAs,
  selectRange,
  setEditorHooks,
  setFindHighlightInView,
  showEmpty,
  flushNow as editorFlush,
  type FlushReason,
} from './editor'
import {
  bookmarkOf,
  forgetBookmarks,
  loadBookmarks,
  rekeyBookmarks,
  rememberBookmark,
} from './bookmarks'
import {
  absolutePath,
  basename,
  displayName,
  isBookPath,
  isNotePath,
  isUnderPath,
  kindOf,
  messageOf,
  parentOf,
  rebasePath,
  splitExt,
} from './inline-edit'
import { bookRowMenu, emptySpaceMenu, fileRowMenu, folderRowMenu, openMenu } from './menu'
import {
  confirmClose,
  createFolder,
  createNote,
  deleteEntry,
  emitFrontendReady,
  crashDrafts,
  emitDraft,
  emitReloadReady,
  onFlushAndClose,
  onFlushForReload,
  onNoteExternalChange,
  onTreeChanged,
  onVaultLost,
  onVaultOpened,
  onWatchDegraded,
  copyImage,
  copyText,
  openExternal,
  openVault,
  pickVault,
  readEpub,
  readFile,
  readNote,
  readText,
  recentVaults,
  forgetVault,
  importEpub,
  renameEntry,
  moveEntry,
  rescanAll,
  revealInOs,
  saveUiState,
  searchCancel,
  searchExpand,
  searchStart,
  secretNotes,
  setSort,
  showMainWindow,
  treeSnapshot,
  writeNote,
  currentVault,
} from './ipc'
import type { VaultInfo } from './ipc'
import { modalIsOpen, openModal } from './modal'
import { promptForName } from './name-prompt'
import { mountFind, type FindPanel } from './find'
import type { DraftBody, DraftKind, HeldDraft } from './draft'
import { mountSearch, type SearchPanel } from './search'
import {
  isLost,
  lostRoot,
  reportError,
  sameVault,
  stillIn,
  vaultApplied,
  vaultInfo,
  vaultLost,
  vaultReleased,
  vaultRoot,
} from './session'
import { configurePersist, discardPendingUi, flushUi, patchUi } from './state'
import { createTabStrip, type TabId, type TabStrip } from './tabstrip'
import { mountMemoir, type MemoirView } from './memoir'
import { mountReader, type ReaderView } from './reader'
import { mountPreview, type PreviewView } from './preview'
import { mountExplain } from './explain'
import { createTree, MEMOIR_PATH, type TreeController } from './tree'
import { registerLinkHost } from './livepreview'
import { registerTotpHost } from './totp'
import { SECRET_TEMPLATE, registerSecretsHost } from './secrets'
import { createVaultBar, type VaultBar } from './vaultbar'

/* ═══════════════════════════════════════════════════════════════════════════
 * 1.  The parts `boot()` puts together, and what the page last told the core.
 *     Which vault is open is `session.ts`'s.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** §5.11: the probe runs ONCE, on the first frame after the fixture is up. */
let probeDone = false

let tree: TreeController
let search: SearchPanel
let find: FindPanel | null = null
let tabs: TabStrip
let bar: VaultBar
let chromeHandle: ChromeHandle
/** The Memoir page (owner 03's `memoir.ts`) and the pane it takes over.
 *  Null until the boot path mounts it beside `#ed`. */
let memoir: MemoirView | null = null
let memoirPane: HTMLElement | null = null
/** §0.55 E108 — the EPUB reader. */
let reader: ReaderView | null = null
/** E112 — the preview of a file that is neither a note nor a book.  It lives
 *  in the note tab like a book, and like the reader it is dereferenced with
 *  `?.`: the harnesses that boot this file without a pane never mount it. */
let preview: PreviewView | null = null
/** Bumped by every surface change; an in-flight book open may not apply stale. */
let surfaceSeq = 0
/** The last `lastNote` this page sent for the open vault; at the open it is
 *  `info.lastNote`, which Rust has already made `open_note`.  `undefined`
 *  while no vault is applied. */
let lastNoteSent: string | null | undefined

/**
 * §0.55 E108 — `Import EPUB`, on a folder row or the empty space at the root.
 * The picker is the MAIN process's; this side only names the destination folder.
 * The core MOVES the chosen file (copy + unlink across filesystems), refreshes
 * the tree, and the imported row opens in the reader.
 *
 * A `null` answer is the user cancelling the dialog: no tree refresh, no
 * error, no state change.
 */
async function importEpubInto(parent: string): Promise<void> {
  if (isLost()) return
  const here = stillIn()
  try {
    const r = await importEpub(parent)
    if (r === null) return
    if (!here()) return
    await refreshTree()
    // The folder may have been collapsed; an import should be visible even
    // though the reader takes the pane.  `revealPath` expands ancestors only.
    tree.revealPath(r.path)
    await openNoteAt(r.path)
  } catch (err) {
    reportError(err, 'import-epub')
    await refreshTree()
    await openModal({
      title: 'EPUB import failed',
      detail: messageOf(err),
      buttons: [{ id: 'cancel', label: 'OK' }],
      defaultId: 'cancel',
    })
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 5.  The flows that span three modules at once.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** §3.5: FULL REBUILD, ALWAYS.  There is no delta path and there must not be
 *  one — the blob crosses the IPC once and the frontend re-flattens.
 *
 *  A reply that lands after a vault switch belongs to the closed vault and is
 *  dropped. */
async function refreshTree(): Promise<void> {
  const same = sameVault()
  try {
    const snapshot = await treeSnapshot()
    if (!same()) return
    tree.applySnapshot(snapshot)
    // Command 25, same refresh: the secret rows' mark.  A rel the blob does
    // not hold falls out in `setSecrets` and reconciles on the next refresh.
    const secrets = await secretNotes()
    if (!same()) return
    tree.setSecrets(secrets)
  } catch (err) {
    reportError(err, 'tree-snapshot')
  }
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

/** Every `lastNote` goes through here, so the page knows what it last told
 *  Rust (`save_ui_state` makes it `AppState.open_note`). */
function patchLastNote(path: string | null): void {
  lastNoteSent = path
  patchUi({ lastNote: path })
}

/** The note tab now holds `path`: its label, the tree's active row and
 *  `lastNote`, always all three.  Which tab is lit is the caller's. */
function nameNoteTab(path: string | null): void {
  tabs.setNote(path)
  tree.setActivePath(path)
  patchLastNote(path)
}

/** Commands 28 and 30 claim `AppState.open_note` when their read lands, and a
 *  read already sent cannot be called back.  An open the page then abandons
 *  (a newer surface won, or a later step failed) re-sends the page's own
 *  `lastNote` at once, so the note left in the editor keeps its §1.4
 *  external changes.  Never across a vault switch: the callers check. */
function reassertOpenDocument(): void {
  if (lastNoteSent === undefined) return
  patchUi({ lastNote: lastNoteSent })
  void flushUi()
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
    tabs.setNote(next)
    patchLastNote(next)
    if (view.visible()) tree.setActivePath(next)
  }
}

/**
 * [M] Obsidian 1.13.7 prompts for neither creation gesture.  New note creates
 * `Untitled.md` at once, opens it and puts the caret in the inline title with
 * the name selected; New folder opens an inline editor on a fresh row of the
 * tree and creates on commit.
 */
function newNoteIn(parent: string): void {
  if (isLost()) return
  void (async () => {
    try {
      // `null` asks the backend for its own unique default, so two rapid
      // invocations cannot collide on one name.
      const r = await createNote(parent, undefined)
      await refreshTree()
      await openNoteAt(r.path)
      focusInlineTitle()
    } catch (err) {
      reportError(err, 'create-note')
    }
  })()
}

/**
 * Obsidian puts the caret in the new note's title with the whole name
 * selected, so typing replaces `Untitled`. The click path computes a caret
 * offset from the pointer; dispatching without one leaves `caret` undefined,
 * which is the branch in editor.ts that selects all.
 */
function focusInlineTitle(): void {
  const el = document.querySelector<HTMLElement>('.nc-title')
  if (!el) return
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
}

function newFolderIn(parent: string): void {
  if (isLost()) return
  const handle = tree.beginCreate(parent, {
    initial: 'Untitled',
    select: 'all',
    async onCommit(name: string) {
      await createFolder(parent, name)
      await refreshTree()
      return { ok: true as const }
    },
  })
  // A collapsed or off-screen parent has no row to host the editor: ask in the
  // dialog rather than silently do nothing.
  if (!handle) {
    promptForName({
      title: 'New folder in ' + (parent === '' ? vaultInfo()?.name ?? 'vault' : parent),
      initial: 'Untitled',
      async commit(name) {
        await createFolder(parent, name)
        await refreshTree()
      },
    })
  }
}

/**
 * `New secret file`.  Like the other two gestures it does not prompt (§0.17
 * E22): the tree's inline row editor takes the name, and the file opens with
 * the template in it.
 *
 * `beginCreate` validates the name with the shared rules, and an exact-name
 * `createNote` that collides keeps the row open with the message under it (§7.3
 * case 11), instead of leaving an `Untitled 3.md` nobody asked for.
 */
function newSecretIn(parent: string): void {
  if (isLost()) return
  const handle = tree.beginCreate(parent, {
    initial: 'Untitled',
    select: 'all',
    // A note shows the stem and the commit re-appends the extension —
    // Obsidian's own shape, same as `renameFlow` (§3.6 keeps `.md` on the
    // wire only).
    suffix: '.md',
    async onCommit(name: string) {
      await createSecretNote(parent, name)
      return { ok: true as const }
    },
  })
  // A collapsed or off-screen parent has no row to host the editor — the same
  // fallback `newFolderIn` keeps for the same reason.
  if (!handle) {
    promptForName({
      title: 'New secret file in ' + (parent === '' ? vaultInfo()?.name ?? 'vault' : parent),
      initial: 'Untitled',
      suffix: '.md',
      async commit(name) {
        await createSecretNote(parent, name)
      },
    })
  }
}

/**
 * The second half of both secret-file creation paths: exact-name create,
 * open, and template fill through the ordinary dispatch + flush path, so a
 * failure here is a reported flush error and not a half-created file.  There
 * is no inline title to focus: in secret mode the editor is not an editable
 * surface.
 */
async function createSecretNote(parent: string, name?: string): Promise<void> {
  // `name: undefined` asks the backend for its own unique default, so two
  // rapid invocations cannot collide on one name.
  const r = await createNote(parent, name)
  await refreshTree()
  if (!await openNoteAt(r.path)) return
  if (fillEmptyNote(SECRET_TEMPLATE)) {
    // The first refresh happened while the file was still empty, so it cached
    // an ordinary verdict — and `Node.mtime` is whole seconds, so a write in
    // that same second would not move the cache key.  The write path
    // invalidates the verdict; this second refresh is what asks again, so the
    // row turns secret when the template lands, not on a later restart.
    try {
      await editorFlush('manual')
      await refreshTree()
    } catch {
      /* the flush error is already reported through `onFlushError` */
    }
  }
}

/**
 * spec-04 §8.3 step 1 — an in-app folder rename KEEPS ITS SUBTREE EXPANDED.
 *
 * The expansion set is keyed by path (CONTRACT §3.4) and the core's rename moves
 * every path under the folder at once.  With the old keys still in the set,
 * `restore()` would find neither, and the folder the user just renamed would
 * collapse under them.
 *
 * `setExpanded` before `refreshTree()` and never after: `applySnapshot` runs
 * `restore()` against whatever the set holds at that moment.
 */
function rekeyExpanded(oldPath: string, newPath: string): void {
  if (oldPath === newPath) return
  let moved = false
  const next = tree.expanded().map((p) => {
    if (!isUnderPath(p, oldPath)) return p
    moved = true
    return rebasePath(p, oldPath, newPath)
  })
  if (!moved) return
  tree.setExpanded(next)
  // `setExpanded` is the READ path and fires no `onExpandedChanged`, so the
  // persisted copy would keep the dead keys until the next expand or collapse —
  // i.e. across a restart, which is exactly when it would be believed.
  patchUi({ expanded: next })
}

/**
 * §7.3 case 4.  The new path comes back in `RenameResult.path` and is ADOPTED,
 * never recomputed here: `rename_entry` updates `AppState.open_note` under the
 * write lock (M54), and a guessed string would drift from it on the first
 * sanitised character.
 *
 * [S] The editor is the tree ROW, as in Obsidian's `startRenameFile`, with the
 * whole name selected.  The field shows the name without its extension, and the
 * commit puts the ORIGINAL extension back (`getTitle()` is `file.basename`;
 * `getNewPathAfterRename` re-appends it).  The dialog is only the fallback for a
 * path with no row to host the field.
 */
function renameFlow(path: string, isDir: boolean): void {
  if (isLost()) return
  // A folder shows its whole name; a note and a book show the STEM the row
  // drew (`displayName` strips both extensions).  `inline-edit.ts` always
  // appends `suffix`, so passing a book's full `Book.epub` would commit
  // `Book.epub.epub`.  An attachment (E112) shows Obsidian's basename and keeps
  // its extension in its ON-DISK case ([C]: Obsidian lowercases it); one with
  // no extension has nothing to keep.
  const book = !isDir && isBookPath(path)
  const attachment = !isDir && !book && !isNotePath(path)
  const split = attachment ? splitExt(basename(path)) : null
  const shown = isDir ? basename(path) : split ? split.stem : displayName(path)
  const suffix = isDir ? '' : book ? basename(path).slice(-5) : split ? (split.ext ? '.' + split.ext : '') : '.md'

  async function commit(name: string): Promise<void> {
    // F35: the rename runs ON the editor's write chain — a write that passed
    // step 1 must not rename its temp over the old path after the move — and
    // hands the editor the rename ITSELF.  `adoptRenamedPath` checks the open
    // note at call time, so a note opened during the IPC is left alone; a
    // `currentPath()` read before the await would be stale.
    // F56: the vault is captured before the IPC for the same reason as in
    // `deleteFlow`.  The IPC cannot be un-sent, but after a switch the editor and
    // the expansion set stay untouched and the refresh shows reality.
    const here = stillIn()
    await runOnWriteChain(async () => {
      const r = await renameEntry(path, name)
      if (!here()) return
      adoptRenamedPath(path, r.path)
      rekeyExpanded(path, r.path)
      rekeyBookmarks(path, r.path)
      adoptReaderPath(path, r.path)
    })
    await refreshTree()
  }

  const opened = tree.beginRename(path, {
    initial: shown,
    select: 'all',
    suffix,
    async onCommit(name: string) {
      // A throw becomes `{ok:false, message}` inside the shared editor, so a
      // VaultError keeps the field open under the row with the reason beneath
      // it — §7.3 case 11's "nothing is silently accepted-then-rejected".
      await commit(name)
      return { ok: true as const }
    },
  })
  if (opened) return

  // No row to host it: the path is not in the tree at all (a snapshot has not
  // landed yet, or it went away under us).  `rowHost` already un-collapses
  // ancestors, so this is not the collapsed-parent case.
  promptForName({
    title: 'Rename ' + (isDir ? 'folder' : book ? 'book' : attachment ? 'file' : 'note'),
    initial: shown,
    select: 'all',
    suffix,
    commit,
  })
}

/**
 * Drag-to-move drop: `sources` (already top-level-filtered, already validated,
 * in blob order) into `destParent` (`''` = vault root). Obsidian's `MA` +
 * `renameFile` per entry, transcribed: one command 24 per entry, sequentially
 * (each re-walks, so the next uniquification sees the last move), then one
 * refresh. The open note follows like a rename (it IS the moved thing or under
 * a moved folder); expansion rekeys like a rename; a failure is reported and
 * the rest continue (there is no cancel on a drop, unlike `deleteTargets`).
 */
function moveFlow(sources: { path: string; isDir: boolean }[], destParent: string): void {
  if (isLost()) return
  if (sources.length === 0) return
  void (async () => {
    try {
      for (const s of sources) {
        try {
          // F35: one entry at a time, each on the editor's write chain (see
          // `renameFlow`'s commit above), handing the editor the move itself.
          // F56: like the rename, a switch under the move leaves the editor
          // and the expansion set alone.
          const here = stillIn()
          const r = await runOnWriteChain(async () => {
            const moved = await moveEntry(s.path, destParent)
            if (!here()) return null
            adoptRenamedPath(s.path, moved.path)
            return moved
          })
          if (r !== null) {
            rekeyExpanded(s.path, r.path)
            rekeyBookmarks(s.path, r.path)
            adoptReaderPath(s.path, r.path)
          }
        } catch (err) {
          reportError(err, 'move')
        }
      }
      await refreshTree()
    } catch (err) {
      reportError(err, 'move')
    }
  })()
}

/**
 * A FAILED DELETE MUST NEVER LOOK LIKE "NOTHING HAPPENED".  The shipped window
 * has no error console, so a row that simply stays in the tree would explain
 * nothing: a denied permission, a locked file, a full disk and a read-only
 * folder all look the same.
 *
 * Two buttons, because §1.6.1 allows two or three.  The entry is still on disk,
 * so the second is `Show in Finder` (command 20), the one way from here to deal
 * with the file by hand.  Nothing here offers `permanent: true` as a retry: an
 * error dialog that answers "the Trash refused" with a one-click `unlink` is the
 * data loss that flag exists to prevent.
 */
async function reportDeleteFailure(path: string, isDir: boolean, err: unknown): Promise<void> {
  const kind = kindOf(err)
  // Only claim the entry survived where that is actually known to be true.
  // `trashUnavailable` is the refusal `dl_27` pins: the note is byte-unchanged
  // and still in the vault.  `notFound` is the opposite — it is already gone —
  // and a message that told the user to look for it would send them hunting for
  // a file that does not exist.
  const stillThere = kind === 'trashUnavailable' || kind === 'io'
  const noun = isDir ? 'folder' : isBookPath(path) ? 'book' : isNotePath(path) ? 'note' : 'file'
  const pick = await openModal({
    title: 'Could not delete ' + displayName(path),
    detail:
      messageOf(err) +
      (stillThere
        ? ' The ' + noun + ' was not moved to the Trash and is still in your vault.'
        : ' The ' + noun + ' was not moved to the Trash.'),
    buttons: [
      // The id is `keep`, not `ok`: a test holds every shipped `defaultId` to the
      // ids that MEAN "change nothing" (§1.6.1 [N1]), and dismissing this dialog
      // changes nothing.  The label the user reads may differ from the id.
      { id: 'keep', label: 'OK' },
      { id: 'reveal', label: 'Show in Finder' },
    ],
    defaultId: 'keep',
  })
  if (pick === 'reveal') {
    // A failure here is genuinely residue — the dialog has already told the
    // user what went wrong, and a second dialog about the first dialog's
    // button would stack, which §1.6.1 behaviour 5 forbids.
    await revealInOs(path).catch((e: unknown) => reportError(e, 'reveal'))
  }
}

/**
 * The secret entry's delete confirm.  Its Delete button sits one click from Copy
 * and a misclick destroys a credential, so it asks through the app's one modal,
 * in the file confirm's shape.
 *
 * ONE deliberate divergence from the file confirm: NO `focusId`.  The file
 * confirm focuses Delete, as measured — but a file delete lands in the Trash
 * and an entry delete is an edit with no undo surface in the viewer, so
 * Return must land on Cancel (§1.6.1 behaviour 1), not on destruction.
 */
async function confirmDeleteSecret(label: string): Promise<boolean> {
  const pick = await openModal({
    title: 'Delete secret',
    detail: [
      'Are you sure you want to delete \u201c' + label + '\u201d?',
      'This cannot be undone.',
    ],
    buttons: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'delete', label: 'Delete', destructive: true, cta: true },
    ],
    defaultId: 'cancel',
  })
  return pick === 'delete'
}

/**
 * §7.3 case 3 — THE DIRTY-DELETE PATH.  Steps 5 and 6 are here; steps 1-4 are
 * `editor.ts`'s `guardDeleteOfOpenNote()`.
 *
 * The dialogs come one after the other, never stacked (§1.6.1 behaviour 5): the
 * confirm, always; the guard's "has unsaved changes", only when the open note is
 * dirty and goes too, itself or with its folder; an error report, only when
 * `delete_entry` refuses.
 *
 * WHY THE GUARD IS CALLED AND NOT INLINED.  Its steps — cancel both timers,
 * settle the write in flight, decide, flush, settle again — are all `editor.ts`
 * state.  To read `isDirty()` here and then act on it is to use a value that can
 * change across the awaits between them.
 *
 * WHY IT SETTLES TWICE (§7.1 rule 1, F3).  An autosave never creates a file, so
 * one issued AFTER the delete cannot bring the note back (`dl_05`).  That does
 * not stop a write that had already passed step 1b when the delete landed, a
 * measured 5.04 ms window on an 11 KB note.  The guard returns only when no
 * write is in flight and none is armed, and only then is `delete_entry` sent.
 * None of this is redundant.
 *
 * [S] The confirm is Obsidian 1.13.7's: title `Delete file` / `Delete folder`,
 * the FULL name with its extension (`e.name`, not the stem), a non-empty
 * folder's two amber rows, Cancel and a SOLID-red Delete that has the focus, an
 * X that answers Cancel.  [C] Obsidian's `Don't ask again` is left out.
 *
 * Returns whether the caller should CONTINUE a multi-delete: `'cancelled'`
 * (the confirm, or the dirty guard behind it, said stop) breaks the loop;
 * `'deleted'` and `'failed'` (reported on its own dialog) both continue.
 */
async function deleteFlow(path: string, isDir: boolean): Promise<'deleted' | 'failed' | 'cancelled'> {
  if (isLost()) return 'cancelled'

  // F56: the confirm is an await — a vault switch under the dialog must not
  // retarget the pending relative path into the new vault.
  const here = stillIn()
  const same = sameVault()
  const name = basename(path)
  const warnings: string[] =
    isDir && (tree?.descendantCount(path) ?? 0) > 0
      ? ['This folder is not empty.', 'If you continue, all files inside this folder will be deleted.']
      : []
  const confirm = await openModal({
    title: 'Delete ' + (isDir ? 'folder' : 'file'),
    detail: [
      'Are you sure you want to delete \u201c' + name + '\u201d?',
      'It will be moved to your system trash.',
    ],
    warnings,
    buttons: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'delete', label: 'Delete', destructive: true, cta: true },
    ],
    defaultId: 'cancel',
    focusId: 'delete',
  })
  if (confirm !== 'delete') return 'cancelled'
  // F56: the vault changed under the dialog (or was lost) — the relative
  // path no longer names the file the user was asked about.
  if (!here()) return 'cancelled'

  // The open document is affected when it IS the deleted thing, or when the
  // deleted thing is one of its ancestor folders — §7.3 case 6 is case 5 with a
  // folder in front of it, and both reach here.  A book lives in the same tab
  // as a note, but it has no dirty buffer: only the note takes the guard.
  const editorPath = currentPath()
  const hitsEditor = editorPath !== null && isUnderPath(editorPath, path)

  if (hitsEditor) {
    // Steps 1-4.  Never throws.  `'abort'` means the user said Cancel, or the
    // flush behind "Save and delete" was REFUSED — and on a refusal the delete
    // MUST NOT happen, because the file on disk is then the only copy of
    // anything and the buffer is the only copy of the edits.
    const guard = await guardDeleteOfOpenNote(displayName(path))
    if (guard === 'abort') return 'cancelled'
  }

  // Steps 5 and 6.  The user goes on working while the delete runs, and
  // `showEmpty()` drops text without writing it: from here on, what the tab
  // holds and which vault is open are asked again, never remembered.  A vault
  // that is only LOST still has its pane to settle; one that was switched does
  // not, because `releaseVault` emptied the pane.
  try {
    await deleteEntry(path, false)
  } catch (err) {
    reportError(err, 'delete')
    // STEP 6 RUNS EVEN WHEN STEP 5 FAILS: a `'proceed'` from the guard means
    // step 4 already cleared the editor's open note, so the pane shows text it
    // can no longer save.  Nothing is lost by closing it — the buffer was
    // written to disk, or the user said to drop it — and text left on screen
    // would LOOK recoverable and not be.
    //
    // Only while nothing else holds the tab.  The file is still there, so a
    // book needs no closing, and neither does the note if it was opened again.
    if (hitsEditor && same() && noteTabPath() === null) {
      showEmpty()
      hideFind()
    }
    // The pane is settled BEFORE the dialog goes up, so the modal is the last
    // thing drawn and the user is not answering a question over a stale pane.
    await reportDeleteFailure(path, isDir, err)
    return same() ? 'failed' : 'cancelled'
  }
  // The new vault may have a file of the same name; nothing of it is forgotten.
  if (!same()) return 'cancelled'
  forgetCursor(path)
  for (const view of [reader, preview]) {
    const shown = view?.path() ?? null
    if (!view || shown === null || !isUnderPath(shown, path)) continue
    view.close()
    // The note tab's document is gone: what `showEmpty`'s `onEmpty` does for
    // a note, so the tab does not go on naming a deleted file.
    nameNoteTab(null)
  }
  // Nothing holds the tab, or the deleted note was opened again meanwhile.  New
  // text in it stays: the refresh below marks the note detached, and its bar
  // offers to save it elsewhere.
  const held = noteTabPath()
  if (hitsEditor && (held === null || (isUnderPath(held, path) && !isDirty()))) {
    showEmpty()
    hideFind()
  }
  // `reader.close()` saves the position before the file is gone; drop every
  // exact/descendant key after that save so no bookmark outlives its book.
  forgetBookmarks(path)
  await refreshTree()
  return same() ? 'deleted' : 'cancelled'
}

/**
 * [C] Delete applies to a whole shift-selection, not just the row under the
 * cursor.  [S] The shape is Obsidian's (`onDeleteSelectedFiles` →
 * `removeSelection` → one `promptForDeletion` PER file): N files mean N confirms,
 * each with its own name in it, and a Cancel stops the sequence rather than
 * skipping to the next file.
 *
 * [D] A folder swallows its selected descendants: a second confirm for a note
 * that is already gone would read as a bug, and its `notFound` report would send
 * the user hunting for a file that does not exist.
 */
async function deleteTargets(entries: { path: string; isDir: boolean }[]): Promise<void> {
  const roots = entries.filter(
    (e) => !entries.some((o) => o.isDir && o.path !== e.path && e.path.startsWith(o.path + '/'))
  )
  for (const e of roots) {
    if ((await deleteFlow(e.path, e.isDir)) === 'cancelled') return
  }
}

/**
 * `Copy file content`.  The pasted text is the FILE NAME, a blank line, then the
 * body as it sits on disk, so a snippet pasted elsewhere still says which note
 * it came from.
 *
 * THE READ DOES NOT CLAIM THE NOTE.  `readNote(path, false)` is command 8's
 * unclaimed form: reading a row to copy it must not make it the core's
 * `open_note`, or the watcher would stop reporting external changes to the note
 * the editor actually holds.
 *
 * THE WRITE TRIES THE ASYNC CLIPBOARD FIRST and command 23 second:
 * `navigator.clipboard` has no length cap, while `copy_text` refuses more than
 * 4,096 characters.  This handler has already awaited the file read, so unlike
 * `copyAbsolutePath` it can lose the click or the focus, and then the command
 * carries it.
 */
async function copyFileContent(path: string): Promise<void> {
  let text: string
  try {
    const read = await readNote(path, false)
    text = basename(path) + '\n\n' + read.text
  } catch (err) {
    reportError(err, 'copy-content')
    return
  }
  const fallback = (): void => {
    void copyText(text).catch((err: unknown) => reportError(err, 'copy-content'))
  }
  try {
    void navigator.clipboard.writeText(text).catch(() => fallback())
  } catch (err) {
    fallback()
  }
}

/**
 * §0.12 E14 — `Copy absolute path`.  No IPC and no command: `VaultInfo.root` is
 * already the absolute vault root (§1.5), and §1.3's table is closed.
 *
 * NOT `async`, and nothing may be awaited before the write: the engine wants it
 * to start inside the click, which is why `menu.ts`'s `activate()` calls
 * `onSelect()` in the click's own task.
 *
 * A failure is REPORTED, not swallowed: a copy that silently did nothing looks
 * like one that worked until the user pastes.  There are two shapes of it: a
 * rejected promise, which `.catch` takes, and a missing `navigator.clipboard`,
 * which throws before there is a promise, so the `try` takes that one.
 */
function copyAbsolutePath(rel: string): void {
  const root = vaultRoot()
  // No vault open: the menu is unreachable in that state (there is no tree to
  // right-click), so this is a guard against a future caller, not a live case.
  if (root === null) return
  try {
    void navigator.clipboard
      .writeText(absolutePath(root, rel))
      .catch((e: unknown) => reportError(e, 'copy-path'))
  } catch (err) {
    reportError(err, 'copy-path')
  }
}

/**
 * §0.16 E18 — three menus, and the create rows are in two of them.  [S] Like
 * Obsidian's (built inside `if (t instanceof ZT)`, its folder branch), a create
 * is offered only where its destination is plain: INSIDE this folder, or at the
 * ROOT from empty space.
 */
function rowMenu(ev: MouseEvent, path: string | null, isDir: boolean): void {
  const opts = { x: ev.clientX, y: ev.clientY, label: 'Row actions' }
  if (path === null) {
    openMenu(
      emptySpaceMenu({
        newNote: () => newNoteIn(''),
        newFolder: () => newFolderIn(''),
        newSecret: () => newSecretIn(''),
        importEpub: () => { void importEpubInto('') },
        // '' IS the vault root (§1.1), and `absolutePath(root, '')` is the
        // root alone — no trailing slash.
        copyPath: () => copyAbsolutePath(''),
      }),
      opts
    )
    return
  }
  // The three that act on THIS entry, whatever it is.
  const onThis = {
    rename: () => renameFlow(path, isDir),
    copyPath: () => copyAbsolutePath(path),
    // When the row sits inside a shift-selection the menu deletes the WHOLE
    // selection, not just the row — the standard file-browser subject rule, and
    // the dialog names every file anyway.
    remove: () => { void deleteTargets(deleteSubject(path, isDir)) },
  }
  if (!isDir) {
    // A note alone has text to copy; a book is a ZIP and an attachment (E112)
    // is any bytes, so both take the entry rows alone.  `folderRowMenu` takes
    // no file-content action.
    if (isNotePath(path)) openMenu(fileRowMenu({ ...onThis, copyContent: () => copyFileContent(path) }), opts)
    else openMenu(bookRowMenu(onThis), opts)
    return
  }
  openMenu(
    folderRowMenu({
      ...onThis,
      // `path`, not `parentOf(path)`: a create on a folder row lands INSIDE it.
      newNote: () => newNoteIn(path),
      newFolder: () => newFolderIn(path),
      newSecret: () => newSecretIn(path),
      importEpub: () => { void importEpubInto(path) },
    }),
    opts
  )
}

/**
 * The delete subject for a row gesture (menu Delete, Delete key): the whole
 * shift-selection when the row is in it, else the row alone.  The keyboard
 * path leans on the same rule — a live selection wins over the cursor row,
 * which is Obsidian's `getSelectedItems` (selection, else focused item).
 */
function deleteSubject(path: string, isDir: boolean): { path: string; isDir: boolean }[] {
  const sel = tree?.getSelection() ?? []
  if (sel.some((s) => s.path === path)) return sel
  return [{ path, isDir }]
}

function hideFind(): void {
  find?.hide()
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
  find?.toggle()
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
  if (path === MEMOIR_PATH) return openMemoir()
  if (isBookPath(path)) return openBookAt(path)
  // E112: the one gate in front of the editor.  A path that is not a note
  // never reaches `openNote`, whose autosave would otherwise own the file.
  if (!isNotePath(path)) return openPreviewAt(path)
  const seq = ++surfaceSeq
  // A note replaces any book or preview, including one still being read;
  // cancel the in-flight read first so it cannot paint over the note later.
  reader?.cancelOpen()
  preview?.cancelOpen()
  hideFind()
  if (memoir?.visible()) await closeMemoir()
  // A book is only stepped aside AFTER the note read succeeds, so a failed
  // open leaves the reader exactly where it was.
  const r = await openNote(path)
  if (!r.ok) {
    reportError(r.err, 'open-note')
    // F54: the tree already moved its active row to the clicked note —
    // put it back on the note that is actually open, or a later
    // disappearance of the clicked row detaches a healthy note.
    tree.setActivePath(noteTabPath())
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
    tree.setActivePath(openDocumentPath())
    return false
  }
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
    // landed and claimed `open_note` all the same.
    if (here()) reassertOpenDocument()
    return false
  }
  if (!ok) {
    reassertOpenDocument()
    tree.setActivePath(openDocumentPath())
    return false
  }
  // The note was still on screen during the read.  Text typed since the first
  // flush must be written before `showEmpty()` drops the buffer.
  if (!(await noteIsWritten('open-book'))) {
    if (reader.path() === path) reader.close()
    reassertOpenDocument()
    tree.setActivePath(openDocumentPath())
    return false
  }
  // The book replaces the editor in the ONE fixed note tab.  `showEmpty()`
  // clears the editor's open-note state (it is already flushed) and its
  // `onEmpty` hook clears the tab/active row; the lines after give
  // the tab to the book.
  showEmpty()
  preview?.close()
  nameNoteTab(path)
  tabs.setActive('note')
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
    tree.setActivePath(openDocumentPath())
    return false
  }
  let ok = false
  try {
    ok = await preview.open(path)
  } catch (err) {
    reportError(err, 'open-file')
  }
  if (seq !== surfaceSeq || !here()) {
    // Another surface or a vault switch won the race; it owns the pane now.
    // The read may have landed and claimed `open_note` all the same.
    if (here()) reassertOpenDocument()
    return false
  }
  if (!ok) {
    if (preview.path() === path && !preview.visible() && openDocumentPath() === null) {
      // The file the note tab kept behind Memoir cannot be read again (it is
      // gone): nothing is left to show, so the tab empties as for a delete
      // rather than leaving a blank pane under a lit Memoir tab.
      preview.close()
      tabs.setNote(null)
      tabs.setActive('note')
      patchLastNote(null)
    } else reassertOpenDocument()
    tree.setActivePath(openDocumentPath())
    return false
  }
  // Text typed into the note during the read is written before `showEmpty()`
  // drops the buffer.
  if (!(await noteIsWritten('open-file'))) {
    if (preview.path() === path) preview.close()
    reassertOpenDocument()
    tree.setActivePath(openDocumentPath())
    return false
  }
  showEmpty()
  if (reader !== null && (reader.path() !== null || reader.visible())) reader.close()
  nameNoteTab(path)
  tabs.setActive('note')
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
  if (isLost() || vaultRoot() === null || memoir === null || memoirPane === null) return false
  if (memoir.visible()) return true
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
  if (isDirty()) return false
  memoirPane.classList.add('is-memoir')
  tabs.setActive('memoir')
  tree.setActivePath(null)
  memoir.show()
  return true
}

/** Step the page aside for the note tab: every opener's first move, and half of
 *  a tab switch.  The page is flushed, and leaves even if the write is refused. */
async function closeMemoir(): Promise<boolean> {
  if (memoir === null || memoirPane === null) return false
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
  memoirPane.classList.remove('is-memoir')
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
    const p = tabs.path
    if (p !== null) await openNoteAt(p)
  })()
}

/** F66 (§7.3 case 5): Save as… for a detached note. The prompt opens on the
 *  old stem; committing an existing name throws, which keeps the field open
 *  with the reason instead of closing over the failure. When the old folder
 *  is gone too, the first commit says so and the NEXT commit saves at the
 *  top of the vault — never silently. */
function saveAsPrompt(): void {
  const cur = currentPath()
  if (!cur) return
  const parent = parentOf(cur)
  let parentGone = false
  promptForName({
    title: 'Save a copy of this note',
    initial: displayName(cur),
    select: 'all',
    suffix: '.md',
    async commit(name) {
      const dest = !parentGone && parent !== '' ? parent + '/' + name : name
      try {
        await saveAs(dest)
      } catch (e) {
        if (!parentGone && parent !== '' && kindOf(e) === 'notFound') {
          parentGone = true
          throw new Error('The folder "' + parent + '" no longer exists. Save at the top of the vault instead?')
        }
        throw e
      }
      await refreshTree()
    },
  })
}

/* §0.38 E85 — WHAT A CLICKED LINK DOES.  `livepreview.ts` decides WHETHER a
 * link was clicked and reads its target out of the document; it resolves
 * nothing and opens nothing, because it does not know what a vault is.  This
 * does, and it is three lines of policy:
 *
 *   external  ->  command 22, which allowlists the scheme in the MAIN process.
 *   internal  ->  `TreeBlob.resolveLink`, then the one route into the editor.
 *
 * AN UNRESOLVED WIKILINK DOES NOTHING, and that is a decision.  Obsidian CREATES
 * the note (`getFirstLinkpathDest` misses -> `fileManager.createNewFile`).
 * Creating a file from a click is a write to the vault, it is the one thing
 * `KNOWN-ISSUES.md` LP-7 says Cairn cannot even DRAW yet (it has no resolved /
 * unresolved state, so every wikilink looks openable), and a write nobody can
 * see coming is worse than a click that does nothing.  Named in LP-8.
 *
 * `#subpath` IS PARSED AND THEN IGNORED — Cairn has no heading index, so the
 * note opens at the top.  Parsing it is not waste: it is what stops
 * `[[Note#Heading]]` looking for a file called `Note#Heading`.
 */
function linkHost(): void {
  registerLinkHost({
    external(url) {
      void openExternal(url).catch((err) => reportError(err, 'open-external'))
    },
    internal(path) {
      const blob = tree?.blob() ?? null
      if (blob === null) return
      const hit = blob.resolveLink(path, currentPath())
      if (hit === null) return
      void openNoteAt(hit)
    },
  })

  /* §0.46 E94 — the `totp` block's one seam.  Same shape and same reason as the
     link host above: `totp.ts` is a CM6 widget and must not import `ipc.ts`
     (§6.4), so `main.ts` — whose whole job is wiring — hands it the command. */
  registerTotpHost({
    copyText: (text) => copyText(text),
    onError: reportError,
  })
  /* The secret file's viewer copies through the same command, for the same
     reason: `secrets.ts` is a viewer and must not import `ipc.ts` (§6.4). */
  registerSecretsHost({
    copyText: (text) => copyText(text),
    onError: reportError,
    confirmDelete: (label) => confirmDeleteSecret(label),
  })
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 6.  §4.3 — the vault switch.  The order is normative on both sides and steps
 *     1-5 are the FRONTEND's, run before Rust is asked for anything.
 * ═══════════════════════════════════════════════════════════════════════════ */
async function releaseVault(reason: string): Promise<void> {
  ++surfaceSeq
  // 1. On REJECT, ABORT the switch and show the error.  Never discard.  This
  //    `await` is the abort: `pickAndSwitch` in vaultbar.ts leaves the current
  //    vault open and untouched when this promise rejects.  A RESOLVED flush
  //    that left the buffer dirty (conflicted/detached `skipped`) aborts the
  //    same way — resolution is not proof of a write.
  await editorFlush(reason as FlushReason)
  if (isDirty()) {
    throw lastNoteError() ?? { kind: 'conflict', message: 'the note was not saved' }
  }
  // The Memoir page holds its own dirty buffer outside the editor: flush it
  // under the same abort rule, and drop its session once it is clean — it
  // belongs to the outgoing vault and must not survive into the next one.
  if (memoir !== null) {
    await memoir.flush().catch((err) => {
      reportError(err, 'flush-memoir')
      throw lastNoteError() ?? { kind: 'conflict', message: 'the journal was not saved' }
    })
    if (memoir.isDirty()) {
      throw { kind: 'conflict', message: 'the journal was not saved' }
    }
    memoir.reset()
    memoirPane?.classList.remove('is-memoir')
  }
  // The reader has no unsaved text, only a position.  Queue it under the
  // OUTGOING vault's key before `flushUi` below, then drop the parsed book and
  // the bookmark map; both belong to the vault being closed.
  reader?.flushProgress()
  reader?.reset()
  preview?.reset()
  loadBookmarks({})
  // 2. Persist state.json for the OUTGOING vault, then stop accepting patches
  //    for it — anything steps 3-5 produce belongs to a vault that is closing
  //    and would be filed under the incoming vault's key.  The tree debounces
  //    its own expansion/scroll persists, so those join the queue first.
  tree.flushPersist()
  await flushUi()
  discardPendingUi()
  // F38: keystrokes typed between the step-1 check and this line. `showEmpty`
  // drops the buffer, so re-check first — aborting here keeps the text.
  if (isDirty()) {
    throw lastNoteError() ?? { kind: 'conflict', message: 'the note was not saved' }
  }
  // 3. `view.setState(EditorState.create({doc:'',extensions}))`, NOT
  //    `view.destroy()`: there is exactly ONE EditorView for the process
  //    lifetime (M70), and `showEmpty()` is that call.
  showEmpty()
  hideFind()
  // 4. Cancel the search and clear the panel.
  search.reset(null)
  // 5. Drop the blob and the per-vault view state.  The next `applySnapshot`
  //    replaces the ui/visible arrays and the name cache wholesale (§3.5).
  tree.setActivePath(null)
  tree.setExpanded([])
  // The collapse above re-arms the scroll persist with the closing tree's
  // scrollTop; it must not fire into the incoming vault's state.
  tree.cancelPersist()
  tabs.setMemoirVisible(false)
  tabs.setActive('note')
  // Steps 3-5 queued patches of their own (`showEmpty`'s `{ lastNote: null }`
  // above all); they belong to the closing vault, which step 2 already wrote.
  discardPendingUi()
  vaultReleased()
  lastNoteSent = undefined
  probeDone = true // never re-run the §5.11 probe across a switch
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 7.  `nc://vault-opened` — the ONE place a vault is applied.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** §0.64 E117: what a crashed page left unsaved, until this page puts it back. */
let heldDrafts: HeldDraft[] = []

const sendDraft = (kind: DraftKind) => (d: DraftBody | null): void =>
  emitDraft(kind, d === null ? null : { ...d, root: lostRoot() ?? vaultRoot() })

/** Put back the text of a crashed page, for the vault at `root`.  `note` says the
 *  note is in the editor, so the caller must not open another over it.  Text that
 *  cannot be put back is shown to the user, never dropped in silence. */
function recoverDrafts(root: string): { any: boolean; note: boolean } {
  const drafts = heldDrafts
  heldDrafts = []
  const stuck: HeldDraft[] = []
  let any = false
  let note = false
  for (const d of drafts) {
    const ok = d.root === root && (d.kind === 'note' ? restoreDraft(d) : memoir?.restoreDraft(d) ?? false)
    if (!ok) stuck.push(d)
    else {
      any = true
      if (d.kind === 'note') note = true
    }
  }
  if (stuck.length > 0) void offerStuckText(stuck).catch((e: unknown) => reportError(e, 'recover-draft'))
  return { any, note }
}

async function offerStuckText(stuck: HeldDraft[]): Promise<void> {
  const pick = await openModal({
    title: 'Some unsaved text could not be put back.',
    detail: 'You were writing it in ' + stuck.map((d) => d.path).join(' and ') + ' when Cairn crashed. Copy it now and paste it where you want it.',
    buttons: [
      { id: 'keep', label: 'Copy the text' },
      { id: 'discard', label: 'Discard it', destructive: true },
    ],
    defaultId: 'keep',
  })
  if (pick !== 'discard') await copyText(stuck.map((d) => d.text).join('\n\n'))
}

async function applyVaultInfo(info: VaultInfo): Promise<void> {
  const switched = vaultRoot() !== info.root
  // Asked after every `await`: a slow reply must not put this vault's scroll,
  // note or sort into the one opened meanwhile.  A rescan keeps the root, so it
  // stops nothing.
  const replaced = (): boolean => vaultRoot() !== info.root
  // The vault whose loss this page is showing: its note may still be held here.
  const cameBack = lostRoot() === info.root
  vaultApplied(info)
  if (switched) lastNoteSent = info.lastNote
  // §0.55 E108's READ PATH.  `info.bookmarks` is already sanitised by Rust and
  // is per-vault keyed; the reader hands positions back through `patchUi`.
  if (switched) loadBookmarks(info.bookmarks)

  chromeHandle.vaultRestored()
  // §3.3: both banners, both independent bits.  They are siblings of the
  // scroller and shorten it; the vault bar does not move.
  setCapBanners(info.truncated, info.truncatedDepth)
  // §7.3 case 16 — `watching` decides in BOTH directions, because the event can be
  // missed: the vault opens on its own thread and may report before this page
  // listens.  A missed one would leave a dead tree with no bar, and the bar is the
  // only host of `[ Refresh ]`.  The hint is empty: only the event carries it.
  //
  // A NETWORK vault (NFS/SMB, case 9) registers a watch that never fires, so
  // `watching` is true and no bar is drawn.  That is a user decision (§0.12.2): it
  // picks up outside changes on its next open.  Never draw the bar while
  // `watching` is true: it would warn about a broken watcher on every healthy
  // network vault.
  if (info.watching) clearWatchDegraded()
  else setWatchDegraded('watch-error', '')
  bar.setVault(info)
  // The fixed Memoir tab lives exactly as long as the vault is open: visible
  // now (lazily creating nothing), hidden again in `releaseVault`.  It is NOT
  // auto-selected — `lastNote` below opens the note tab, and a fresh vault
  // with no `lastNote` waits behind an empty pane with Memoir one click away.
  tabs.setMemoirVisible(true)
  search.setVaultNoteCount(info.nNotes)
  if (switched) search.reset(info.nNotes)

  // The tree: `setExpanded`, the snapshot, then `setScrollTop`, in that order
  // (this file's header, rule 1).  §7.6.1: `info.expanded` and `info.scrollTop` are
  // the view state saved for this vault.  Rust has already truncated `expanded` to
  // 2,000 and clamped `scrollTop` finite and >= 0, so nothing is re-validated here.
  //
  // ONLY WHEN `switched`: a `rescan_all` and a re-emitted `nc://vault-opened` both
  // carry the state as it was last SAVED, and the debounce means that the newest
  // expansions are not in it.  Applied on a refresh, it would collapse folders the
  // user has just opened.
  //
  // The recovered text goes in BEFORE the snapshot, so that the tree's own
  // check of the open note marks one whose file has gone (§7.3 case 5).
  const recovered = recoverDrafts(info.root).note
  if (switched) tree.setExpanded(info.expanded)
  await refreshTree()
  if (replaced()) return
  if (switched) tree.setScrollTop(info.scrollTop)

  // A recovered note IS the open one; `lastNote` may name an older one.
  if (
    !recovered &&
    info.lastNote !== null &&
    currentPath() !== info.lastNote &&
    reader?.path() !== info.lastNote &&
    preview?.path() !== info.lastNote
  ) {
    await openNoteAt(info.lastNote)
    if (replaced()) return
  } else if ((recovered || cameBack || !switched) && currentNoteState() === 'vault-lost') {
    // F66: the vault is back on the same root and the note is still marked
    // vault-lost — return it to live (the base-mtime guard still detects a
    // note changed while the vault was away). Without this the Re-open left
    // the note read-only with autosave off.
    resumeAfterVaultRestored()
  }

  // §0.12 E14 — SORTING IS PINNED TO FILE NAME A-Z.  There is no sort menu, so a
  // vault whose saved `sort` is another order would keep it with nothing on screen
  // to change it back.  It is corrected once here, and `patchUi` persists it.
  //
  // AFTER `lastNote` opens and the tree is drawn: the rare vault that needs it
  // redraws a tree already on screen, and the first paint is never delayed.  A
  // failure is only reported: the vault is perfectly usable in the wrong order.
  if (info.sort !== 0) {
    try {
      await setSort(0)
      if (replaced()) return
      patchUi({ sort: 0 })
      await refreshTree()
    } catch (err) {
      reportError(err, 'pin-sort')
    }
    if (replaced()) return
  }

  // §7.4 row 3.  On a vault with no `lastNote` the tab must not go on showing the
  // note of the vault before it; a hidden tab is all that says "no note open".
  // `noteTabPath`, not what is on screen: a book or a file stepped aside for
  // Memoir still holds the tab.
  if (noteTabPath() === null) tabs.setNote(null)

  // §5.11, "run it": on the first animation frame AFTER `nc://vault-opened` and
  // after the note is OPEN.  In `boot()` it would measure a `.tab` that §7.4 hides
  // while no note is open, and gate G9 allows no failure and no skip.
  if (!probeDone) {
    probeDone = true
    runGeometryProbe()
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 8.  §1.6 — the flush-on-quit handshake, the frontend's half.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** The question behind every refused quit.  TRUE means the window is closing.
 *
 *  `keep` is the default, so it has the focus on open and is what Escape picks.
 *  F52: only an explicit `quit` quits.  A dialog that could not open answers with
 *  its own default, and an unknown answer must never discard the text. */
async function askToQuit(title: string, detail: string, keepLabel = 'Keep editing'): Promise<boolean> {
  const pick = await openModal({
    title,
    detail,
    buttons: [
      { id: 'keep', label: keepLabel },
      { id: 'quit', label: 'Discard changes and quit', destructive: true },
    ],
    defaultId: 'keep',
  })
  if (pick !== 'quit') return false
  await confirmClose(true).catch((e: unknown) => reportError(e, 'confirm-close'))
  return true
}

async function flushAndClose(): Promise<void> {
  // EDITOR BUFFER FIRST, THE MEMOIR PAGE'S SECOND, `state.json` LAST (§1.6,
  // §7.6).  Rust closes the instant it sees `confirm_close(true)`, so every
  // write must be on disk before that call — not merely started.
  //
  // §0.64 E117: text still waiting for its vault is in no buffer the flushes
  // below can see.
  if (heldDrafts.length > 0) {
    await confirmClose(false, 'conflict')
    await askToQuit(
      'Your unsaved text is not back yet.',
      'Cairn crashed and is still opening the vault. Quitting now discards what you had not saved.',
      'Keep Cairn open',
    )
    return
  }
  const r = await editorFlushAndClose()
  if (r.ok) {
    // F57: the tree's own 1 s debounce would otherwise die with the renderer.
    tree.flushPersist()
    // F26: the journal page holds its own buffer outside the editor, on its
    // own debounce — quitting without flushing it silently lost the last beat,
    // and everything unsaved after a refused write. A journal that will not
    // save refuses the close exactly like a note that will not save.
    const m = await flushMemoirForClose()
    if (!m.ok) {
      await confirmClose(false, m.kind)
      const quitting = await askToQuit(
        'This journal entry could not be saved.',
        'The write was refused (' + m.kind + '). Your entry is still on the Memoir page.',
      )
      if (!quitting) void openMemoir()
      return
    }
    // The reader has no buffer to refuse, only a position; queue it before the
    // one `flushUi` that the quit path waits on.
    reader?.flushProgress()
    await flushUi()
    await confirmClose(true)
    return
  }
  // A REJECTING FLUSH CANCELS THE CLOSE.  The watchdog exists for a hung disk,
  // not for a refused write, so `confirm_close(false, kind)` DISARMS it and the
  // window stays open behind the modal.
  await confirmClose(false, r.kind)
  const quitting = await askToQuit(
    'This note could not be saved.',
    'The write was refused (' + r.kind + '). Your changes are still in the editor.',
  )
  // A prompt that was refused because another dialog is up leaves that dialog
  // open: pulling focus to the editor would steal it from there.
  if (!quitting && !modalIsOpen()) focusEditor()
}

/** F26: flush the journal for the quit handshake. A resolved flush is not
 *  proof of a write — a refused one leaves the buffer dirty — so both the
 *  throw and the still-dirty report refusal, and the close is cancelled. */
async function flushMemoirForClose(): Promise<{ ok: true } | { ok: false; kind: string }> {
  if (memoir === null) return { ok: true }
  try {
    await memoir.flush()
  } catch (e) {
    return { ok: false, kind: kindOf(e, 'io') }
  }
  if (memoir.isDirty()) return { ok: false, kind: 'conflict' }
  return { ok: true }
}

/** Dev reload's safe half: flush every buffer and state writer, then say
 *  whether the shell may replace the renderer.  A refused write answers false;
 *  the old window stays up rather than losing the user's text. */
async function flushForReload(): Promise<void> {
  try {
    await editorFlush('switch')
    if (isDirty()) {
      emitReloadReady(false, 'the note was not saved')
      return
    }
    if (memoir !== null) {
      await memoir.flush()
      if (memoir.isDirty()) {
        emitReloadReady(false, 'the journal was not saved')
        return
      }
    }
    tree.flushPersist()
    reader?.flushProgress()
    await flushUi()
    emitReloadReady(true)
  } catch (err) {
    reportError(err, 'reload-flush')
    emitReloadReady(false, 'a buffer could not be saved')
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 9.  Boot.
 * ═══════════════════════════════════════════════════════════════════════════ */
function boot(): void {
  mountChrome()


  // §7.4 row 3: with no note open the tab is NOT RENDERED.  `mountChrome()`
  // above has already hidden the one `index.html` ships.

  // §6.1, §7.5: the window is created hidden and shown on this page's first frame,
  // so no empty rectangle is on screen while the vault is walked.  The timer is for
  // a frame that never comes: a locked screen, a covered window.
  //
  // Both calls show the window, and a second show changes nothing.
  // `frontend-ready` also tells `app-main.mjs` that this page is listening.
  let shown = false;
  const showOnce = (): void => {
    if (shown) return;
    shown = true;
    void showMainWindow();
    emitFrontendReady();
  };
  requestAnimationFrame(showOnce);
  setTimeout(showOnce, 1000);

  configurePersist(saveUiState, (err) => reportError(err, 'save-ui-state'))

  /* ── the editor.  EXACTLY ONE EditorView for the process lifetime (M70). ── */
  configureEditor({
    readNote, writeNote, renameEntry, createNote,
    readClipboardText: readText, writeClipboardText: copyText, writeClipboardImage: copyImage,
  })
  setEditorHooks({
    onPathChanged: (path) => {
      // `Memoir.md` never arrives here: `openNoteAt` intercepts it into the
      // Memoir page before `openNote` runs, so the editor only ever holds
      // real notes and every path below resolves a tree row.
      nameNoteTab(path)
      tabs.setActive('note')
    },
    onDirtyChanged: (dirty) => tabs.setDirty(dirty),
    // F66: the conflict/detached states draw the note bar (their Keep mine /
    // Reload / Save as… buttons are wired in `wireChrome` below); every other
    // state removes it. `vault-lost` keeps its sidebar bar.
    onNoteStateChanged: (stateName, err) => {
      if (err && stateName !== 'live') reportError(err, 'note-' + stateName)
      chromeHandle.noteState(stateName === 'conflict' || stateName === 'detached' ? stateName : null)
    },
    onFlushError: (reason, err) => reportError(err, 'flush-' + reason),
    onDraft: sendDraft('note'),
    onEmpty: () => nameNoteTab(null),
  })
  const ed = document.getElementById('ed')
  if (ed) mountEditor(ed)
  // THE MEMOIR PAGE.  Mounted beside `#ed` inside `main.editor`, hidden until
  // the tab selects it.  Transport is `ipc.ts`'s own functions, handed down —
  // owner 03's module never imports them (§6.4).
  if (ed?.parentElement) {
    memoirPane = ed.parentElement
    memoir = mountMemoir(memoirPane, {
      path: MEMOIR_PATH,
      transport: { readNote, writeNote, createNote },
      onDirtyChanged: (dirty) => tabs.setDirty(dirty),
      onDraft: sendDraft('memoir'),
      onFirstCreate: () => {
        void refreshTree()
      },
      onError: reportError,
      readClipboardText: readText,
      writeClipboardText: copyText,
    })
    // §0.55 E108 — the EPUB reader, mounted beside the journal and the editor
    // in the same pane.  Its transport is `ipc.ts`'s own and never imported by
    // the module itself (§6.4).
    reader = mountReader(memoirPane, {
      transport: { readEpub, openExternal },
      onProgress: rememberBookmark,
      onError: reportError,
      // §0.56 E109 — the explanation band.  The shell-side values are bound
      // here, so the reader never imports the panel.
      mountExplain: (host, hooks) =>
        mountExplain(host, {
          ...hooks,
          base: window.__CAIRN_AI_BASE__ ?? 'http://127.0.0.1:8770',
          initialHeight: window.__CAIRN_EXPLAIN_H__ ?? null,
          saveHeight: (h: number) => patchUi({ explainH: h }),
          openExternal,
          onError: reportError,
        }),
    })
    // E112 — the preview, the third surface of the note tab.  Mounted last so
    // a preview over a reader that has not closed yet is the one on top.
    preview = mountPreview(memoirPane, {
      transport: { readFile },
      onError: reportError,
    })
  }
  // §0.38 E85.  AFTER `tree` exists?  No — the host reads `tree` lazily on each
  // click, so registering here is safe and keeps the editor's wiring together.
  linkHost()

  /* ── the tree.  Its two persist callbacks are already debounced 1 s inside
       tree.ts; state.ts debounces a second time ACROSS producers (§7.6). ──── */
  const scroller = document.querySelector<HTMLElement>('.tree-scroller')
  if (!scroller) throw new Error('main.ts: .tree-scroller is missing from index.html')
  tree = createTree({
    scroller,
    openNote: (path) => { void openNoteAt(path) },
    // F54: only the disappearance of the note that is actually open detaches
    // it. The clicked row takes the active highlight before its open is known
    // to succeed, so any OTHER row's disappearance must not touch the buffer.
    onActiveVanished: (p) => {
      const book = reader?.path() ?? null
      const file = preview?.path() ?? null
      if (book !== null && isUnderPath(book, p)) {
        reader?.lost()
        patchLastNote(null)
      } else if (file !== null && isUnderPath(file, p)) {
        // E112: no external-change reload; what is shown stays, the next
        // open reads again, and the vanished path is not restored at launch.
        preview?.lost()
        patchLastNote(null)
      } else if (p === currentPath()) markDetached()
    },
    onExpandedChanged: (expanded) => patchUi({ expanded }),
    onScrollTopChanged: (scrollTop) => patchUi({ scrollTop }),
    onContextMenu: rowMenu,
    onRenameRequest: renameFlow,
    onDeleteRequest: (p, d) => { void deleteTargets(deleteSubject(p, d)) },
    onMoveRequest: (sources, destParent) => moveFlow(sources, destParent),
    getVaultName: () => vaultInfo()?.name ?? 'vault',
    onEscape: () => focusEditor(),
    isFrozen: isLost,
  })

  /* ── search.  The panel REPLACES the tree in the same band; the two are
       never live at once, which is what keeps `layers.scrollers` at two. ──── */
  const sidebar = document.querySelector<HTMLElement>('.sidebar')
  if (!sidebar) throw new Error('main.ts: .sidebar is missing from index.html')
  search = mountSearch(sidebar, {
    start: searchStart,
    cancel: searchCancel,
    expand: searchExpand,
    async openResult(rel, line, col, len) {
      if (await openNoteAt(rel)) selectRange(line, col, len)
    },
    focusEditor: () => focusEditor(),
  })

  /* ── the tab strip and the vault bar. ─────────────────────────────────── */
  // BOTH tabs are FIXED and carry no close button, so the strip takes no
  // flush/close deps — only tab selection.  Delete, vault switch and quit all go
  // through `showEmpty` and leave the pane empty with Memoir one click away.
  // In-note find is NOTE VIEWER ONLY: the bar overlays `main.editor` (which
  // also hosts the Memoir page), so it is mounted on the pane but the toggle
  // refuses while the page is visible and every route to the page hides it.
  const editorPane = document.querySelector<HTMLElement>('main.editor')
  if (!editorPane) throw new Error('main.ts: main.editor is missing from index.html')
  find = mountFind(editorPane, {
    getText: () => findDocText(),
    getSelection: () => findSelectionText(),
    reveal: (from, to) => findReveal(from, to),
    setHighlight: (query, caseSensitive, from, to) =>
      setFindHighlightInView(query, caseSensitive, from, to),
    focusEditor: () => focusEditor(),
    onDocChanged: (cb) => onFindDocChanged(cb),
  })
  tabs = createTabStrip({
    onSelect: (which) => switchTab(which),
  })

  bar = createVaultBar({
    pickVault,
    openVault,
    recentVaults,
    // §1.3 command 21 (§0.30 E70).  Straight through: the popover's `Close` is
    // the only caller and the core owns the refusal for the open vault.
    forgetVault,
    releaseVault,
    onError: reportError,
  })

  /* ── the chrome: the banners, the window controls, seven shortcuts. ─────── */
  chromeHandle = wireChrome({
    // Mod-N creates BESIDE the cursor.  REPORTED, NOT CHANGED: with the cursor ON
    // A FOLDER that is the folder's PARENT, while §0.16 E18's rule would put the
    // note inside it.  Where a shortcut creates is not a silent edit.
    newNote: () => newNoteIn(parentOf(tree.cursorPath() ?? '')),
    // §7.3 case 16's `[ Refresh ]`.  The VaultInfo it resolves to is discarded
    // on purpose: §1.4 makes `nc://vault-opened` the ONE application point, and
    // `rescan_all` re-emits it (see this file's header, rule 2).
    rescanAll: async () => { await rescanAll() },
    toggleSearch: () => search.toggle(),
    toggleFind: () => toggleFind(),
    switchVault: () => bar.openPopup(),
    // Mod-1 / Mod-2 select the note / Memoir tab — the same flush-first
    // `switchTab` the tab clicks go through.
    selectTab: (which) => switchTab(which),
    // §0.7 E9.  Straight into the SAME debounced patch every other persisted
    // dimension uses — no new command, no new event, no second write path.
    saveSidebarW: (w) => patchUi({ sidebarW: w }),
    pickVault: () => { void bar.pickAndSwitch() },
    reopenVault: () => {
      const root = lostRoot() ?? vaultRoot()
      if (root) void openVault(root).catch((e: unknown) => reportError(e, 'reopen'))
    },
    flushNow: (reason) => editorFlush(reason as FlushReason),
    // F66 (§7.3 cases 5/7): the note bar's four buttons. `keepMine` force-
    // overwrites (snapshotting the disk loser to a sidecar first) and
    // `reloadFromDisk` discards the buffer; both live in owner 03's module
    // and this is their first caller.
    keepMine: () => keepMine().catch((e: unknown) => reportError(e, 'keep-mine')),
    reloadFromDisk: () => reloadFromDisk().catch((e: unknown) => reportError(e, 'reload-note')),
    saveAsPrompt,
    discardNote: () => { hideFind(); showEmpty() },
    onVaultLost: (path) => {
      // §7.3 case 8, the half that is not chrome's: stop autosave and mark the
      // buffer read-only.  The tree freezes through `isFrozen` above.
      vaultLost(path)
      hideFind()
      markVaultLost()
    },
    onError: reportError,
  })

  // Before anything can apply a vault: that is what puts them back.
  heldDrafts = crashDrafts()

  /* ── §1.4's six `nc://` events, each to its owner's handler. ──────────── */
  const subs: Array<Promise<unknown>> = [
    onVaultOpened((info) => { void applyVaultInfo(info) }),
    onTreeChanged(() => {
      void refreshTree().then(() => search.onTreeChanged())
    }),
    onVaultLost((p) => chromeHandle.vaultLost(p.path)),
    onWatchDegraded((p) => setWatchDegraded(p.reason, p.hint)),
    onNoteExternalChange((p) => {
      // F47: the journal page owns its own buffer outside the editor, so the
      // editor's reload cannot cover it — route its path to the page.
      if (p.path === MEMOIR_PATH && memoir !== null) {
        memoir.externalChange()
        return
      }
      // F90: the payload carries the disk's mtime and size, so a metadata-only
      // change skips the reload instead of rebuilding every widget over it.
      void noteExternalChange(p.path, p.mtimeMs, p.size).catch((e: unknown) => reportError(e, 'external-change'))
    }),
    onFlushAndClose(() => { void flushAndClose() }),
    onFlushForReload(() => { void flushForReload() }),
  ]
  for (const s of subs) void s.catch((e: unknown) => reportError(e, 'listen'))

  /* ── §7.5, M65: three states, three different screens. ────────────────── */
  void currentVault()
    .then((st) => {
      if (st.state === 'none') {
        // §0.44 E89: no prompt is drawn here, by ruling; the vault bar's switcher
        // is the picker in this state too.  `null` gives its button the "Open a
        // vault" label, and a screen reader has no other way to tell.
        bar.setVault(null)
        // Held text and no vault: the vault was lost before the page died, or
        // while it was dead.  The text waits, read-only, behind the same bar.
        const lost = heldDrafts[0]?.root ?? null
        if (lost !== null && recoverDrafts(lost).any) chromeHandle.vaultLost(lost)
      } else if (st.state === 'open') {
        void applyVaultInfo(st.info)
      }
      // 'loading': the walk is in flight on its own thread; the shell is
      // already drawn and `nc://vault-opened` will arrive.
    })
    .catch((e: unknown) => reportError(e, 'current-vault'))
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true })
} else {
  boot()
}
