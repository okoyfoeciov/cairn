/**
 * electron-shell/app-main.mjs -- the main process: the window, the core behind
 * it, and everything the sandboxed page may not do for itself.
 *
 * The order of the statements matters, at module top and inside `whenReady`: a
 * path, the lock, a scheme or a switch that is set too late has no effect, and
 * nothing says so.
 *
 * For a test or a development run:
 *   CAIRN_VAULT=dir          opens that vault, with a state folder of its own
 *   CAIRN_STATE_DIR=dir      keeps state.json and Chromium's profile there
 *   CAIRN_HEADLESS=1         draws offscreen, so nothing reaches the display
 *   CAIRN_ELECTRON_GEOM=WxH  the window's size
 *   CAIRN_DIAG=1             prints every event, both ways, but never a draft
 * harness/index.mjs lists the variables that start a test probe.
 */

import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, net, powerMonitor, protocol, screen, session, shell, systemPreferences } from 'electron'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClipboard, createImportEpub, createInvoke, createOpenExternal, createOpenVault, createPickVault } from './commands.mjs'
import { menuTemplate } from './menu.mjs'
import { loadCore, coreCommands } from './native.mjs'
import {
  APP_INDEX, APP_PRIVILEGES, APP_SCHEME, EGRESS_BLINK_OFF, WEBRTC_POLICY,
  aiOrigins, aiPatterns, appHandler, clipFetcher, clipHandler, clipOrigin, createVaultGate, egressAllowed, egressHostRules,
  egressProxy, refuseFile, withClips, withCors, withFeaturesOff,
} from './confine.mjs'
import { askAfterCrashLoop, createCrashLoop, createDraftStore, createUnsaved } from './drafts.mjs'
import { pageArguments, savedSizes, windowSize } from './window-args.mjs'

// Whoever read these messages may have ended.  A line without a reader is lost;
// without a listener it would be an uncaught error of this process.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const HEADLESS = process.env.CAIRN_HEADLESS === '1'
const core = loadCore()

// NOTE: the ozone backend is not chosen here. Chromium reads it before app
// code runs -- an appendSwitch at this spot was measured too late while the
// identical command-line flag works -- so any flag belongs in the
// /usr/bin/cairn launcher (tools/launcher.sh). With no flag this
// Electron picks Wayland on a Wayland session, XWayland's DISPLAY or not
// (measured: no X11 window exists unless X11 is forced).
//
// Nor is the scale factor: a Wayland compositor overrides that switch (measured),
// and gate G9 compares on the device grid, so it runs at any scale (CONTRACT
// §0.19.2).

// Before anything asks for a path: `userData` is made from this name.  The About
// panel shows it too; the macOS menu bar takes its title from the bundle's
// Info.plist instead, so an unpackaged run still says "Electron" there.
app.setName('Cairn')

let win = null

const PIXELTEST = process.env.CAIRN_PIXELTEST === '1'

/** The test probes this launch asks for (harness/index.mjs); none in the user's
 *  app, which then never loads that folder. */
const PROBES_ASKED = Object.keys(process.env).filter((k) => /^CAIRN_(PIXELTEST|CAPTURE|[A-Z_]+_PROBE)$/.test(k))
let harness = null

/**
 * A folder of this run's own, or null for the user's app.
 *
 * A gate run stores an open note and expanded folders, and a CAIRN_VAULT launch
 * is a development or fixture run (F59): neither may share the lock, the
 * Chromium profile or the state.json of the app the user works in.  A plain
 * launch does, because on macOS a launch from the checkout IS that app.
 */
const HERMETIC_DIR = process.env.CAIRN_STATE_DIR
  ? process.env.CAIRN_STATE_DIR
  : PIXELTEST
    ? mkdtempSync(join(tmpdir(), 'cairn-pixeltest-'))
    : process.env.CAIRN_VAULT
      ? mkdtempSync(join(tmpdir(), 'cairn-dev-'))
      : null
