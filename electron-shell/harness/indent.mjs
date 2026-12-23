import { FONT_REFERENCE, reportAfter } from './page.mjs'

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
  reportAfter(win, 'INDENT', 2500, `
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
      /* The reference the widths are derived from. A group of n spaces renders
         n space advances wide, and a space is a different width in every font
         the stack can land on (4.1875px in .SF NS on the Mac, about 3.52 on the
         Debian box), so the test can only pin the claim, not the number.
         spaceAdvance is for the failure message and the header's arithmetic. */
      ${FONT_REFERENCE}
      const ref = {
        spaceRun: [0, 1, 2, 3, 4].map((n) => +refBox(content, '', ' '.repeat(n)).w.toFixed(3)),
        spaceAdvance: +(refBox(content, '', ' '.repeat(64)).w / 64).toFixed(4),
      }
      return { dpr: window.devicePixelRatio, listIndent: getComputedStyle(content).getPropertyValue('--list-indent').trim(), ref, lines }
    })()
  `)
}
