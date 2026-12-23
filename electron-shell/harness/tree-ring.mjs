import { app } from 'electron'

/* 2026-09-15 -- THE TREE'S CURSOR RING AND ITS OVERFLOW INSET, driven through
   the engine's REAL input pipeline, for tree-ring.test.mjs.  It REPORTS and
   exits; every assertion lives in the test.

   WHY sendInputEvent AND NOT dispatchEvent.  The defect only exists inside
   Chromium's input handling: a BARE SHIFT KEYDOWN flips a mouse-focused box
   to :focus-visible, and a synthetic KeyboardEvent dispatched from script
   runs the page's listeners without ever reaching that heuristic.  A probe
   built on dispatchEvent would pass against the broken selector.  So every
   click and key below goes through webContents.sendInputEvent, and the
   probe REPORTS whether the trap actually sprang (trap.focusVisible) so the
   test can refuse a run where it did not.

   The gesture is the user's: plain click R1, hold Shift, shift-click R2,
   release.  Then ArrowDown (the ring must come on), a plain click (it must
   go off), and the fill's right edge with the tree overflowing and, after a
   plain click folds the big folder, not overflowing -- read twice, from
   layout and from the captured frame.

   NO BACKTICKS IN HERE (S0.24.10). */
export function beforeLoad({ win, headless: HEADLESS }) {
  setTimeout(async () => {
    const out = {}
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const wc = win.webContents
    const js = (src) => wc.executeJavaScript(src)
    try {
      await js(`
        (() => {
          const sc = () => document.querySelector('.tree-scroller')
          const rowEl = (name) => Array.from(sc().querySelectorAll('.tr'))
            .find((e) => !e.hidden && e.getClientRects().length > 0 && e.textContent.trim() === name) || null
          const R = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height })
          const frames = () => new Promise((res) => {
            const t = setTimeout(() => res(false), 1500)
            requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); res(true) }))
          })
          window.__RING_PROBE__ = {
            ready: () => !!(sc() && rowEl('Alpha') && rowEl('Gamma')),
            row: (name) => {
              const e = rowEl(name)
              if (!e) return null
              const r = e.getBoundingClientRect()
              return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), rect: R(r) }
            },
            snap: async (names) => {
              const raf = await frames()
              const s = sc()
              const ae = document.activeElement
              const rows = {}
              for (const n of names) {
                const e = rowEl(n)
                if (!e) { rows[n] = null; continue }
                const pb = getComputedStyle(e, '::before')
                rows[n] = {
                  cls: e.className,
                  rect: R(e.getBoundingClientRect()),
                  beforeShadow: pb.boxShadow,
                  beforeLeft: pb.left,
                  beforeRight: pb.right,
                  rowShadow: getComputedStyle(e).boxShadow,
                  padRight: getComputedStyle(e).paddingRight,
                }
              }
              const sb = document.querySelector('.sidebar')
              return {
                raf,
                dpr: devicePixelRatio,
                docFocus: document.hasFocus(),
                activeIsScroller: ae === s,
                activeTag: ae ? ae.tagName + '.' + String(ae.className).slice(0, 40) : null,
                focus: s.matches(':focus'),
                focusVisible: s.matches(':focus-visible'),
                kbdFocus: s.classList.contains('kbd-focus'),
                overflowing: s.classList.contains('is-overflowing'),
                scrollHeight: s.scrollHeight,
                clientHeight: s.clientHeight,
                cursor: Array.from(s.querySelectorAll('.tr.c')).filter((e) => !e.hidden).map((e) => e.textContent.trim()),
                selected: Array.from(s.querySelectorAll('.tr.s')).filter((e) => !e.hidden).map((e) => e.textContent.trim()),
                sidebar: sb ? R(sb.getBoundingClientRect()) : null,
                scroller: R(s.getBoundingClientRect()),
                rows,
              }
            },
            /* What chrome.ts wrote, and a FRESH measurement taken here with
               Obsidian's own macOS declaration -- written out again rather
               than calling chrome.ts, so the two cannot share a mistake. */
            navW: () => {
              const html = document.documentElement
              const box = document.createElement('div')
              box.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;width:100px;height:50px;overflow-y:scroll;scrollbar-color:gray transparent'
              const kid = document.createElement('div')
              kid.style.height = '200px'
              box.appendChild(kid)
              document.body.appendChild(box)
              const fresh = box.offsetWidth - box.clientWidth
              box.remove()
              return {
                os: html.getAttribute('data-os'),
                inline: html.style.getPropertyValue('--nav-scrollbar-w').trim(),
                computed: getComputedStyle(html).getPropertyValue('--nav-scrollbar-w').trim(),
                gutter: getComputedStyle(html).getPropertyValue('--scrollbar-gutter-w').trim(),
                fresh,
              }
            },
          }
        })()
      `)
      let ready = false
      for (let i = 0; i < 80 && !ready; i++) {
        ready = await js('window.__RING_PROBE__.ready()')
        if (!ready) await sleep(125)
      }
      if (!ready) throw new Error('the tree never rendered rows Alpha and Gamma')

      /* An offscreen window is never shown and never focused, and :focus
         (so :focus-visible, so the ring) needs the PAGE focused as well as
         the element -- measured: headless with wc.focus() alone reads
         document.hasFocus() false and the trap cannot spring.  CDP's focus
         emulation is the engine's own "treat this page as focused"; the input
         events stay real.  A windowed run takes the real focus instead. */
      wc.focus()
      if (HEADLESS) {
        const dbg = wc.debugger
        if (!dbg.isAttached()) dbg.attach('1.3')
        await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
        out.focusEmulated = true
      }
      await sleep(200)

      const row = (n) => js('window.__RING_PROBE__.row(' + JSON.stringify(n) + ')')
      const snap = (names) => js('window.__RING_PROBE__.snap(' + JSON.stringify(names) + ')')
      const click = async (name, modifiers = []) => {
        const p = await row(name)
        if (!p) throw new Error('no row ' + name + ' to click')
        wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y, modifiers })
        await sleep(60)
        wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers })
        await sleep(60)
        wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers })
        await sleep(350)
      }
      /* The captured frame, as raw pixels.  Grey is grey in BGRA and RGBA
         alike, and every other comparison below is colour against colour, so
         the channel order never matters. */
      const shot = async () => {
        await sleep(150)
        const img = await wc.capturePage()
        const size = img.getSize()
        const bmp = img.toBitmap()
        const w = size.width
        const h = size.height
        const ok = bmp.length === w * h * 4
        const px = (x, y) => {
          if (!ok || x < 0 || y < 0 || x >= w || y >= h) return null
          const i = (y * w + x) * 4
          return [bmp[i], bmp[i + 1], bmp[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')
        }
        return { w, h, ok, px }
      }
      const near = (a, b) => a !== null && b !== null &&
        [0, 2, 4].every((k) => Math.abs(parseInt(a.slice(k, k + 2), 16) - parseInt(b.slice(k, k + 2), 16)) <= 2)
      /* The first column right of x0, on row y, whose colour leaves the
         fill's.  x0 is well inside the fill and right of the label. */
      const fillEdge = (s, y, x0) => {
        const base = s.px(x0, y)
        for (let x = x0 + 1; x < s.w; x++) if (!near(s.px(x, y), base)) return { x, inside: base, outside: s.px(x, y) }
        return null
      }
      const cols = (s, y, xs) => Object.fromEntries(xs.map((x) => [x, s.px(x, y)]))

      const R1 = 'Alpha'
      const R2 = 'Gamma'
      const NAMES = ['Alpha', 'Beta', 'Delta', 'Gamma']

      // ---- A: plain click R1, Shift down, shift-click R2, Shift up -------
      await click(R1)
      out.afterPlainClick = await snap(NAMES)
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Shift', modifiers: ['shift'] })
      await sleep(200)
      out.afterShiftDown = await snap(NAMES)
      out.trap = { focusVisible: out.afterShiftDown.focusVisible, focus: out.afterShiftDown.focus }
      await click(R2, ['shift'])
      out.afterShiftClick = await snap(NAMES)
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Shift', modifiers: [] })
      await sleep(200)
      out.afterShiftUp = await snap(NAMES)
      {
        const s = await shot()
        const a = out.afterShiftUp.rows.Alpha
        const b = out.afterShiftUp.rows.Beta
        const fl = Math.round((a.rect.left + parseFloat(a.beforeLeft)) * out.afterShiftUp.dpr)
        const ya = Math.round((a.rect.top + 12) * out.afterShiftUp.dpr)
        const yb = Math.round((b.rect.top + 12) * out.afterShiftUp.dpr)
        const xs = [0, fl - 2, fl - 1]
        out.pixA = { shotOk: s.ok, size: [s.w, s.h], xs, cursorRow: cols(s, ya, xs), controlRow: cols(s, yb, xs) }
      }

      // ---- B: ArrowDown arms the ring; a plain click disarms it ---------
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Down', modifiers: [] })
      await sleep(40)
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Down', modifiers: [] })
      await sleep(250)
      out.afterArrowDown = await snap(NAMES)
      {
        const s = await shot()
        const c = out.afterArrowDown.cursor[0]
        const r = c ? out.afterArrowDown.rows[c] : null
        if (r) {
          const d = out.afterArrowDown.dpr
          const fl = Math.round((r.rect.left + parseFloat(r.beforeLeft)) * d)
          const y = Math.round((r.rect.top + 12) * d)
          /* The TOP edge too: the two device rows above the fill, which lie
             OUTSIDE the row box (the fill is top 0) and inside the row
             above's.  Sampled at a plain column and at the indent guide's
             column (--gx0, 24 CSS px), where the row above paints its own
             background -- the two ways that edge was lost. */
          const top = Math.round(r.rect.top * d)
          const gx = Math.round(24 * d)
          const tx = fl + Math.round(60 * d)
          out.pixB = {
            row: c, xs: [fl - 2, fl - 1], ring: cols(s, y, [fl - 2, fl - 1]),
            topXs: [tx, gx],
            topEdge: { above1: cols(s, top - 1, [tx, gx]), above2: cols(s, top - 2, [tx, gx]) },
          }
        }
      }
      await click('Delta')
      out.afterPlainClick2 = await snap(NAMES)
      {
        const s = await shot()
        const d = out.afterPlainClick2.dpr
        const b = out.afterPlainClick2.rows.Beta
        const a = out.afterPlainClick2.rows.Alpha
        const fl = Math.round((b.rect.left + parseFloat(b.beforeLeft)) * d)
        out.pixB2 = {
          xs: [fl - 2, fl - 1],
          formerCursor: cols(s, Math.round((b.rect.top + 12) * d), [fl - 2, fl - 1]),
          control: cols(s, Math.round((a.rect.top + 12) * d), [fl - 2, fl - 1]),
        }
      }

      // ---- C: the fill's right edge, overflowing then not ---------------
      const edgeOf = async (label) => {
        const sn = await snap(['Delta'])
        const r = sn.rows.Delta
        const s = await shot()
        const d = sn.dpr
        const y = Math.round((r.rect.top + 12) * d)
        const x0 = Math.round((r.rect.right - 60) * d)
        out[label] = {
          snap: sn,
          nav: await js('window.__RING_PROBE__.navW()'),
          layoutFillRight: r.rect.right - parseFloat(r.beforeRight),
          pixelFillRight: fillEdge(s, y, x0),
          dpr: d,
        }
      }
      await edgeOf('overflowing')
      await click('Z')
      await sleep(400)
      await edgeOf('notOverflowing')

      // ---- D: the ring's top edge when the row ABOVE is LATER in the DOM --
      /* Rows are pooled as pool[v % poolSize], so the row visually above the
         cursor comes later in the DOM exactly when the cursor sits on slot 0
         -- and then that row's own background (the indent guide) paints over
         the ring's top 2px unless the cursor row is lifted (z-index).  Legs
         A-C never reach that slot.  Re-open Z, then ArrowDown until it is. */
      await click('Z')
      await sleep(400)
      await click('Delta')
      const wrapState = () => js(
        '(() => {' +
        ' const sz = document.querySelector(".tree-scroller .sz");' +
        ' const kids = Array.from(sz.children);' +
        ' const cur = kids.find((e) => e.classList.contains("c") && !e.hidden);' +
        ' if (!cur) return null;' +
        ' const ty = (e) => { const m = /translateY\\(([-0-9.]+)px\\)/.exec(e.style.transform || ""); return m ? parseFloat(m[1]) : NaN };' +
        ' const pitch = cur.getBoundingClientRect().height;' +
        ' const above = kids.find((e) => !e.hidden && Math.abs(ty(e) - (ty(cur) - pitch)) < 0.5);' +
        ' return { name: cur.textContent.trim(), curIdx: kids.indexOf(cur), aboveIdx: above ? kids.indexOf(above) : -1,' +
        '   curDepth: Number(cur.getAttribute("data-d")), aboveDepth: above ? Number(above.getAttribute("data-d")) : -1 };' +
        '})()')
      let wrap = null
      for (let i = 0; i < 90; i++) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Down', modifiers: [] })
        await sleep(30)
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Down', modifiers: [] })
        await sleep(60)
        const w = await wrapState()
        if (w && w.aboveIdx > w.curIdx && w.curDepth >= 1 && w.aboveDepth >= 1) { wrap = w; break }
      }
      out.zwrap = { found: wrap !== null, ...(wrap || {}) }
      if (wrap) {
        const sn = await snap([wrap.name])
        const r = sn.rows[wrap.name]
        const s = await shot()
        const d = sn.dpr
        const fl = Math.round((r.rect.left + parseFloat(r.beforeLeft)) * d)
        const top = Math.round(r.rect.top * d)
        const xs = [Math.round(24 * d), fl + Math.round(60 * d)]   // the guide column, a plain column
        out.zwrap.dpr = d
        out.zwrap.kbdFocus = sn.kbdFocus
        out.zwrap.beforeShadow = r.beforeShadow
        out.zwrap.xs = xs
        out.zwrap.above1 = cols(s, top - 1, xs)
        out.zwrap.above2 = cols(s, top - 2, xs)
      }
    } catch (e) {
      out.error = String(e && e.stack || e)
    }
    console.log('TREE_RING ' + JSON.stringify(out))
    app.exit(0)
  }, 1500)
}
