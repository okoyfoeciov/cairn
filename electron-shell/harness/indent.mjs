import { app } from 'electron'

/* S0.51 E99 -- THE LEADING INDENT RUN OF A LIST LINE, in the real engine.
   Reports, per line: the line's class and vertical padding, and every indent
   group with its class and RENDERED width.

   NOTHING BELOW A REAL ENGINE DECIDES THIS. `tests/frontend` can assert which
   ranges the decorator emits -- and it does -- but the two numbers the user
   actually reported are a WIDTH and a HEIGHT: `min-width: var(--list-indent)`
   quantising a whole group to 36px, and `--list-spacing` arriving on one side
   or two. Both are the cascade's answer, not the decorator's, and the shim has
   neither layout nor computed styles.

   ITS OWN FIXTURE, AND ITS OWN FILE, DELIBERATELY. `live-preview.test.mjs`'s
   note carries S0.26 E62's hit-test row at ZERO tolerance, and that fixture
   already had an ordered item taken back out of it for landing a 30px sample
   on a glyph midpoint (KNOWN-ISSUES V-4). Adding five list shapes to it to
   test something else would put that guard at risk for an unrelated reason.

    NO BACKTICKS IN HERE (S0.24.10). */
export function beforeLoad({ win }) {
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(`
      (async () => {
        const content = document.querySelector('.cm-content')
        if (!content) return { error: 'no .cm-content -- no note is open' }
        const cbox = content.getBoundingClientRect()
        const lines = []
        for (const l of content.querySelectorAll('.cm-line')) {
          const lc = getComputedStyle(l)
          const box = l.getBoundingClientRect()
          const groups = Array.from(l.querySelectorAll(':scope > .nc-indent, :scope > .nc-indent-sp')).map((g) => {
            const gc = getComputedStyle(g)
            return { cls: g.className, text: JSON.stringify(g.textContent),
                     w: +g.getBoundingClientRect().width.toFixed(3),
                     pad: gc.paddingInlineStart, minW: gc.minWidth,
                     display: gc.display, ws: gc.whiteSpace }
          })
          /* The marker's own x, which is what the reader sees move: the sum of
             every group plus the hanging indent, read off the DOM instead of
             added up here. */
          const marker = l.querySelector('.nc-bullet, .nc-num')
          lines.push({
            text: l.textContent.slice(0, 60),
            cls: l.className,
            h: +box.height.toFixed(3),
            lh: lc.lineHeight,
            padT: lc.paddingTop, padB: lc.paddingBottom,
            markerX: marker ? +(marker.getBoundingClientRect().left - cbox.left).toFixed(3) : null,
            groups,
          })
        }
        /* THE REFERENCE THE WIDTHS ARE DERIVED FROM (2026-09-13). A group
           of n spaces renders n SPACE ADVANCES wide, and a space is a
           different width in every font the stack can land on (.SF NS on the
           Mac, 4.1875px; about 3.52 on the Debian box), so the test can
           only pin the claim, not the number. What it needs from the page
           is a run of n spaces laid out by the same engine, at the same
           scale, snapped the same way, in a box that is NOT the one under
           test.

           SO THE FONT IS COPIED FROM .cm-content AND NEVER FROM A GROUP.
           A reference that took a group's own letter-spacing or font-size
           would move with exactly the defect the widths exist to catch --
           mutation-tested: sourcing it from the group passes a
           letter-spacing that the real reference fails. Body-level,
           position fixed, hidden and removed before the report: nothing is
           inserted into .cm-content, where CM6's DOM observer would read it
           as typing.

           A RUN, NOT n TIMES ONE ADVANCE: Chromium snaps a box's text width
           UP to 1/64 of a DEVICE px, so n times an off-grid advance is the
           wrong number after the snap. spaceAdvance is 64 spaces over 64,
           for the failure message and the header's arithmetic only.
           NO BACKTICKS IN HERE (S0.24.10). */
        const refSrc = content
        const FONT_PROPS = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch',
          'fontVariant', 'fontFeatureSettings', 'fontVariationSettings', 'fontKerning',
          'fontOpticalSizing', 'fontSynthesis', 'fontSizeAdjust', 'letterSpacing',
          'wordSpacing', 'textRendering']
        const refRun = (text) => {
          const sc = getComputedStyle(refSrc)
          const host = document.createElement('div')
          host.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;margin:0;padding:0;border:0'
          const s = document.createElement('span')
          s.style.cssText = 'display:inline-block;white-space:pre;text-indent:0;margin:0;padding:0;border:0;min-width:0'
          for (const k of FONT_PROPS) s.style[k] = sc[k]
          s.textContent = text
          host.appendChild(s)
          document.body.appendChild(host)
          const w = s.getBoundingClientRect().width
          host.remove()
          return w
        }
        const ref = {
          spaceRun: [0, 1, 2, 3, 4].map((n) => +refRun(' '.repeat(n)).toFixed(3)),
          spaceAdvance: +(refRun(' '.repeat(64)) / 64).toFixed(4),
        }
        return { dpr: window.devicePixelRatio, listIndent: getComputedStyle(content).getPropertyValue('--list-indent').trim(), ref, lines }
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    console.log('INDENT ' + JSON.stringify(out))
    app.exit(0)
  }, 2500)
}
