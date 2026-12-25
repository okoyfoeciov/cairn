/**
 * src/main.ts
 * Owner: 01.  Spec: CONTRACT.md §7.5 (first run, M65), §7.6 (state.json),
 * §4.3 (vault-switch ordering), §1.4 (the event table), §1.6 (flush-on-quit),
 * §5.11 (the probe kick-off), §6.1 (`visible: false`, shown by the frontend on
 * first paint), §2.2 (the mandatory IPC-degradation hook).
 *
 * THE ENTRY POINT: it boots, wires the modules together, and OWNS NO
 * BEHAVIOUR.  Every rule below is enforced in some other owner's module; what
 * lives here is the ORDER those modules are called in when the app starts, when
 * the vault changes and when the window closes.  Which document is open is
 * `note-tab.ts`'s, and what a user does to an entry is `entry-flows.ts`'s.  If a
 * function here grows a rule, it has been written in the wrong file.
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
 *      open, a user switch and a refresh all land on the same code.  The answer to
 *      `current_vault` at boot stands in for an event sent before this page
 *      listened, and only for that one.
 *   3. §4.3's six steps run in `releaseVault` in the printed order, and step 1
 *      REJECTING ABORTS THE SWITCH.  Never resolve on a failed flush: the
 *      buffer is the user's text and the outgoing vault is where it belongs.
 *   4. §1.6's quit handshake flushes the EDITOR BUFFER FIRST and `state.json`
 *      SECOND, then answers `confirm_close`.  The core closes as soon as it gets a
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
  configureEditor,
  currentNoteState,
  currentPath,
  findDocText,
  findReveal,
  findSelectionText,
  focusEditor,
  forgetCursor,
  isDirty,
  keepMine,
  lastNoteError,
  markVaultLost,
  mountEditor,
  noteExternalChange,
  onFindDocChanged,
  onFlushAndClose as editorFlushAndClose,
  reloadFromDisk,
  restoreDraft,
  resumeAfterVaultRestored,
  selectRange,
  setEditorHooks,
  setFindHighlightInView,
  showEmpty,
  unsentCredentialPlaces,
  flushNow as editorFlush,
  type FlushReason,
  type NoteState,
  type VaultErrorLike,
} from './editor'
import { loadBookmarks, rememberBookmark } from './bookmarks'
import { kindOf, leaveNameField, parentOf } from './inline-edit'
import {
  confirmClose,
  createNote,
  emitFrontendReady,
  crashDrafts,
  emitDraft,
  emitUnsaved,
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
  renameEntry,
  rescanAll,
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
import { closeMenu } from './menu'
import { modalIsOpen, openModal } from './modal'
import { mountFind, type FindPanel } from './find'
import type { DraftBody, DraftKind, HeldDraft } from './draft'
import { mountSearch, type SearchPanel } from './search'
import {
  isLost,
  isSwitching,
  lostRoot,
  reportError,
  sameVault,
  switchEnded,
  vaultApplied,
  vaultInfo,
  vaultLost,
  vaultReleased,
  vaultRoot,
} from './session'
import { configurePersist, discardPendingUi, flushUi, patchUi } from './state'
import { createTabStrip, type TabStrip } from './tabstrip'
import { mountMemoir, type MemoirSaveError, type MemoirSaveState } from './memoir'
import { createEntryFlows } from './entry-flows'
import { createNoteTab } from './note-tab'
import { mountReader } from './reader'
import { mountPreview } from './preview'
import { mountExplain } from './explain'
import { createTree, MEMOIR_PATH, type TreeController } from './tree'
import { registerLinkHost } from './livepreview'
import { registerTotpHost } from './totp'
import { registerSecretsHost } from './secrets'
import { createVaultBar, type VaultBar } from './vaultbar'

/* ═══════════════════════════════════════════════════════════════════════════
 * 1.  The parts `boot()` puts together.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** §5.11: the probe runs ONCE, on the first frame after the fixture is up. */
let probeDone = false

let tree: TreeController
let search: SearchPanel
let find: FindPanel | null = null
let tabs: TabStrip
let bar: VaultBar
let chromeHandle: ChromeHandle
/** Which document is open, and every way to another one. */
const noteTab = createNoteTab({ tree: () => tree, tabs: () => tabs, find: () => find, journalMoved: () => drawNoteBar() })
const { hideFind, nameNoteTab, noteTabPath, openMemoir, openNoteAt, switchTab, toggleFind } = noteTab
/** What a user can do to one entry of the vault. */
const { rowMenu, newNoteIn, renameFlow, moveFlow, deleteTargets, deleteSubject, confirmDeleteSecret, saveAsPrompt } =
  createEntryFlows({ tree: () => tree, noteTab, refreshTree })