const HERMETIC_OWNED = !process.env.CAIRN_STATE_DIR && HERMETIC_DIR !== null
if (HERMETIC_OWNED) {
  process.on('exit', () => {
    try { rmSync(HERMETIC_DIR, { recursive: true, force: true }) } catch {}
  })
}

/* Before the lock and before `ready`.  Electron keys the single-instance lock on
   `userData`: without one of its own a test run would be refused whenever the
   user has Cairn open, or take the lock from it. */
if (HERMETIC_DIR) app.setPath('userData', HERMETIC_DIR)

/* §0.60 E113: the page is served from app://cairn, so it cannot read files
   outside its bundle.
   A scheme's privileges can only be registered before `ready`, and once. */
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: APP_PRIVILEGES }])

/** `state.json` (§7.6): the shell says where it is, the core only uses it.  Its
 *  folder is the bundle identifier (§9 E1), not `userData`, which is
 *  `<appData>/Cairn`.  The name written here must stay the one in package.json:
 *  the packaged app's own package.json has none, so there this one counts. */
function prefsPath() {
  if (HERMETIC_DIR) return join(HERMETIC_DIR, 'state.json')
  let identifier = 'com.cairn.app'
  try {
    identifier =
      JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).identifier ?? identifier
  } catch {
    // No package.json to read: the name above stands.
  }
  return join(app.getPath('appData'), identifier, 'state.json')
}

/* One instance, as in Obsidian.  Two would be two writers of one `state.json`,
   which has no rule for that (§7.6): the one that quits last would silently
   replace the expanded folders and the last note of the other.

   `app.exit`, not `app.quit`: there is no window here and nothing to flush, and a
   quit would run §1.6's handshake for a vault this process never opened. */
const GOT_LOCK = app.requestSingleInstanceLock()
if (!GOT_LOCK) {
  console.log('cairn: another instance already holds the lock; handing over to it')
  app.exit(0)
}

/* Development only.  `npm run electron:app` rebuilds `app/` and starts Electron.
   With a window already open the lock hands that start over to it, and the window
   goes on running the OLD JavaScript: a fix then looks exactly like the bug.  So a
   second launch that finds a newer bundle reloads the window.  A packaged app only
   shows the window it has. */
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
      // The page flushes first and answers `reload-ready`: a bare reload skips
      // §1.6 and can drop unsaved text.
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
  // Still on its way: shown from here it would be small, and empty.
  if (openWindow) return openSoon()
  if (win.isMinimized()) win.restore()
  if (!HEADLESS) win.show()
  win.focus()
})

const send = (event, payload) => {
  // The other direction, page to shell, is printed at `cairn:emit`.
  if (process.env.CAIRN_DIAG === '1') {
    console.log('[event]', event, JSON.stringify(payload ?? null))
  }
  if (win && !win.isDestroyed()) win.webContents.send('cairn:event:' + event, payload)
}

/* ── the commands (§1.3) ───────────────────────────────────────────────────
   Most are the core's (native.mjs).  The ones here are the shell's own, because
   the window, the pickers, the clipboard and the OS's url handler are
   Electron's. ──────────────────────────────────────────────────────────────── */

/* §0.60 E113: the roots the user chose, which are the only ones command 2 opens
   for the renderer. `recentVaults` is asked only at check time, after
   `core.start`. */
const vaultGate = createVaultGate({
  recentRoots: async () => (await core.recentVaults()).map((r) => r.root),
  envVault: process.env.CAIRN_VAULT,
})

/** Drawing that newer engines changed, kept as it was: the grip of a text area
    (the secrets form).  tools/pixel-gate.mjs says when a name stops working. */
const NEW_LOOKS_OFF = 'TextAreaResizerFixedSize'

const systemClipboard = createClipboard({ clipboard, ClipboardItem, nativeImage })

/** How long the window stays hidden after the page's first frame for the note that
 *  is reopened: without it the file list would be on screen beside an empty pane.
 *  A dead disk or a large book takes longer, and then the window comes first. */
