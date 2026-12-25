/**
 * electron-shell/commands.mjs -- the shell's own commands that hold a rule, and
 * the one handler through which the page reaches any command (§1.3).
 *
 * NO `electron` IMPORT, ON PURPOSE: app-main.mjs passes Electron's objects in,
 * so tests/frontend/confine.test.mjs runs every rule here under plain node.
 * Make each command ONCE: "shown once" is remembered in the function returned.
 */
import { dirname } from 'node:path'
import { hasUserActivation } from './confine.mjs'
import { toEnvelope } from './native.mjs'

/** A §1.5 condition raised by a SHELL command, in the form `native.mjs`
    recognises, so the page gets the same plain object as from the core. */
export function vaultError(kind, fields) {
  return new Error('cairn.VaultError:' + JSON.stringify({ kind, ...fields }))
}

/** Electron opens a dialog that names no folder in Downloads, every time. */
const startIn = (folder) => (folder ? { defaultPath: folder } : {})

/** Command 1. §6.2's security property, kept: the dialog is opened by the
    MAIN process, never by the renderer, and no `dialog:*` capability is
    granted to the page. */
export function createPickVault({ dialog, getWindow, vaultGate, openRoot }) {
  let folder = null
  return async () => {
    const root = openRoot()
    const r = await dialog.showOpenDialog(getWindow(), {
      title: 'Open folder as vault',
      properties: ['openDirectory', 'createDirectory'],
      ...startIn(folder ?? (root && dirname(root))),
    })
    if (r.canceled || r.filePaths.length === 0) return null
    folder = dirname(r.filePaths[0])
    vaultGate.notePicked(r.filePaths[0])   // §0.60 E113: registered BEFORE the renderer sees it
    return r.filePaths[0]
  }
}

/** Command 29 (§0.55 E108).  The picker is the main process's for command 1's
    reason: the page never names a path outside the vault, so a file gets in only
    through a dialog the USER answers.  The core then MOVES the chosen EPUB into
    `parent`, the folder the menu was opened on, '' for the vault itself. */
export function createImportEpub({ dialog, getWindow, importEpub }) {
  let folder = null
  return async ({ parent }) => {
    const r = await dialog.showOpenDialog(getWindow(), {
      title: 'Import an EPUB file',
      properties: ['openFile'],
      filters: [{ name: 'EPUB books', extensions: ['epub', 'EPUB'] }],
      ...startIn(folder),
    })
    if (r.canceled || r.filePaths.length === 0) return null
    folder = dirname(r.filePaths[0])
    return importEpub(r.filePaths[0], parent ?? '')
  }
}

/** A program that owns the clipboard and does not answer must not keep a menu
    from opening. */
const READ_WAIT_MS = 1_000

/** Commands 23, 26 and 27: the system clipboard.  Each write is awaited, so that a
    copy that failed never says "Copied".  `stillReading` is true as long as the
    engine waits for a text, also after the command has given up. */
export function createClipboard({ clipboard, ClipboardItem, nativeImage }) {
  let reads = 0
  const read = async () => {
    reads++
    try {
      return await clipboard.readText()
    } finally {
      reads--
    }
  }
  const commands = {
    /** Command 23 (§0.46 E94).  Puts text on the system clipboard.  Not
        `navigator.clipboard`: it rejects while the document has no focus (measured),
        and after a copy that failed the user pastes whatever was there before.
        The cap is a sanity bound on what the page may send, not a security rule:
        nothing is launched with this text. */
    async copy_text(args) {
      const text = typeof args.text === 'string' ? args.text : ''
      if (!text) throw vaultError('invalidPath', { path: '', reason: 'Nothing to copy.' })
      if (text.length > 4096) {
        throw vaultError('invalidPath', { path: '', reason: 'Refusing to copy more than 4096 characters.' })
      }
      await clipboard.writeText(text)
    },

    /** Command 26.  Reads text from the system clipboard, here beside the write.
        No cap: this is what the user copied, and a shortened paste would lose data.
        Anything that is not text reads as `''`, which hides the Paste row. */
    async read_text() {
      let timer
      const late = new Promise((r) => { timer = setTimeout(r, READ_WAIT_MS, '') })
      try {
        return await Promise.race([read(), late])
      } finally {
        clearTimeout(timer)
      }
    },

    /** Command 27 (§0.54 E107).  Puts an image on the system clipboard, for the note
        viewer's Copy image; the page cannot, for command 23's reason.

        PNG and JPEG only.  `nativeImage` turns GIF, WEBP, BMP and SVG into an empty
        image (measured), so the page redraws those as PNG first.  It trusts the
        URL's label, so an image that comes out empty is refused here, and the page
        then redraws that one too.  The cap is far above what a note can carry: a
        note is at most 8 MiB, and a PNG redraw of a 24 MP photo is about 57 MiB
        (measured). */
    async copy_image(args) {
      const url = typeof args.data_url === 'string' ? args.data_url : ''
      if (!/^data:image\/(?:png|jpeg);base64,/.test(url)) {
        throw vaultError('invalidPath', { path: '', reason: 'Only a PNG or JPEG data URL can be copied as an image.' })
      }
      if (url.length > 256 * 1024 * 1024) {
        throw vaultError('invalidPath', { path: '', reason: 'Refusing to copy an image over 256 MiB.' })
      }
      const image = nativeImage.createFromDataURL(url)
      if (image.isEmpty()) {
        throw vaultError('invalidPath', { path: '', reason: 'The image could not be decoded.' })
      }
      const png = new Blob([image.toPNG()], { type: 'image/png' })
      await clipboard.write([new ClipboardItem({ 'image/png': png })])
    },
  }
  return { commands, stillReading: () => reads > 0 }
}

