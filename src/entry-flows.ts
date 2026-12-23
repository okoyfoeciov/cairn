/**
 * src/entry-flows.ts
 * Owner: 01.  Spec: CONTRACT.md §0.16 E18 (the row menus), §0.17 E22 and spec-04
 * §8.2 (creates), §0.55 E108 (Import EPUB), §0.12 E14 (Copy absolute path).
 *
 * WHAT A USER CAN DO TO ONE ENTRY OF THE VAULT from its row, its menu or a
 * shortcut.  Each flow is an order of calls into the tree, the note tab, the
 * editor and the core; the rules are theirs, and nothing is kept here between
 * two flows.
 */

import { flushNow as editorFlush, fillEmptyNote } from './editor'
import { absolutePath, basename, isNotePath, messageOf } from './inline-edit'
import {
  copyText,
  createFolder,
  createNote,
  importEpub,
  readNote,
} from './ipc'
import { bookRowMenu, emptySpaceMenu, fileRowMenu, folderRowMenu, openMenu } from './menu'
import { openModal } from './modal'
import { promptForName } from './name-prompt'
import type { NoteTab } from './note-tab'
import { SECRET_TEMPLATE } from './secrets'
import { isLost, reportError, stillIn, vaultInfo, vaultRoot } from './session'
import type { TreeController } from './tree'

type Entry = { path: string; isDir: boolean }

export interface EntryFlowsDeps {
  /** A getter: `boot()` builds the tree after these flows. */
  tree(): TreeController
  noteTab: NoteTab
  /** The whole tree again, from the core.  Never rejects. */
  refreshTree(): Promise<void>
  renameFlow(path: string, isDir: boolean): void
  deleteTargets(entries: Entry[]): Promise<void>
}

export interface EntryFlows {
  rowMenu(ev: MouseEvent, path: string | null, isDir: boolean): void
  newNoteIn(parent: string): void
  deleteSubject(path: string, isDir: boolean): Entry[]
}

export function createEntryFlows({ tree, noteTab, refreshTree, renameFlow, deleteTargets }: EntryFlowsDeps): EntryFlows {
  const { openNoteAt } = noteTab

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
    const sel = tree()?.getSelection() ?? []
    if (sel.some((s) => s.path === path)) return sel
    return [{ path, isDir }]
  }

  return { rowMenu, newNoteIn, deleteSubject }
}
