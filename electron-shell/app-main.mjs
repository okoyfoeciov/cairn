/**
 * electron-shell/app-main.mjs -- §8.2 step 5: the real frontend on Electron,
 * over the REAL Rust core, loaded as a Node-API addon.
 *
 * IT WAS STEP 4 UNTIL THE ADDON LANDED, and the difference is the whole point
 * of step 5: `electron-shell/backend/` -- a second, JavaScript implementation
 * of the vault, TreeBlob v1 and the §2 note frame -- IS DELETED, with no
 * fallback. Every command below now reaches `app.rs` through
 * `electron-shell/native.mjs`, so there is exactly one implementation of §7's
 * data-loss rules in the process and it is the one `cargo test` covers.
 *
 * `CAIRN_ELECTRON_GEOM` overrides the geometry for a deliberate run;
 * `CAIRN_VAULT` points at a vault; `CAIRN_HEADLESS=1` renders fully offscreen
 * so nothing reaches the display at all.
 */

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, protocol, screen, session, shell } from 'electron'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAddon, nativeCommands, toEnvelope } from './native.mjs'
import {
  APP_INDEX, APP_PRIVILEGES, APP_SCHEME, EGRESS_BLINK_OFF, WEBRTC_POLICY,
  aiPatterns, appHandler, clipFetcher, clipHandler, clipOrigin, createVaultGate, egressAllowed, egressHostRules, egressProxy,
  hasUserActivation, refuseFile, withClips, withCors, withFeaturesOff,
} from './confine.mjs'
import { createCrashLoop, createDraftStore } from './drafts.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const HEADLESS = process.env.CAIRN_HEADLESS === '1'
const addon = loadAddon()

// NOTE: the ozone backend is not chosen here. Chromium reads it before app
// code runs -- an appendSwitch at this spot was measured too late while the
// identical command-line flag works -- so any flag belongs in the
// /usr/bin/cairn launcher (tools/package-electron.mjs). With no flag this
// Electron picks Wayland on a Wayland session, XWayland's DISPLAY or not
// (measured: no X11 window exists unless X11 is forced).

// The macOS app-menu title still reads "Electron": that name comes from the
// bundle's Info.plist, and this runs unpackaged. setName fixes the About panel
// and the userData path; the menu bar itself only changes at packaging (step 10).
app.setName('Cairn')

let win = null

const PIXELTEST = process.env.CAIRN_PIXELTEST === '1'

/** The test probes this launch asks for (harness/index.mjs); none in the user's
 *  app, which then never loads that folder. */
const HARNESS = Object.keys(process.env).filter((k) => /^CAIRN_(PIXELTEST|CAPTURE|[A-Z_]+_PROBE)$/.test(k))
let harness = null

/**
 * `state.json`'s directory (§7.6), resolved by the SHELL and handed to the
 * addon -- never derived in Rust.
 *
 * §9 E1 makes the bundle identifier the thing that decides this path, and
 * since step 10 deleted `tauri.conf.json` its single source of truth is
 * `package.json` -- which `tools/package-electron.mjs` also reads, so the
 * bundle and the state file cannot drift apart. It is read rather than
 * respelled: two spellings of `com.cairn.app` is exactly the drift E1 spent a
 * ruling closing. It is NOT `app.getPath('userData')`, which would be
 * `<appData>/Cairn` and would silently strand the state the Tauri build wrote.
 *
 * A HARNESS RUN IS HERMETIC (spike-M D1). Under `--pixeltest` the shell SEEDS
 * `expanded` and `lastNote` through command 17 -- the Tauri runner seeds a
 * state file instead -- and with the real path that would rewrite the user's
 * own expansion set every time the gate ran. So a gate run gets a fresh temp
 * directory and nothing it writes outlives it. `CAIRN_STATE_DIR` overrides
 * either, for a harness that wants to pin the file.
 */
const HERMETIC_DIR = process.env.CAIRN_STATE_DIR
  ? process.env.CAIRN_STATE_DIR
  : PIXELTEST
    ? mkdtempSync(join(tmpdir(), 'cairn-pixeltest-'))
    // F59: a launch with CAIRN_VAULT set is a dev/fixture run, never the
    // user's real profile — it becomes hermetic rather than sharing the
    // installed app's lock, Chromium profile and state.json. A plain launch
    // is unchanged (on macOS the dev launch IS the user's real app).
    : process.env.CAIRN_VAULT
      ? mkdtempSync(join(tmpdir(), 'cairn-dev-'))
      : null
const HERMETIC_OWNED = !process.env.CAIRN_STATE_DIR && HERMETIC_DIR !== null
if (HERMETIC_OWNED) {
  process.on('exit', () => {
    try { rmSync(HERMETIC_DIR, { recursive: true, force: true }) } catch {}
  })
}

/**
 * A HERMETIC RUN GETS ITS OWN `userData`, AND THAT IS THREE THINGS AT ONCE.
 *
 *   1. Chromium's profile (cache, GPU shader cache, Local Storage) stops
 *      landing in the real one. Harness runs were creating `~/.config/Cairn`
 *      beside the user's own directory and nobody had noticed.
 *   2. Electron keys the SINGLE-INSTANCE LOCK on `userData`, so a test or a
 *      gate run can never be refused because the user has Cairn open -- and,
 *      the other way round, cannot steal the lock from it. Without this the
 *      lock below would make `npm test` fail depending on what else is running,
 *      which is the worst kind of flake.
 *   3. `state.json` goes with it, which is what it was already doing.
 *
 * It has to be set before `whenReady`.
 */
if (HERMETIC_DIR) app.setPath('userData', HERMETIC_DIR)

/* §0.60 E113: the page is served from app://cairn, so it cannot read files
   outside its bundle.
   A scheme's privileges can only be registered before `ready`, and once. */
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: APP_PRIVILEGES }])

function prefsPath() {
  if (HERMETIC_DIR) return join(HERMETIC_DIR, 'state.json')
  let identifier = 'com.cairn.app'
  try {
    identifier =
      JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).identifier ?? identifier
  } catch {
    // A packaged app has its own package.json one level up from `electron-shell/`,
    // so this resolves in both layouts; the literal above is §9 E1's value and
    // is the same string either way.
  }
  return join(app.getPath('appData'), identifier, 'state.json')
}

