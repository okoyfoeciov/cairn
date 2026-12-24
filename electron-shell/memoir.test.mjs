/**
 * electron-shell/memoir.test.mjs — the two fixed tabs in the real engine.
 *
 * User features, 2026-09-15/16: a note tab and a fixed second tab named
 * `Memoir`, NEITHER closable. Since 2026-09-17 the second tab holds a journal
 * PAGE for vault-root `Memoir.md` (not a note in the editor); the sidebar
 * never shows the file. Inactive styling is Obsidian 1.13.7's own
 * `.workspace-tab-header`, transcribed in `src/styles/chrome.css` (read out
 * of the 1.13.7 asar).
 *
 * ===========================================================================
 * WHY AN ENGINE, AND NOT `tests/frontend`
 * ===========================================================================
 * `chrome-ui.test.mjs` already drives `createTabStrip` in the DOM shim (the
 * exactly-one-active invariant) and `tree.test.mjs` pins the hiding in the
 * virtualiser. What NEITHER can see:
 *
 *   · the lazy create reaching DISK (`createNote` through the real core);
 *   · the switch reaching the real page (vault read/create through the real
 *     core, the `#ed` HOST hidden, the page's textarea mounted —
 *     flush-first with abort on rejection — `main.ts`'s half);
 *   · the tree hiding the file once it EXISTS in a real snapshot cycle;
 *   · coming back to the note via the note tab's background click.
 *
 * The probe clicks both tabs with real MouseEvents and samples the strip, the
 * pane takeover and the painted tree rows at each stop. Headless offscreen
 * (`CAIRN_HEADLESS=1`); skipped with a reason where Electron is unavailable.
 */

import { strict as assert } from 'node:assert'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { decodePng } from '../tools/png.mjs'
import { launch as cdpLaunch, SKIP } from './cdp-drive.mjs'
import { runProbe } from './run-probe.mjs'

let cached = null
const probe = async () => (cached ??= await runProbe({
  tag: 'MEMOIR',
  env: {
    CAIRN_MEMOIR_PROBE: '1',
    CAIRN_PIXELTEST_EXPANDED: 'Agent',
    CAIRN_PIXELTEST_NOTE: 'Agent/Memory.md',
  },
  files: { 'Agent/Memory.md': 'a memoir probe note\n' },
  // The live leg bills one Cerebras turn and waits up to 2m for its cards.
  timeoutMs: process.env.CAIRN_MEMOIR_LIVE === '1' ? 240_000 : 90_000,
  beforeCleanup(vault, d) {
    try { d.onDisk = readFileSync(join(vault, 'Memoir.md'), 'utf8') } catch { d.onDisk = null }
  },
}))

test('Memoir — two tabs, memoir visible beside the open note, exactly one active', {
  skip: SKIP,
}, async () => {
  const d = await probe()
  assert.equal(d.error, undefined, 'probe error: ' + JSON.stringify(d.error))

  assert.equal(d.before.tabs, 2, 'the strip does not hold two tabs')
  assert.equal(d.before.noteHidden, false)
  assert.equal(d.before.memoirHidden, false, 'the memoir tab is hidden with a vault open')
  assert.equal(d.before.noteActive, true)
  assert.equal(d.before.memoirActive, false)
  assert.equal(d.before.noteLabel, 'Memory')
  assert.equal(d.before.memoirLabel, 'Memoir', 'the fixed tab lost its label')
  assert.equal(d.before.title, 'Memory')
  // THE SEPARATION, AS GEOMETRY.  The inner pill sits 3px inside the slot on
  // each side (Obsidian's mod-root header padding), so a hovered pill never
  // touches the active tab — strip background shows between them.  A whole-tab
  // hover fill would read 0 here and touch edge to edge.
  assert.equal(d.before.noteInsetL, 3, 'the note tab lost its inner pill')
  assert.equal(d.before.memoirInsetL, 3, 'the memoir tab lost its inner pill')
  // THE PILL RADIUS, PLATFORM-SCOPED like Obsidian's own `--tab-radius`:
  // 4px off macOS, 8px on it — never the active tab's 6px.  Asserted computed
  // because a right-present-outranked rule fails in total silence (§0.24.5).
  assert.equal(d.before.pillRadius, d.before.os === 'macos' ? '8px' : '4px',
    'the hover pill wears the wrong platform radius (os=' + d.before.os + ')')
})

