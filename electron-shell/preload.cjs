/**
 * electron-shell/preload.cjs -- everything the page gets from the main process.
 *
 * `window.cairn` has three functions: `invoke` (a command and its answer), `on`
 * (the `nc://` events) and `emit` (messages without an answer).  Beside it stand
 * the few values the page needs before its first command, each a `__NAME__` below;
 * every one can be absent, and its reader has a default for that.  Nothing else is
 * exposed: no `require`, no `fs`, no `ipcRenderer`.
 *
 * CommonJS, because a SANDBOXED preload cannot be ESM.  `exposeInMainWorld` and
 * not `window.x =`, because `contextIsolation` gives this file a world of its own,
 * where the page never looks.
 */
const { contextBridge, ipcRenderer } = require('electron')

/**
 * `chrome.ts` sets `data-os` from this and from nothing else.  Two things hang on
 * it.  Without it `.window-controls` stays hidden, and the window is frameless, so
 * it could not be closed at all; and Mod- would be ⌘ and not Ctrl.  Linux only: on
 * macOS index.html's own `data-os="macos"` stands.
 */
if (process.platform === 'linux') {
  contextBridge.exposeInMainWorld('__CAIRN_OS__', 'linux')
}

/**
 * Lets editor.ts publish its view to a probe.  It has a flag of its own because
 * `__PIXELTEST__` opens that same seam but also starts the geometry probe, whose
 * report ends the run.
 */
if (process.env.CAIRN_LP_PROBE === '1' || process.env.CAIRN_TOTP_PROBE === '1' ||
    process.env.CAIRN_SECRETS_PROBE === '1') {
  contextBridge.exposeInMainWorld('__HARNESS__', true)
}

/**
 * Gate G9: starts `chrome.ts`'s geometry probe.  The probe also parks the caret in
 * the body, because a heading that shows its `# ` is not the one the reference was
 * measured on (CONTRACT §5.4.1 rule 3).  On every platform, not only on Linux.
 */
if (process.env.CAIRN_PIXELTEST === '1') {
  contextBridge.exposeInMainWorld('__PIXELTEST__', true)
  // False only for the small-geometry plumbing run, where gate-mode rows would
  // be asserted against a geometry they were never measured at (§5.11.1). G9 is
  // only ever read from a gating run.
  contextBridge.exposeInMainWorld('__PIXELTEST_GATE__', process.env.CAIRN_PIXELTEST_GATE !== '0')
}

/**
 * §0.7 E9, §0.56 E109.  What the main process read for the page before it draws,
 * in `additionalArguments` because a SANDBOXED preload cannot read `state.json`:
 * the sidebar's width and the explanation panel's height as the user left them
 * (neither on a first run or under `--pixeltest`), and the ai-service origin from
 * CAIRN_AI_BASE, already reduced to a loopback one (window-args.mjs).
 */
const sidebarW = process.argv.find((a) => a.startsWith('--cairn-sidebar-w='))
if (sidebarW) {
  const n = Number(sidebarW.slice('--cairn-sidebar-w='.length))
  if (Number.isFinite(n)) contextBridge.exposeInMainWorld('__CAIRN_SIDEBAR_W__', n)
}

const explainH = process.argv.find((a) => a.startsWith('--cairn-explain-h='))
if (explainH) {
  const n = Number(explainH.slice('--cairn-explain-h='.length))
  if (Number.isFinite(n)) contextBridge.exposeInMainWorld('__CAIRN_EXPLAIN_H__', n)
}
const aiBase = process.argv.find((a) => a.startsWith('--cairn-ai-base='))
if (aiBase) {
  const origin = aiBase.slice('--cairn-ai-base='.length)
  if (origin) contextBridge.exposeInMainWorld('__CAIRN_AI_BASE__', origin)
}

/**
 * §0.64 E117: the unsaved text a crashed page left with the main process.
 * SYNCHRONOUS on purpose: it must be in the page before the page opens the last
 * note, or the restore races that open. One round trip per page load.
 */
const drafts = ipcRenderer.sendSync('cairn:drafts')
if (Array.isArray(drafts) && drafts.length > 0) {
  contextBridge.exposeInMainWorld('__CAIRN_DRAFTS__', drafts)
}

contextBridge.exposeInMainWorld('cairn', {
  invoke: (command, args) => ipcRenderer.invoke('cairn:invoke', command, args),
  on: (event, handler) => {
    const channel = 'cairn:event:' + event
    const listener = (_e, payload) => handler(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  },
  emit: (event, payload) => ipcRenderer.send('cairn:emit', event, payload),
})
