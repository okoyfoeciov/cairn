/**
 * src/entry-flows.ts
 * Owner: 01.  Spec: CONTRACT.md §7.3 cases 3-6 (delete, rename, save as), §0.16
 * E18 (the row menus), §0.17 E22 and spec-04 §8 (create, rename, move), §0.55
 * E108 (Import EPUB), §0.12 E14 (Copy absolute path).
 *
 * WHAT A USER CAN DO TO ONE ENTRY OF THE VAULT, from its row, its menu or a
 * shortcut.  Each flow is an ORDER of calls into the tree, the note tab, the
 * editor and the core, and nothing is kept here between two of them.  The vault
 * and the open note can change during any `await`: a flow asks again after it,
 * before it opens, moves, deletes or re-keys anything.  A gesture on several rows
 * belongs to the vault it started in: after a switch the rest of them are left.
 */

import { forgetBookmarks, rekeyBookmarks } from './bookmarks'
import { writeClipboard } from './clip'
import {
  adoptRenamedPath,
  currentPath,
  fillEmptyNote,
  flushNow as editorFlush,
  forgetCursor,
  guardDeleteOfOpenNote,
  isDirty,
  runOnWriteChain,
  saveAs,
  showEmpty,
} from './editor'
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
import {
  copyText,
  createFolder,
  createNote,
  deleteEntry,
  importEpub,
  moveEntry,
  readNote,
  renameEntry,
  revealInOs,
} from './ipc'
import { bookRowMenu, emptySpaceMenu, fileRowMenu, folderRowMenu, openMenu } from './menu'
import { openModal } from './modal'
import { promptForName, type NamePrompt } from './name-prompt'
import type { NoteTab } from './note-tab'
import { SECRET_TEMPLATE } from './secrets'
import { isFrozen, isSwitching, reportError, sameVault, stillIn, vaultInfo, vaultRoot } from './session'
import { patchUi } from './state'
import type { TreeController } from './tree'

type Entry = { path: string; isDir: boolean }

export interface EntryFlowsDeps {
  /** A getter: `boot()` builds the tree after these flows. */
  tree(): TreeController
  noteTab: NoteTab
  /** The whole tree again, from the core.  Never rejects. */
  refreshTree(): Promise<void>
}

export interface EntryFlows {
  rowMenu(ev: MouseEvent, path: string | null, isDir: boolean): void
  newNoteIn(parent: string): void
  renameFlow(path: string, isDir: boolean): void
  moveFlow(sources: Entry[], destParent: string): void
  deleteTargets(entries: Entry[]): Promise<void>
  deleteSubject(path: string, isDir: boolean): Entry[]
  confirmDeleteSecret(label: string): Promise<boolean>
  saveAsPrompt(): void
}