const VAULT_NOT_CHOSEN = 'Cairn only opens a folder you chose in the folder picker or the vault list.'

/** Command 2, for the page. A folder the user did not choose is refused before
    `openVault`. `beforeOpen` is the harness's hook. */
export function createOpenVault({ vaultGate, openVault, beforeOpen }) {
  let gateRefusalLogged = false
  return async (args) => {
    const path = args?.path
    if (!(await vaultGate.allows(path))) {
      if (!gateRefusalLogged) {
        gateRefusalLogged = true
        console.error('cairn: open_vault refused a folder the user did not choose (shown once)')
      }
      throw vaultError('invalidPath', { path: typeof path === 'string' ? path : '', reason: VAULT_NOT_CHOSEN })
    }
    await beforeOpen()
    return openVault(args)
  }
}

/** §0.38 E85. `mailto:` is here because Obsidian linkifies a bare email and its
    own click handler rewrites it to `mailto:` before opening. */
const OPENABLE_SCHEMES = new Set(['http:', 'https:', 'mailto:'])

const NO_GESTURE = 'Cairn opens a link only right after a click or a key press.'

/** Command 22 (§0.38 E85, §0.62 E115). Open a url a NOTE contains, in the OS's own
    handler. Shell-implemented for command 1's reason: `shell.openExternal` is
    Electron's, and the core has no business launching a browser.

    THE ALLOWLIST IS HERE AND NOWHERE ELSE, and it is a Cairn decision rather
    than a transcription -- Obsidian normalises with `new URL(e).toString()`
    and does not restrict the scheme at this point. The renderer is not
    trusted to decide what the OS may be asked to open: the string comes out
    of somebody's markdown, `shell.openExternal` hands it to `xdg-open`, and
    `file:`, `javascript:` and every registered custom scheme are launchable
    that way. Three schemes are enough for what a note can contain, and
    widening it is a ruling, not a patch.

    AND ONLY RIGHT AFTER A REAL CLICK OR KEY PRESS: a script in the page could
    otherwise hand the browser or the mail client a URL holding what it read.
    `hasUserActivation` asks the page's main frame from an isolated world the
    page cannot reach. A key press counts, so a script that waits for typing
    can still open within the window; that part is accepted. A refusal is a
    §1.5 `invalidPath`, which each call site's onError logs: no dialog. */
export function createOpenExternal({ shell }) {
  let gestureRefusalLogged = false
  return async (args, e) => {
    const url = typeof args.url === 'string' ? args.url : ''
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      throw vaultError('invalidPath', { path: url, reason: 'Not a URL.' })
    }
    if (!OPENABLE_SCHEMES.has(parsed.protocol)) {
      throw vaultError('invalidPath', {
        path: url,
        reason: `Cairn opens http, https and mailto links only (got '${parsed.protocol}').`,
      })
    }
    if (!(await hasUserActivation(e))) {
      if (!gestureRefusalLogged) {
        gestureRefusalLogged = true
        console.error('cairn: open_external refused a link with no click or key press (shown once)')
      }
      throw vaultError('invalidPath', { path: url, reason: NO_GESTURE })
    }
    await shell.openExternal(parsed.toString())
  }
}

/**
 * The handler of `cairn:invoke`.  A §1.5 condition crosses as a VALUE,
 * `{ ok: false, error }`, never as a throw: `ipcMain.handle` keeps only the
 * message and the stack of an Error, so `error.kind`, which the page's error
 * handling reads, would be gone.  `src/ipc.ts` throws the object again in the
 * page's own world.
 *
 * Anything else still throws, because it is a programming error and must look
 * like one: an unknown command, a bad argument type, a fault inside the core.
 */
export function createInvoke(commands) {
  return async (e, command, args) => {
    // An own string key only: `['open_external']` named command 22 by coercion
    // (measured), and a prototype name is not a command. The event goes along
    // for command 22's gesture check.
    const fn = typeof command === 'string' && Object.hasOwn(commands, command) ? commands[command] : null
    if (!fn) throw new Error(`cairn: unknown command '${typeof command === 'string' ? command : typeof command}'`)
    return toEnvelope(() => fn(args ?? {}, e))
  }
}