/**
 * §8.2 step 7. ONE INSTANCE, and it is Obsidian's own answer: `main.js` calls
 * `app.requestSingleInstanceLock()` and gives up if it does not get it.
 *
 * IT IS NOT COSMETIC HERE. Two Cairns on one vault means two `VaultWatcher`s,
 * two arenas, and -- the part that loses data -- two writers of one
 * `state.json`, which §7.6 has no multi-writer story for: last flush wins, so
 * the instance you quit second silently overwrites the expansion set, the
 * window geometry and `last_note` of the one you quit first.
 *
 * `app.exit(0)`, not `app.quit()`: this process has no window and nothing to
 * flush, and `quit()` would run the §1.6 machinery for a vault it never opened.
 */
const GOT_LOCK = app.requestSingleInstanceLock()
if (!GOT_LOCK) {
  console.log('cairn: another instance already holds the lock; handing over to it')
  app.exit(0)
}

/* DEV RELOAD.  `npm run electron:app` rebuilds `app/` and then starts Electron.
 * If a window is already open, the single-instance lock sends the new process
 * home -- and the old window keeps running the OLD JavaScript, so every test
 * after a fix looks exactly like the bug.  Record the bundle's stamp at load;
 * when a second launch arrives and the files are newer, reload this window.
 * Packaged builds keep Obsidian's plain "show me the one I have" behaviour. */
const BUNDLE_FILES = [join(HERE, 'app', 'app.js'), join(HERE, 'app', 'index.html')]
function bundleStamp() {
  let stamp = 0
  for (const file of BUNDLE_FILES) {
    try { stamp = Math.max(stamp, statSync(file).mtimeMs) } catch {}
  }
  return stamp
}
let loadedBundleStamp = bundleStamp()
let reloadTimer = null
let reloadRequested = false

function clearReloadRequest() {
  reloadRequested = false
  if (reloadTimer !== null) {
    clearTimeout(reloadTimer)
    reloadTimer = null
  }
}

app.on('second-instance', () => {
  // What a person means by launching it twice is "show me the one I have".
  if (!win || win.isDestroyed()) return
  if (!app.isPackaged) {
    const next = bundleStamp()
    if (next !== 0 && next !== loadedBundleStamp && !reloadRequested) {
      // RELOAD THROUGH THE FLUSH HANDSHAKE.  The old code called
      // `webContents.reload()` here; that bypasses §1.6 and can drop unsaved
      // note/journal text.  Ask the page to flush first, and reload only on an
      // explicit `reload-ready {ok:true}`.
      clearReloadRequest()
      reloadRequested = true
      console.log('cairn: rebuilt frontend detected; asking the window to flush before reload')
      send('nc://flush-for-reload', {})
      reloadTimer = setTimeout(() => {
        if (!reloadRequested || !win || win.isDestroyed()) return
        console.error('cairn: reload refused or timed out; keeping the old renderer (no data lost)')
        clearReloadRequest()
      }, 8_000)
    }
  }
  if (win.isMinimized()) win.restore()
  if (!HEADLESS) win.show()
  win.focus()
})

/* NO SCALE-FACTOR SWITCH HERE, DELIBERATELY.
 * An earlier revision appended `--force-device-scale-factor=1` so the gate
 * could reach a green run at 125%.  It did not work -- on Wayland the scale
 * arrives via `wp_fractional_scale` and a client switch does not override it
 * (measured 3 runs per arm: 1.25/1.25/1.25 with, 1.25/1.25/1.25 without) -- and
 * asking the USER to change their desktop scale so a test passes is the wrong
 * shape of fix anyway.  The probe now states its comparison on the device grid,
 * so the gate runs at any scale and this switch has nothing left to do.
 * See CONTRACT §0.19.2. */

function geometry() {
  const m = /^(\d+)x(\d+)$/.exec(process.env.CAIRN_ELECTRON_GEOM ?? '')
  if (m) return { width: Number(m[1]), height: Number(m[2]) }
  // CONTRACT §5.11: the gate window is 1920x964 INNER. `useContentSize` below
  // is what makes this the content box and not the frame -- with `frame:false`
  // they coincide today, but not on a platform that draws a frame, and a gate
  // that silently measures 1920 minus a border is the worst outcome there is.
  // 1918x958 UNTIL 2026-09-09. Corrected to the reference PNG's real content
  // box: spike-O §3.5 measured rows 31..994 x columns 0..1919, re-measured
  // independently this session (x=0 reads #4e4e4e = 78, which is 34 + 0.1991
  // of the way to white over the reference's pre-Oceanic sidebar ground -- a
  // WASH OVER CONTENT, not a 1px frame, so those columns are content). The old numbers came from
  // "1920 screenshot - 1px chrome each side", and that chrome does not exist.
  if (PIXELTEST) return { width: 1920, height: 964 }
  return { width: 1000, height: 700 }
}

const send = (event, payload) => {
  /* `CAIRN_DIAG=1` logs BOTH DIRECTIONS. It used to log only `cairn:emit` --
     page -> shell -- which left §1.4's whole event table, the shell -> page
     direction, invisible from outside the process. That is the direction the
     watcher, the vault open and the flush handshake all travel, so a harness
     could see the app being asked things and never see what it answered.
     Found while writing `shipped-binary.test.mjs`, which needed exactly this. */
  if (process.env.CAIRN_DIAG === '1') {
    console.log('[event]', event, JSON.stringify(payload ?? null))
  }
  if (win && !win.isDestroyed()) win.webContents.send('cairn:event:' + event, payload)
}

/**
 * THE `announce()` WRAPPER IS GONE, and its deletion is a result rather than a
 * tidy-up. It existed because the step-4 scaffold had no watcher: its own
 * comment said "in the real app, the Rust WATCHER emits", and without it a
 * rename moved the file on disk while the tree kept the old path. The real
 * watcher is now running -- `app::repair_and_emit` raises `nc://tree-changed`
 * from inside every mutation, through `AppCtx`, before the command returns,
 * and `watcher.rs` raises it for changes made outside the app. Wrapping the
 * commands again would rebuild the tree twice per mutation.
 *
 * `nc://note-external-change` arrives for the first time on this shell for the
 * same reason: the scaffold could not see an external edit at all.
 */

/* ── the commands (§1.3) ───────────────────────────────────────────────────
      Most are `native.mjs`'s and reach `app.rs` directly. The ones below are
      the shell's own: there is no window in Rust to show, and the picker, the
      OS's url handler and the clipboard are Electron's. ────────────────────── */

/* §0.60 E113: the roots the user chose, which are the only ones command 2 opens
   for the renderer. `recentVaults` is asked only at check time, after
   `addon.start`. */
