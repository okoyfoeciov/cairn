/**
 * electron-shell/sidebar.test.mjs -- the parts of the sidebar's look that only
 * the engine can answer: what a glyph paints, and which pointer shows.
 *
 * The arrow of a search result group is the tree's own mark (CONTRACT §4.5), so
 * the two are compared with each other, in computed style and in pixels.  The
 * frontend tests see the element and its class, and both are right when nothing
 * is drawn.
 *
 * The pointer is read twice during a real drag: the computed `cursor`, and the
 * shape the engine hands the window (`cursor-changed`), which also knows about
 * pointer capture.  Only the main process hears that event, so the app is
 * started through a small file that listens and then loads `app-main.mjs`.
 */

import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { after, before, describe, test } from 'node:test'
import { decodePng } from '../tools/png.mjs'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const MOD_SHIFT = (process.platform === 'darwin' ? 4 : 2) | 8

const FILES = {
  'Note.md': 'A note.\n',
  'Archive/One.md': 'The river.\n',
  'Folder/Two.md': 'Down the river.\n',
  'Three.md': 'Up the river.\n',
}

const LISTEN = `import { app } from 'electron'
app.on('web-contents-created', (_e, wc) => wc.on('cursor-changed', (_e2, type) => console.error('CURSOR ' + type)))
await import(${JSON.stringify(new URL('app-main.mjs', import.meta.url).href)})
`