/** What the note and the journal last said of their saves (§7.2, §7.3 cases 5 and 7). */
const saves: {
  note: NoteState
  problem: VaultErrorLike | null
  journal: MemoirSaveState
  journalErr: MemoirSaveError | undefined
} = { note: 'live', problem: null, journal: 'ok', journalErr: undefined }

/** One bar, for the one that is in front.  A lost vault has its own (§7.3 case 8). */
function drawNoteBar(): void {
  const { note, problem, journal, journalErr } = saves
  if (noteTab.memoir()?.visible()) {
    if (journal === 'ok' || journalErr?.kind === 'vaultLost') chromeHandle.noteState(null)
    else chromeHandle.noteState(journal === 'failed' ? 'journal-unsaved' : `journal-${journal}`, journalErr)
  } else if (note === 'conflict' || note === 'detached') chromeHandle.noteState(note)
  else if (note === 'live' && problem !== null) chromeHandle.noteState('unsaved', problem)
  else chromeHandle.noteState(null)
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 2.  The tree's refresh, and what a clicked link does.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** §3.5: FULL REBUILD, ALWAYS.  There is no delta path and there must not be
 *  one — the blob crosses the IPC once and the frontend re-flattens.
 *
 *  FALSE when no tree was drawn: it could not be read, or the vault was switched
 *  meanwhile and the reply belongs to the closed one. */
async function drawTree(): Promise<boolean> {
  const same = sameVault()
  try {
    const snapshot = await treeSnapshot()
    if (!same()) return false
    // With no vault open yet, this is one more tree of the closed one.
    const ofOpenVault = vaultRoot() !== null
    // The next vault may have a row of the same name as a secret note of the last.
    if (ofOpenVault && isSwitching()) tree.setSecrets([])
    tree.applySnapshot(snapshot)
    noteTab.checkNote()
    if (ofOpenVault) switchEnded()
    return true
  } catch (err) {
    reportError(err, 'tree-snapshot')
    return false
  }
}

/** Command 25: the secret rows' mark, for a tree that is drawn.  A rel the blob
 *  does not hold falls out in `setSecrets` and reconciles on the next refresh. */
async function markSecrets(): Promise<void> {
  const same = sameVault()
  try {
    const secrets = await secretNotes()
    if (same()) tree.setSecrets(secrets)
  } catch (err) {
    reportError(err, 'secret-notes')
  }
}

async function refreshTree(): Promise<void> {
  if (await drawTree()) await markSecrets()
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
 * 3.  §4.3 — the vault switch.  The order is normative on both sides and steps
 *     1-5 are the FRONTEND's, run before the core is asked for anything.
 * ═══════════════════════════════════════════════════════════════════════════ */
async function releaseVault(reason: string): Promise<void> {
  noteTab.cancelOpens()
  // 1. On REJECT, ABORT the switch and show the error.  Never discard.  This
  //    `await` is the abort: `pickAndSwitch` in vaultbar.ts leaves the current
  //    vault open and untouched when this promise rejects.  A RESOLVED flush
  //    that left the buffer dirty (conflicted/detached `skipped`) aborts the
  //    same way — resolution is not proof of a write.
  await editorFlush(reason as FlushReason)
  if (isDirty()) {
    throw lastNoteError() ?? { kind: 'conflict', message: 'the note was not saved' }
  }
  // The journal has its own buffer and may refuse for its own reason, so this can
  // abort too.  It queues the position in an open book under the OUTGOING vault's
  // key, so it runs before `flushUi` below.
  const journalStays = (err: unknown): never => {
    void openMemoir() // its bar says why
    throw err
  }
  await noteTab.releaseSurfaces().catch(journalStays)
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
  // The same for a click: a book, a file or the journal opened since they were
  // let go above.  Nothing is awaited from here on, so no other can follow.
  try {
    noteTab.dropSurfaces()
  } catch (err) {
    journalStays(err)
  }
  // 3. `view.setState(EditorState.create({doc:'',extensions}))`, NOT
  //    `view.destroy()`: there is exactly ONE EditorView for the process
  //    lifetime (M70), and `showEmpty()` is that call.
  showEmpty()
  hideFind()
  // 4. Cancel the search and clear the panel.
  search.reset(null)
  // 5. A menu or a name field over the old tree acts on paths of this vault.
  closeMenu()
  tree.releaseRowHost()
  // Drop the blob and the per-vault view state.  The next `applySnapshot`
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
  // The bookmarks stay until the next vault brings its own: if none opens, this
  // one goes on, and its next save sends the whole map.
  vaultReleased()
  // Last: `showEmpty` above has just made it `null` once more.
  noteTab.seedLastNote(undefined)
  probeDone = true // never re-run the §5.11 probe across a switch
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 4.  `nc://vault-opened` — the ONE place a vault is applied.
 * ═══════════════════════════════════════════════════════════════════════════ */

/** §0.64 E117: what a crashed page left unsaved, until this page puts it back. */
let heldDrafts: HeldDraft[] = []
/** What it could not put back, while the dialog with it waits for an answer. */
let stuckDrafts: HeldDraft[] = []

const sendDraft = (kind: DraftKind) => (d: DraftBody | null): void =>
  emitDraft(kind, d === null ? null : { ...d, root: lostRoot() ?? vaultRoot() })

/** The dot on the tab, and §1.6: the main process must know what a close waits for. */
const dirtyChanged = (kind: DraftKind) => (dirty: boolean): void => {
  tabs.setDirty(dirty)
  emitUnsaved(kind, dirty)
}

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
    const ok = d.root === root && (d.kind === 'note' ? restoreDraft(d) : noteTab.memoir()?.restoreDraft(d) ?? false)
    if (!ok) stuck.push(d)
    else {
      any = true
      if (d.kind === 'note') note = true
    }
  }
  if (stuck.length > 0) {
    stuckDrafts.push(...stuck)
    void offerStuckText(stuck)
      .then(() => { stuckDrafts = stuckDrafts.filter((d) => !stuck.includes(d)) })
      .catch((e: unknown) => reportError(e, 'recover-draft'))
  }
  return { any, note }
}

async function offerStuckText(stuck: HeldDraft[]): Promise<void> {
  const text = stuck.map((d) => d.text).join('\n\n')
  const where = 'You were writing it in ' + stuck.map((d) => d.path).join(' and ') + ' when Cairn crashed. '
  // This dialog is the only place where the text still is.
  for (let detail = where + 'Copy it now and paste it where you want it.'; ; detail = where + 'It could not be copied. Try again.') {
    // A second dialog would be refused, and nobody would see the text's.
    while (modalIsOpen()) await new Promise((r) => setTimeout(r, 200))
    const pick = await openModal({
      title: 'Some unsaved text could not be put back.',
      detail,
      buttons: [
        { id: 'keep', label: 'Copy the text' },
        { id: 'discard', label: 'Discard it', destructive: true },
      ],
      defaultId: 'keep',
    })
    if (pick === 'discard' || await copied(text)) return
  }
}

/** The browser's clipboard takes a text of any length.  Command 23 takes a short one
 *  only, but also in a window without the focus. */
async function copied(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    /* The command, then. */
  }
  try {
    await copyText(text)
    return true
  } catch (err) {
    reportError(err, 'recover-draft')
    return false
  }
}