const NOTE_WAIT_MS = 80
/** Shows the window for the first time; null from then on, and before there is one. */
let openWindow = null
let openTimer = null
const openSoon = () => {
  // Gate G9 measures in the note's first frame, and needs the focus by then (§0.23.3).
  if (PIXELTEST) openWindow?.()
  else openTimer ??= setTimeout(() => openWindow?.(), NOTE_WAIT_MS)
}

/** The folder of the open vault, where the picker for another one starts. */
let openRoot = null

const COMMANDS = {
  ...coreCommands(core),

  pick_vault: createPickVault({ dialog, getWindow: () => win, vaultGate, openRoot: () => openRoot }),

  import_epub: createImportEpub({ dialog, getWindow: () => win, importEpub: (file, parent) => core.importEpub(file, parent) }),

  /** The first note is in the page.  When the limit has shown the window already,
   *  this must not raise it over what the user has turned to since. */
  show_main_window: () => openWindow?.(),

  /** Command 22 (§0.38 E85, §0.62 E115). */
  open_external: createOpenExternal({ shell }),

  ...systemClipboard.commands,
}

/* §0.60 E113: a folder the user did not choose is refused here, before the core
   would write it to state.json; only this process knows what was picked.
   `beforeOpen` is for gate G9 (§5.11): its probe must be in the page before
   `nc://vault-opened` is, and the core sends that event from inside the call. */
COMMANDS.open_vault = createOpenVault({
  vaultGate,
  openVault: COMMANDS.open_vault,
  beforeOpen: () => harness?.beforeOpenVault(win),
})

ipcMain.handle('cairn:invoke', createInvoke(COMMANDS))

/* §0.64 E117: unsaved text, held in memory here because this process outlives a
   crashed page. Never logged and never written to disk. */
const drafts = createDraftStore()
const unsaved = createUnsaved()
const crashLoop = createCrashLoop()
ipcMain.on('cairn:drafts', (e) => { e.returnValue = drafts.all() })
const writeNoteNative = COMMANDS.write_note
COMMANDS.write_note = (args) => drafts.track(args, () => writeNoteNative(args))
/** From the page's death until its replacement answers: nobody can flush. */
let pageDown = false
/** The same, but also after an end that nothing replaces (`clean-exit`: the system
 *  stopped the page).  A close need not wait for a page that will never answer. */
let pageGone = false
/** How long a reload waits for a save the dead page had under way. */
const SAVE_WAIT_MS = 2_000

/**
 * The three window buttons (§0.5 E7).  An unknown action is ignored, never
 * defaulted: the page sends only these three, so another one means the two ends
 * no longer match, and that must not close the window by guesswork.
 *
 * `close` raises the window's `close` event below, so the ✕ takes the same path
 * as the window manager's own close and a flush that fails still cancels it.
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
 * `nc://window-state`, the only thing the middle button's glyph follows.  It
 * cannot follow the click: the WM can maximize on its own, a double-click on the
 * drag region never reaches the page, and a tiling WM may refuse.  The payload is
 * the state, never the transition, so the next event repairs a lost one.
 *
 * `lastMaximized` drops the repeats, or a resize drag would send one per frame.
 * `force` is for the first publish, which has no earlier value to differ from.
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
  unsaved.heard()
  if (event === 'unsaved') {
    unsaved.put(payload)
    return
  }
  // Before the CAIRN_DIAG line below, which would print the note's text.
  if (event === 'draft') {
    drafts.put(payload)
    return
  }
  if (event === 'frontend-ready' && win && !win.isDestroyed() && !HEADLESS) {
    if (openWindow) openSoon()
    else win.show() // the page is back after a crash
  }
  // The first publish waits until the page says it is listening: sent any earlier
  // it reaches nobody, and a window that starts maximized shows the wrong glyph.
  if (event === 'frontend-ready') emitWindowState(true)
  if (event === 'frontend-ready') pageDown = pageGone = false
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

// §0.61 E114: no name resolves but an ai host's, and `.local` never reaches mDNS.
// The network service reads this when it starts, so module top is in time
// (measured), unlike the ozone switch above.
app.commandLine.appendSwitch('host-resolver-rules', egressHostRules(aiOrigins(process.env.CAIRN_AI_BASE)))
// §0.61 E114: FedCM fetches from the browser, past the hook. Read with the
// feature list at startup, so module top, like the line above.
app.commandLine.appendSwitch('disable-features', withFeaturesOff(app.commandLine.getSwitchValue('disable-features')))

/* §0.63 E116, E114's one exception: main fetches the pronunciation clip, so the page
   never reaches Merriam-Webster. CAIRN_MW_ORIGIN is the test seam (a loopback
   http stand-in, like CAIRN_AI_BASE); any other value fetches no clip at all. */
