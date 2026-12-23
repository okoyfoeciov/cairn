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

  // An unknown action must be IGNORED, not defaulted (lib.rs:348-350). Sent
  // straight down the bridge because `chrome.ts` can never produce one --
  // the point is what the SHELL does when the two ends have drifted.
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

  /* The ✕ last, because it ends the run. Under CAIRN_HEADLESS the flush
     handshake short-circuits (see `win.on('close')`), so this isolates
     `handleWindowControl`'s close arm: did it reach `win.close()` at all.

     REPORTED FROM THE `closed` HANDLER, not from after an await. Closing the
     only window fires `app.on('window-all-closed')` (below), which quits the
     process -- so a line written after `await settle(...)` is never reached
     and the probe reports nothing at all. `closed` fires first, and stdout is
     SYNCHRONOUS on a pipe on Linux, so the line is out before the quit. */
  /* THE ✕ NOW REPORTS FROM THE QUIT, NOT FROM `closed`, AND THAT IS A
     STRONGER FACT. The handshake used to be skipped under CAIRN_HEADLESS so
     this probe could isolate "did the click reach win.close() at all"; with
     it skipped, the one thing §1.6 needs -- that the ✕ ARMS `begin_close` --
     was the only part of gap G-b that `close-handshake.test.mjs` could not
     execute, and it had to be asserted from source instead (G-b/5).

     So the guard is gone and the click now drives the whole path: ✕ ->
     `win.close()` -> `begin_close` -> `nc://flush-and-close` -> the real
     frontend's `flushAndClose()` -> `confirm_close(true)` -> `flush_prefs`
     -> `AppCtx::quit` -> `app.exit(0)`. `reportClose` is called from the
     QUIT CALLBACK (see `beginCloseReporter` above), so the line says the
     close completed THROUGH the handshake rather than merely that a window
     object went away.

     `closed` stays as a fallback: if a future change destroys the window
     without the handshake, that path reports `viaHandshake: false` and the
     test fails with the reason rather than hanging. */
  win.once('closed', () => reportClose(false))
  await win.webContents.executeJavaScript(`document.querySelector('.win-close').click()`)
  await settle(3000)
  // Only reached if NOTHING closed, which is the failure this reports rather
  // than hangs on.
  reportClose(false)
  app.exit(1)
  return
}
