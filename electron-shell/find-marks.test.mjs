/**
 * electron-shell/find-marks.test.mjs -- what colour a find match is written in.
 *
 * A note marks a match with a `<span>`, a book with a `<mark>`, and the browser
 * has a colour of its own for the second.  Only the engine can tell: both carry
 * the same class, and the sheet says nothing about a browser's default.
 */

import { strict as assert } from 'node:assert'
import process from 'node:process'
import { after, before, describe, test } from 'node:test'
import { CONTAINER, NAV, OPF, zip } from '../tests/frontend/_epub-fixture.mjs'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const MOD = process.platform === 'darwin' ? 4 : 2

const page = (body) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`

const BOOK = zip([
  { name: 'mimetype', data: 'application/epub+zip', store: true },
  { name: 'META-INF/container.xml', data: CONTAINER },
  { name: 'OEBPS/content.opf', data: OPF },
  { name: 'OEBPS/nav.xhtml', data: NAV },
  { name: 'OEBPS/ch1.xhtml', data: page(`<h1>The river</h1>
    <p>A river, and a <a href="text/ch2.xhtml">river to follow</a>.</p>
    <p>The last river.</p>`) },
  { name: 'OEBPS/text/ch2.xhtml', data: page('<p>Another chapter.</p>') },
])

const FILES = {
  'Note.md': '# The river\n\nA river, and a [river to follow](https://example.com).\n\nThe last river.\n',
  'Keeper.epub': Buffer.from(BOOK),
}

describe('find marks, real engine', { skip: SKIP }, () => {
  /** @type {any} */ let app
  before(async () => { app = await launch({ files: FILES, note: 'Note.md' }) })
  after(() => app?.close())

  const until = async (what, expr) => {
    for (let i = 0; i < 100; i++) {
      if (await app.evaluate(expr)) return
      await sleep(50)
    }
    throw new Error('never: ' + what)
  }

  /** Every match on screen: its colour, and the colour of the text around it. */
  const marksOf = async (bar) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await app.send('Input.dispatchKeyEvent', { type, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: MOD })
    }
    await until('the find field', `document.activeElement?.matches(${JSON.stringify(bar + ' .find-input')}) === true`)
    await app.send('Input.insertText', { text: 'river' })
    const shown = `[...document.querySelectorAll('.cm-find-match, .cm-find-current')].filter((e) => e.getClientRects().length > 0)`
    await until('four matches', `${shown}.length === 4`)
    await app.frames()
    return app.evaluate(`${shown}.map((e) => ({
      tag: e.localName,
      current: e.classList.contains('cm-find-current'),
      color: getComputedStyle(e).color,
      around: getComputedStyle(e.parentElement).color,
    }))`)
  }

  const check = (marks, tag) => {
    assert.deepEqual(marks.map((m) => m.tag), Array(4).fill(tag), 'fixture: not the marks this test is about')
    assert.equal(marks.filter((m) => m.current).length, 1, 'fixture: one match is the current one')
    const others = marks.filter((m) => !m.current)
    assert.deepEqual(others.map((m) => m.color), others.map((m) => m.around))
  }

  test('a match in a note keeps the colour of the text around it', async () => {
    check(await marksOf('.find-bar:not([hidden])'), 'span')
  })

  test('a match in a book does, too', async () => {
    const row = `[...document.querySelectorAll('.tr')].find((e) => !e.hidden && /^Keeper/.test(e.textContent))`
    await until('the row of the book', `!!${row}`)
    const at = await app.evaluate(`(() => { const b = ${row}.getBoundingClientRect(); return { x: b.left + 50, y: b.top + b.height / 2 } })()`)
    await app.click(at.x, at.y)
    await until('the book', `/The last river/.test(document.querySelector('#reader')?.textContent ?? '')`)
    check(await marksOf('#reader'), 'mark')
  })
})