test('Memoir — selecting it lazily creates Memoir.md and shows the page', {
  skip: SKIP,
}, async () => {
  const d = await probe()

  assert.equal(d.onMemoir.memoirActive, true, 'clicking the memoir tab did not activate it')
  assert.equal(d.onMemoir.noteActive, false, 'both tabs are active — G9 would read either')
  // THE TAKEOVER: the page's host is visible, the #ed HOST is computed-hidden
  // (not merely emptied), and the journal textarea is mounted.
  assert.equal(d.onMemoir.memoirVisible, true, 'the memoir page did not show')
  assert.equal(d.onMemoir.edHidden, true, 'the editor host is still laid out beside the page')
  assert.equal(d.onMemoir.mmEditor, true, 'the journal textarea is not mounted')
  assert.equal(d.onMemoir.mmFocused, true, 'selecting the tab did not put the caret in the text')
  assert.equal(d.onMemoir.checkFont, '13px',
    'the verbs lost their 13px: ' + JSON.stringify(d.onMemoir.checkFont))
  // THE NOTE ALIGNMENT: the journal's first glyph column is the note's —
  // the frame spends the live scroller's own left padding, not a constant.
  assert.equal(d.onMemoir.mmFramePadL, d.onMemoir.cmPadL,
    'memoir frame padding ' + d.onMemoir.mmFramePadL + ' != editor ' + d.onMemoir.cmPadL)
  assert.equal(d.onMemoir.mmSize, '16px',
    'the journal is not the note size: ' + JSON.stringify(d.onMemoir.mmSize))
  assert.ok(/sans-serif/.test(d.onMemoir.mmFont || '') && !/Georgia|Palatino/.test(d.onMemoir.mmFont || ''),
    'the journal is not the note face: ' + JSON.stringify(d.onMemoir.mmFont))
  assert.ok(!d.onMemoir.treeRows.includes('Memoir'),
    'Memoir.md draws a sidebar row: ' + JSON.stringify(d.onMemoir.treeRows))
  assert.ok(d.onMemoir.treeRows.includes('Memory'), 'the note row went missing under memoir')

  // THE LAZY CREATE, ON DISK.  Nothing on the vault-open path writes; the
  // first select is what creates the file, empty — or holding the live leg's
  // typed sentence when that leg ran in the same shared probe run (its
  // content is asserted exactly by the live test below).
  assert.notEqual(d.onDisk, null, 'selecting the memoir tab created no file')
  assert.equal(d.onDisk, d.live ? 'Yesterday I go to office at morning.' : '')
})

test('Memoir — selecting a tree note leaves the page for the note viewer', { skip: SKIP }, async () => {
  const d = await probe()

  assert.ok(d.treeNote, 'the Memory tree row is missing from the sidebar')
  assert.equal(d.treeNote.memoirVisible, false, 'selecting a tree note kept the Memoir page on screen')
  assert.equal(d.treeNote.edHidden, false, 'the editor did not come back on a tree select')
  assert.equal(d.treeNote.noteActive, true, 'the strip did not follow a tree select back to the note')
  assert.equal(d.treeNote.memoirActive, false, 'both tabs are active after a tree select')
  assert.equal(d.treeNote.title, 'Memory', 'the tree select did not open the note')
})

test('Memoir — the note tab brings the note back and hides the page', { skip: SKIP }, async () => {
  const d = await probe()

  assert.equal(d.backOnNote.noteActive, true, 'clicking the note tab did not switch back')
  assert.equal(d.backOnNote.memoirActive, false)
  assert.equal(d.backOnNote.memoirVisible, false, 'the memoir page stayed visible over the note')
  assert.equal(d.backOnNote.edHidden, false, 'the editor host did not come back')
  assert.equal(d.backOnNote.title, 'Memory', 'the note tab forgot its note across a memoir visit')
})

