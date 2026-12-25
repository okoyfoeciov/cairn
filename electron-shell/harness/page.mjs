/** What several probes do the same way. */

import { app, clipboard } from 'electron'

/** Runs `script` in the page `ms` after the probe was armed, prints `TAG json`
 *  and exits.  A script that failed is reported as `{ error }`.  `finish(out)`
 *  runs before the print and may add to the report. */
export function reportAfter(win, tag, ms, script, { finish } = {}) {
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(script)
      .catch((e) => ({ error: String(e && e.message) }))
    await finish?.(out)
    console.log(tag + ' ' + JSON.stringify(out))
    app.exit(0)
  }, ms)
}

/** Remembers what the user has copied and gives back the function that restores
 *  it.  The receipt of a copy is the system clipboard, and a probe must not eat
 *  what was there: call this when the probe is armed, and what it returns after
 *  the read, also when the page script failed, and wait for it before the exit. */
export function keepClipboard() {
  const saved = clipboard.readText().catch(() => null)
  return async () => { try { const was = await saved; if (was !== null) await clipboard.writeText(was) } catch {} }
}

/** Page source.  `refBox(src, css, text)` lays `text` out in the font of `src`, in
 *  a box of its own, and gives its width and computed min-width: a number that
 *  depends on the font the stack lands on, so no test can carry it.
 *
 *  Take the font from .cm-content, never from the element under test: a reference
 *  that took over a wrong letter-spacing would move with the defect and could not
 *  fail (mutation-tested).  Measure a whole run, never n times one advance:
 *  Chromium snaps a box's text width up to 1/64 of a device px, so the product is
 *  off.  The box hangs on body and is gone before the report: inside .cm-content,
 *  CM6's DOM observer would read it as typing. */
export const FONT_REFERENCE = `
  const FONT_PROPS = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch',
    'fontVariant', 'fontFeatureSettings', 'fontVariationSettings', 'fontKerning',
    'fontOpticalSizing', 'fontSynthesis', 'fontSizeAdjust', 'letterSpacing',
    'wordSpacing', 'textRendering']
  const refBox = (refSrc, css, text) => {
    const sc = getComputedStyle(refSrc)
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;margin:0;padding:0;border:0'
    const s = document.createElement('span')
    s.style.cssText = 'display:inline-block;white-space:pre;text-indent:0;margin:0;padding:0;border:0;min-width:0;' + css
    for (const k of FONT_PROPS) s.style[k] = sc[k]
    s.textContent = text
    host.appendChild(s)
    document.body.appendChild(host)
    const out = { w: s.getBoundingClientRect().width, minWidth: getComputedStyle(s).minWidth }
    host.remove()
    return out
  }
`
