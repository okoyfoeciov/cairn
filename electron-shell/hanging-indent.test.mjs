/**
 * electron-shell/hanging-indent.test.mjs -- the hanging indent of a list line
 * (src/livepreview.ts, §0.31) is the one a line without any indent would get.
 *
 * The plugin leaves an indent on while it measures, because taking it off costs
 * two layouts per key.  So the danger is an answer that depends on what the line
 * looked like before: an indent that walks further at every key, or one that
 * stays from a text that is gone.  After every step here Obsidian's own loop
 * (take the indent off, then measure) runs over the same lines, and both have to
 * agree.  The three other things that a write behind CodeMirror's back can break
 * are looked at as well: the heights it holds, the text being typed, and the way
 * back to a caret that is out of sight.
 *
 * Needs a display (offscreen, never shown), like every engine suite here.
 */

import { strict as assert } from 'node:assert'
import { after, before, describe, test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const LONG = 'wrap '.repeat(60)
const PICTURE = `![pasted image](data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1500' height='80'><rect width='1500' height='80' fill='teal'/></svg>)`

/** One line each, found again by its first words: a step names the line. */
const LINES = {
  item: '- one ' + LONG,
  nested: '    - two ' + LONG,
  quoted: '> - three ' + LONG,
  quote: '> quote',
  word: '- ' + 'x'.repeat(75) + ' ' + LONG,
  spacesAndTab: '  \t  spaces and a tab ' + LONG,
  tabAfterQuote: '>\ttab after a quote ' + LONG,
  tabItem: '\t- tab item ' + LONG,
  spaces: '   three spaces ' + LONG,
  picture: '- pic',
  number: '12. num ' + LONG,
  task: '- [ ] task ' + LONG,
  tail: 'tail',
  // Behind an empty line there is no list, and a tab is a loose one.
  gap: '',
  looseTab: '  \t  loose ' + LONG,
  gapToo: '',
  quotedTab: '> \t- quoted ' + LONG,
}
const NAMES = Object.keys(LINES)
const at = (name) => NAMES.indexOf(name) + 3
const NOTE = ['first', '', ...Object.values(LINES)].join('\n') + '\n\nlast\n' + '\nsome text\n'.repeat(60)

/** The lines whose indent is not the one Obsidian's loop finds, and those whose
 *  height is not the one CodeMirror holds. */
const WRONG = `(() => {
  const v = V(), wrong = [], rows = []
  for (const b of v.viewportLineBlocks) {
    const line = v.state.doc.lineAt(b.from)
    const node = v.domAtPos(line.from).node
    const el = (node.nodeType === 1 ? node : node.parentElement).closest('.cm-line')
    if (el === null) continue
    const height = el.getBoundingClientRect().height
    // The first block holds the title too.
    if (b.from > 0 && Math.abs(height - b.height) > 0.1) wrong.push(line.number + ' is ' + height.toFixed(1) + ' high, held as ' + b.height.toFixed(1))
    const m = /^([>\\s]*)(([*+-] |(\\d+)([.)] ))(?:\\[(.)\\] )?)?/.exec(line.text)
    rows.push({ line, el, end: el.classList.contains('nc-cb') ? 0 : m[0].length })
  }
  v.observer.ignore(() => {
    for (const { line, el, end } of rows) {
      const had = [el.style.textIndent, el.style.paddingInlineStart]
      el.style.textIndent = el.style.paddingInlineStart = ''
      let k = 0
      if (end > 0) {
        const left = el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)
        k = Math.floor(Math.abs(v.coordsAtPos(line.from + end, 1).right - left))
        if (k > el.offsetWidth / 2) k = Math.floor(Math.abs(v.coordsAtPos(line.from + end, -1).right - left))
      }
      ;[el.style.textIndent, el.style.paddingInlineStart] = had
      const want = k ? -k + 'px ' + k + 'px' : ' '
      if (had.join(' ') !== want) wrong.push(line.number + ' ' + JSON.stringify(line.text.slice(0, 12)) + ' has "' + had.join(' ') + '", wants "' + want + '"')
    }
  })
  return { read: rows.length > 5, wrong }
})()`

describe('the hanging indent after every kind of edit', { skip: SKIP, timeout: 120_000 }, () => {
  /** @type {any} */ let app
  before(async () => {
    app = await launch({ files: { 'a.md': NOTE }, note: 'a.md' })
    await app.evaluate(`(window.__warned = [], console.warn = (...a) => { window.__warned.push(a.join(' ')) }, 1)`)
  })
  after(async () => { await app?.close() })

  const right = async (what) => {
    await sleep(150)
    await app.frames()
    assert.deepEqual(await app.evaluate(WRONG), { read: true, wrong: [] }, what)
  }
  /** Replace `length` characters at column `col` of a line, caret behind them. */
  const edit = (name, col, length, insert) => app.evaluate(`(() => {
    const from = V().state.doc.line(${at(name)}).from + ${col}
    V().dispatch({ changes: { from, to: from + ${length}, insert: ${JSON.stringify(insert)} }, selection: { anchor: from + ${insert.length} } })
    return 1
  })()`)
  const caret = (name, col) => app.evaluate(`(V().dispatch({ selection: { anchor: V().state.doc.line(${name === null ? 1 : at(name)}).from + ${col} } }), 1)`)
  const type = async (text) => { for (const c of text) await app.key(c, c.toUpperCase().charCodeAt(0), c) }

  test('a note as it opens, and with the caret in every line', async () => {
    await right('opened')
    for (const name of NAMES) {
      await caret(name, Math.min(8, LINES[name].length))
      await right('caret in ' + name)
    }
    await caret(null, 0)
    await right('caret away')
  })

  test('typing beside a tab does not make the line walk', async () => {
    for (const [name, col] of [['looseTab', 5], ['quotedTab', 5], ['spacesAndTab', 5], ['tabAfterQuote', 2], ['tabItem', 3]]) {
      await caret(name, col)
      for (let i = 0; i < 3; i++) { await type('z'); await right(`letter ${i + 1} in ${name}`) }
      await edit(name, col, 3, '')
      await right('taken out of ' + name)
    }
  })

  test('a word that grows too long for the first row, and shrinks again', async () => {
    await edit('item', 2, 3, 'y'.repeat(70))
    await right('fits')
    await edit('item', 2, 70, 'y'.repeat(120))
    await right('does not fit')
    await edit('item', 2, 120, 'one')
    await right('fits again')
  })

  test('a picture in an item and a rule in a quote come and go', async () => {
    await edit('picture', 2, 3, PICTURE)
    await caret(null, 0)
    await right('the picture')
    await edit('picture', 2, PICTURE.length, 'pic')
    await right('no picture')
    await edit('quote', 2, 5, '---')
    await caret(null, 0)
    await right('the rule')
    await edit('quote', 2, 3, 'quote')
    await right('no rule')
  })

  test('a prefix that goes, and one that comes', async () => {
    for (const [name, n] of [['spaces', 3], ['tabItem', 3], ['number', 4]]) {
      const gone = LINES[name].slice(0, n)
      await edit(name, 0, n, '')
      await right(name + ' without its prefix')
      await edit(name, 0, 0, gone)
      await right(name + ' with it again')
    }
  })

  test('a code block that swallows the list and lets it go', async () => {
    await edit('tail', 0, 4, '```')
    await app.evaluate(`(V().dispatch({ changes: { from: V().state.doc.line(2).from, insert: '\`\`\`' } }), 1)`)
    await right('inside a code block')
    await app.evaluate(`(V().dispatch({ changes: { from: V().state.doc.line(2).from, to: V().state.doc.line(2).to } }), 1)`)
    await edit('tail', 0, 3, 'tail')
    await right('out of it')
  })

  test('other widths, and away and back', async () => {
    for (const width of [900, 700, 1200]) {
      await app.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
      await right('window ' + width)
    }
    await app.evaluate('(V().scrollDOM.scrollTop = 1e6, 1)')
    await sleep(200)
    await app.evaluate('(V().scrollDOM.scrollTop = 0, 1)')
    await right('scrolled away and back')
    // A window made much narrower can take more turns than CodeMirror allows
    // itself, however the indent is written; at most that once.
    assert.ok(await app.evaluate('window.__warned.splice(0).length') <= 1)
  })

  test('text from an input method in a line that is measured meanwhile', async () => {
    await caret('nested', 6)
    for (const text of ['に', 'にほ', 'にほんご']) {
      await app.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await right('composing ' + text)
    }
    await app.send('Input.insertText', { text: '日本語' })
    await right('composed')
    assert.equal(await app.evaluate(`V().state.doc.line(${at('nested')}).text`), LINES.nested.slice(0, 6) + '日本語' + LINES.nested.slice(6))
  })

  test('no edit made CodeMirror give up measuring', async () => {
    assert.deepEqual(await app.evaluate('window.__warned'), [])
  })
})

/** Every line a list line, none as tall as its neighbours. */
const LIST = 'A first line.\n\n' + Array.from({ length: 200 }, (_, i) =>
  ['- ', '    - ', '1. ', '- [ ] '][i % 4] + `row ${i} ` + 'some words that go on '.repeat(9).slice(0, 40 + (i * 53) % 150)).join('\n') + '\n'

describe('a key brings back a caret that was scrolled out of sight', { skip: SKIP, timeout: 120_000 }, () => {
  /** @type {any} */ let app
  before(async () => { app = await launch({ files: { 'a.md': LIST }, note: 'a.md' }) })
  after(async () => { await app?.close() })

  /** How far the caret is inside the pane, from its top and from its bottom. */
  const caret = () => app.evaluate(`(() => {
    const v = V(), c = v.coordsAtPos(v.state.selection.main.head), p = v.scrollDOM.getBoundingClientRect()
    return c === null ? null : { top: Math.round(c.top - p.top), bottom: Math.round(p.bottom - c.bottom) }
  })()`)
  const settled = async () => { await sleep(150); await app.frames() }

  test('from a wheel turned far down, with an arrow and with a letter', async () => {
    const lost = []
    for (const y of [330, 560]) for (const notches of [15, 24, 40]) for (const key of ['ArrowRight', 'x']) {
      await app.click(700, y)
      await app.key('y', 89, 'y')
      await settled()
      for (let i = 0; i < notches; i++) {
        await app.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 400, deltaX: 0, deltaY: 120 })
        await sleep(10)
      }
      await settled()
      const away = await caret()
      assert.ok(away === null || away.top < 0, 'fixture: the caret is still in sight')
      if (key === 'x') await app.key('x', 88, 'x')
      else await app.key(key, 39)
      await settled()
      const at = await caret()
      if (at === null || at.top < 0 || at.bottom < 0) lost.push({ y, notches, key, at })
      await app.evaluate('(V().scrollDOM.scrollTop = 0, 1)')
      await settled()
    }
    assert.deepEqual(lost, [])
  })
})