const CLIP_ORIGIN = clipOrigin(process.env.CAIRN_MW_ORIGIN)
if (CLIP_ORIGIN === null) console.error('CAIRN_MW_ORIGIN refused: not a loopback http origin; no pronunciation clip is fetched')

/** E112. Chromium's built-in PDF viewer extension; its id is fixed in the
    engine (`extension_misc::kPdfExtensionId`). */
const PDF_VIEWER_ORIGIN = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'

/* Starts the core.  Before `whenReady`: the page's commands are already answered
   above, and one that came first would find no core.

   Events go to `send`, which drops them while there is no window.  That is safe,
   because they carry state and never a transition.

   The second function is the core's quit; only §1.6's `confirm_close` and its
   watchdog reach it.  `app.exit`, not `app.quit`: the flush is over by then, and a
   quit would run the `close` handler and arm the handshake again. */
core.start(
  (event, payload) => {
    // §0.60 E113: every root the core opened in this process stays openable.
    if (event === 'nc://vault-opened') {
      vaultGate.noteOpened(payload?.root)
      openRoot = payload?.root ?? null
    }
    send(event, payload)
  },
  (code, stuck = false) => {
    harness?.onQuit()
    /* An orderly exit waits for every thread, and one of them may be waiting for a
       disk that never answers, or for the clipboard of a program that does not. */
    if (stuck || systemClipboard.stillReading()) process.kill(process.pid, 'SIGKILL')
    else app.exit(code)
  },
  prefsPath(),
  {
    trashItem: (abs) => shell.trashItem(abs),
    // Whether a page that is slow to answer a close still has text to save.
    held: () => !pageGone && (!drafts.empty() || unsaved.any()),
  }
)

/* The two ways in which the system ends the app take §1.6's handshake, and take it
   every time: after "Keep editing" Chromium's own handler is used up, and a second
   SIGTERM would end the app without a save. */
app.whenReady().then(() => {
  process.on('SIGTERM', () => app.quit())
  /* logind waits some seconds for an app that holds a shutdown back, and only then
     stops its processes, all at once: the page would be gone before it could save.
     Not on macOS: there a shutdown takes the way of a quit already, and a held back
     one would switch off Cmd+Q after "Keep editing" (Electron's `terminate:`). */
  if (process.platform === 'linux') {
    // Electron asks logind to wait only for a listener that is not its very first.
    powerMonitor.on('suspend', () => {})
    powerMonitor.on('shutdown', (e) => {
      e.preventDefault()
      app.quit()
    })
  }
})

/* macOS makes ". " of two spaces.  When the keys come quickly it puts it over another
   letter, so a password could be saved with a letter missing. */
if (process.platform === 'darwin') systemPreferences.setUserDefault('NSAutomaticPeriodSubstitutionEnabled', 'boolean', false)