/** F66: the vault is back, and its note is still in the editor, read-only.  Without
 *  this the Re-open left it so for good. */
async function resumeNote(): Promise<void> {
  // The core that opened the vault does not know this note, and would not tell of
  // changes to it.  Sent at once, so it arrives before the read.
  nameNoteTab(currentPath())
  void flushUi()
  await resumeAfterVaultRestored()
}

/** What the window opens with is in the page: main shows it with the next frame. */
let windowShown = false
function showWindow(): void {
  if (windowShown) return
  windowShown = true
  requestAnimationFrame(() => { void showMainWindow() })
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
  if (switched) noteTab.seedLastNote(info.lastNote)
  // §0.55 E108's READ PATH.  `info.bookmarks` is already sanitised by the core and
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
  // the view state saved for this vault.  The core has already truncated `expanded` to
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
  const drawn = await drawTree()
  if (replaced()) return
  // Also for a tree that could not be read: the vault is open all the same.
  switchEnded()
  if (switched) tree.setScrollTop(info.scrollTop)

  // A recovered note IS the open one; `lastNote` may name an older one.  And so is
  // the note of a vault that was lost: opening another would refuse over its text.
  // The new tree may have shown that its file is gone; then it stays as it is.
  const state = currentNoteState()
  const held = currentPath() !== null &&
    (state === 'vault-lost' ? recovered || cameBack || !switched : cameBack && state === 'detached')
  const first = held
    ? resumeNote()
    : !recovered && info.lastNote !== null && !noteTab.holds(info.lastNote) ? openNoteAt(info.lastNote) : null
  // The core answers one call at a time, and the marks open every note once, so
  // they are asked for BEHIND the first note.  Nothing waits for them, and they
  // wait for nothing: a note that cannot be read must not cost the marks.
  if (drawn) void markSecrets()
  if (first !== null) await first
  showWindow()
  if (first !== null && replaced()) return
  if (cameBack) {
    const memoir = noteTab.memoir()
    if (memoir?.unsaved()) void memoir.retry()
    else if (memoir?.visible()) memoir.reclaim()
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
 * 5.  §1.6 — the flush-on-quit handshake, the frontend's half.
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
  // §7.6).  The core closes as soon as it sees `confirm_close(true)`, so every
  // write must be on disk before that call — not merely started.
  //
  // §0.64 E117: text that still waits for its vault, or for an answer to its
  // dialog, is in no buffer the flushes below can see.
  if (heldDrafts.length > 0 || stuckDrafts.length > 0) {
    await confirmClose(false, 'conflict')
    await askToQuit(
      'Your unsaved text is not back yet.',
      'Cairn crashed and is still opening the vault. Quitting now discards what you had not saved.',
      'Keep Cairn open',
    )
    return
  }
  const refuseForNote = async (kind: string): Promise<void> => {
    const quitting = await askToQuit(
      'This note could not be saved.',
      'The write was refused (' + kind + '). Your changes are still in the editor.',
    )
    // A prompt that was refused because another dialog is up leaves that dialog
    // open: pulling focus to the editor would steal it from there.
    if (!quitting && !modalIsOpen()) focusEditor()
  }
  const refuseForJournal = async (kind: string): Promise<void> => {
    const quitting = await askToQuit(
      'This journal entry could not be saved.',
      'The write was refused (' + kind + '). Your entry is still on the Memoir page.',
    )
    if (!quitting) void openMemoir()
  }
  // A name still being typed in the sidebar would be lost with the window.
  leaveNameField()
  // Again when text was typed while the last of these saves ran.
  for (let round = 1; ; round++) {
    const r = await editorFlushAndClose()
    // A REJECTING FLUSH CANCELS THE CLOSE.  The watchdog exists for a hung disk,
    // not for a refused write, so `confirm_close(false, kind)` DISARMS it and the
    // window stays open behind the modal.
    if (!r.ok) {
      await confirmClose(false, r.kind)
      await refuseForNote(r.kind)
      return
    }
    // F57: the tree's own 1 s debounce would otherwise die with the renderer.
    tree.flushPersist()
    // F26: the journal page holds its own buffer outside the editor, on its
    // own debounce — quitting without flushing it silently lost the last beat,
    // and everything unsaved after a refused write. A journal that will not
    // save refuses the close exactly like a note that will not save.
    const m = await flushMemoirForClose()
    if (!m.ok) {
      await confirmClose(false, m.kind)
      await refuseForJournal(m.kind)
      return
    }
    // The reader has no buffer to refuse, only a position; queue it before the
    // one `flushUi` that the quit path waits on.
    noteTab.flushProgress()
    await flushUi()
    const journal = noteTab.memoir()?.unsaved() === true
    if (!isDirty() && !journal) break
    if (round === 3) {
      await confirmClose(false, 'conflict')
      await (isDirty() ? refuseForNote('conflict') : refuseForJournal('conflict'))
      return
    }
  }
  // Asked last, because everything else is saved then, whatever becomes of this window.
  const places = unsentCredentialPlaces()
  if (!places) {
    await confirmClose(true)
    return
  }
  await confirmClose(false, 'conflict')
  await askToQuit('A credential is not saved.', 'It is still in the form in ' + places + '. Quitting now discards it.')
}

/** F26: flush the journal for the quit handshake. A resolved flush is not
 *  proof of a write — a refused one leaves the buffer dirty — so both the
 *  throw and the still-dirty report refusal, and the close is cancelled. */
async function flushMemoirForClose(): Promise<{ ok: true } | { ok: false; kind: string }> {
  const memoir = noteTab.memoir()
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
    const memoir = noteTab.memoir()
    if (memoir !== null) {
      await memoir.flush()
      if (memoir.isDirty()) {
        emitReloadReady(false, 'the journal was not saved')
        return
      }
    }
    tree.flushPersist()
    noteTab.flushProgress()
    await flushUi()
    emitReloadReady(true)
  } catch (err) {
    reportError(err, 'reload-flush')
    emitReloadReady(false, 'a buffer could not be saved')
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 6.  Boot.
 * ═══════════════════════════════════════════════════════════════════════════ */
function boot(): void {
  mountChrome()

  // §7.4 row 3: with no note open the tab is NOT RENDERED.  `mountChrome()`
  // above has already hidden the one `index.html` ships.

  // §6.1, §7.5: the window is created hidden, so no empty rectangle is on screen
  // while the vault is walked.  `frontend-ready` tells `app-main.mjs` on this page's
  // first frame that the page is listening; it shows the window a moment later, or
  // as soon as `showWindow` says that the first note is in it.  The timer is for a
  // frame that never comes: a locked screen, a covered window.
  let ready = false
  const readyOnce = (): void => {
    if (ready) return
    ready = true
    emitFrontendReady()
  }
  requestAnimationFrame(readyOnce)
  setTimeout(readyOnce, 1000)

  configurePersist(saveUiState, (err) => reportError(err, 'save-ui-state'))

  /* ── the editor.  EXACTLY ONE EditorView for the process lifetime (M70). ── */
  configureEditor({
    // Behind the journal a note is only read again, and the journal stays the core's open note.
    readNote: (path) => readNote(path, noteTab.memoir()?.visible() !== true),
    writeNote, renameEntry, createNote,
    readClipboardText: readText, writeClipboardText: copyText, writeClipboardImage: copyImage,
  })
  setEditorHooks({
    onPathChanged: (path) => {
      // `Memoir.md` never arrives here: `openNoteAt` intercepts it into the
      // Memoir page before `openNote` runs, so the editor only ever holds
      // real notes and every path below resolves a tree row.
      nameNoteTab(path)
      if (!noteTab.memoir()?.visible()) tabs.setActive('note')
    },
    onDirtyChanged: dirtyChanged('note'),
    // F66: the conflict/detached states draw the note bar (their Keep mine /
    // Reload / Save as… buttons are wired in `wireChrome` below); every other
    // state removes it. `vault-lost` keeps its sidebar bar.
    onNoteStateChanged: (stateName, err) => {
      if (err && stateName !== 'live') reportError(err, 'note-' + stateName)
      saves.note = stateName
      drawNoteBar()
    },
    onSaveProblem: (err) => {
      saves.problem = err
      drawNoteBar()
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
    const pane = ed.parentElement
    const memoir = mountMemoir(pane, {
      path: MEMOIR_PATH,
      transport: { readNote, writeNote, createNote },
      onDirtyChanged: dirtyChanged('memoir'),
      onDraft: sendDraft('memoir'),
      onSaveState: (state, err) => {
        saves.journal = state
        saves.journalErr = err
        drawNoteBar()
      },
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
    const reader = mountReader(pane, {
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
    const preview = mountPreview(pane, {
      transport: { readFile },
      onError: reportError,
    })
    noteTab.takeSurfaces({ pane, memoir, reader, preview })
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
    onActiveVanished: (p) => noteTab.vanished(p),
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
    openVault: (path) => openVault(path).catch((err: unknown) => { switchEnded(); throw err }),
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
    // F66 (§7.3 cases 5/7): the note bar's buttons. `keepMine` force-
    // overwrites (snapshotting the disk loser to a sidecar first) and
    // `reloadFromDisk` discards the buffer; both live in owner 03's module
    // and this is their first caller.
    keepMine: () => keepMine().catch((e: unknown) => reportError(e, 'keep-mine')),
    reloadFromDisk: () => reloadFromDisk().catch((e: unknown) => reportError(e, 'reload-note')),
    saveAsPrompt,
    discardNote: () => {
      const path = currentPath()
      if (path !== null) forgetCursor(path)
      hideFind()
      showEmpty()
    },
    journal: {
      keepMine: async () => noteTab.memoir()?.keepMine(),
      reloadFromDisk: async () => noteTab.memoir()?.reloadFromDisk(),
      retry: async () => noteTab.memoir()?.retry(),
      saveAgain: async () => noteTab.memoir()?.saveAgain(),
      discard: () => noteTab.memoir()?.discard(),
    },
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
      const memoir = noteTab.memoir()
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
        showWindow()
        // §0.44 E89: no prompt is drawn here, by ruling; the vault bar's switcher
        // is the picker in this state too.  `null` gives its button the "Open a
        // vault" label, and a screen reader has no other way to tell.
        bar.setVault(null)
        // Held text and no vault: the vault was lost before the page died, or
        // while it was dead.  The text waits, read-only, behind the same bar.
        const lost = heldDrafts[0]?.root ?? null
        if (lost !== null && recoverDrafts(lost).any) chromeHandle.vaultLost(lost)
      } else if (st.state === 'open' && vaultRoot() === null) {
        // Else the event of this same open was faster than the answer.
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
