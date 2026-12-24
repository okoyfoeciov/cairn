/**
 * electron-shell/reading-place.test.mjs -- a note opens at the place where it was
 * left, and at its top when it was never open.
 *
 * Only an engine can say this.  CodeMirror guesses the height of every line it has
 * not drawn, so the same scroll offset is another line after each open, and lines
 * it draws at a place move that place while it learns how tall they are.
 *
 * What counts is what is PAINTED: a note that jumps to its place one frame late is
 * a flicker, and so is one frame of list lines without their indent.  So every
 * painted frame is looked at, and not the last one.
 */

import { strict as assert } from 'node:assert'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { after, before, describe, test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const MOD_SHIFT = (process.platform === 'darwin' ? 4 : 2) | 8
const WORDS = 'river stone paper window garden silver morning letter engine little yellow market'.split(' ')
const words = (n, seed) => Array.from({ length: n }, (_, i) => WORDS[(seed * 7 + i * (seed % 5 + 1)) % WORDS.length]).join(' ')

/** Lines of many heights, and list lines that become a row longer by their indent. */
const long = (salt) => Array.from({ length: 700 }, (_, i) => {
  if (i % 40 === 0) return `## Part ${i} of ${salt}`
  if (i % 3 === 0) return words(4 + (i * 13 + salt) % 60, i + salt)
  return `${' '.repeat(4 * (i % 3))}- ${words(5 + (i * 11 + salt) % 40, i + salt)}`
}).join('\n') + '\n'
/** Nothing but list lines behind a table: their indents alone move a place by
 *  whole rows. */
const list = () => 'top\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n' + Array.from({ length: 900 }, (_, i) =>
  `${' '.repeat(4 * (i % 3))}- ${words(6 + (i * 7) % 30, i)}`).join('\n') + '\n'
const creds = (name) => `---\ncairn-type: secrets\n---\n\n\`\`\`secret\n` +
  Array.from({ length: 80 }, (_, i) => `# ${name} ${i}\nfixture-${i}\n`).join('') + '```\n'
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>'

/** The app, but a note is read slowly while the file `slow` exists: what is on
 *  screen until the text comes is then painted many times. */
const main = (slow) => `import { existsSync } from 'node:fs'
import { ipcMain } from 'electron'
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, answer) => handle(channel, async (e, command, args) => {
  if (command === 'read_note' && existsSync(${JSON.stringify(slow)})) await new Promise((r) => setTimeout(r, 150))
  return answer(e, command, args)
})
await import(${JSON.stringify(new URL('app-main.mjs', import.meta.url).href)})
`

describe('the reading place', { skip: SKIP }, () => {
  let app
  const work = mkdtempSync(join(tmpdir(), 'cairn-reading-place-'))
  const slow = join(work, 'slow')

  before(async () => {
    writeFileSync(join(work, 'main.mjs'), main(slow))
    app = await launch({
      main: join(work, 'main.mjs'),
      files: {
        'Short.md': 'short\n', 'Memoir.md': 'today\n', 'Long.md': long(1), 'List.md': list(), 'Other.md': long(2), 'Changed.md': long(3), 'Found.md': long(4).replace('## Part 600', '## Zanzibar'),
        'Keys.md': creds('key'), 'More.md': creds('more'), 'Picture.svg': SVG,
      },
      note: 'Short.md', env: { CAIRN_ELECTRON_GEOM: '1200x800' },
    })
    // An element that changes its size in every frame: its observer runs behind
    // the frame's last layout, so it sees what is painted.
    await app.evaluate(`(() => {
      window.__painted = []
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;visibility:hidden;contain:strict'
      document.body.append(probe)
      const place = window.__place = () => {
        const v = V(), pane = v.scrollDOM.getBoundingClientRect()
        if (pane.height === 0) return null
        for (const e of v.contentDOM.children) {
          const r = e.getBoundingClientRect()
          if (r.bottom <= pane.top + 2 || r.height === 0) continue
          return { chars: v.state.doc.length, line: v.state.doc.lineAt(v.posAtDOM(e)).number, y: r.top - pane.top, bare: bare(v, pane) }
        }
        return null
      }
      /** The list lines on screen without their indent. */
      const bare = (v, pane) => [...v.contentDOM.children].filter((e) => {
        const r = e.getBoundingClientRect()
        return /^ *- /.test(e.textContent) && e.style.textIndent === '' && r.bottom > pane.top && r.top < pane.bottom
      }).length
      new ResizeObserver(() => { const p = place(); if (p) window.__painted.push(p) }).observe(probe)
      let n = 0
      const frame = () => { requestAnimationFrame(frame); probe.style.width = (1 + (n ^= 1)) + 'px' }
      requestAnimationFrame(frame)
      return 1
    })()`)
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
  const press = async (name) => {
    const row = `[...document.querySelectorAll('.tr')].find((r) => !r.hidden && r.textContent.includes('${name}'))`
    await until('the row ' + name, `!!${row}`)
    const [x, y] = await app.evaluate(`(() => { const r = ${row}.getBoundingClientRect(); return [r.left + 60, r.top + r.height / 2] })()`)
    await app.click(x, y)
    await until(name + ' in the tab', `document.querySelector('.tab-label').textContent.includes('${name}')`)
    await sleep(350)
    await app.frames()
  }
  const journal = async () => {
    const [x, y] = await app.evaluate(`(() => { const r = [...document.querySelectorAll('.tab')].find((t) => t.textContent.includes('Memoir')).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
    await app.click(x, y)
    await until('the journal', `!!document.querySelector('.editor.is-memoir')`)
    await sleep(350)
  }
  const place = () => app.evaluate('window.__place()')
  const scroll = async (by) => {
    await app.evaluate(`(V().scrollDOM.scrollTop += ${by}, 1)`)
    await sleep(300)
    await app.frames()
  }
  /** Opens a note; every place it was painted at. */
  const openPainted = async (name) => {
    await app.evaluate('(window.__painted.length = 0, 1)')
    await press(name)
    const chars = await app.evaluate('V().state.doc.length')
    const seen = (await app.evaluate('window.__painted')).filter((p) => p.chars === chars)
    assert.ok(seen.length > 3, 'fixture: the note was not painted')
    return seen
  }
  const samePlace = (seen, was, what) => {
    for (const p of seen) {
      assert.ok(p.line === was.line && Math.abs(p.y - was.y) < 1, `${what}: left at ${JSON.stringify(was)}, painted at ${JSON.stringify(p)}`)
      assert.equal(p.bare, 0, `${what}: painted ${p.bare} list lines without their indent`)
    }
  }

  test('a note comes back at the line it was left at, from its first painted frame, by every way', async () => {
    for (const name of ['Long', 'List']) {
      for (const [by, top] of [['Short', 20000], ['Short', 9000], ['Keys', 14000], ['Keys', 9000], ['Picture', 12000], ['Other', 6000]]) {
        await press(name)
        await app.evaluate(`(V().scrollDOM.scrollTop = ${top}, 1)`)
        await scroll(0)
        const was = await place()
        assert.ok(was.line > 100, 'fixture: the note did not scroll')
        await press(by)
        samePlace(await openPainted(name), was, `${name}, by ${by}, from ${top}`)
      }
    }
  })

  test('and from the journal, which hides the note and shows it again before it is read', async () => {
    // With the caret in the table, the table changes its height when the note
    // loses the focus, and that is while it is hidden.
    for (const [name, caret, top, read] of [
      ['Long', 1, 20000, 'slow'], ['List', 9, 60, 'slow'], ['List', 4, 60, 'slow'], ['List', 4, 0, 'slow'],
      ['List', 4, 6000, 'slow'], ['List', 4, 6000, 'fast'],
    ]) {
      await press(name)
      await app.evaluate(`(V().focus(), V().dispatch({ selection: { anchor: V().state.doc.line(${caret}).from } }), V().scrollDOM.scrollTop = ${top}, 1)`)
      await scroll(0)
      const was = await place()
      assert.equal(was.bare, 0, 'fixture')
      await journal()
      // One at most: the line with the caret is drawn again without the focus.
      const bare = await app.evaluate(`[...V().contentDOM.children].filter((e) => /^ *- /.test(e.textContent) && e.style.textIndent === '').length`)
      assert.ok(bare <= 1, `${bare} hidden lines lost their indent, and the next frame has to measure them all`)
      if (read === 'slow') writeFileSync(slow, '')
      const seen = await openPainted(name)
      rmSync(slow, { force: true })
      samePlace(seen, was, `${name} from ${top}, caret in line ${caret}, a ${read} disk`)
    }
  })

  test('a note opened for the first time starts at its top, wherever the note before was', async () => {
    await press('Long')
    assert.ok((await place()).line > 100, 'fixture: the note before is at its top')
    for (const p of await openPainted('Found')) {
      assert.ok(p.line === 1 && p.y >= 0, 'painted at ' + JSON.stringify(p))
    }
    assert.equal(await app.evaluate('V().scrollDOM.scrollTop'), 0)
  })

  test('the caret comes back too, and does not pull the note to itself', async () => {
    await press('Long')
    await app.evaluate(`(V().dispatch({ selection: { anchor: V().state.doc.line(3).from + 2 } }), 1)`)
    await scroll(0)
    const was = await place()
    await press('Short')
    samePlace(await openPainted('Long'), was, 'with the caret far above')
    assert.equal(await app.evaluate('V().state.selection.main.head - V().state.doc.line(3).from'), 2)
  })

  test('a note that another program changed meanwhile opens with the new text and a caret inside it', async () => {
    await press('Changed')
    await scroll(9000)
    await app.evaluate(`(V().dispatch({ selection: { anchor: V().state.doc.length } }), 1)`)
    await press('Short')
    writeFileSync(join(app.vault, 'Changed.md.new'), 'now it is short\n')
    renameSync(join(app.vault, 'Changed.md.new'), join(app.vault, 'Changed.md'))
    await sleep(600)
    await press('Changed')
    assert.deepEqual(await app.evaluate('[V().state.doc.toString(), V().state.selection.main.head, V().scrollDOM.scrollTop]'),
      ['now it is short\n', 16, 0])
  })

  test('a search result opens at its match and stays there', async () => {
    await press('Found')
    await scroll(3000)
    await press('Short')
    for (const type of ['rawKeyDown', 'keyUp']) {
      await app.send('Input.dispatchKeyEvent', { type, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: MOD_SHIFT })
    }
    await until('the search field', `!!document.querySelector('.search-panel:not([hidden]) input')`)
    await app.send('Input.insertText', { text: 'Zanzibar' })
    const hit = `document.querySelector('.sr-snip')`
    await until('the match', `!!${hit}`)
    await sleep(300)
    const [x, y] = await app.evaluate(`(() => { const r = ${hit}.getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2] })()`)
    await app.click(x, y)
    await until('the match selected', `V().state.sliceDoc(V().state.selection.main.from, V().state.selection.main.to) === 'Zanzibar'`)
    await sleep(300)
    await app.frames()
    const [top, bottom, height] = await app.evaluate(`(() => { const v = V(), c = v.coordsAtPos(v.state.selection.main.head), p = v.scrollDOM.getBoundingClientRect(); return [c.top - p.top, c.bottom - p.top, p.height] })()`)
    assert.ok(top >= 0 && bottom <= height, `the match is out of sight: ${top} to ${bottom} of ${height}`)
    await app.evaluate(`(document.querySelector('.search-panel:not([hidden]) .sr-back').click(), 1)`)
  })

  test('the credentials viewer keeps a place for each note', async () => {
    const at = () => app.evaluate(`Math.round(document.querySelector('.nc-secrets').scrollTop)`)
    await press('Keys')
    await app.evaluate(`(document.querySelector('.nc-secrets').scrollTop = 700, 1)`)
    assert.equal(await at(), 700, 'fixture: the viewer did not scroll')
    await press('More')
    assert.equal(await at(), 0, 'a credentials note opened for the first time is not at its top')
    await press('Keys')
    assert.equal(await at(), 700)
    await press('Picture')
    await press('Keys')
    assert.equal(await at(), 700)
  })
})