// THE LIVE LEG (gated: it bills one Cerebras turn through ai-service, so it
// runs only with CAIRN_MEMOIR_LIVE=1). What it proves end to end, in the real
// engine: typing in the page autosaves through the real core (proved from
// DISK, not the DOM), and Check reaches ai-service over localhost and renders
// issue cards back into the drawer.
test('Memoir — typing autosaves to disk and Check returns issues', {
  skip: SKIP || (process.env.CAIRN_MEMOIR_LIVE === '1'
    ? false
    : 'live LLM turn not requested (CAIRN_MEMOIR_LIVE=1 to run it)'),
}, async () => {
  const d = await probe()
  assert.equal(d.live && d.live.error, undefined, 'live leg error: ' + JSON.stringify(d.live))
  assert.equal(d.live.saved, true, 'typing never reached the Saved status')
  assert.equal(d.onDisk, 'Yesterday I go to office at morning.', 'the typed sentence is not on disk')
  assert.ok((d.live.issues | 0) >= 2, 'expected issues, got: ' + JSON.stringify(d.live))
  assert.match(d.live.reason || '', /tense|preposition|article/,
    'first issue reason is not the known error: ' + JSON.stringify(d.live.reason))
  assert.equal(d.live.spin, 'mm-spin',
    'the ink ring carries no running animation: ' + JSON.stringify(d.live.spin))
  assert.equal(d.live.sawSpinner, false,
    'the Check button showed a spinner (removed 2026-09-18)')
})

/* ── THE CHECKING STATE AND THE TWO BARS, OVER CDP ─────────────────────────
 * Three memoir.css traps that read right in the sheet and were dead in the
 * engine (memoir-css.test.mjs pins the text): a reduced-motion override that
 * lost to its own exemption on source order, shimmer delays that the
 * `animation` shorthands reset to 0s, and 9px bar rules switched off by an
 * inherited `scrollbar-color`.  The env probe above cannot emulate a media
 * feature or photograph a bar, so these legs drive the page over the
 * DevTools protocol.  `window.fetch` is stubbed for ai-service's origin before
 * Check is pressed: the checking state stays up while the stub is pending,
 * the stub's answer fills the drawer, and nothing reaches a billed route.
 * The answer opens with SAMPLE, so the same run also reads how a
 * `not_general_american` card paints beside two error cards. */

const ISSUES = 24
// ai-service's tenth category is a British or regional form: correct English,
// only not General American, so its card must not read as an error.
const SAMPLE = [
  { category: 'spelling', original: 'recieve', suggestion: 'receive', reason: 'misspelled' },
  { category: 'not_general_american', original: 'colour', suggestion: 'color', reason: 'British: General American drops the u' },
  { category: 'grammar', original: 'go', suggestion: 'went', reason: 'past tense' },
]

