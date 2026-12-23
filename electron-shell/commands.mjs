/**
 * electron-shell/commands.mjs -- the shell's own commands that hold a rule, and
 * the one handler through which the page reaches any command (§1.3).
 *
 * NO `electron` IMPORT, ON PURPOSE: app-main.mjs passes Electron's objects in,
 * so tests/frontend/confine.test.mjs runs every rule here under plain node.
 * Make each command ONCE: "shown once" is remembered in the function returned.
 */
import { hasUserActivation } from './confine.mjs'
import { toEnvelope } from './native.mjs'

/** A §1.5 condition raised by a SHELL command, in the envelope `native.mjs`
    recognises -- so `ipc.ts` throws it in the page's world as the same plain
    object a Rust one arrives as, and `asVaultError` reads its `kind`. */
export function vaultError(kind, fields) {
  return new Error('cairn.VaultError:' + JSON.stringify({ kind, ...fields }))
}

/** Command 1. §6.2's security property, kept: the dialog is opened by the
    MAIN process, never by the renderer, and no `dialog:*` capability is
    granted to the page. */
export function createPickVault({ dialog, getWindow, vaultGate }) {
  return async () => {
    const r = await dialog.showOpenDialog(getWindow(), {
      title: 'Open folder as vault',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (r.canceled || r.filePaths.length === 0) return null
    vaultGate.notePicked(r.filePaths[0])   // §0.60 E113: registered BEFORE the renderer sees it
    return r.filePaths[0]
  }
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
    Electron's, and the Rust core has no business launching a browser.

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
 * §1.5 CROSSES AS A VALUE, NOT AS A THROW, and that is a fix rather than a
 * style choice.
 *
 * `ipcMain.handle` serialises a thrown Error by its `message` and `stack` and
 * by nothing else, so the step-4 scaffold's `throw new Error(JSON.stringify(
 * err.vaultError))` reached the renderer as
 * `Error invoking remote method 'cairn:invoke': Error: {"kind":"notFound",...}`
 * -- a string. `err.kind` was `undefined` at every call site that reads it
 * (`editor.ts:209`'s `asVaultError`, `inline-edit.ts:488`, `tabstrip.ts:215`),
 * so the whole of §1.5 was inert on this shell and every structured condition
 * degraded to the generic branch. Under Tauri `invoke` REJECTS WITH THE OBJECT,
 * which is what those call sites are written against.
 *
 * So the envelope is the value: `{ ok: true, value }` or
 * `{ ok: false, error }`, and `ipc-electron.mjs` throws the error object in the
 * page's own world, where it is a plain object exactly as Tauri's is.
 * `preload.cjs` forwards it untouched -- contextBridge clones plain data, and
 * an object thrown across it would not survive as one.
 *
 * A fault that is NOT a §1.5 condition still throws: an unknown command, a bad
 * argument type, `start()` not called, a panic in Rust. Those are programming
 * errors and must surface as such.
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