describe('the sidebar, real engine', { skip: SKIP }, () => {
  /** @type {any} */ let app
  const work = mkdtempSync(join(tmpdir(), 'cairn-sidebar-'))

  before(async () => {
    writeFileSync(join(work, 'main.mjs'), LISTEN)
    app = await launch({ files: FILES, note: 'Note.md', main: join(work, 'main.mjs') })
  })
  after(async () => {
    await app?.close()
    rmSync(work, { recursive: true, force: true })
  })

  const until = async (what, expr) => {
    for (let i = 0; i < 100; i++) {
      if (await app.evaluate(expr)) return
      await sleep(50)
    }
    throw new Error('never: ' + what)
  }

  /** One row's arrow: how it is drawn, where it sits in its row, and the point
   *  a pointer would press. */
  const arrow = (row) => app.evaluate(`(() => {
    const row = ${row}
    const svg = row.querySelector('.chev')
    const s = getComputedStyle(svg)
    const r = row.getBoundingClientRect()
    const p = svg.querySelector('path').getBoundingClientRect()
    // Boxes are laid out in 64ths of a pixel, and a centred glyph can be half of one off.
    const near = (n) => Math.floor(n * 64) / 64
    return {
      look: {
        path: svg.querySelector('path').getAttribute('d'),
        stroke: s.stroke, width: s.strokeWidth, cap: s.strokeLinecap, join: s.strokeLinejoin, fill: s.fill,
        opacity: s.opacity, turned: s.transform !== 'none' && s.transform !== 'matrix(1, 0, 0, 1, 0, 0)',
        glyph: { left: near(p.left - r.left), top: near(p.top - r.top), w: near(p.width), h: near(p.height) },
      },
      row: { x: r.left, y: r.top, h: r.height },
    }
  })()`)

  /** What is painted where a row's arrow goes: how much, and its middle in the
   *  row.  Not pixel for pixel: a row is a fraction of a pixel tall, so the
   *  tree's own arrows already differ from row to row. */
  const ink = async ({ row }) => {
    const { data } = await app.send('Page.captureScreenshot', { format: 'png' })
    const png = decodePng(Buffer.from(data, 'base64'))
    const n = png.data.length / (png.width * png.height)
    const at = (x, y) => png.data[(Math.round(row.y + y) * png.width + Math.round(row.x + x)) * n + 1]
    const ground = at(14, 4)
    let sum = 0, x = 0, y = 0
    for (let j = 4; j < 22; j++) {
      for (let i = 14; i < 34; i++) {
        const v = Math.max(0, at(i, j) - ground)
        sum += v
        x += v * i
        y += v * (Math.round(row.y + j) - row.y)
      }
    }
    return sum === 0 ? { sum } : { sum, x: x / sum, y: y / sum }
  }

  const treeRow = (name) => `[...document.querySelectorAll('.tr.d')].find((e) => !e.hidden && e.textContent === '${name}')`
  const group = (rel) => `document.querySelector('.sr-file--group[data-rel="${rel}"]')`
  const press = async (row, x) => {
    const { row: r } = await arrow(row)
    await app.click(r.x + x, r.y + r.h / 2)
    await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1190, y: 790 })
    await app.frames()
  }

  test('a search result group draws the tree\'s arrow: same glyph, ink, place and direction', async (t) => {
    await app.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
    const folder = treeRow('Folder')
    await until('the folder', `!!${folder}`)
    await press(folder, 60)
    await until('the folder to open', `${folder}.classList.contains('o') && !document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect.getComputedTiming().endTime))`)
    const tree = { open: await arrow(folder), closed: await arrow(treeRow('Archive')) }
    const treeInk = { open: await ink(tree.open), closed: await ink(tree.closed) }
    assert.ok(treeInk.open.sum > 500 && treeInk.closed.sum > 500, 'fixture: the tree\'s own arrows are not in the picture')

    for (const type of ['rawKeyDown', 'keyUp']) {
      await app.send('Input.dispatchKeyEvent', { type, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: MOD_SHIFT })
    }
    await until('the search field', `!!document.querySelector('.search-panel:not([hidden]) input')`)
    await app.send('Input.insertText', { text: 'river' })
    await until('three groups', `document.querySelectorAll('.sr-file--group').length === 3`)
    await sleep(300)
    // The second press takes the cursor's fill off the first group.
    const [one, two, three] = await app.evaluate(`[...document.querySelectorAll('.sr-file--group')].map((e) => e.dataset.rel)`)
    await press(group(one), 24)
    await press(group(two), 24)
    assert.deepEqual(await app.evaluate(`[${group(one)}, ${group(two)}, ${group(three)}].map((e) => [e.classList.contains('is-collapsed'), e.classList.contains('is-cursor')])`),
      [[true, false], [true, true], [false, false]], 'fixture: a press on the arrow did not fold its group')
    const found = { open: await arrow(group(three)), closed: await arrow(group(one)) }

    assert.deepEqual({ open: found.open.look, closed: found.closed.look }, { open: tree.open.look, closed: tree.closed.look })
    assert.deepEqual([tree.open.look.turned, tree.closed.look.turned], [true, false])
    for (const state of ['open', 'closed']) {
      const a = await ink(found[state])
      const b = treeInk[state]
      t.diagnostic(`${state}: ink ${a.sum} against the tree's ${b.sum}, its middle ${(a.x - b.x).toFixed(2)}, ${(a.y - b.y).toFixed(2)} px away`)
      // The rows start at fractions of a pixel, and each arrow is painted on whole ones:
      // up to half a pixel away from its place, which `glyph` has compared.
      assert.ok(Math.abs(a.x - b.x) < 0.25 && Math.abs(a.y - b.y) < 1 && Math.abs(a.sum / b.sum - 1) < 0.25,
        `the ${state} arrow is not the tree's: ` + JSON.stringify([a, b]))
    }
    // The closed arrow's tip, so the press lands on the drawn line itself.
    await press(group(one), 26)
    assert.equal(await app.evaluate(`${group(one)}.classList.contains('is-collapsed')`), false, 'a press on the arrow\'s own line did not fold')
  })

  test('dragging the sidebar\'s edge keeps the resize pointer; dragging a row shows the hand', async () => {
    const mouse = (type, x, y, buttons = 0) => app.send('Input.dispatchMouseEvent',
      { type, x, y, buttons, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 })
    /** The shape the window shows, and what the edge and a row compute. */
    const look = async () => {
      await app.frames()
      await sleep(60)
      const shapes = app.stderr().split('\n').filter((l) => l.startsWith('CURSOR '))
      return {
        shown: shapes.at(-1)?.slice(7) ?? null,
        ...await app.evaluate(`(() => {
          const row = [...document.querySelectorAll('.tr')].find((r) => !r.hidden)
          return {
            edge: getComputedStyle(document.querySelector('.sidebar-resize')).cursor,
            row: row ? getComputedStyle(row).cursor : null,
            dragging: document.body.classList.contains('is-grabbing'),
          }
        })()`),
      }
    }
    // The tree, whichever of the two views the test before left up.
    await app.evaluate(`(document.querySelector('.search-panel:not([hidden]) .sr-back')?.click(), 1)`)
    await until('the tree', `[...document.querySelectorAll('.tr')].some((r) => !r.hidden && r.textContent === 'Three' && r.getBoundingClientRect().height > 0)`)

    const edge = await app.evaluate(`(() => { const b = document.querySelector('.sidebar-resize').getBoundingClientRect(); return { x: b.left + 1, y: b.top + 300 } })()`)
    const width = () => app.evaluate(`document.querySelector('.sidebar').getBoundingClientRect().width`)
    const before = await width()
    await mouse('mouseMoved', edge.x, edge.y)
    const seen = { over: await look() }
    await mouse('mousePressed', edge.x, edge.y, 1)
    seen.pressed = await look()
    await mouse('mouseMoved', edge.x - 60, edge.y, 1)
    seen.dragged = await look()
    assert.equal(await width(), before - 62, 'fixture: the drag did not move the edge')
    // Past the narrowest sidebar the pointer leaves the edge, which holds it.
    await mouse('mouseMoved', 20, edge.y, 1)
    seen.left = await look()
    await mouse('mouseMoved', edge.x, edge.y, 1)
    await mouse('mouseReleased', edge.x, edge.y)
    // The edge now ends at the pointer, so what shows there is not its cursor.
    seen.released = { ...await look(), shown: null }
    const resize = { shown: 'col-resize', edge: 'col-resize' }
    assert.deepEqual(seen, {
      over: { ...resize, row: 'auto', dragging: false },
      pressed: { ...resize, row: 'grabbing', dragging: true },
      dragged: { ...resize, row: 'grabbing', dragging: true },
      left: { ...resize, row: 'grabbing', dragging: true },
      released: { ...resize, shown: null, row: 'auto', dragging: false },
    })

    await app.send('Input.setInterceptDrags', { enabled: true })
    const row = await app.evaluate(`(() => { const b = [...document.querySelectorAll('.tr')].find((r) => !r.hidden && r.textContent === 'Three').getBoundingClientRect(); return { x: b.left + 50, y: b.top + 13 } })()`)
    await mouse('mouseMoved', row.x, row.y)
    await mouse('mousePressed', row.x, row.y, 1)
    for (const d of [3, 8, 15]) await mouse('mouseMoved', row.x + d, row.y - d, 1)
    const dragged = await look()
    await app.send('Input.dispatchDragEvent', { type: 'dragCancel', x: row.x, y: row.y, data: { items: [], dragOperationsMask: 1 } })
    await mouse('mouseReleased', row.x, row.y)
    assert.deepEqual({ dragged, dropped: (await look()).dragging },
      { dragged: { shown: 'grabbing', edge: 'col-resize', row: 'grabbing', dragging: true }, dropped: false })
  })
})