async function runBars() {
  const app = await cdpLaunch({ files: { 'Agent/Memory.md': 'a memoir probe note\n' }, note: 'Agent/Memory.md' })
  try {
    const { send, evaluate, frames } = app
    const until = async (what, expr, ms = 10_000) => {
      const t0 = Date.now()
      for (;;) {
        if (await evaluate(expr)) return
        if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what + '\n' + app.stderr())
        await new Promise((r) => setTimeout(r, 50))
      }
    }

    await evaluate(`(() => {
      const real = window.fetch
      window.__mm = { calls: [], release: null }
      window.fetch = (url, init) => {
        if (!String(url).startsWith('http://127.0.0.1:8770/')) return real(url, init)
        window.__mm.calls.push(String(url))
        return new Promise((resolve) => { window.__mm.release = resolve })
      }
      return 1
    })()`)
    // The page the way a user reaches it: the memoir tab, then Check.
    await evaluate(`(() => {
      const tab = document.querySelector('.tab-strip [data-tab="memoir"]')
      for (const type of ['mousedown', 'mouseup', 'click']) {
        tab.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
      }
      return 1
    })()`)
    await until('the Memoir page to load', `(() => {
      const m = document.getElementById('memoir'), e = document.getElementById('mm-editor')
      return !!(m && !m.hidden && e && !e.readOnly)
    })()`)
    await evaluate(`(() => {
      document.getElementById('mm-editor').value = 'Yesterday I go to office at morning.'
      document.getElementById('mm-checkBtn').click()
      return 1
    })()`)
    await until('the checking animation', `!!document.querySelector('#mm-checkPanel .mm-checking .mm-ink-ring')`)

    const motion = async (value) => {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
      await frames()
      return evaluate(`(() => {
        const name = (e) => e ? getComputedStyle(e).animationName : null
        const lines = document.querySelectorAll('#memoir .mm-lines span')
        return {
          reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
          ring: name(document.querySelector('#memoir .mm-ink-ring')),
          dot: name(document.querySelector('#memoir .mm-ink-dot')),
          lines: Array.from(lines, name),
          delays: Array.from(lines, (e) => getComputedStyle(e).animationDelay),
        }
      })()`)
    }
    const normal = await motion('no-preference')
    const reduced = await motion('reduce')
    await send('Emulation.setEmulatedMedia', { features: [] })

    // The stub's answer: SAMPLE, then enough cards to overflow the drawer.
    await evaluate(`(() => {
      const sample = ${JSON.stringify(SAMPLE)}
      const issues = Array.from({ length: ${ISSUES} }, (_, i) => sample[i] ??
        ({ category: 'grammar', original: 'go', suggestion: 'went', reason: 'past tense' }))
      window.__mm.release(new Response(JSON.stringify({ issues }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }))
      return 1
    })()`)
    await until('the issue cards', `document.querySelectorAll('#mm-checkPanel .mm-issue').length === ${ISSUES}`)
    await frames()

    // SAMPLE's cards as painted.  `innerText` applies `text-transform`; the
    // expected colours are the page's own tokens, resolved in a probe span.
    const cards = await evaluate(`(() => {
      const host = document.getElementById('memoir')
      const resolve = (prop, value) => {
        const s = document.createElement('span')
        s.style[prop] = value
        host.appendChild(s)
        const v = getComputedStyle(s)[prop]
        s.remove()
        return v
      }
      const tokens = {}
      for (const t of ['warning', 'error', 'accent']) {
        tokens[t] = resolve('color', 'var(--text-' + t + ')')
        tokens[t + 'Wash'] = resolve('backgroundColor', 'color-mix(in srgb, var(--text-' + t + ') 12%, transparent)')
      }
      const read = Array.from(document.querySelectorAll('#mm-checkPanel .mm-issue'))
        .slice(0, ${SAMPLE.length})
        .map((card) => {
          const pill = card.querySelector('.mm-issue-cat')
          const orig = card.querySelector('.mm-orig')
          const p = getComputedStyle(pill)
          const o = getComputedStyle(orig)
          return {
            label: pill.innerText, color: p.color, transform: p.textTransform,
            strike: o.textDecorationLine, wash: o.backgroundColor,
          }
        })
      return { tokens, read }
    })()`)

    // The width the bar takes out of the box: everything offsetWidth holds
    // that clientWidth does not, less the borders.
    const bar = (sel) => evaluate(`(() => {
      const e = document.querySelector(${JSON.stringify(sel)})
      const cs = getComputedStyle(e)
      const r = e.getBoundingClientRect()
      return {
        reserved: e.offsetWidth - e.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth),
        scrollHeight: e.scrollHeight, clientHeight: e.clientHeight,
        top: r.top, right: r.right, dpr: devicePixelRatio,
      }
    })()`)
    // A box's bar, photographed at scrollTop 0: the thumb starts at the
    // track's top.  Columns in CSS px from the box's right edge R: the bar is
    // [R-9, R), its first two columns are the thumb's inset, R-4.5 is the
    // thumb itself, and R-12.5 is the scroller's own ground.
    const shoot = async (box) => {
      const clip = { x: box.right - 32, y: box.top, width: 32, height: 64, scale: 1 }
      const shot = await send('Page.captureScreenshot', { format: 'png', clip })
      const png = decodePng(Buffer.from(shot.data, 'base64'))
      const px = (dx, y) => {
        const x = Math.floor((box.right - dx - clip.x) * (png.width / clip.width))
        const yy = Math.floor((y - clip.y) * (png.height / clip.height))
        const i = (yy * png.width + x) * 4
        return Array.from(png.data.subarray(i, i + 3))
      }
      const y = box.top + 32
      return {
        thumbEstimate: box.clientHeight * box.clientHeight / box.scrollHeight,
        ground: px(12.5, y), inset1: px(8.5, y), inset2: px(7.5, y), thumb: px(4.5, y),
      }
    }
    const drawer = await bar('#mm-checkPanel .mm-scroll')
    const drawerPixels = await shoot(drawer)

    // The journal textarea, overflowing, on the page's own ground.  120 lines
    // keep its thumb taller than the 32px the sample sits down.
    await evaluate(`(() => {
      document.querySelector('#mm-checkPanel .mm-close').click()
      const e = document.getElementById('mm-editor')
      e.value = Array.from({ length: 120 }, (_, i) => 'line ' + i).join('\\n')
      e.scrollTop = 0
      return 1
    })()`)
    await frames()
    const editor = await bar('#mm-editor')
    const editorPixels = await shoot(editor)
    const calls = await evaluate('window.__mm.calls.slice()')
    return { normal, reduced, drawer, editor, pixels: { drawer: drawerPixels, editor: editorPixels }, calls, cards }
  } finally {
    await app.close()
  }
}

