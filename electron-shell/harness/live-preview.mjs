import { app } from 'electron'

/* §5.4.4's live preview end to end, for `live-preview.test.mjs`. Inert unless
   asked for, and it REPORTS rather than asserting.

   WHY A CHILD PROCESS, when `livepreview.test.mjs` already tests the
   decorator with no DOM: because the decorator is not the thing that can be
   wrong here. Everything below the widget was already covered — what is not
   is whether a real `mousedown` on a real `<input>` inside a real
   `contenteditable` reaches `view.posAtDOM`, produces a `changes`, survives
   `ignoreEvent`, and comes back as a REBUILT widget with the other state. A
   unit test on either end passes throughout, which is exactly the shape §0.5
   E7's seam bug had. The probe adds nothing to the path: the event is real,
   the handler is the shipped one, and what it reads back is the DOM. */
export async function afterLoad({ win }) {
  const settle = (ms) => new Promise((r) => setTimeout(r, ms))
  await settle(1500)
  /* TWO rAFs before every read, not a bare settle. Reading `textContent`
     mid-update is not deterministic: the first attempt at this probe saw
     ` an open task` after the click and `an open task` before it, in the same
     run, purely because the initial render had not finished placing the text
     node after the widget. Waiting for a presented frame removes the race
     instead of letting the assertion absorb it. */
  const read = () => win.webContents.executeJavaScript(`
    new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done((() => {
      const box = document.querySelector('.nc-task input')
      const line = box && box.closest('.cm-line')
      /* THE FONT REFERENCES (2026-09-13) -- a box laid out by this engine at
         this scale, in the computed font of refSrc, and NOT the element under
         test. Two assertions below depend on the font the stack lands on
         and so cannot be literals: the continuation span is two SPACE
         ADVANCES plus 16px, and the th's min-width is 6ch of its own face.
         The span's reference font comes from .cm-content, never from the
         span: a reference that copied the span's letter-spacing would move
         with the defect and the assertion could not fail (the same rule and
         the same mutation as CAIRN_INDENT_PROBE's). The th's comes from the
         th, because 6ch is defined against the th's own font -- what is under
         test there is the min-width, not the face. Body-level, hidden,
         removed before the report; nothing enters .cm-content, where CM6's
         DOM observer would read it as typing.
         NO BACKTICKS IN HERE (S0.24.10). */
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
      return {
        tasks: document.querySelectorAll('.nc-task input').length,
        dataTask: box ? box.getAttribute('data-task') : null,
        checked: box ? box.checked : null,
        /* app.css:14147 -- a TICKED task line is struck through and muted.
           Read as COMPUTED style off the real line, never as the presence of
           a rule: this project has now shipped four declarations that were
           correct, present and outranked (S0.45 E93's caret is the clearest),
           and both of these tokens sat in tokens.css with nothing consuming
           them.  Every task line in the fixture is reported with its own
           state, so an OPEN line that started getting struck arrives here as
           a wrong row rather than as silence.
           NO BACKTICKS IN HERE (S0.24.10). */
        taskLines: Array.from(document.querySelectorAll('.cm-content .nc-li')).filter(
          (e) => e.querySelector('.nc-task')
        ).map((e) => {
          const cs9 = getComputedStyle(e)
          const inp = e.querySelector('.nc-task input')
          return { cls: e.className, checked: inp ? inp.checked : null,
                   decoration: cs9.textDecorationLine, color: cs9.color,
                   text: e.textContent }
        }),
        bullets: document.querySelectorAll('.nc-bullet').length,
        strong: document.querySelectorAll('.nc-strong').length,
        quoteRules: document.querySelectorAll('.nc-quote').length,
        rules: document.querySelectorAll('.nc-hr-rule').length,
        /* S0.35 E81 + S0.51 E99 -- EVERY leading-indent group in the
           document, with its own class.  It reports all of them, not just the
           padded one, so a nested ITEM that wrongly took a continuation's 1em
           arrives here as an extra row rather than as silence.
           NO BACKTICKS IN HERE (S0.24.10). */
        contIndents: Array.from(document.querySelectorAll('.cm-content .nc-indent, .cm-content .nc-indent-sp')).map((e) => {
          const cs6 = getComputedStyle(e)
          const line = e.closest('.cm-line'), lc = getComputedStyle(line)
          return { w: +e.getBoundingClientRect().width.toFixed(3),
                   cls: e.className,
                   pad: cs6.paddingInlineStart, display: cs6.display,
                   ws: cs6.whiteSpace, text: JSON.stringify(e.textContent),
                   lineCls: line.className,
                   linePadTop: lc.paddingTop, linePadBottom: lc.paddingBottom }
        }),
        /* The reference runs for contIndents' width: n spaces in
           .cm-content's font, snapped by this engine at this scale. See
           FONT_PROPS above for why the source is .cm-content. */
        fontRef: (() => {
          const refSrc = document.querySelector('.cm-content')
          if (!refSrc) return null
          return {
            dpr: window.devicePixelRatio,
            spaceRun: [0, 1, 2, 3, 4].map((n) => +refBox(refSrc, '', ' '.repeat(n)).w.toFixed(3)),
            spaceAdvance: +(refBox(refSrc, '', ' '.repeat(64)).w / 64).toFixed(4),
          }
        })(),
        /* S0.36 E83 -- the two link kinds, styled by the REAL sheet.  What a
           unit test cannot see: whether the marks survived the engine, and
           whether the brackets are gone from what a reader sees.  NO
           BACKTICKS IN HERE (S0.24.10). */
        links: Array.from(document.querySelectorAll('.cm-content .nc-url, .cm-content .nc-ilink'))
          .map((e) => {
            const c8 = getComputedStyle(e)
            return { cls: e.className, text: e.textContent, color: c8.color,
                     decoration: c8.textDecorationLine, cursor: c8.cursor,
                     wordBreak: c8.wordBreak,
                     lineText: e.closest('.cm-line').textContent }
          }),
        /* The ITEM line, for contrast: it keeps --list-spacing on BOTH sides. */
        itemLinePad: (() => {
          const l = document.querySelector('.cm-content .cm-line.nc-li:not(.nc-li-cont)')
          if (!l) return null
          const c7 = getComputedStyle(l)
          return { top: c7.paddingTop, bottom: c7.paddingBottom }
        })(),
        /* S0.31 E75 -- the hanging indent on a list line, per line, with the
           prefix that earned it. A token could not produce these: three list
           kinds, three different measured offsets. */
        indents: Array.from(document.querySelectorAll('.cm-content .cm-line')).map((e) => {
          const c4 = getComputedStyle(e)
          return { li: e.classList.contains('nc-li'), text: e.textContent.slice(0, 20),
                   textIndent: c4.textIndent, paddingInlineStart: c4.paddingInlineStart }
        }),
        /* S0.30 E73 -- the space ABOVE a heading, which Cairn had none of.
           Reported as computed padding AND as box tops, because the ruling is
           about a BOX: the user compared ink bands, which is the right way to
           see it and the wrong way to assert it (an ink band also moves when a
           font falls back). */
        /* S0.31.6 E76 -- the bullet's own box and its dot. text-indent
           INHERITS, and E75's negative indent on the line collapsed this
           inline-flex span to its padding until the companion rule landed.
           NO BACKTICKS IN HERE (S0.24.10); this is the THIRD time in one
           session that a quoted identifier in one of these comments ended the
           template literal and turned every launch into a silent 120s hang. */
        bullet: (() => {
          const b = document.querySelector('.cm-content .cm-line .nc-bullet')
          if (!b) return null
          const line = b.closest('.cm-line')
          const lr = line.getBoundingClientRect(), br = b.getBoundingClientRect()
          const af = getComputedStyle(b, '::after')
          const rg = document.createRange(); rg.selectNodeContents(b)
          return { x: +(br.left - lr.left).toFixed(3), w: +br.width.toFixed(3),
                   content: +rg.getBoundingClientRect().width.toFixed(3),
                   dotLeft: af.left, dotWidth: af.width,
                   textIndent: getComputedStyle(b).textIndent,
                   lineTextIndent: getComputedStyle(line).textIndent }
        })(),
        headings: Array.from(document.querySelectorAll('.cm-content .cm-line.nc-h')).map((el) => {
          const cs = getComputedStyle(el)
          const r = el.getBoundingClientRect()
          const prev = el.previousElementSibling
          return {
            cls: el.className,
            text: el.textContent,
            padTop: cs.paddingTop,
            padBottom: cs.paddingBottom,
            top: +r.top.toFixed(4),
            /* the blank-line case: Obsidian gives a heading separated from the
               heading above it by exactly one empty line NO top padding. */
            afterBlank: !!(prev && prev.classList.contains('cm-line') &&
                           prev.childElementCount === 1 &&
                           prev.firstElementChild.tagName === 'BR'),
          }
        }),
        props: Array.from(document.querySelectorAll('.metadata-property')).map((el) => ({
          // .value, not textContent: it is an input since the block became
          // editable, and an input's textContent is always empty.
          key: el.querySelector('.metadata-property-key-input').value,
          icon: (el.querySelector('.metadata-property-icon svg path') || {}).outerHTML || null,
          value: el.querySelector('.metadata-property-value').textContent,
          unknown: !!el.querySelector('.mod-unknown'),
        })),
        propsTitle: (document.querySelector('.metadata-properties-title') || {}).textContent || null,
        metrics: (() => {
          const span = document.querySelector('.metadata-property-icon')
          if (!span) return null
          const svg = span.querySelector('svg')
          const keyBox = span.parentElement
          const input = keyBox ? keyBox.querySelector('input') : null
          const cs = getComputedStyle(span)
          const bs = getComputedStyle(span, '::before')
          const R = (e) => { const r = e.getBoundingClientRect(); return [+r.width.toFixed(2), +r.height.toFixed(2)] }
          const X = (e) => +e.getBoundingClientRect().left.toFixed(2)
          const content = document.querySelector('.cm-content')
          const line = document.querySelector('.cm-line')
          return {
            span: R(span),
            spanMinWidth: cs.minWidth, spanFlex: cs.flex, spanShrink: cs.flexShrink,
            before: bs.width,
            svg: svg ? R(svg) : null,
            svgAttr: svg ? [svg.getAttribute('width'), svg.getAttribute('stroke-width')] : null,
            svgCss: svg ? getComputedStyle(svg).width : null,
            keyBox: keyBox ? R(keyBox) : null,
            input: input ? R(input) : null,
            inputFlex: input ? getComputedStyle(input).flex : null,
            inputMinWidth: input ? getComputedStyle(input).minWidth : null,
            // Absolute lefts, so the glyph's origin can be checked against the
            // TEXT COLUMN rather than against another box that might have
            // moved with it.
            xSpan: X(span), xSvg: svg ? X(svg) : null,
            xContent: content ? X(content) : null,
            xLine: line ? X(line) : null,
            xTitle: (() => { const t = document.querySelector('.nc-title'); return t ? X(t) : null })(),
            // Every font-size down the value chain, so a compounding em is
            // visible as a number rather than as "it looks smaller".
            // (NO BACKTICKS: this is inside a template literal.)
            fs: (() => {
              const pick = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).fontSize : null }
              return {
                container: pick('.metadata-container'),
                key: pick('.metadata-property-key'),
                keyInput: pick('.metadata-property-key-input'),
                value: pick('.metadata-property-value'),
                longtext: pick('.metadata-input-longtext'),
                unknown: pick('.mod-unknown'),
              }
            })(),
          }
        })(),
        iconColour: (() => {
          const g = document.querySelector('.metadata-property-icon')
          return g ? getComputedStyle(g).color : null
        })(),
        addButton: !!document.querySelector('.metadata-add-button'),
        fold: (() => {
          const el = document.querySelector('.metadata-properties-heading .collapse-indicator')
          if (!el) return null
          const svg = el.querySelector('svg')
          const cs = getComputedStyle(el)
          const ss = svg ? getComputedStyle(svg) : {}
          const row = document.querySelector('.metadata-property')
          return {
            opacity: cs.opacity,
            colour: ss.color || null,
            transform: ss.transform || null,
            w: svg ? svg.getAttribute('width') : null,
            stroke: svg ? svg.getAttribute('stroke-width') : null,
            collapsedOn: [
              document.querySelector('.metadata-container').classList.contains('is-collapsed'),
              document.querySelector('.metadata-properties-heading').classList.contains('is-collapsed'),
              el.classList.contains('is-collapsed'),
            ],
            rowShown: !!(row && row.getClientRects().length),
            propIconW: (() => {
              const g = document.querySelector('.metadata-property-icon svg')
              return g ? g.getAttribute('width') : null
            })(),
          }
        })(),
        firstLines: Array.from(document.querySelectorAll('.cm-line')).slice(0, 2).map((e) => e.textContent),
        /* S0.40 E87 -- the table WIDGET, and the style it is dressed in.  A
           block decoration CM6 refuses fails at RENDER time, not at build
           time, so its presence in the document is the receipt.  NO
           BACKTICKS IN HERE (S0.24.10). */
        tables: Array.from(document.querySelectorAll('.cm-content .nc-table')).map((t) => {
          const th = t.querySelector('th')
          const cs9 = getComputedStyle(th), ts = getComputedStyle(t)
          return {
            headers: Array.from(t.querySelectorAll('th')).map((e) => e.textContent),
            cells: Array.from(t.querySelectorAll('tbody td')).map((e) => e.textContent),
            code: t.querySelectorAll('.nc-code').length,
            align: Array.from(t.querySelectorAll('th')).map((e) => getComputedStyle(e).textAlign),
            collapse: ts.borderCollapse, lineHeight: ts.lineHeight,
            marginTop: ts.marginTop, marginBottom: ts.marginBottom,
            thPad: cs9.padding, thBorderW: parseFloat(cs9.borderTopWidth),
            thBorderColor: cs9.borderTopColor, dpr: window.devicePixelRatio,
            thWeight: cs9.fontWeight, thWhiteSpace: cs9.whiteSpace,
            thMinWidth: cs9.minWidth, thVerticalAlign: cs9.verticalAlign,
            /* ONE ch of the th's own face, RESOLVED -- a computed min-width
               of 1ch, not a 0 glyph laid out as text.  In this engine the
               resolved ch is not the 0 glyph's advance: on the Mac, ch is
               10.6614 against a canvas advance of 10.3516, 0.30px apart
               BEFORE any box exists or snaps (the box adds only 0.008). */
            thCh: refBox(th, 'min-width:1ch', '').minWidth,
            rawPipes: t.closest('.cm-content').textContent.indexOf('|---|') >= 0,
          }
        }),
        lineText: line ? line.textContent : null,
      }
    })()))))
  `)
  const before = await read()

  /* PHASE 1b -- DOES A CLICK LAND WHERE THE POINTER IS?
   *
   * CM6 picks the block for a coordinate out of its HEIGHT MAP
   * (`posAtCoords` -> `elementAtHeight`), and it fills that map with
   * `child.dom.getBoundingClientRect().height` -- a BORDER BOX, which
   * excludes margins.  So any CSS margin inside `.cm-content` is real to the
   * layout and invisible to CM6, the map runs short by exactly that margin,
   * and every click below it resolves to a position further down the
   * document than the pixel the user pointed at.
   *
   * Reported by the user 2026-09-10 ("I clicked, the caret jumps down 2
   * lines"), and the 2 lines were arithmetic: the inline title's 12.944px
   * plus the Properties block's 2rem, both `margin-block-end`, both
   * transcribed from Obsidian -- which pays no price for them because its
   * `.inline-title` and `.metadata-container` are siblings of
   * `.cm-contentContainer` inside `.cm-sizer` and CM6 never measures them.
   * Cairn draws both as block widgets INSIDE `.cm-content` (§5.4.2 X18), so
   * every heading margin cost another 9-10px on top.
   *
   * The comparison is CM6's answer against the ENGINE's own hit test at the
   * same point.  `caretRangeFromPoint` knows nothing about height maps: it
   * reads the boxes that were actually laid out, which is what the user
   * pointed at.  A drift of ONE pixel fails this, long before it is visible.
   * (NO BACKTICKS IN HERE -- this comment is inside a template literal.) */
  const hit = await win.webContents.executeJavaScript(`
    (() => {
      const content = document.querySelector('.cm-content')
      const view = window.__CM_VIEW__
      if (!content || !view) return { error: 'no view' }
      const scroller = document.querySelector('.cm-scroller')
      const sb = scroller.getBoundingClientRect()
      const points = []
      // SAMPLE THE MIDDLE OF EVERY VISIBLE PIECE OF TEXT, not a blind grid.
      // A grid also lands in the gaps BETWEEN blocks -- a heading's trailing
      // padding, a code block's radius -- where the two hit tests disagree by
      // convention rather than by error: CM6 gives the gap to the block that
      // owns it and the engine's caret hit test prefers the nearest text.
      // Neither is wrong and neither is what this measures.  A rect from a
      // Range over a text node is text, and only text.
      for (const line of document.querySelectorAll('.cm-line')) {
        const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
        let node
        while ((node = walk.nextNode())) {
          const r = document.createRange()
          r.selectNodeContents(node)
          for (const b of r.getClientRects()) {
            if (b.width < 8 || b.height < 4) continue
            if (b.top < sb.top + 2 || b.bottom > sb.bottom - 2) continue
            const x = b.left + Math.min(30, b.width / 2)
            const y = (b.top + b.bottom) / 2
            const hitRange = document.caretRangeFromPoint(x, y)
            if (!hitRange) continue
            const n = hitRange.startContainer
            const host = n.nodeType === 1 ? n : n.parentElement
            if (!host || !host.closest('.cm-line')) continue
            let dom = null
            try { dom = view.posAtDOM(n, hitRange.startOffset) } catch (e) { continue }
            const cm = view.posAtCoords({ x: x, y: y })
            if (typeof cm !== 'number' || typeof dom !== 'number') continue
            points.push({ y: Math.round(y - sb.top), dom: dom, cm: cm, t: node.data.slice(0, 16) })
          }
        }
      }
      return {
        points: points,
        mismatches: points.filter(function (p) { return p.dom !== p.cm }),
        docHeight: view.viewState.docHeight,
        // The two block widgets must be INSIDE the flow-root box, or their
        // Obsidian margins collapse straight out of the element CM6 measures.
        wrapped: {
          title: (function () { const t = document.querySelector('.nc-title'); return t && t.parentElement ? t.parentElement.className : null })(),
          metadata: (function () { const m = document.querySelector('.metadata-container'); return m && m.parentElement ? m.parentElement.className : null })(),
        },
        // The laid-out height of everything CM6 put in the content box,
        // margins included -- what the map is supposed to equal.
        laidOut: (function () {
          const kids = content.children
          if (!kids.length) return null
          const first = kids[0].getBoundingClientRect()
          const last = kids[kids.length - 1].getBoundingClientRect()
          return +(last.bottom - first.top).toFixed(4)
        })(),
      }
    })()
  `)

  await win.webContents.executeJavaScript(`
    (() => {
      const box = document.querySelector('.nc-task input')
      if (!box) return false
      box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
      return true
    })()
  `)
  await settle(400)
  const after = await read()
  // Phase three: fold the Properties block, and CATCH IT IN FLIGHT.
  //
  // Two things are being measured and only one of them survives to the
  // settled state.  The arrow is only its true colour while collapsed
  // (app.css:7285), so a probe that never folds measures the half that was
  // already right; and the fold ANIMATION exists only between the click and
  // 100ms later, so a probe that only reads the end state cannot tell a
  // transition from a class flip.  The mid-flight sample is what distinguishes
  // them, and it is the whole reason this phase is not one settle.
  //
  // The click and the first sample are ONE evaluation, so the 4ms of IPC
  // between them cannot eat the window.  NO BACKTICKS IN HERE -- this comment
  // is inside a template literal, and a stray one ends the string and takes
  // the whole main process down at load.
  const flight = await win.webContents.executeJavaScript(`
    (async () => {
      const h = document.querySelector('.metadata-properties-heading')
      const c = document.querySelector('.metadata-content')
      if (!h || !c) return null
      const rest = c.getBoundingClientRect().height
      for (const t of ['mousedown', 'mouseup', 'click']) {
        h.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0 }))
      }
      await new Promise((r) => setTimeout(r, 40))
      const cs = getComputedStyle(c)
      return {
        rest,
        // The COMPUTED transition, not the inline one.  base.css:51's blanket
        // kill is a stylesheet !important and outranks a normal inline style,
        // so the inline value read back perfectly while the computed one was
        // 0s -- reading the wrong one is what hid the defect.
        inline: c.getAttribute('style') || '',
        mid: c.getBoundingClientRect().height,
        duration: cs.transitionDuration,
        easing: cs.transitionTimingFunction,
        property: cs.transitionProperty,
        overflowY: cs.overflowY,
        display: cs.display,
      }
    })()
  `)
  // 100ms of transition + the 50ms watchdog + slack.
  await settle(600)
  const settled = await win.webContents.executeJavaScript(`
    (() => {
      const c = document.querySelector('.metadata-content')
      if (!c) return null
      const cs = getComputedStyle(c)
      return {
        display: cs.display,
        height: c.getBoundingClientRect().height,
        // Every inline style the animation set must be gone again, or the
        // next expand measures a wrapper that is already pinned to 0.
        inline: c.getAttribute('style') || '',
      }
    })()
  `)
  const collapsed = await read()

  /* Phases four onward: §5.4.5's EDITING, which writes to the note.  Every
     one reports the whole document, because the assertion that matters is not
     "the value changed" but "NOTHING ELSE DID" -- a one-line writer is only a
     one-line writer if the other lines are byte-identical afterwards.
     The CM6 view is reached by the same walk `verify-geometry.js` falls back
     to (`.cm-content.cmView.rootView.view`), so no `__PIXELTEST__` hook is
     needed. */
  const edit = await win.webContents.executeJavaScript(`
    (async () => {
      const step = (ms) => new Promise((r) => setTimeout(r, ms))
      // window.__CM_VIEW__ is the ONLY route to the view.  CM6 6.43 attaches
      // no cmView property to any DOM node, so the walk verify-geometry.js
      // advertised as a fallback could never have run; this probe therefore
      // requires CAIRN_PIXELTEST=1, which is what installs the hook.
      // (NO BACKTICKS IN HERE -- this comment is inside a template literal.)
      const view = () => window.__CM_VIEW__ || null
      const doc = () => { const v = view(); return v ? v.state.doc.toString() : null }
      const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
      const clickOn = (el) => {
        for (const t of ['mousedown', 'mouseup', 'click']) {
          el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0 }))
        }
      }
      const out = { start: doc() }

      // Unfold again, so the rows are on screen to edit.
      clickOn(document.querySelector('.metadata-properties-heading'))
      await step(250)

      // P4 -- the button adds a ROW and writes NOTHING.
      const add = document.querySelector('.metadata-add-button')
      out.hasAdd = !!add
      out.addLabel = add ? add.textContent : null
      out.addIcon = !!(add && add.querySelector('svg'))
      if (add) clickOn(add)
      await step(120)
      out.rowsAfterAdd = document.querySelectorAll('.metadata-property').length
      out.docAfterAdd = doc()
      out.focusedAfterAdd = document.activeElement ? document.activeElement.className : null

      // P4b -- the glyph of a NAMELESS row is dimmed (app.css:12432).  Read
      // the COMPUTED opacity, not the attribute alone: the attribute is only
      // a claim about the DOM and the dimming is the claim about the pixels.
      const lastIcon = () => {
        const rows = document.querySelectorAll('.metadata-property')
        const last = rows[rows.length - 1]
        return last ? last.querySelector('.metadata-property-icon') : null
      }
      const iconState = (ic) => (ic
        ? { aria: ic.getAttribute('aria-disabled'), opacity: getComputedStyle(ic).opacity }
        : null)
      out.iconOnNamelessRow = iconState(lastIcon())

      // P5 -- naming it is what writes.
      const fresh = document.querySelectorAll('.metadata-property-key-input')
      const box = fresh[fresh.length - 1]
      if (box) { box.value = 'status'; key(box, 'Enter') }
      await step(250)
      out.docAfterName = doc()
      out.iconOnNamedRow = iconState((() => {
        for (const r of document.querySelectorAll('.metadata-property')) {
          if (r.getAttribute('data-property-key') === 'status') return r.querySelector('.metadata-property-icon')
        }
        return null
      })())

      // P6 -- a value write must touch ONE line.
      const vals = document.querySelectorAll('.metadata-input-longtext')
      let target = null
      for (const v of vals) {
        const row = v.closest('.metadata-property')
        if (row && row.getAttribute('data-property-key') === 'status') target = v
      }
      if (target) { target.textContent = 'open'; key(target, 'Enter') }
      await step(250)
      out.docAfterValue = doc()

      // P7 -- renaming a key whose value is a BLOCK SEQUENCE must not orphan it.
      const keys = document.querySelectorAll('.metadata-property-key-input')
      let tagsKey = null
      for (const k of keys) if (k.value === 'tags') tagsKey = k
      if (tagsKey) { tagsKey.value = 'labels'; key(tagsKey, 'Enter') }
      await step(250)
      out.docAfterRename = doc()

      // P8 -- KNOWN-ISSUES PR-1.  A rename the writer REFUSES must not leave
      // the panel showing a name the file does not have.  The attempt is
      // 'NAME' against an existing 'name' on purpose: Obsidian's guard folds
      // case, so this proves the fold AND the refusal in one step, where a
      // lowercase attempt would only have proved the refusal.
      let statusKey = null
      for (const k of document.querySelectorAll('.metadata-property-key-input')) {
        if (k.value === 'status') statusKey = k
      }
      out.pr1 = null
      if (statusKey) {
        const docBefore = doc()
        statusKey.focus()
        out.pr1 = { docBefore, focused: document.activeElement === statusKey }
        statusKey.value = 'NAME'
        key(statusKey, 'Enter')
        await step(120)
        out.pr1.docAfterEnter = doc()
        out.pr1.valueAfterEnter = statusKey.value
        out.pr1.flashed = Array.from(document.querySelectorAll('.metadata-property.is-flashing'))
          .map((r) => ({
            key: r.getAttribute('data-property-key'),
            bg: getComputedStyle(r).backgroundColor,
            blend: getComputedStyle(r).mixBlendMode,
          }))
        // The revert is on BLUR, and THIS HARNESS CANNOT PRODUCE A REAL ONE.
        // Measured here, not assumed: CAIRN_HEADLESS renders offscreen, so
        // document.hasFocus() is FALSE, and in a document without focus
        // Chromium keeps the activeElement bookkeeping but delivers no focus
        // events at all -- statusKey.blur() fires nothing, and focusing a
        // sibling moves activeElement off it (measured true) while still
        // firing nothing.  So the event is dispatched, which runs the listener
        // under test through the real addEventListener path.  What is NOT
        // tested is Chromium's delivery of blur when focus leaves an input,
        // which is not something this app can get wrong.  Same family as
        // KNOWN-ISSUES LP-4 and §0.23 E45: an unfocused window is its own
        // state, and this probe's other 30 assertions need it (one of them
        // asserts that an UNFOCUSED editor reveals no markers), so the probe
        // stays unfocused and this step dispatches.
        out.pr1.hadRealFocus = document.hasFocus()
        statusKey.dispatchEvent(new FocusEvent('blur'))
        await step(200)
        out.pr1.docAfterBlur = doc()
        out.pr1.valueAfterBlur = statusKey.value
        out.pr1.rowsAfterBlur = document.querySelectorAll('.metadata-property').length
        // And the row must still be editable afterwards -- a refusal must not
        // latch the one-shot guard, or the user is locked out of the row.
        let again = null
        for (const k of document.querySelectorAll('.metadata-property-key-input')) {
          if (k.value === 'status') again = k
        }
        if (again) { again.focus(); again.value = 'state'; key(again, 'Enter') }
        await step(250)
        out.pr1.docAfterRetry = doc()
      }

      // P9 -- KNOWN-ISSUES PR-2.  Collapse the block, then make an edit that
      // changes the frontmatter TEXT, which is what eq() compares -- so the
      // widget is destroyed and rebuilt.  The fold must survive that.
      out.pr2 = null
      const head = document.querySelector('.metadata-properties-heading')
      if (head) {
        clickOn(head)
        await step(260)
        const boxEl = document.querySelector('.metadata-container')
        const contentEl = document.querySelector('.metadata-content')
        out.pr2 = {
          collapsedAfterClick: !!(boxEl && boxEl.classList.contains('is-collapsed')),
          displayAfterClick: contentEl ? getComputedStyle(contentEl).display : null,
        }
        // A MARK, so the test cannot pass vacuously: if the widget were NOT
        // rebuilt there would be nothing for the fold to survive, and the
        // whole row would be measuring nothing.
        if (boxEl) boxEl.setAttribute('data-probe-mark', '1')
        const v9 = view()
        const before9 = doc()
        const at = before9.indexOf('name: sink')
        if (v9 && at >= 0) {
          v9.dispatch({ changes: { from: at + 'name: sink'.length, insert: '2' } })
        }
        await step(300)
        const box2 = document.querySelector('.metadata-container')
        const content2 = document.querySelector('.metadata-content')
        out.pr2.docChanged = doc() !== before9
        out.pr2.widgetRebuilt = !!(box2 && !box2.hasAttribute('data-probe-mark'))
        out.pr2.collapsedAfterEdit = !!(box2 && box2.classList.contains('is-collapsed'))
        out.pr2.displayAfterEdit = content2 ? getComputedStyle(content2).display : null
      }
      return out
    })()
  `)

  console.log('LP_PROBE ' + JSON.stringify({ before, hit, after, collapsed, flight, settled, edit }))
  app.exit(0)
  return
}
