import { app } from 'electron'

/* S0.44 E90 -- THE FOLD, in the real engine.  Clicks a folder row and samples
   every animation frame: the sizer's height, the clip on the rows being
   revealed, the transform of the rows below, and the chevron's own computed
   transition and transform.  Then clicks again and samples the close.

   NOTHING BELOW A REAL ENGINE CAN SEE ANY OF THIS.  `tests/frontend`'s DOM
   shim has no `requestAnimationFrame`, no computed styles and no layout, so
   it exercises the INSTANT path by construction -- which is why every one of
   those 63 tree tests still passed when this landed.  The animation is only
   observable where there is a compositor to run it.

   NO BACKTICKS IN HERE (S0.24.10). */
export function beforeLoad({ win }) {
  setTimeout(async () => {
    const out = await win.webContents.executeJavaScript(`
      (async () => {
        const sc = document.querySelector('.tree-scroller')
        const sz = sc && sc.querySelector('.sz')
        if (!sc || !sz) return { error: 'no tree' }
        const folder = Array.from(sc.querySelectorAll('.tr.d')).find((r) => !r.hidden)
        if (!folder) return { error: 'no folder row' }

        const num = (v) => Math.round(parseFloat(v) * 100) / 100
        const ty = (el) => {
          const m = /translateY\\(([-0-9.]+)px\\)/.exec(el.style.transform || '')
          return m ? num(m[1]) : null
        }
        /* The row BELOW the whole folder subtree is the one that must slide.
           Identified by its translateY before the click -- the first row that
           sits lower than the folder and is not revealed by the fold. */
        const rowsNow = () => Array.from(sc.querySelectorAll('.tr'))
          .filter((r) => !r.hidden && !r.classList.contains('tr-edit'))
          .map((r) => ({ t: r.textContent.trim(), y: ty(r), clip: r.style.clipPath || '' }))
          .sort((a, b) => a.y - b.y)

        const chev = () => {
          // S0.50 E98: the chevron is the row's inline svg.chev child, not a ::before
          const cs = getComputedStyle(folder.querySelector('.chev'))
          return {
            dur: cs.transitionDuration,
            fn: cs.transitionTimingFunction,
            prop: cs.transitionProperty,
            tf: cs.transform,
            ms: folder.style.getPropertyValue('--chev-ms') || '',
          }
        }
        /* A row that is NOT the toggled one must never be armed: the pool
           recycles, and an armed pool row spins its arrow on every scroll. */
        const otherChevDur = () => {
          const other = Array.from(sc.querySelectorAll('.tr.d')).find((r) => r !== folder && !r.hidden)
          return other ? getComputedStyle(other.querySelector('.chev')).transitionDuration : null
        }

        const sample = () => ({
          szH: num(sz.style.height || sz.getBoundingClientRect().height),
          rows: rowsNow(),
          chev: chev(),
        })

        const run = async (label) => {
          const frames = []
          const t0 = performance.now()
          folder.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
          frames.push({ t: 0, ...sample() })
          await new Promise((resolve) => {
            const tick = () => {
              frames.push({ t: Math.round(performance.now() - t0), ...sample() })
              if (performance.now() - t0 < 260) requestAnimationFrame(tick)
              else resolve()
            }
            requestAnimationFrame(tick)
          })
          return { label, frames }
        }

        const before = sample()
        const otherBefore = otherChevDur()
        const open = await run('open')
        await new Promise((r) => setTimeout(r, 120))
        const close = await run('close')
        await new Promise((r) => setTimeout(r, 120))
        return {
          before, otherChevDurBefore: otherBefore,
          otherChevDurDuringOpen: open.frames.length ? otherChevDur() : null,
          open, close, settled: sample(),
          // 2026-09-15 -- the test derives its own expectations from THIS,
          // never a literal: --row-h is measured by chrome.ts's applyRowH()
          // and is not 27 on every font (§0.17).  FULL precision, not
          // rounded through num() -- the settled-row check below needs an
          // exact multiple, and rounding this would make it lie.
          rowH: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-h')),
        }
      })()
    `).catch((e) => ({ error: String(e && e.message) }))
    console.log('FOLD ' + JSON.stringify(out))
    app.exit(0)
  }, 2500)
}