let barsCached = null
const bars = async () => (barsCached ??= await runBars())

test('Memoir — reduced motion stops the checking animation, which otherwise runs', { skip: SKIP }, async () => {
  const b = await bars()
  assert.deepEqual(b.calls, ['http://127.0.0.1:8770/api/memoir/check'], 'Check did not go through the stub once')
  const { delays: _n, ...normal } = b.normal
  const { delays: _r, ...reduced } = b.reduced
  assert.deepEqual(normal, {
    reduce: false, ring: 'mm-spin', dot: 'mm-pulse', lines: ['mm-shimmer', 'mm-shimmer', 'mm-shimmer'],
  }, 'the fourth exemption does not run the checking animation')
  assert.deepEqual(reduced, {
    reduce: true, ring: 'none', dot: 'none', lines: ['none', 'none', 'none'],
  }, 'prefers-reduced-motion: reduce leaves the checking animation running')
})

// The delay rules outrank the reduced-motion override on specificity, so
// this also proves the override still stops all three lines.
test('Memoir — the shimmer lines pulse in a stagger, not together', { skip: SKIP }, async () => {
  const b = await bars()
  assert.deepEqual(b.normal.delays, ['0s', '0.15s', '0.3s'],
    'an animation shorthand reset the shimmer delays: ' + JSON.stringify(b.normal))
  assert.deepEqual(b.reduced.lines, ['none', 'none', 'none'],
    'prefers-reduced-motion: reduce leaves the shimmer lines running: ' + JSON.stringify(b.reduced))
})

test('Memoir — the journal and the check drawer reserve the 9px bar, not Chromium\'s 15px', { skip: SKIP }, async (t) => {
  const b = await bars()
  for (const [name, m] of [['textarea#mm-editor', b.editor], ['the drawer\'s .mm-scroll', b.drawer]]) {
    assert.ok(m.scrollHeight > m.clientHeight, `${name} does not overflow, so it shows no bar: ${JSON.stringify(m)}`)
    t.diagnostic(`dpr ${m.dpr}: ${name} reserves ${m.reserved} CSS px`)
    // The bar is floor(9 × dpr) device px, and offsetWidth/clientWidth are
    // whole CSS px: the drawer's box is fractional at dpr 1.5 and 1.75, so its
    // correct bar reads 8 there (the journal's reads 9).  Chromium's own
    // bar reads 15, outside the band.  `scrollbar-width: thin` reads 10,
    // inside it; the thumb-inset legs below catch that one.
    assert.ok(Math.abs(m.reserved - 9) <= 1,
      `${name} reserves ${m.reserved} CSS px for its bar at dpr ${m.dpr}, not 9 (±1 for device-pixel snapping)`)
  }
})

/** The thumb's 2px inset is a transparent border: both inset columns must be
 *  the scroller's own ground, whichever ground that is. */
function insetShowsGround(name, p, box) {
  assert.ok(p.thumbEstimate > 48, `${name}: the thumb is too short to sample 32px down: ${JSON.stringify(p)}`)
  const at = ` (dpr ${box.dpr}): ${JSON.stringify(p)}`
  assert.deepEqual(p.inset1, p.ground, `${name}: the thumb inset is not its ground` + at)
  assert.deepEqual(p.inset2, p.ground, `${name}: the thumb inset is not its ground` + at)
  assert.notDeepEqual(p.thumb, p.ground, `${name}: no thumb painted at the bar's centre` + at)
}

