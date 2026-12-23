/**
 * electron-shell/native.mjs -- the commands of CONTRACT §1.3 that the vault core
 * answers.  The core is `electron-shell/core`, built from core-ts/ by
 * build-core.mjs; `addon` is the shell's word for it.
 *
 * Only argument names and one call each belong here.  A vault rule, a path check
 * or a wire format in this file would be a second one beside the core's own.
 *
 * Not here: `pick_vault` and the other commands that need the window, the
 * clipboard or the OS.  They are app-main.mjs's.
 */

import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** What the core puts in front of a §1.5 error: `VAULT_ERROR` in
 *  core-ts/src/client.ts. */
const VAULT_ERROR = 'cairn.VaultError:'

export function loadAddon() {
  const client = fileURLToPath(new URL('./core/client.mjs', import.meta.url))
  if (!existsSync(client)) {
    throw new Error(`cairn: ${client} is missing. Run \`node electron-shell/build-core.mjs\`.`)
  }
  return createRequire(import.meta.url)('./core/client.mjs')
}

/**
 * The `ArrayBuffer` that `src/ipc.ts` promises, out of the core's `Buffer`.
 *
 * Handing over `buf.buffer` copies nothing, but it is the right thing only while
 * the Buffer is all of its memory.  A slice of Node's shared pool would give the
 * page 8 KiB of somebody else's bytes, so that is refused.
 */
function asArrayBuffer(buf, what) {
  if (buf.byteOffset !== 0 || buf.byteLength !== buf.buffer.byteLength) {
    throw new Error(
      `cairn: ${what} returned a pooled Buffer (offset ${buf.byteOffset}, ` +
        `${buf.byteLength} of ${buf.buffer.byteLength}); it must own all of its memory`
    )
  }
  return buf.buffer
}

/**
 * Runs one command and shapes the result the way `ipcMain.handle` can carry it:
 * `{ ok: true, value }` or `{ ok: false, error }`.
 *
 * Electron passes a thrown Error to the page as its message only, and the page
 * switches on `error.kind`.  So a §1.5 condition arrives here as a marked message
 * and is taken apart again.  Anything without the mark is a fault in the program,
 * not a condition of the vault, and is thrown on.
 */
export async function toEnvelope(work) {
  try {
    return { ok: true, value: await work() }
  } catch (err) {
    const msg = err && typeof err.message === 'string' ? err.message : ''
    const at = msg.indexOf(VAULT_ERROR)
    if (at < 0) throw err
    return { ok: false, error: JSON.parse(msg.slice(at + VAULT_ERROR.length)) }
  }
}

/**
 * The core's commands, by their §1.3 names.  None of them announces a change: the
 * core sends `nc://tree-changed` itself, before it answers, and a second one from
 * here would draw the tree twice.
 */
export function nativeCommands(addon) {
  return {
    open_vault: ({ path }) => addon.openVault(path),
    current_vault: () => addon.currentVault(),
    recent_vaults: () => addon.recentVaults(),
    rescan_all: () => addon.rescanAll(),

    tree_snapshot: async () => asArrayBuffer(await addon.treeSnapshot(), 'tree_snapshot'),
    set_sort: ({ sort }) => addon.setSort(sort),
    // Command 25: the paths of the secret notes, for the mark on their rows.
    secret_notes: () => addon.secretNotes(),

    read_note: async ({ path, claim_open }) =>
      asArrayBuffer(await addon.readNote(path, claim_open ?? true), 'read_note'),
    // Command 28 (§0.55 E108): an EPUB's raw bytes, for the in-app reader.
    read_epub: async ({ path }) => asArrayBuffer(await addon.readEpub(path), 'read_epub'),
    // Command 30 (E112): the CRF1 frame -- size, mtime, the first max_bytes --
    // of any file that is not a note, for the preview.
    read_file: async ({ path, max_bytes }) =>
      asArrayBuffer(await addon.readFile(path, max_bytes), 'read_file'),
    // `text` is already the Uint8Array that src/ipc.ts encoded: §2.3's body is bytes.
    write_note: ({ path, text, flags, baseMtimeMs, create }) =>
      addon.writeNote(path, text, flags, baseMtimeMs, create),

    create_note: ({ parent, name }) => addon.createNote(parent, name ?? null),
    create_folder: ({ parent, name }) => addon.createFolder(parent, name ?? null),
    rename_entry: ({ path, new_name }) => addon.renameEntry(path, new_name),
    delete_entry: ({ path, permanent }) => addon.deleteEntry(path, permanent),
    move_entry: ({ path, dest_parent }) => addon.moveEntry(path, dest_parent ?? ''),

    search_start: ({ query, generation }) =>
      addon.searchStart(query, generation, 'search:' + generation),
    search_expand: ({ query, rel }) => addon.searchExpand(query, rel),
    search_cancel: ({ generation }) => addon.searchCancel(generation),

    save_ui_state: ({ patch }) => addon.saveUiState(patch),
    confirm_close: ({ ok, reason }) => addon.confirmClose(ok, reason ?? null),
    reveal_in_os: ({ path }) => addon.revealInOs(path),
    // Command 21 (§0.30 E70). Writes `state.json` and NOTHING in the vault.
    forget_vault: ({ root }) => addon.forgetVault(root),
  }
}