const vaultGate = createVaultGate({
  recentRoots: async () => (await addon.recentVaults()).map((r) => r.root),
  envVault: process.env.CAIRN_VAULT,
})
const VAULT_NOT_CHOSEN = 'Cairn only opens a folder you chose in the folder picker or the vault list.'

/** Command 1. §6.2's security property, kept: the dialog is opened by the
    MAIN process, never by the renderer, and no `dialog:*` capability is
    granted to the page. Top level so tests/frontend/confine.test.mjs can lift
    and run it. */
async function pickVaultCommand() {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open folder as vault',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (r.canceled || r.filePaths.length === 0) return null
  vaultGate.notePicked(r.filePaths[0])   // §0.60 E113: registered BEFORE the renderer sees it
  return r.filePaths[0]
}

const COMMANDS = {
  ...nativeCommands(addon),

  pick_vault: pickVaultCommand,

  /** Command 29 (§0.55 E108). The file picker is the MAIN process's, for
      command 1's security reason: the renderer never chooses a filesystem path
      outside the vault. A file reaches the vault only through a dialog the
      USER answers in the main process, the page cannot load `file:` at all,
      and `open_vault` takes only a root the user chose (§0.60 E113).  The
      addon then MOVES the chosen EPUB into `parent`, which is the folder row
      (or vault root) the menu was opened on. */
  async import_epub({ parent }) {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import an EPUB file',
      properties: ['openFile'],
      filters: [{ name: 'EPUB books', extensions: ['epub', 'EPUB'] }],
    })
    if (r.canceled || r.filePaths.length === 0) return null
    return addon.importEpub(r.filePaths[0], parent ?? '')
  },

  show_main_window: () => {
    if (win && !win.isDestroyed() && !HEADLESS) win.show()
  },

  /** Command 22 (§0.38 E85, §0.62 E115): openExternalCommand, below. */
  open_external: openExternalCommand,

  /** Command 23 (S0.46 E94). Put text on the system clipboard.
      Shell-implemented, like commands 1 and 22.

      NOT `navigator.clipboard.writeText`, AND THAT IS MEASURED RATHER THAN
      PREFERRED. In this shell's renderer the Async Clipboard
      API exists and REJECTS -- "Document is not focused." Every windowed run
      this repo takes is of an unfocused window (S0.23 E45), and for a
      credential a copy that silently fails is the worst outcome there is: the
      user pastes whatever was in the clipboard before and blames the site.
      Electron's own `clipboard` has no focus requirement.

      THE CAP IS NOT SECURITY, IT IS A SANITY BOUND. A one-time code is six to
      ten characters; nothing legitimate reaching this command is large, and an
      unbounded main-process write on renderer-supplied input is the kind of
      thing that should have a number on it. There is no allowlist because
      there is nothing to allow: unlike command 22, this hands the string to no
      OS handler and launches nothing. */
  copy_text: async (args) => {
    const text = typeof args.text === 'string' ? args.text : ''
    if (!text) throw vaultError('invalidPath', { path: '', reason: 'Nothing to copy.' })
    if (text.length > 4096) {
      throw vaultError('invalidPath', { path: '', reason: 'Refusing to copy more than 4096 characters.' })
    }
    clipboard.writeText(text)
  },

  /** Command 26 (note/memoir context menu, 2026-10-03). Read text from the
      system clipboard. Shell-implemented, like commands 22 and 23.

      THE RENDERER CANNOT READ THE CLIPBOARD ITSELF: that needs the
      `clipboard-read` permission, which the page is never granted.
      Electron's own `clipboard` has no such requirement, so the read lives
      here beside the write. No cap: the bytes originate from the user's own
      copy gesture, not from renderer input, and truncating a paste would lose
      data the user explicitly asked to insert. Non-text clipboard content
      (images, files) reads back as `''`, which correctly hides the Paste row. */
  read_text: async () => clipboard.readText(),

  /** Command 27 (§0.54 E107). Put an IMAGE on the system clipboard, for the
      note viewer's Copy image. Shell-implemented for command 23's
      measured reason: the renderer's `navigator.clipboard.write` rejects
      "Document is not focused" in an unfocused window, and Electron's own
      `clipboard` has no focus requirement. Obsidian writes images the same way
      (`nativeImage` + `clipboard.writeImage`, app.js 1.13.7).

      BASE64 PNG OR JPEG ONLY: those are what `nativeImage` decodes (GIF, WEBP,
      BMP and SVG come back empty, measured), so the renderer redraws anything
      else as PNG first. A data URL that still decodes to nothing is refused
      rather than written as an empty image; `createFromDataURL` trusts the
      label, so the renderer redraws a refused pass-through once. The cap is a
      sanity bound like command 23's, far above what a note can carry: a note
      is at most 8 MiB (M27), so only a redraw is larger, and a PNG redraw of
      a photo-like WEBP runs to tens of MiB (24 MP: ~57 MiB, measured). */
  copy_image: async (args) => {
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
    clipboard.writeImage(image)
  },
}

/** §0.38 E85. `mailto:` is here because Obsidian linkifies a bare email and its
    own click handler rewrites it to `mailto:` before opening. */
const OPENABLE_SCHEMES = new Set(['http:', 'https:', 'mailto:'])

