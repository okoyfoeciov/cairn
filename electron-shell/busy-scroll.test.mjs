/**
 * electron-shell/busy-scroll.test.mjs -- the note moves on while the page is busy.
 *
 * A note has no layer of its own (its letters would be drawn in another way), so
 * each step of a scroll is drawn anew.  Chromium can do that without the page, but
 * waits up to four refreshes for a page that is busy; `SMOOTH_FEATURES_OFF`
 * (confine.mjs) ends the wait.  An engine that no longer knows that name says
 * nothing: the scroll only stutters again.
 *
 * COUNTS, NOT TIMES, from Chromium's own trace: in how many of the pauses this
 * test makes the page take was the scrolled note drawn anew.
 */

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const NOTE = Array.from({ length: 900 }, (_, i) => `- line ${i} ` + 'some words that go on until the line has to wrap '.repeat(4)).join('\n') + '\n'
const PAUSES = 12
/** What Chromium's trace calls a new drawing without the page. */
const ANEW = 'ProxyImpl::ScheduledActionPerformImplSideInvalidation'

/** The trace of `what`, over a connection of its own: the driver's drops events. */
async function traced(app, what) {
  const page = (await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let id = 0, ended = null
  const events = [], answers = new Map()
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id) answers.get(m.id)?.(m)
    else if (m.method === 'Tracing.dataCollected') events.push(...m.params.value)
    else if (m.method === 'Tracing.tracingComplete') ended?.()
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    answers.set(++id, (m) => (m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })
  try {
    await send('Tracing.start', { categories: 'blink.user_timing,cc,viz', transferMode: 'ReportEvents' })
    await what()
    const all = new Promise((r) => { ended = r })
    await send('Tracing.end')
    await all
    return events
  } finally { ws.close() }
}

test('a scrolled note is drawn anew while the page is busy', { skip: SKIP, timeout: 120_000 }, async () => {
  const app = await launch({ files: { 'long.md': NOTE }, note: 'long.md' })
  try {
    await sleep(500)
    let over = false
    const events = await traced(app, async () => {
      const wheel = (async () => {
        while (!over) {
          app.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 400, deltaX: 0, deltaY: 40 }).catch(() => {})
          await sleep(12)
        }
      })()
      // Every frame of the page has something new in it, as with lines that come into
      // view: Chromium does not wait for a page that had nothing to say.  The pauses
      // are shorter than the wait that is turned off, at 60 refreshes per second.
      await app.evaluate(`new Promise((done) => {
        const dot = document.body.appendChild(document.createElement('i'))
        dot.style.cssText = 'position:fixed;left:0;top:0;width:4px;height:4px'
        let n = 0
        const change = () => { dot.style.background = n++ % 2 ? '#000' : '#fff'; requestAnimationFrame(change) }
        change()
        let left = ${PAUSES}
        const pause = () => {
          performance.mark('busy')
          for (const t = performance.now(); performance.now() - t < 60;);
          performance.mark('free')
          if (--left > 0) setTimeout(pause, 100); else done(1)
        }
        setTimeout(pause, 1500)
      })`)
      over = true
      await wheel
    })
    const at = (name) => events.filter((e) => e.name === name && /user_timing/.test(e.cat)).map((e) => e.ts).sort((a, b) => a - b)
    const busy = at('busy'), free = at('free')
    assert.equal(busy.length, PAUSES)
    assert.equal(free.length, PAUSES)
    const pausesWith = (name) => {
      const at = events.filter((e) => e.name === name).map((e) => e.ts)
      return busy.filter((from, i) => at.some((t) => t > from && t < free[i])).length
    }
    assert.equal(pausesWith('Scheduler::BeginFrame'), PAUSES, 'the trace holds no frames for some pauses')
    const got = pausesWith(ANEW)
    assert.ok(got >= PAUSES / 2,
      `drawn anew in ${got} of ${PAUSES} pauses of the page: the scroll waits for it,
      or the trace has another name for ${ANEW}`)
  } finally { await app.close() }
})
