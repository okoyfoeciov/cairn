import { app, screen } from 'electron'

/* `lifecycle.test.mjs`'s two receipts. It REPORTS and exits; every assertion
   lives in the test.

   `maximized` has to come from a REAL window -- `win.maximize()` on an
   offscreen one asks nothing of a window manager, so a headless run would
   assert against a value nobody computed. `tab` is the opposite: it is
   LAYOUT, which is exact offscreen, and the test that wants it forces
   `--force-device-scale-factor=1.25` so the number is the same on every
   machine. Both are reported from both arms; the test picks. */
export function beforeLoad({ win, geometry, startMaximized }) {
  let reported = false
  const report = async () => {
    if (reported || !win || win.isDestroyed()) return
    reported = true
    const b = win.getBounds()
    const work = screen.getPrimaryDisplay().workAreaSize
    /* NO BACKTICKS IN THIS TEMPLATE LITERAL (§0.24.10). The tab's own box,
       and the strip's, because the defect §0.26.2 fixed was a tab whose top
       was a function of the strip's height and therefore of how Chromium
       snapped a 1px border. */
    const tab = await win.webContents.executeJavaScript(`
      (async () => {
        // §7.4 hides the tab while no note is open, and a display:none box
        // measures 0 -- which would make every assertion below vacuous. Open
        // one the way a user does: a real click on a real tree row.
        if (document.querySelector('.tab[hidden]')) {
          const row = document.querySelector('.tree-scroller .tr')
          if (row) {
            for (const type of ['mousedown', 'mouseup', 'click']) {
              row.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
            }
            await new Promise((r) => setTimeout(r, 500))
          }
        }
        const t = document.querySelector('.tab'), s = document.querySelector('.tab-strip')
        const l = document.querySelector('.tab-label')
        if (!t || !s) return null
        const R = (e) => { const r = e.getBoundingClientRect(); return { top: +r.top.toFixed(4), h: +r.height.toFixed(4) } }
        return {
          dpr: devicePixelRatio,
          tab: R(t), strip: R(s), label: l ? R(l) : null,
          tabTopToken: getComputedStyle(document.documentElement).getPropertyValue('--tab-top').trim(),
          labelLineHeight: l ? getComputedStyle(l).lineHeight : null,
          stripAlign: getComputedStyle(s).alignItems,
          tabAlignSelf: getComputedStyle(t).alignSelf,
          tabHidden: t.hasAttribute('hidden'),
        }
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    console.log('WINDOW_PROBE ' + JSON.stringify({
      maximized: win.isMaximized(),
      asked: geometry(),
      bounds: { width: b.width, height: b.height },
      workArea: { width: work.width, height: work.height },
      page: tab,
    }))
    app.exit(0)
  }
  /* Wait for the WM to ACK, not for a guessed number of milliseconds: the
     `maximize` event is the acknowledgement, and reading `getBounds()` before
     it arrives measures the window Electron asked for rather than the one
     that is on screen. The fallback still fires so a WM that refuses the
     request is REPORTED (maximized:false) instead of hanging. The other arm
     has nothing to wait for beyond a first layout, and reports early because
     under `--pixeltest` the geometry report exits the process on its own. */
  if (startMaximized) win.once('maximize', () => setTimeout(() => void report(), 150))
  setTimeout(() => void report(), startMaximized ? 4000 : 1200)
}