const NO_GESTURE = 'Cairn opens a link only right after a click or a key press.'
let gestureRefusalLogged = false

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
async function openExternalCommand(args, e) {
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

/** E112. Chromium's built-in PDF viewer extension; its id is fixed in the
    engine (`extension_misc::kPdfExtensionId`). */
const PDF_VIEWER_ORIGIN = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'

/** A §1.5 condition raised by a SHELL command, in the envelope `native.mjs`
    recognises -- so `ipc.ts` throws it in the page's world as the same plain
    object a Rust one arrives as, and `asVaultError` reads its `kind`. */
function vaultError(kind, fields) {
  return new Error('cairn.VaultError:' + JSON.stringify({ kind, ...fields }))
}

/* `open_vault` is the one native command the shell wraps, for two reasons.
   §0.60 E113: a path the user did not choose is refused HERE, before the addon,
   so it never reaches `touch_vault` and `state.json`; only the main process
   knows what the user picked, and the binding layer holds no logic.
   §5.11's ordering: the probe MUST exist before `nc://vault-opened` reaches the
   page, because `chrome.ts`'s `runGeometryProbe()` fires on the first rAF after
   it. The addon emits that event itself, from inside `open_vault_blocking`, so
   the injection is hoisted to BEFORE the call rather than squeezed between the
   walk and the event -- there is no longer a gap to squeeze into. */
const openVaultNative = COMMANDS.open_vault
let gateRefusalLogged = false
async function gatedOpenVault(args) {
  const path = args?.path
  if (!(await vaultGate.allows(path))) {
    if (!gateRefusalLogged) {
      gateRefusalLogged = true
      console.error('cairn: open_vault refused a folder the user did not choose (shown once)')
    }
    throw vaultError('invalidPath', { path: typeof path === 'string' ? path : '', reason: VAULT_NOT_CHOSEN })
  }
  await harness?.beforeOpenVault(win)
  return openVaultNative(args)
}
COMMANDS.open_vault = gatedOpenVault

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
async function invokeCommand(e, command, args) {
  // An own string key only: `['open_external']` named command 22 by coercion
  // (measured), and a prototype name is not a command. The event goes along
  // for command 22's gesture check.
  const fn = typeof command === 'string' && Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null
  if (!fn) throw new Error(`cairn: unknown command '${typeof command === 'string' ? command : typeof command}'`)
  return toEnvelope(() => fn(args ?? {}, e))
}
ipcMain.handle('cairn:invoke', invokeCommand)

/* §0.64 E117: unsaved text, held in memory here because this process outlives a
   crashed page. Never logged and never written to disk. */
const drafts = createDraftStore()
const crashLoop = createCrashLoop()
ipcMain.on('cairn:drafts', (e) => { e.returnValue = drafts.all() })
const writeNoteNative = COMMANDS.write_note
COMMANDS.write_note = (args) => drafts.track(args, () => writeNoteNative(args))
/** From the page's death until its replacement answers: nobody can flush. */
let pageDown = false
/** How long a reload waits for a save the dead page had under way. */
const SAVE_WAIT_MS = 2_000

/** The page has died three times in a minute, so reloading it again would only
 *  spin. The user decides, and can take the unsaved text along. */
async function askAfterCrashLoop() {
  let copied = false
  for (;;) {
    const held = drafts.all()
    const buttons = held.length > 0 ? ['Try again', 'Copy unsaved text', 'Quit'] : ['Try again', 'Quit']
    const { response } = await dialog.showMessageBox(win, {
      type: 'error',
      message: 'Cairn keeps crashing.',
      detail: held.length === 0
        ? 'There is no unsaved text to recover.'
        : copied
          ? 'Copied. Paste it somewhere safe before you quit: the copy can disappear with Cairn.'
          : 'Your unsaved text is still held in memory. Copy it before you quit: quitting discards it.',
      buttons,
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    const pick = buttons[response]
    if (pick === 'Copy unsaved text') {
      clipboard.writeText(held.map((d) => d.text).join('\n\n'))
      copied = true
      continue
    }
    return pick === 'Quit' ? 'quit' : 'retry'
  }
}

/**
 * §0.5 E7's three window controls, the Electron half. `lib.rs:353-367` is the
 * reference and this matches it action for action.
 *
 * AN UNKNOWN ACTION IS IGNORED, NOT DEFAULTED -- lib.rs:348-350's reasoning,
 * unchanged: the only emitter is `ipc.ts:421`'s three-string union, so an
 * unknown value means the two ends have drifted, and guessing `close` on drift
 * is unthinkable.
 *
 * `close` is `win.close()`, NOT `destroy()` and NOT `app.quit()`. It raises the
 * `close` event below, which is §1.6's flush handshake -- so the ✕ takes the
 * same path the WM's own close does and a rejecting flush still cancels it.
 * Exported shape kept deliberately dumb: no state, no async, no return.
 */
function handleWindowControl(payload) {
  if (!win || win.isDestroyed()) return
  switch (payload && payload.action) {
    case 'minimize':
      win.minimize()
      break
    case 'toggle-maximize':
      if (win.isMaximized()) win.unmaximize()
      else win.maximize()
      break
    case 'close':
      win.close()
      break
    default:
      break
  }
}

/**
 * `nc://window-state`, the middle glyph's only source of truth (chrome.ts:551).
 *
 * WHY THE GLYPH CANNOT FOLLOW THE CLICK, restated from lib.rs:370-374 because
 * it is the whole reason this event exists: the WM can maximize on its own, a
 * double-click on the drag region never reaches the frontend, and a tiling WM
 * may refuse the request outright. So the SHELL owns the state and says so.
 *
 * THE PAYLOAD CARRIES THE STATE, NEVER THE TRANSITION, so a dropped event
 * self-heals on the next one (lib.rs:379-380).
 *
 * ONE DELIBERATE IMPROVEMENT ON THE RUST ARM, and it is named as one. tao
 * raises no `Maximized` event -- `Resized` is the only signal -- so lib.rs
 * re-reads and re-publishes on EVERY frame of a resize drag (lib.rs:625-631,
 * which accepts that cost explicitly). Electron raises `maximize` and
 * `unmaximize` directly, and `resize` is kept as the catch-all for a WM that
 * changes the state without them. `lastMaximized` then suppresses the
 * unchanged repeats, so a resize drag emits ZERO events instead of one per
 * frame. `force` exists for the first publish, where there is no previous
 * value to differ from.
 */
let lastMaximized = null

function emitWindowState(force = false) {
  if (!win || win.isDestroyed()) return
  const maximized = win.isMaximized()
  if (!force && maximized === lastMaximized) return
  lastMaximized = maximized
  send('nc://window-state', { maximized })
}

ipcMain.on('cairn:emit', (_e, event, payload) => {
  // Before the CAIRN_DIAG line below, which would print the note's text.
  if (event === 'draft') {
    drafts.put(payload)
    return
  }
  if (event === 'frontend-ready' && win && !win.isDestroyed() && !HEADLESS) win.showInactive()
  // THE FIRST PUBLISH RIDES ON `frontend-ready`, not on window creation.
  // lib.rs:381 emits during `setup()`, before the webview exists, so its first
  // event is delivered to nobody and the glyph is correct only from the first
  // resize onward -- survivable there because the payload is state, not a
  // transition. Here the frontend ANNOUNCES itself, so the one moment its
  // `onWindowState` subscription is guaranteed attached is this one. A window
  // mapped already maximized therefore draws the restore glyph on frame one.
  if (event === 'frontend-ready') emitWindowState(true)
  if (event === 'frontend-ready') pageDown = false
  if (event === 'window-control') handleWindowControl(payload)
  if (event === 'reload-ready' && reloadRequested) {
    clearReloadRequest()
    if (payload && payload.ok === true && win && !win.isDestroyed()) {
      loadedBundleStamp = bundleStamp()
      console.log('cairn: buffers flushed; reloading the existing window')
      win.webContents.reload()
    } else {
      console.error(
        'cairn: reload refused (' + String((payload && payload.detail) || 'unknown') + '); keeping the old renderer'
      )
    }
  }
  harness?.onEmit(event, payload)
  if (process.env.CAIRN_DIAG === '1') console.log('[emit]', event, JSON.stringify(payload ?? null))
})

/**
 * §0.7 E9's persisted sidebar width, and it had NEVER been injected on this
 * shell -- found while deleting the Tauri one, because the test that pinned it
 * was reading `lib.rs`. `chrome.ts:156` reads `window.__CAIRN_SIDEBAR_W__` and
 * nothing set it, so the sidebar opened at 412 every time however the user had
 * dragged it.
 *
 * NEVER UNDER `--pixeltest`, and that is the half that protects a gate rather
 * than a preference: every x G9 asserts -- sidebar 412, editor 412, scroller
 * 409, gutter 401, tab 430 -- is a function of `--sidebar-w`. A width dragged
 * yesterday reaching a gate run would report eight failures that mean nothing
 * about the code. `lib.rs` withheld it for exactly this reason and said so.
 *
 * It is read from `state.json` HERE rather than fetched through a command,
 * because the command table is CLOSED (§1.3) and this is one field of
 * a file whose path the shell already owns. `lib.rs` did the same thing with
 * `prefs::State::load`.
 */
function persistedSidebarW() {
  if (PIXELTEST) return null
  try {
    const w = JSON.parse(readFileSync(prefsPath(), 'utf8')).sidebar_w
    return Number.isFinite(w) ? w : null
  } catch {
    // No state file yet, or a truncated one. §7.6 is total: a missing or
    // corrupt value is the default, never an error.
    return null
  }
}

/**
 * §0.56 E109. The explanation panel's persisted height, handed over exactly
 * like the sidebar width and withheld under `--pixeltest` for the same reason.
 * This reads the RAW file, before Rust has had a chance to rewrite it, so it
 * repeats `prefs.rs`'s `EXPLAIN_H_MIN`/`EXPLAIN_H_MAX` band: a hand-edited
 * value outside it is the panel's default, as it would be after a load.
 */
const EXPLAIN_H_BAND = [140, 4000]
function persistedExplainH() {
  if (PIXELTEST) return null
  try {
    const h = JSON.parse(readFileSync(prefsPath(), 'utf8')).explain_h
    return Number.isFinite(h) && h >= EXPLAIN_H_BAND[0] && h <= EXPLAIN_H_BAND[1] ? h : null
  } catch {
    return null
  }
}

/**
 * §0.56 E109. `CAIRN_AI_BASE` points the explanation panel at another
 * ai-service — the real-engine suites serve a fake one on a free port, so no
 * test reaches a billed route. Loopback http ONLY, reduced to its origin: the
 * panel posts book passages there, and an env var must not be able to send
 * them off the machine. Anything else is refused, loudly, and FAILS CLOSED:
 * whoever set the variable meant "not the real service", so the panel gets
 * `AI_BASE_REFUSED` instead of falling back to the billed default. Port 9 is
 * on Chromium's restricted list: the renderer refuses the fetch itself, and
 * the band says it cannot reach 127.0.0.1:9.
 */
const AI_BASE_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const AI_BASE_REFUSED = 'http://127.0.0.1:9'
function loopbackAiBase(raw) {
  if (!raw) return null
  let url
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || !AI_BASE_HOSTS.has(url.hostname)) return null
  return url.origin
}

/** The E109 half of `additionalArguments`; the sidebar's stays where it was. */
function explainArguments() {
  const args = []
  const h = persistedExplainH()
  if (h !== null) args.push(`--cairn-explain-h=${h}`)
  const raw = process.env.CAIRN_AI_BASE
  const base = loopbackAiBase(raw)
  if (base !== null) args.push(`--cairn-ai-base=${base}`)
  else if (raw) {
    console.error(`CAIRN_AI_BASE refused: not a loopback http origin; the panel gets ${AI_BASE_REFUSED}`)
    args.push(`--cairn-ai-base=${AI_BASE_REFUSED}`)
  }
  return args
}

/** §0.60 E113: the origins the page's ai-service requests go to -- memoir's fixed
    MEMOIR_API (src/memoir.ts) and the explain base (src/main.ts).
    aiPatterns() writes the port of each, so `CAIRN_AI_BASE=http://localhost`
    cannot widen the hook to every localhost port. */
const AI_DEFAULT = 'http://127.0.0.1:8770'
function aiOrigins() {
  const raw = process.env.CAIRN_AI_BASE
  const base = loopbackAiBase(raw) ?? (raw ? AI_BASE_REFUSED : null)
  return base === null ? [AI_DEFAULT] : [AI_DEFAULT, base]
}

// §0.61 E114: no name resolves but an ai host's, and `.local` never reaches mDNS.
// The network service reads this when it starts, so module top is in time
// (measured), unlike the ozone switch above.
app.commandLine.appendSwitch('host-resolver-rules', egressHostRules(aiOrigins()))
// §0.61 E114: FedCM fetches from the browser, past the hook. Read with the
// feature list at startup, so module top, like the line above.
app.commandLine.appendSwitch('disable-features', withFeaturesOff(app.commandLine.getSwitchValue('disable-features')))

/* §0.63 E116, E114's one exception: main fetches the pronunciation clip, so the page
   never reaches Merriam-Webster. CAIRN_MW_ORIGIN is the test seam (a loopback
   http stand-in, like CAIRN_AI_BASE); any other value fetches no clip at all. */
const CLIP_ORIGIN = clipOrigin(process.env.CAIRN_MW_ORIGIN)
if (CLIP_ORIGIN === null) console.error('CAIRN_MW_ORIGIN refused: not a loopback http origin; no pronunciation clip is fetched')

/**
 * §8.2 step 5. Build the process's `AppState`, install the §1.4 event sink and
 * load `state.json`. FIRST, and before `whenReady`: `ipcMain.handle` is already
 * registered by this point and a command that arrived before `start()` would
 * get "start() has not been called" rather than a vault.
 *
 * The event sink is `send`, which drops anything raised before the window
 * exists. That is the Tauri behaviour too (`lib.rs:381` emits during `setup()`,
 * before the webview exists, and says why it is survivable: §1.4's payloads
 * carry STATE, never a transition, so a dropped event self-heals on the next).
 *
 * `onQuit` is `AppCtx::quit`, which only §1.6's `confirm_close` and its watchdog
 * reach. `app.exit`, not `app.quit`: the flush has already happened by then and
 * a second pass through the `close` handler would re-arm the handshake.
 */

addon.start(
  (event, payload) => {
    // §0.60 E113: every root the core opened in this process stays openable.
    if (event === 'nc://vault-opened') vaultGate.noteOpened(payload?.root)
    send(event, payload)
  },
  (code, stuck = false) => {
    harness?.onQuit()
    /* An orderly exit waits for every thread, and this one may be waiting for a
       disk that never answers. */
    if (stuck) process.kill(process.pid, 'SIGKILL')
    else app.exit(code)
  },
  prefsPath(),
  { trashItem: (abs) => shell.trashItem(abs) }
)

/**
 * F27: Electron installs a default application menu — File>Quit, View>Reload,
 * Force Reload, Toggle DevTools, Window>Close — and its accelerators stay live
 * on the frameless window. Neither the renderer's keydown (N/1/2/S/Shift+F/O
 * only) nor CodeMirror consumes Mod-R, so Ctrl/Cmd+R called webContents.reload
 * with no unload guard, bypassing §1.6 for every buffer no flush can save
 * (conflicted/detached notes, the journal beat). The explicit menu below has
 * NO reload/forceReload roles. Belt and braces: `before-input-event` swallows
 * the keystroke even if a future menu rebuild reintroduces it.
 */
function installMenu() {
  const isMac = process.platform === 'darwin'
  const editSubmenu = [
    { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
    { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'delete' },
    { role: 'selectAll' },
  ]
  const viewSubmenu = [
    { role: 'toggleDevTools' }, { type: 'separator' },
    { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    { type: 'separator' }, { role: 'togglefullscreen' },
  ]
  const template = isMac
    ? [
        { label: 'Cairn', submenu: [
          { role: 'about' }, { type: 'separator' },
          { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
          { type: 'separator' }, { role: 'quit' },
        ] },
        { label: 'File', submenu: [{ role: 'close' }] },
        { label: 'Edit', submenu: editSubmenu },
        { label: 'View', submenu: viewSubmenu },
        { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }] },
      ]
    : [
        { label: 'File', submenu: [{ role: 'quit' }] },
        { label: 'Edit', submenu: editSubmenu },
        { label: 'View', submenu: viewSubmenu },
        { label: 'Window', submenu: [{ role: 'close' }] },
      ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

app.whenReady().then(async () => {
  if (HARNESS.length > 0) {
    try {
      harness = await (await import('./harness/index.mjs')).loadHarness()
    } catch (e) {
      // Exit, or the run that asked for a probe waits for a report that never comes.
      console.error(`cairn: a test probe could not be loaded (${HARNESS.join(', ')}): ${e && e.message}`)
      app.exit(1)
      return
    }
  }

  /* §0.60 E113, before any window, vault open or load: app://cairn serves only
     files strictly inside the bundle's realpath, file: is refused, and the
     ai-service routes the page calls get CORS headers (ai-service sends none). */
  let appReal
  try {
    appReal = await realpath(join(HERE, 'app'))
  } catch (e) {
    console.error('cairn: the frontend bundle is missing (' + (e && e.message) + '); rebuild it with node electron-shell/build-app.mjs')
    app.exit(1)
    return
  }
  let denyLogged = false
  let clipDenyLogged = false
  let clipFailLogged = false
  protocol.handle(APP_SCHEME, withClips(
    clipHandler(clipFetcher(CLIP_ORIGIN), {
      // Neither line names the clip: a refused address can carry what the page read.
      onDeny: () => {
        if (clipDenyLogged) return
        clipDenyLogged = true
        console.error('cairn: refused a pronunciation clip outside the Merriam-Webster rule (shown once)')
      },
      onFail: (why) => {
        if (clipFailLogged) return
        clipFailLogged = true
        console.error(`cairn: a pronunciation clip could not be fetched (${why}; shown once)`)
      },
    }),
    appHandler(
      appReal,
      (href, req) => net.fetch(href, { method: req.method, headers: req.headers, bypassCustomProtocolHandlers: true }),
      (url) => {
        // "could not serve", not "outside": a file missing from the bundle lands here too.
        if (denyLogged) return
        denyLogged = true
        console.error('cairn: app:// could not serve a request from the bundle (shown once): ' + String(url).slice(0, 200))
      },
    ),
  ))
  protocol.handle('file', refuseFile)
  // The window has no partition, so its session is the default one.
  const origins = aiOrigins()
  session.defaultSession.webRequest.onHeadersReceived({ urls: aiPatterns(origins) }, (d, done) => done(withCors(d)))
  /* §0.61 E114: the page reaches ai-service's three routes and nothing else.
     No filter, so every scheme reaches the rule (a pattern list that omits one
     lets it through unseen); Electron keeps one listener per event, so this is
     the only onBeforeRequest. The log names no host: a cancelled URL can carry
     what the page read. */
  let cancelLogged = false
  session.defaultSession.webRequest.onBeforeRequest((d, done) => {
    if (egressAllowed(d.url, origins)) return done({})
    if (!cancelLogged) {
      cancelLogged = true
      console.error(`cairn: E114 cancelled a request from the page (scheme ${String(d.url).split(':')[0]}, ${d.resourceType}; shown once)`)
    }
    done({ cancel: true })
  })
  // What the hook cannot see (measured): WebRTC's TCP, WebTransport and the
  // dictionary download go to a dead proxy. DNS: the host-resolver-rules above;
  // FedCM: disable-features above.
  await session.defaultSession.setProxy(egressProxy(origins))
  /* §0.62 E115: a navigation to mailto: or to any scheme the OS knows is handed
     to the OS by Electron, past command 22's allowlist and its gesture rule
     (measured with the navigation guards off: a script's `location`, frame,
     anchor and form each reached a launcher). The guards below stop those
     navigations; this refuses the hand-off itself. Every other permission is
     granted, as Electron grants with no handler. */
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission !== 'openExternal'))

  installMenu()
  const { width, height } = geometry()
  const display = screen.getPrimaryDisplay()

  win = new BrowserWindow({
    // §5.11 wants a DETERMINISTIC window: centred and unresizable, never
    // cornered. `lib.rs:216-224` does the same and says why -- if the window
    // cannot be made at the gate size, the probe's first row FAILS with the
    // actual size; the flag never silently clamps.
    ...(PIXELTEST
      ? { center: true, resizable: false, useContentSize: true }
      : { x: display.workArea.x + display.workArea.width - width - 20, y: display.workArea.y + 20 }),
    width,
    height,
    show: false,
    title: 'Cairn',
    backgroundColor: '#182028',
    /* CONTRACT §5.6, measured: macOS gets `decorations: true` + `titleBarStyle:
       Overlay` + `hiddenTitle: true` -- the native bar's CHROME stays (traffic
       lights, resize, shadow) but its caption and strip do not, and Cairn's own
       `.titlebar` occupies the top 39px with 88px reserved for the lights.
       `.titlebar` is CROSS-PLATFORM markup; only `.window-controls` is
       Linux-only (§0.5 E7). Electron's equivalent of Overlay+hiddenTitle is
       titleBarStyle 'hidden', which keeps the frame and drops the caption.

       THESE THREE VALUES ARE READ OFF OBSIDIAN ITSELF, not derived. Obsidian
       is an Electron app, so its own BrowserWindow options are the ground
       truth for the pinned engine, and `main.js` in obsidian-1.13.7.asar has:

           let Ae = D.frame === "native"        // false unless the user opts in
           let Ue = Ae ? "default" : "hidden"
           { trafficLightPosition: { x: 19, y: 12 }, frame: Ae, titleBarStyle: Ue }

       So: frame false, titleBarStyle 'hidden', lights at 19/12. An earlier
       revision of this block derived 20/11.5 by mapping §5.6's y=17.5 out of
       tao's coordinate space, and it was 1px right and 0.5px high -- visible
       side by side. §5.6's numbers are correct FOR TAO; they are not
       Electron's, and the reference app settles it without a pixel ruler.

       (§5.6's own history is the warning: two prior derivations, spec-07's
       y=12 and spec-01's y=19, were both wrong. This is the third derivation
       to fail and the first measurement to succeed.) */
    frame: false,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 19, y: 12 },
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // §0.61 E114: a SharedWorker's WebSocket never reaches onBeforeRequest (measured).
      disableBlinkFeatures: EGRESS_BLINK_OFF,
      offscreen: HEADLESS,
      /* Tauri had `initialization_script`; Electron's equivalent for a value
         the MAIN process computes is `additionalArguments`, which the preload
         reads out of its own `process.argv`. A sandboxed preload cannot read a
         file, so the value has to arrive this way. */
      additionalArguments: [
        ...(persistedSidebarW() === null ? [] : [`--cairn-sidebar-w=${persistedSidebarW()}`]),
        ...explainArguments(),
      ],
    },
  })

  /* NOTHING NAVIGATES THIS WINDOW AND NOTHING OPENS ANOTHER ONE.  The page is
     the whole app: a page loaded HERE would run the preload and get
     `window.cairn`.  A window the page opens gets no preload (measured), but
     it would be a stray app window on a URL a book chose.  Links are handled
     in the page (chapter links scroll, http/https/mailto go through
     `open_external`), so a link that escapes its `preventDefault` (a middle
     click on a book link, a target=_blank answer link, a script's
     `window.open` or `location`) must do nothing.  Measured on this engine: `loadURL` and `webContents.reload()`
     raise no `will-navigate`, so the dev reload and the crash reload still
     work.  The page's own `location.reload()` does raise it, and is refused
     like Ctrl+R (F27): it would skip §1.6's flush.  electron-shell/explain.test.mjs. */
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // §0.61 E114: WebRTC's UDP ignores the session proxy (measured); its TCP goes to the dead one.
  win.webContents.setWebRTCIPHandlingPolicy(WEBRTC_POLICY)
  /* E112: the preview shows a PDF through Chromium's own viewer, a blob in an
     <iframe> that the viewer's extension frames render.  Those three URL kinds
     are the only ones a subframe may navigate to, so no frame of the page can be
     pointed at a remote page (measured: without this, an http URL loads).  An
     about:srcdoc frame still runs (measured); E114 cancels its requests.  A
     link clicked INSIDE the PDF navigates the main frame (measured), which
     `will-navigate` above refuses. */
  win.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return
    if (e.url.startsWith('blob:') || e.url === 'about:blank' || e.url.startsWith(PDF_VIEWER_ORIGIN)) return
    e.preventDefault()
  })
  /* The app downloads nothing.  The PDF viewer's own save (its toolbar's
     Download, hidden by #toolbar=0) and an <a download> of a blob arrive here
     and would open a save dialog that writes a copy anywhere on disk
     (measured; Ctrl+S in the viewer does nothing in this build). */
  win.webContents.session.on('will-download', (e) => e.preventDefault())

  if (process.env.CAIRN_VAULT) {
    await addon.openVault(process.env.CAIRN_VAULT).catch((e) => {
      console.error('failed to open CAIRN_VAULT:', e.message)
    })
    /* §5.11's fixture, seeded through command 17 rather than through a state
       file. `run-g9.sh` writes a seeded `state.json` for the Tauri binary and
       lets the ordinary startup path read it; this shell opens the vault
       explicitly, so the seed has to go in after the open -- `save_ui_state`
       keys `expanded` and `scroll_top` BY VAULT ROOT and there is no root to
       key them to until then.
       Why it is needed at all: eleven G9 checks live on tree rows at depth 1, 2
       and 3, and a vault opens fully COLLAPSED -- those rows have no DOM,
       they SKIP, and a SKIP fails the run (chrome.ts:741). Without this the
       gate can never reach a verdict.
       It writes to a REAL state.json now, which is why `prefsPath()` hands a
       `--pixeltest` run a fresh temp directory: a gate run must not rewrite the
       expansion set of the person running it (spike-M D1). */
    if (process.env.CAIRN_PIXELTEST_EXPANDED !== undefined) {
      addon.saveUiState({
        expanded: process.env.CAIRN_PIXELTEST_EXPANDED.split(',').filter(Boolean),
      })
    }
    if (process.env.CAIRN_PIXELTEST_NOTE) {
      addon.saveUiState({ lastNote: process.env.CAIRN_PIXELTEST_NOTE })
    }
  } else {
    // §7.5: a normal launch reopens the vault state.json last recorded; a CAIRN_VAULT run opened its own above.
    if (typeof addon.startupOpen !== 'function') {
      // A cairn.node built before startupOpen existed would otherwise throw here and hang with no window.
      console.error('cairn: electron-shell/cairn.node is out of date; rebuild it with node electron-shell/build-native.mjs')
      app.exit(1)
      return
    }
    // Its stats of the tracked vault roots run on a worker and are bounded, so a
    // dead network mount delays this by at most the probe deadline and never
    // blocks this thread. Awaited so `current_vault` already answers `loading`
    // when the page first asks.
    await addon.startupOpen().catch((e) => {
      console.error('cairn: the startup vault open failed:', e && e.message)
    })
  }

  // F27, belt and braces: the reload roles are gone from the menu, and the
  // keystroke never reaches the page even if a future rebuild re-adds them.
  win.webContents.on('before-input-event', (e, input) => {
    if ((input.control || input.meta) && (input.key === 'r' || input.key === 'R')) e.preventDefault()
  })

  /* F31: a dead renderer used to leave a blank, uncontrollable window whose
     only exit cost the 2 s watchdog. The Rust core still holds the open vault,
     so a crashed page reloads and re-serves it at once; a hang is logged. */
  win.webContents.on('render-process-gone', (_e, details) => {
    const reason = details ? details.reason : 'unknown'
    console.error('cairn: render-process-gone reason=' + reason)
    if (reason === 'clean-exit' || !win || win.isDestroyed()) return
    pageDown = true
    const reload = () => { if (win && !win.isDestroyed()) win.webContents.reload() }
    if (!crashLoop.crashed(Date.now())) {
      void drafts.settled(SAVE_WAIT_MS).then(reload)
      return
    }
    console.error('cairn: the page keeps crashing; not reloading it by itself')
    if (HEADLESS) return
    void askAfterCrashLoop().then((pick) => {
      if (pick === 'quit') return addon.confirmClose(true, null)
      crashLoop.reset()
      reload()
    })
  })
  win.webContents.on('unresponsive', () => {
    console.error('cairn: renderer unresponsive')
  })

  /* §1.6, now THE REAL HANDSHAKE and not a re-implementation of it.
     `app::begin_close` emits `nc://flush-and-close`, arms the 2,000 ms watchdog
     (`CLOSE_DEADLINE_MS`, not the scaffold's 4,000) and answers whether the
     close must be prevented; `confirm_close` flushes `state.json`, sets
     `close_ok` and calls `AppCtx::quit`, which is `app.exit(0)` above. So a
     REJECTING FLUSH CANCELS THE CLOSE (B11/B18/M55) through the same code the
     Tauri build runs, and the watchdog's discard is logged by the same line.

     The window is not destroyed here. `close_ok` makes the second `begin_close`
     return false, so the ✕ that follows `app.exit` takes the ordinary path --
     which is exactly how `lib.rs` behaves, and it means there is one place
     that decides the process may go away. */
  win.on('close', (e) => {
    // A dead page cannot answer the handshake, and its watchdog would discard
    // the text held for the next one. The user closes again a moment later.
    if (pageDown && !drafts.empty()) {
      e.preventDefault()
      return
    }
    if (addon.beginClose()) e.preventDefault()
  })

  /* §0.5 E7. `maximize`/`unmaximize` are the direct signals tao never had;
     `resize` is the catch-all for a WM that changes the state without raising
     them. `emitWindowState` dedupes, so the resize arm costs one
     `isMaximized()` per event and sends nothing while the answer is unchanged. */
  for (const ev of ['maximize', 'unmaximize', 'resize']) win.on(ev, () => emitWindowState())

  /* `win.focus()` IS NOT REDUNDANT AFTER `show()`, and it is not etiquette.
   * MEASURED 2026-09-09 on this Debian/GNOME session: a gate run launched from
   * a terminal maps the window and leaves it UNFOCUSED — `document.hasFocus()`
   * reads false in the page while `document.activeElement` is already
   * `.cm-content`. The WM's focus-stealing prevention keeps the focus on the
   * shell that spawned it, and `show()` alone does not take it back. That was
   * invisible until §5.4.4's live preview gated its reveal on `view.hasFocus`
   * (which is `ownerDocument.hasFocus() && activeElement == contentDOM`), at
   * which point gate G9's `heading.marker.shown` row went red measuring a state
   * no user can be in. With this line: docFocus=true, viewFocus=true, 133/133.
   * CLAUDE.md §3's window-etiquette ruling was LIFTED by the user on
   * 2026-09-08, so a window that takes the focus it is entitled to is no longer
   * something this file has to apologise for.
   *
   * ALL THREE CALLS ARE NEEDED, and that was measured too, not assumed:
   * `show()` alone leaves docFocus false, `show() + focus()` ALSO leaves it
   * false (G9 red, marker count 0), and only `show() + focus() +
   * webContents.focus()` reaches docFocus=true / viewFocus=true / 133-133.
   * On Linux `webContents.focus()` activates the native view, which is the
   * part `BrowserWindow.focus()` does not do under this WM. Do not "simplify"
   * this line back to `win.show()`: the receipt for each step is above. */
  /* MAXIMIZED ON LAUNCH -- a user ruling, 2026-09-10: "Make the app start
   * maximized on first launch. I don't want to manually click the Maximize
   * button." It is not Obsidian's default (its `fe()` in main.js opens at
   * `min(1024, workArea.width) x min(800, workArea.height - 1)` and only
   * maximizes when its own persisted `isMaximized` says so), so this is a
   * DECISION and not a derivation -- but the CALL SITE is Obsidian's own:
   * `a.isMaximized && p.maximize(), ... p.show()`, i.e. maximize the hidden
   * window, then show it, so it is never painted at the small size first.
   *
   * NOT under `--pixeltest`, and not headless. §5.11 wants a DETERMINISTIC
   * window and G9 asserts `inner=1920x964`; a maximized gate window would
   * measure the display and fail every geometry row for a reason that has
   * nothing to do with the layout. Every windowed test in `electron-shell/`
   * runs with CAIRN_HEADLESS=1 and is therefore untouched by this.
   *
   * `emitWindowState` needs no help: `win.maximize()` raises `maximize`, and
   * `frontend-ready` republishes with `force`, so the title-bar glyph is the
   * RESTORE glyph on frame one (§0.5 E7). */
  const startMaximized = !PIXELTEST && !HEADLESS
  if (!HEADLESS) {
    win.once('ready-to-show', () => {
      if (startMaximized) win.maximize()
      win.show()
      win.focus()
      win.webContents.focus()
    })
  }

  const probed = { win, headless: HEADLESS, geometry, startMaximized }
  harness?.beforeLoad(probed)
  await win.loadURL(APP_INDEX)
  await harness?.afterLoad(probed)
})

app.on('window-all-closed', () => app.quit())