test('Memoir — the drawer\'s thumb inset shows the drawer\'s own ground', { skip: SKIP }, async () => {
  const b = await bars()
  insetShowsGround('the drawer (--bg-secondary)', b.pixels.drawer, b.drawer)
})

test('Memoir — the journal\'s thumb inset shows the page\'s own ground', { skip: SKIP }, async () => {
  const b = await bars()
  // Two different grounds, or an inset painted in either one would pass both.
  assert.notDeepEqual(b.pixels.editor.ground, b.pixels.drawer.ground,
    'the page and the drawer share a ground colour: ' + JSON.stringify(b.pixels))
  insetShowsGround('textarea#mm-editor (--bg-primary)', b.pixels.editor, b.editor)
})

test('Memoir — a not_general_american card is amber and unstruck; the error cards beside it are not', { skip: SKIP }, async () => {
  const { cards: { tokens, read } } = await bars()
  const at = ': ' + JSON.stringify({ tokens, read })
  const [spelling, nga, grammar] = read
  assert.equal(nga.label, 'not General American', 'the pill does not say so in words' + at)
  assert.equal(nga.transform, 'none', 'the pill is set in capitals' + at)
  assert.equal(nga.color, tokens.warning, 'the pill is not amber' + at)
  assert.equal(nga.strike, 'none', 'the original is struck through like an error' + at)
  assert.equal(nga.wash, tokens.warningWash, 'the original is not on an amber wash' + at)
  // The controls keep the error look.
  assert.deepEqual(spelling, {
    label: 'SPELLING', color: tokens.error, transform: 'uppercase', strike: 'line-through', wash: tokens.errorWash,
  }, 'the spelling card changed' + at)
  assert.deepEqual(grammar, {
    label: 'GRAMMAR', color: tokens.accent, transform: 'uppercase', strike: 'line-through', wash: tokens.errorWash,
  }, 'the grammar card changed' + at)
})

/* ── THE JOURNAL SAVES ITSELF ───────────────────────────────────────────────
 * What the page does about it is tests/frontend/memoir-saves.test.mjs.  Here: the
 * engine's own timers and `performance.now()`, the real core, and a disk that
 * refuses for a while.  No AI call. */
test('Memoir — typing reaches the disk by itself, without a pause and after a refused save', { skip: SKIP }, async () => {
  const app = await cdpLaunch({ files: { 'Note.md': 'note\n', 'Memoir.md': 'day one\n' }, note: 'Note.md' })
  try {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const disk = () => readFileSync(join(app.vault, 'Memoir.md'), 'utf8')
    const type = (text) => app.evaluate(`(() => {
      const e = document.getElementById('mm-editor')
      e.setRangeText(${JSON.stringify(text)}, e.value.length, e.value.length, 'end')
      e.dispatchEvent(new Event('input', { bubbles: true }))
      return 1
    })()`)
    /** Milliseconds until the disk has it, or null. */
    const onDisk = async (text, ms) => {
      for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(20)) if (disk().includes(text)) return Date.now() - t0
      return null
    }
    await app.evaluate(`(document.querySelector('.tab-strip [data-tab="memoir"]').click(), 1)`)
    for (let i = 0; !(await app.evaluate(`!document.getElementById('mm-editor')?.readOnly`)); i++) {
      assert.ok(i < 100, 'the journal did not open')
      await sleep(50)
    }

    await type('pause ')
    assert.notEqual(await onDisk('pause ', 3_000), null, 'a pause did not save')

    // 5 s after the first key, plus the save and a slow computer.
    const t0 = Date.now()
    let at = null
    for (let n = 0; at === null && Date.now() - t0 < 9_000; n++) {
      await type('k' + n + ' ')
      await sleep(250)
      if (disk().includes('k0 ')) at = Date.now() - t0
    }
    assert.ok(at !== null && at >= 3_000 && at < 7_500, 'typing without a pause was on the disk after ' + at + ' ms')

    chmodSync(app.vault, 0o555)
    try {
      await type('refused ')
      assert.equal(await onDisk('refused ', 2_000), null, 'fixture: the folder still took the save')
    } finally {
      chmodSync(app.vault, 0o755)
    }
    assert.notEqual(await onDisk('refused ', 8_000), null, 'the save was not tried again without a key')
  } finally {
    await app.close()
  }
})
