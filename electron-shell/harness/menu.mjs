import { app, BrowserWindow } from 'electron'

/* `menu.test.mjs`'s receipt — §0.28 E68, the vault popover's dismissal set.
   It REPORTS and exits; every assertion lives in the test.

   THE USER'S GESTURE IS ALT-TAB, so the run that matters is the one where the
   window really loses focus: `win.blur()` is what a window manager does, and
   a NON-headless arm is the only place it means anything (an offscreen window
   was never focused, so it cannot be un-focused). The synthetic dispatch that
   follows is the belt: a `blur` Event dispatched on `window` invokes any
   listener that is registered whether or not the OS was involved, so that leg
   can never go green vacuously. Both are reported; the test picks.

   NO BACKTICKS IN THIS TEMPLATE LITERAL (§0.24.10). */
export function beforeLoad({ win }) {
  const mounted = () => win.webContents.executeJavaScript(
    "!!document.querySelector('.ctx-menu')")
  setTimeout(async () => {
    const out = {}
    try {
      /* A click WITH A POSITION, because §0.29 E69 places the menu at the
         pointer: `detail: 1` is what tells the handler this was a real mouse
         click and not a keyboard activation of the same button. The point is
         inside the bar's own box so the gesture is one a user could make. */
      out.placed = await win.webContents.executeJavaScript(`
        (async () => {
          const b = document.querySelector('.vault-switch')
          if (!b) return 'no .vault-switch'
          const r = b.getBoundingClientRect()
          const at = { x: Math.round(r.left + 20), y: Math.round(r.top + 8) }
          for (const t of ['mousedown', 'mouseup', 'click']) {
            b.dispatchEvent(new MouseEvent(t, {
              bubbles: true, cancelable: true, button: 0, detail: 1,
              clientX: at.x, clientY: at.y,
            }))
          }
          await new Promise((r2) => setTimeout(r2, 400))
          const m = document.querySelector('.ctx-menu')
          if (!m) return { at, rows: 0 }
          const mr = m.getBoundingClientRect()
          return {
            at,
            rows: m.querySelectorAll('.ctx-item').length,
            menu: { left: +mr.left.toFixed(3), top: +mr.top.toFixed(3),
                    right: +mr.right.toFixed(3), bottom: +mr.bottom.toFixed(3) },
            /* placeMenu does its arithmetic on offsetHeight, which is an
               INTEGER, while the rect's height is not at a fractional scale --
               so top is exact against the first and bottom is within a device
               pixel of the second. Obsidian measures the same way.
               NO BACKTICKS IN HERE (S0.24.10): one ends this template literal
               and the launch hangs with no output. This comment was written
               with them once and shell-syntax.test.mjs caught it. */
            offset: { w: m.offsetWidth, h: m.offsetHeight },
            dpr: devicePixelRatio,
            viewport: { w: document.body.clientWidth, h: document.body.clientHeight },
          }
        })()
      `)
      out.opened = out.placed && out.placed.rows
      /* A REAL focus change, not `win.blur()`. On Wayland a client cannot
         hand its own focus away — `win.blur()` returns and `isFocused()` is
         still true — so the honest way to un-focus this window is to give the
         compositor another one to focus, which is what Alt-Tab does. The
         probe REPORTS `focusedAfter` either way: a run where the compositor
         refused is a run where this leg proved nothing, and it has to say so
         rather than pass quietly. */
      /* S0.30 E70 -- the `Close` button. It is HOVER-REVEALED and absolutely
         positioned, so the resting popover keeps the box S0.27 E67 pinned;
         this reports both halves, because "it exists in the DOM" is not the
         claim -- "it appears when you point at the row, and costs nothing when
         you do not" is. */
      out.closeBtn = await win.webContents.executeJavaScript(`
        (() => {
          const m = document.querySelector('.ctx-menu')
          if (!m) return 'no menu'
          const rows = m.querySelectorAll('.ctx-item')
          const widthAtRest = m.getBoundingClientRect().width
          const btns = m.querySelectorAll('.ctx-row-btn')
          if (btns.length === 0) return { rows: rows.length, btns: 0 }
          const b = btns[0]
          const row = b.closest('.ctx-item')
          const hidden = getComputedStyle(b).display
          row.classList.add('is-active')
          const shown = getComputedStyle(b).display
          const br = b.getBoundingClientRect(), rr = row.getBoundingClientRect()
          row.classList.remove('is-active')
          return {
            rows: rows.length, btns: btns.length,
            hidden, shown,
            widthAtRest, widthWhenShown: m.getBoundingClientRect().width,
            rightInset: +(rr.right - br.right).toFixed(3),
            size: [+br.width.toFixed(3), +br.height.toFixed(3)],
            onOpenRow: !!m.querySelector('.ctx-item.mod-checked .ctx-row-btn'),
          }
        })()
      `)
      out.focusedBefore = win.isFocused()
      const thief = new BrowserWindow({ width: 200, height: 120, show: false })
      await thief.loadURL('data:text/html,<title>focus thief</title>')
      thief.show()
      thief.focus()
      await new Promise((r) => setTimeout(r, 600))
      out.focusedAfter = win.isFocused()
      out.afterRealBlur = await mounted()
      thief.destroy()
      out.afterSyntheticBlur = await win.webContents.executeJavaScript(`
        (async () => {
          window.dispatchEvent(new Event('blur'))
          window.dispatchEvent(new Event('resize'))
          document.querySelector('.tree-scroller').dispatchEvent(new Event('scroll', { bubbles: true }))
          await new Promise((r) => setTimeout(r, 100))
          return !!document.querySelector('.ctx-menu')
        })()
      `)
      /* …and it STILL closes on the two things Obsidian closes on. */
      out.afterOutsideClick = await win.webContents.executeJavaScript(`
        (async () => {
          for (const t of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
            document.body.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0 }))
          }
          await new Promise((r) => setTimeout(r, 100))
          return !!document.querySelector('.ctx-menu')
        })()
      `)
    } catch (e) {
      out.error = String(e && e.message)
    }
    console.log('MENU_PROBE ' + JSON.stringify(out))
    app.exit(0)
  }, 2500)
}
