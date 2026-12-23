/**
 * electron-shell/page-cost.test.mjs -- what one key, one arrow key and one
 * wheel step cost the page in a note full of lists.
 *
 * COUNTS, NOT TIMES.  How long a frame takes depends on what else the machine
 * does; how many layouts it needs and how many elements it styles again do not.
 * Both come from Chromium's own trace.
 *
 * What it guards is the hanging indent (src/livepreview.ts): written as a plain
 * style change, it has CodeMirror redraw every list line on screen at the next
 * key, and read in the wrong order it costs a layout per line.  No picture shows
 * either; the hand does.
 *
 * Needs a display (offscreen, never shown), like every engine suite here.
 */

import { strict as assert } from 'node:assert'
import { after, before, describe, test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const WORDS = 'some words that go on until the line has to wrap '.repeat(4)
/** Every kind of prefix, a tab inside a list included. */
const NOTE = 'The first line.\n\n' + Array.from({ length: 600 }, (_, i) =>
  ['- ', '    - ', '\t- ', '1. ', '- [ ] ', '> - '][i % 6] + `line ${i} ` + WORDS).join('\n') + '\n'

/** A second connection to the page: the driver's own drops the trace events. */
async function tracer(app) {
  const page = (await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json())
    .find((t) => t.type === 'page' && /index\.html/.test(t.url))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let id = 0, events = [], complete = null
  const pending = new Map()
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id) }
    else if (m.method === 'Tracing.dataCollected') events.push(...m.params.value)
    else if (m.method === 'Tracing.tracingComplete') complete?.()
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, (m) => (m.error ? reject(new Error(method + ': ' + JSON.stringify(m.error))) : resolve(m.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })
  return {
    close: () => ws.close(),
    /** The layouts and the restyled elements while `what` runs. */
    async count(what) {
      events = []
      await send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' })
      await what()
      const done = new Promise((r) => { complete = r })
      await send('Tracing.end')
      await done
      const of = (name) => events.filter((e) => e.name === name && e.ph === 'X')
      return {
        // The trace did hear the page: a good step can need no layout at all.
        heard: of('EventDispatch').length,
        layouts: of('Layout').length,
        restyled: of('UpdateLayoutTree').reduce((n, e) => n + (e.args.elementCount ?? 0), 0),
      }
    },
  }
}

describe('the cost of one step in a note of lists', { skip: SKIP, timeout: 120_000 }, () => {
  const N = 12
  /** @type {any} */ let app
  /** @type {any} */ let trace
  before(async () => {
    app = await launch({ files: { 'lists.md': NOTE }, note: 'lists.md' })
    trace = await tracer(app)
    await app.evaluate(`(() => { const v = V(); v.dispatch({ selection: { anchor: v.state.doc.line(40).from + 60 }, scrollIntoView: true }); return 1 })()`)
    await sleep(500)
  })
  after(async () => {
    trace?.close()
    await app?.close()
  })

  /** Per step, over N steps with time for every frame each one causes. */
  const cost = async (step) => {
    await step(0)
    await sleep(200)
    const c = await trace.count(async () => {
      for (let i = 0; i < N; i++) {
        await step(i + 1)
        await app.frames()
        await sleep(60)
      }
    })
    assert.ok(c.heard >= N, `the trace holds ${c.heard} events of the page for ${N} steps`)
    return { layouts: +(c.layouts / N).toFixed(1), restyled: Math.round(c.restyled / N) }
  }
  const within = (got, layouts, restyled) => {
    assert.ok(got.layouts <= layouts && got.restyled <= restyled,
      `${JSON.stringify(got)} per step, allowed ${JSON.stringify({ layouts, restyled })}`)
  }

  test('the fixture: every line on screen has its indent', async () => {
    const got = await app.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.cm-line')].filter((e) => / wrap $/.test(e.textContent))
      return { some: rows.length > 20, bare: rows.filter((e) => !(parseFloat(e.style.textIndent) < 0)).length }
    })()`)
    assert.deepEqual(got, { some: true, bare: 0 })
  })

  test('one typed letter', async () => {
    within(await cost(() => app.key('a', 65, 'a')), 2, 60)
  })

  test('one arrow key', async () => {
    within(await cost((i) => (i % 2 ? app.key('ArrowLeft', 37) : app.key('ArrowRight', 39))), 1, 60)
  })

  test('one wheel step', async () => {
    const wheel = () => app.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 400, deltaX: 0, deltaY: 120 })
    within(await cost(wheel), 2, 150)
  })
})