export function createEntryFlows({ tree, noteTab, refreshTree }: EntryFlowsDeps): EntryFlows {
  const { adoptReaderPath, hideFind, noteTabPath, openNoteAt } = noteTab

  /** The dialog covers the tree and can outlive its vault: a name typed for that one
   *  is then dropped. */
  function askName(p: NamePrompt): void {
    const same = sameVault()
    promptForName({ ...p, commit: async (name) => { if (same()) await p.commit(name) } })
  }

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
    if (isFrozen()) return
    const here = stillIn()
    try {
      const r = await importEpub(parent)
      if (r === null) return
      await refreshTree()
      if (!here()) return
      // The folder may have been collapsed; an import should be visible even
      // though the reader takes the pane.  `revealPath` expands ancestors only.
      tree().revealPath(r.path)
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

  /**
   * [M] Obsidian 1.13.7 prompts for neither creation gesture.  New note creates
   * `Untitled.md` at once, opens it and puts the caret in the inline title with
   * the name selected; New folder opens an inline editor on a fresh row of the
   * tree and creates on commit.
   */
  function newNoteIn(parent: string): void {
    if (isFrozen()) return
    void (async () => {
      const here = stillIn()
      try {
        // `null` asks the backend for its own unique default, so two rapid
        // invocations cannot collide on one name.
        const r = await createNote(parent, undefined)
        await refreshTree()
        if (!here()) return
        // The note before it can stay open (its text could not be saved), and then
        // the title on the screen is not the new note's.
        if (await openNoteAt(r.path) && currentPath() === r.path) focusInlineTitle()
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
    if (isFrozen()) return
    const handle = tree().beginCreate(parent, {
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
      askName({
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
    if (isFrozen()) return
    const handle = tree().beginCreate(parent, {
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
      askName({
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
    const here = stillIn()
    // `name: undefined` asks the backend for its own unique default, so two
    // rapid invocations cannot collide on one name.
    const r = await createNote(parent, name)
    await refreshTree()
    // The template must not go into a note of the same name in another vault.
    if (!here()) return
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
    const next = tree().expanded().map((p) => {
      if (!isUnderPath(p, oldPath)) return p
      moved = true
      return rebasePath(p, oldPath, newPath)
    })
    if (!moved) return
    tree().setExpanded(next)
    // `setExpanded` is the READ path and fires no `onExpandedChanged`, so the
    // persisted copy would keep the dead keys until the next expand or collapse —
    // i.e. across a restart, which is exactly when it would be believed.
    patchUi({ expanded: next })
  }

  /**
   * §7.3 case 4.  The new path comes back in `RenameResult.path` and is ADOPTED,
   * never recomputed here: `rename_entry` also moves the core's open note (M54),
   * and a guessed string would drift from it on the first sanitised character.
   *
   * [S] The editor is the tree ROW, as in Obsidian's `startRenameFile`, with the
   * whole name selected.  The field shows the name without its extension, and the
   * commit puts the ORIGINAL extension back (`getTitle()` is `file.basename`;
   * `getNewPathAfterRename` re-appends it).  The dialog is only the fallback for a
   * path with no row to host the field.
   */
  function renameFlow(path: string, isDir: boolean): void {
    if (isFrozen()) return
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
      // `deleteFlow`.  An IPC under way cannot be un-sent, but after a switch the
      // editor and the expansion set stay untouched and the refresh shows reality.
      const here = stillIn()
      await runOnWriteChain(async () => {
        // The turn can come after a switch, and the next vault may hold the same path.
        if (!here()) return
        const r = await renameEntry(path, name)
        if (!here()) return
        adoptRenamedPath(path, r.path)
        rekeyExpanded(path, r.path)
        rekeyBookmarks(path, r.path)
        adoptReaderPath(path, r.path)
      })
      await refreshTree()
    }

    const opened = tree().beginRename(path, {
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
    askName({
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
  function moveFlow(sources: Entry[], destParent: string): void {
    if (isFrozen()) return
    if (sources.length === 0) return
    // F56: ONE answer for the whole drop.  Every path in it is relative, and the
    // next vault may hold the same ones.
    const here = stillIn()
    void (async () => {
      try {
        for (const s of sources) {
          try {
            // F35: one entry at a time, each on the editor's write chain (see
            // `renameFlow`'s commit above), handing the editor the move itself.
            const r = await runOnWriteChain(async () => {
              // Asked when the turn comes, and again when the move lands: like the
              // rename, a switch under it leaves the editor and the expansion set
              // alone.
              if (!here()) return null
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
   *
   * `same` says whether the vault of the delete is still open.  Command 20 takes a
   * path inside the OPEN vault, so after a switch it could show another file of the
   * same name.
   */
  async function reportDeleteFailure(path: string, isDir: boolean, err: unknown, same: () => boolean): Promise<void> {
    const noun = isDir ? 'folder' : isBookPath(path) ? 'book' : isNotePath(path) ? 'note' : 'file'
    const pick = await openModal({
      title: 'Could not delete ' + displayName(path),
      detail: messageOf(err) + ' ' + whereItIs(kindOf(err), isDir, noun),
      buttons: [
        // The id is `keep`, not `ok`: a test holds every shipped `defaultId` to the
        // ids that MEAN "change nothing" (§1.6.1 [N1]), and dismissing this dialog
        // changes nothing.  The label the user reads may differ from the id.
        { id: 'keep', label: 'OK' },
        ...(same() ? [{ id: 'reveal', label: 'Show in Finder' }] : []),
      ],
      defaultId: 'keep',
    })
    if (pick === 'reveal' && same()) {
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
   * one issued AFTER the delete cannot bring the note back.  That says nothing
   * about a write already on its way when the delete is asked for.  The guard
   * returns only when no write is in flight and none is armed, and only then is
   * `delete_entry` sent.  None of this is redundant.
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
    if (isFrozen()) return 'cancelled'

    // F56: the confirm is an await — a vault switch under the dialog must not
    // retarget the pending relative path into the new vault.
    const here = stillIn()
    const same = sameVault()
    const name = basename(path)
    const warnings: string[] =
      isDir && (tree()?.descendantCount(path) ?? 0) > 0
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
      // F56: the guard waits for writes, and perhaps for an answer.
      if (!same()) return 'cancelled'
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
      // STEP 6 RUNS EVEN WHEN STEP 5 FAILS: a `'proceed'` from the guard may have
      // cleared the editor's open note.  If nothing holds the tab, it has, and the
      // pane shows text it can no longer save.  Nothing is lost by closing it — the
      // buffer was written to disk, or the user said to drop it — and text left on
      // screen would LOOK recoverable and not be.
      //
      // Whatever does hold the tab stays: another document, or the same note opened
      // again, whose file is still there.
      if (hitsEditor && same() && noteTabPath() === null) {
        showEmpty()
        hideFind()
      }
      // The pane is settled BEFORE the dialog goes up, so the modal is the last
      // thing drawn and the user is not answering a question over a stale pane.
      await reportDeleteFailure(path, isDir, err, same)
      return same() ? 'failed' : 'cancelled'
    }
    // The new vault may have a file of the same name; nothing of it is forgotten.
    if (!same()) return 'cancelled'
    forgetCursor(path)
    noteTab.closeDeleted(path)
    // Nothing holds the tab, or the deleted note was opened again meanwhile.  New
    // text in it stays: the refresh below marks the note detached, and its bar
    // offers to save it elsewhere.
    const held = noteTabPath()
    if (hitsEditor && (held === null || (isUnderPath(held, path) && !isDirty()))) {
      showEmpty()
      hideFind()
    }
    // `closeDeleted` saved the position in a book before it closed it; drop every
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
  async function deleteTargets(entries: Entry[]): Promise<void> {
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
   * unclaimed form: reading a row to copy it must not make it the core's open
   * note, or the watcher would stop reporting external changes to the note the
   * editor actually holds.
   *
   * This handler has already awaited the file read, so unlike `copyAbsolutePath`
   * it can lose the click or the focus, and then `writeClipboard`'s fallback to
   * command 23 carries it.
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
    writeClipboard(text, copyText, (err) => reportError(err, 'copy-content'))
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
    if (isSwitching()) return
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
  function deleteSubject(path: string, isDir: boolean): Entry[] {
    const sel = tree()?.getSelection() ?? []
    if (sel.some((s) => s.path === path)) return sel
    return [{ path, isDir }]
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
    askName({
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

  return { rowMenu, newNoteIn, renameFlow, moveFlow, deleteTargets, deleteSubject, confirmDeleteSecret, saveAsPrompt }
}

/** The end of a failed delete's message: where the entry is now.  It says that the
 *  entry survived only where that is known.  `notFound` is already gone, and a
 *  message that told the user to look for it would send them hunting for a file
 *  that does not exist. */
function whereItIs(kind: string, isDir: boolean, noun: string): string {
  switch (kind) {
    case 'originalLeft':
      return `${isDir ? 'What is left of the folder' : 'The ' + noun} is still in your vault.`
    case 'trashUnavailable':
    case 'io':
      return `The ${noun} was not moved to the Trash and is still in your vault.`
    default:
      return `The ${noun} was not moved to the Trash.`
  }
}
