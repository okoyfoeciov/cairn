/**
 * electron-shell/screen-scale.test.mjs -- the scale of the screen changes while a
 * note with a table is open.
 *
 * Chromium may take the text font of a table's cells before its fonts know the new
 * scale, and keeps it with that scale: every line that holds code is then a screen pixel too tall.
 * The same happens at a start, but rarely, because there it is a race between the
 * window's scale and the note.  Here the note is on screen first, so it always
 * happens (src/chrome.ts, `renewFonts`).
 *
 * It needs a real window: an emulated scale does not reach the fonts, and an
 * offscreen page has the same scale all its life.
 */

import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BIN, launch, sleep } from './cdp-drive.mjs'
import { hiddenDesktop, NO_DESKTOP } from './hidden-desktop.mjs'

const SKIP = !existsSync(BIN) || !existsSync(join(dirname(fileURLToPath(import.meta.url)), 'app', 'index.html'))
  ? 'electron is not installed, or electron-shell/app is not built'
  : NO_DESKTOP

const TABLE = '| a | b |\n|---|---|\n| one | two |\n| `x` | y |\n'
const NOTE = `First words.\n\n${TABLE}\n` + Array.from({ length: 200 }, (_, i) =>
  i % 25 === 0 ? `\n${TABLE}` : i % 2 ? `Line ${i} with \`code\` in it.` : `- item ${i} and \`more\``).join('\n') + '\n'

/** An element that changes its size in every frame: its observer runs behind the
 *  frame's last layout, so it sees what is painted. */
const WATCH = `(() => {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;visibility:hidden;contain:strict'
  document.body.append(probe)
  const v = V(), painted = window.__painted = [], round = (n) => Math.round(n * 100) / 100
  window.__heights = () => [...v.contentDOM.children].map((e) => round(e.getBoundingClientRect().height))
  const add = document.fonts.add.bind(document.fonts)
  window.__renewed = 0
  document.fonts.add = (face) => { window.__renewed += 1; return add(face) }
  new ResizeObserver(() => {
    const top = v.scrollDOM.getBoundingClientRect().top
    const first = [...v.contentDOM.children].find((e) => e.getBoundingClientRect().bottom > top + 2)
    const { from, to } = v.state.selection.main
    const now = { scale: devicePixelRatio, width: innerWidth, line: first.textContent, y: Math.round(first.getBoundingClientRect().top - top), heights: window.__heights().join(' '), selected: from + '-' + to }
    if (JSON.stringify(now) !== JSON.stringify(painted.at(-1))) painted.push(now)
  }).observe(probe)
  let n = 0
  const next = () => { probe.style.width = (n++ % 2 + 1) + 'px'; requestAnimationFrame(next) }
  requestAnimationFrame(next)
  return 1
})()`

test('the lines are as tall as fresh fonts make them, from the first frame on', { skip: SKIP, timeout: 90_000 }, async (t) => {
  const desktop = await hiddenDesktop()
  let app
  try {
    app = await launch({ files: { 'Note.md': NOTE }, note: 'Note.md', env: { ...desktop.env, CAIRN_HEADLESS: '' } })
    const until = async (what, expr) => {
      for (let i = 0; i < 100; i++) { if (await app.evaluate(expr)) return; await sleep(50) }
      assert.fail('never: ' + what)
    }
    await until('a window at scale 1 with a table', `devicePixelRatio === 1 && document.hasFocus() && !!document.querySelector('.nc-table')`)
    await sleep(500)
    await app.evaluate(`(V().scrollDOM.scrollTop = 1500, 1)`)
    await app.frames()
    await app.evaluate(`(() => { const v = V(), { from } = v.lineBlockAtHeight(v.scrollDOM.scrollTop + 200); v.dispatch({ selection: { anchor: from + 2, head: from + 6 } }); return 1 })()`)
    await sleep(300)
    await app.evaluate(WATCH)
    await sleep(200)

    // A change of size alone leaves the fonts as they are.
    const width = await app.evaluate('innerWidth')
    await app.evaluate(`(document.querySelector('.win-maximize').click(), 1)`)
    await until('a smaller window', `innerWidth !== ${width}`)
    await sleep(300)
    assert.equal(await app.evaluate('window.__renewed'), 0, 'the fonts were renewed for a resize')

    const [before] = await app.evaluate('window.__painted.slice(-1)')
    await desktop.setScale(1.25)
    await until('the new scale', 'devicePixelRatio === 1.25')
    await sleep(600)
    const after = (await app.evaluate('window.__painted')).filter((p) => p.scale === 1.25)
    const kept = after.at(-1)
    await app.evaluate(`(document.fonts.add(new FontFace('fresh', 'local("fresh")')), 1)`)
    await app.frames()
    const fresh = (await app.evaluate('window.__heights()')).join(' ')
    t.diagnostic(`frames that differ at the new scale: ${after.length}`)

    assert.equal(kept.heights, fresh, 'the lines have the heights of fonts made for another scale')
    assert.equal(after.length, 1, 'the note moved after its first frame at the new scale: ' + JSON.stringify(after.map(({ line, y }) => [line, y])))
    assert.deepEqual([kept.line, kept.y, kept.selected], [before.line, before.y, before.selected], 'the place or the selection moved')
    assert.ok(await app.evaluate(`document.activeElement === V().contentDOM`), 'the note lost the focus')
  } finally {
    await app?.close()
    await desktop.close()
  }
})