app.whenReady().then(async () => {
  if (PROBES_ASKED.length > 0) {
    try {
      harness = await (await import('./harness/index.mjs')).loadHarness()
    } catch (e) {
      // Exit, or the run that asked for a probe waits for a report that never comes.
      console.error(`cairn: a test probe could not be loaded (${PROBES_ASKED.join(', ')}): ${e && e.message}`)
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
  const origins = aiOrigins(process.env.CAIRN_AI_BASE)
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

  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(process.platform)))
  const size = windowSize(process.env)
  const { width, height } = size
  const display = screen.getPrimaryDisplay()
  // Never under CAIRN_PIXELTEST: every x that gate G9 asserts is a function of
  // --sidebar-w, and a width dragged yesterday would fail it for no fault.
  const saved = PIXELTEST ? { sidebarW: null, explainH: null } : savedSizes(prefsPath())

  win = new BrowserWindow({
    // §5.11: the gate's window has a fixed place and size.  When it cannot be made
    // that big the probe's first row fails with the real size: nothing is clamped
    // in silence.
    ...(PIXELTEST
      ? { center: true, resizable: false, useContentSize: true }
      : { x: display.workArea.x + display.workArea.width - width - 20, y: display.workArea.y + 20 }),
    width,
    height,
    show: false,
    title: 'Cairn',
    backgroundColor: '#182028',
    /* Obsidian's own three values, read from its main.js (1.13.7; §0.17 E21).
       On macOS the lights, the shadow and the resize edges stay and the caption
       goes, and Cairn's `.titlebar` leaves room for the lights in the top strip
       (§5.6).  Elsewhere no native button is left: the page draws them (§0.5 E7). */
    frame: false,
    /* Linux only.  There Electron gives a window without a frame a shadow, round corners
       and a band of 10 px around it, which takes the clicks meant for what lies beside
       the window.  Only `transparent` takes the band away (measured), and the edge is
       held from inside again.  Nothing shines through: the background above is opaque. */
    ...(process.platform === 'linux' ? { transparent: true, hasShadow: false, roundedCorners: false } : {}),
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 19, y: 12 },
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // §0.61 E114: a SharedWorker's WebSocket never reaches onBeforeRequest (measured).
      disableBlinkFeatures: [EGRESS_BLINK_OFF, NEW_LOOKS_OFF].join(','),
      // Without a number an offscreen window draws at scale 1, whatever the display has.
      // On Wayland it does so in any case (measured; see offscreenAt in have-display.mjs).
      offscreen: HEADLESS ? { deviceScaleFactor: display.scaleFactor } : false,
      additionalArguments: pageArguments({
        saved,
        aiBase: process.env.CAIRN_AI_BASE,
        refuse: (line) => console.error(line),
      }),
    },
  })

  /* Maximized on launch, which is Cairn's choice and not Obsidian's default; but
     like Obsidian, before it is shown, so the small window is never painted.  Not
     under CAIRN_PIXELTEST: gate G9 asserts the window's own size (§5.11). */
  const startMaximized = !PIXELTEST && !HEADLESS
  if (!HEADLESS) {
    const show = () => {
      if (startMaximized) win.maximize()
      // All three, on GNOME: with the first alone, or the first two, the WM leaves
      // the page without focus (measured).  Live preview then reveals no marker, and
      // gate G9 fails on a state no user can be in (CONTRACT §0.23.3).
      win.show()
      win.focus()
      win.webContents.focus()
    }
    openWindow = () => {
      openWindow = null
      if (!win.isDestroyed()) show()
    }
    // Also for a page that ends, or hangs, before it says a word.
    win.once('ready-to-show', () => (openWindow ? openSoon() : show()))
  }

  /* Nothing navigates this window and nothing opens another one.  The page is the
     whole app: a page loaded HERE would run the preload and get `window.cairn`.  A
     window the page opens gets no preload (measured), but it would be a stray app
     window on a URL a book chose.  Links are handled in the page (chapter links
     scroll, http/https/mailto go through `open_external`), so one that escapes its
     `preventDefault` (a middle click on a book link, a target=_blank answer link, a
     script's `window.open` or `location`) must do nothing.

     Measured on this engine: `loadURL` and `webContents.reload()` raise no
     `will-navigate`, so the dev reload and the crash reload still work.  The page's
     own `location.reload()` does raise it, and is refused like Ctrl+R (F27): it
     would skip §1.6's flush. */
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
    await core.openVault(process.env.CAIRN_VAULT).catch((e) => {
      console.error('failed to open CAIRN_VAULT:', e.message)
    })
    /* What a fixture run shows first, in the state of its own folder.  It goes in
       after the open, because the core keeps `expanded` per vault.  Gate G9 needs
       it: a vault opens with every folder closed, a row that is not drawn is
       SKIPPED, and one skip fails the run (§5.11).  Not in harness/: a run
       may set these and no probe (cdp-drive.mjs), and then loads no harness. */
    if (process.env.CAIRN_PIXELTEST_EXPANDED !== undefined) {
      core.saveUiState({
        expanded: process.env.CAIRN_PIXELTEST_EXPANDED.split(',').filter(Boolean),
      })
    }
    if (process.env.CAIRN_PIXELTEST_NOTE) {
      core.saveUiState({ lastNote: process.env.CAIRN_PIXELTEST_NOTE })
    }
  } else {
    // §7.5: a normal launch reopens the vault state.json last recorded; a CAIRN_VAULT run opened its own above.
    // Its stats of the tracked vault roots run on a worker and are bounded, so a
    // dead network mount delays this by at most the probe deadline and never
    // blocks this thread. Awaited so `current_vault` already answers `loading`
    // when the page first asks.
    await core.startupOpen().catch((e) => {
      console.error('cairn: the startup vault open failed:', e && e.message)
    })
  }

  // F27, the second guard: the menu has no reload item, and if one ever comes back
  // the key still does nothing.  A reload skips §1.6's flush.
  win.webContents.on('before-input-event', (e, input) => {
    unsaved.key(input)
    if ((input.control || input.meta) && (input.key === 'r' || input.key === 'R')) e.preventDefault()
  })

  /* F31: the core still holds the open vault, so a crashed page is loaded again and
     served at once, instead of leaving a blank window.  A hang is only logged. */
  win.webContents.on('render-process-gone', (_e, details) => {
    const reason = details ? details.reason : 'unknown'
    console.error('cairn: render-process-gone reason=' + reason)
    pageGone = true
    unsaved.pageGone()
    if (reason === 'clean-exit' || !win || win.isDestroyed()) return
    pageDown = true
    const reload = () => { if (win && !win.isDestroyed()) win.webContents.reload() }
    if (!crashLoop.crashed(Date.now())) {
      void drafts.settled(SAVE_WAIT_MS).then(reload)
      return
    }
    console.error('cairn: the page keeps crashing; not reloading it by itself')
    if (HEADLESS) return
    // A page that never had a frame has not brought it, and the question belongs to it.
    openWindow?.()
    void askAfterCrashLoop({
      held: () => drafts.all(),
      ask: (options) => dialog.showMessageBox(win, options),
      copy: (text) => clipboard.writeText(text),
    }).then((pick) => {
      if (pick === 'quit') return core.confirmClose(true, null)
      crashLoop.reset()
      reload()
    })
  })
  win.webContents.on('unresponsive', () => {
    console.error('cairn: renderer unresponsive')
  })

  /* §1.6's handshake, and the core decides.  It holds the close back, sends
     `nc://flush-and-close` and starts its watchdog (2 s without a write).  The page
     flushes and answers with `confirm_close`: that writes state.json and quits
     through `core.start`'s second function, or, when the flush failed, cancels the
     close.  Nothing here destroys the window, so one place alone decides that the
     app may go away. */
  win.on('close', (e) => {
    // A dead page cannot answer the handshake, and its watchdog would discard
    // the text held for the next one. The user closes again a moment later.
    if (pageDown && !drafts.empty()) {
      e.preventDefault()
      return
    }
    if (core.beginClose()) e.preventDefault()
  })

  // §0.22.7: macOS can drop the event for a change.  What nobody told of is found
  // when the user turns to the window.  A core that has ended needs no answer here.
  if (process.platform === 'darwin') win.on('focus', () => { core.lookAgain().catch(() => {}) })

  // §0.5 E7.  `resize` is for a WM that changes the state without the other two.
  for (const ev of ['maximize', 'unmaximize', 'resize']) win.on(ev, () => emitWindowState())

  const probed = { win, headless: HEADLESS, size, startMaximized }
  harness?.beforeLoad(probed)
  await win.loadURL(APP_INDEX)
  await harness?.afterLoad(probed)
})

app.on('window-all-closed', () => app.quit())
