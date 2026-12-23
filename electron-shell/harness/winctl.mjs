import { app } from 'electron'

/* §0.5 E7 end to end, for `window-control.test.mjs`. Inert unless asked for,
   and it REPORTS rather than asserting -- the assertions live in the test.

   It drives the REAL path and stubs nothing: a real `.click()` on the real
   button element, through `chrome.ts`'s own listener, through contextBridge,
   through `cairn:emit`, into `handleWindowControl`, and back out as
   `nc://window-state` to a subscriber that uses the same public
   `window.cairn.on` that `chrome.ts` uses. The only thing the probe adds is
   the collector; every link it crosses is the shipped one. */
export async function afterLoad({ win, reportClose }) {
  const settle = (ms) => new Promise((r) => setTimeout(r, ms))
  await settle(1200)

  // The collector, plus the `__CAIRN_OS__` half: `data-os`, and whether the
  // cluster is actually VISIBLE (offsetParent), not merely present in markup.
  const before = await win.webContents.executeJavaScript(`
    (() => {
      window.__ws = []
      window.cairn.on('nc://window-state', (p) => window.__ws.push(p))
      const c = document.querySelector('.window-controls')
      return {
        dataOs: document.documentElement.getAttribute('data-os'),
        cairnOs: window.__CAIRN_OS__ ?? null,
        controlsPresent: !!c,
        controlsVisible: !!(c && c.offsetParent !== null),
        buttons: ['.win-minimize', '.win-maximize', '.win-close']
          .map((s) => !!document.querySelector(s)),
        icon: document.querySelector('.win-maximize')?.dataset?.icon ?? null,
        statesSoFar: window.__ws.length,
      }
    })()
  `).catch((e) => ({ probeError: String(e) }))

  const maxBefore = win.isMaximized()
  await win.webContents.executeJavaScript(`document.querySelector('.win-maximize').click()`)
  await settle(600)
  const maxAfter = win.isMaximized()
  await win.webContents.executeJavaScript(`document.querySelector('.win-maximize').click()`)
  await settle(600)
  const maxBack = win.isMaximized()

  // An unknown action must be IGNORED, not defaulted.  Sent straight down the
  // bridge because `chrome.ts` can never produce one: the point is what the
  // SHELL does when the two ends have drifted.
  await win.webContents.executeJavaScript(
    `window.cairn.emit('window-control', { action: 'frobnicate' })`
  )
  await settle(400)

  const after = await win.webContents.executeJavaScript(`
    ({ states: window.__ws, icon: document.querySelector('.win-maximize')?.dataset?.icon ?? null })
  `).catch((e) => ({ probeError: String(e) }))

  console.log('WINCTL_PROBE ' + JSON.stringify({
    ...before,
    maxBefore, maxAfter, maxBack,
    unknownActionSurvived: !win.isDestroyed(),
    maxAfterUnknown: win.isMaximized(),
    states: after.states, iconAfter: after.icon,
  }))

  /* The ✕ last, because it ends the run.  The click drives the whole path: ✕ ->
     `win.close()` -> `begin_close` -> `nc://flush-and-close` -> the page's
     `flushAndClose()` -> `confirm_close(true)` -> the core's quit -> `app.exit`.
     The quit itself reports (`onQuit` in index.mjs), so the line says that the
     close completed THROUGH the handshake, and not merely that a window object
     went away.

     `closed` is the fallback, for a window destroyed without the handshake: it
     reports `viaHandshake: false`, and the test fails with a reason instead of
     hanging.  Not after an await: closing the only window quits the process, so a
     line printed later never gets out.  `closed` comes before that quit, and
     stdout is synchronous on a pipe on Linux. */
  win.once('closed', () => reportClose(false))
  await win.webContents.executeJavaScript(`document.querySelector('.win-close').click()`)
  await settle(3000)
  // Only reached if NOTHING closed, which is the failure this reports rather
  // than hangs on.
  reportClose(false)
  app.exit(1)
  return
}
