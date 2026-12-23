/**
 * electron-shell/folder-rename.test.mjs -- CONTRACT §7.3 case 4: the open note
 * follows a folder that is renamed or moved in the tree, and typing goes on.
 *
 * In the engine, because three parts have to agree: the editor takes the new path
 * at once, the tree is still the old one, and the core sends the next.  Real clicks,
 * a real drag, and the text is read back from the disk.
 *
 * Run: node --test electron-shell/folder-rename.test.mjs
 */

import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const NOTE = 'A/Open.md'
const TEXT = 'the open note\n'
const FILES = { [NOTE]: TEXT, 'B/Other.md': 'x\n' }

async function until(what, ask, ms = 8000) {
  const end = Date.now() + ms
  let last
  do {
    last = await ask()
    if (last === true) return
    await sleep(50)
  } while (Date.now() < end)
  assert.fail(`${what}; last saw ${JSON.stringify(last)}`)
}

const mouse = (app, type, [x, y], more = {}) =>
  app.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...more })

async function click(app, at, more) {
  await mouse(app, 'mouseMoved', at, { button: 'none' })
  await mouse(app, 'mousePressed', at, more)
  await mouse(app, 'mouseReleased', at, more)
}

/** The middle of the element that shows exactly `text`. */
async function find(app, selector, text) {
  let at = null
  await until(`no ${selector} shows ${text}`, async () => {
    at = await app.evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((e) => e.getClientRects().length > 0 && e.textContent.trim() === ${JSON.stringify(text)})
      const r = el?.getBoundingClientRect()
      return r ? [r.x + r.width / 2, r.y + r.height / 2] : null
    })()`)
    return at !== null
  })
  return at
}

const row = (app, name) => find(app, '.tree-scroller .tr', name)

/** The note is still the open one: no bar, and what is typed reaches the disk. */
async function assertFollowed(app, path, rows) {
  await until('the tree does not show the change', async () => {
    const seen = await app.evaluate(`[...document.querySelectorAll('.tree-scroller .tr:not([hidden])')]
      .sort((a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y)
      .map((e) => e.textContent).join()`)
    return seen === rows || seen
  })
  await app.evaluate(`(V().focus(), V().dispatch({ selection: { anchor: V().state.doc.length } }), 1)`)
  await app.send('Input.insertText', { text: 'typed after' })
  assert.equal(await app.evaluate(`document.querySelector('.note-bar')?.innerText ?? ''`), '')
  await until('the typed text is not in the file', () => {
    const text = readFileSync(join(app.vault, path), 'utf8')
    return text === `${TEXT}typed after` || text
  })
  assert.equal(existsSync(join(app.vault, NOTE)), false, 'the old path came back')
}

describe('the open note follows its folder', { skip: SKIP, concurrency: 2 }, () => {
  test('an open folder is renamed', async () => {
    const app = await launch({ files: FILES, note: NOTE, env: { CAIRN_PIXELTEST_EXPANDED: 'A,B' } })
    try {
      await click(app, await row(app, 'A'), { button: 'right' })
      await click(app, await find(app, '.ctx-item', 'Rename…'))
      await until('no name field', () => app.evaluate(`!!document.activeElement.closest('.tr-edit')`))
      await app.send('Input.insertText', { text: 'Renamed' })
      await app.key('Enter', 13, '\r')
      await assertFollowed(app, 'Renamed/Open.md', 'B,Other,Renamed,Open')
    } finally { await app.close() }
  })

  test('an open folder is dragged into another one', async () => {
    const app = await launch({ files: FILES, note: NOTE, env: { CAIRN_PIXELTEST_EXPANDED: 'A,B' } })
    try {
      const [from, to] = [await row(app, 'A'), await row(app, 'B')]
      await mouse(app, 'mouseMoved', from, { button: 'none' })
      await mouse(app, 'mousePressed', from, { buttons: 1 })
      for (let i = 1; i <= 10; i++) {
        await mouse(app, 'mouseMoved', from.map((v, k) => v + ((to[k] - v) * i) / 10), { buttons: 1 })
        await sleep(15)
      }
      await mouse(app, 'mouseReleased', to)
      await assertFollowed(app, 'B/A/Open.md', 'B,A,Open,Other')
    } finally { await app.close() }
  })
})
