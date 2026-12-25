/**
 * tools/pixel-gate.mjs -- two builds of Cairn, the same screens, zero different
 * pixels.
 *
 *   node tools/pixel-gate.mjs --against DIR [--out DIR] [--only SCENE]
 *                             [--scale N] [--keep]
 *   node tools/pixel-gate.mjs --self-test
 *
 * DIR is a built checkout of the version to match (its electron-shell/app, its
 * core and its node_modules/electron).  Both apps run headless on their own temp vault and state, are
 * driven by real mouse and key events through the screens below, and every
 * screen is compared byte for byte at 1x and 1.25x.  A difference writes both
 * pictures to --out and fails; `--keep` writes them all, to look at.
 *
 * Beside each picture stand the positions of the note's lines and of every row
 * of text in them: they reach below the edge of the picture, and they say which
 * line moved.  The list scenes have them at three scales more.  `--scale` takes
 * one scale only.
 *
 * Chromium can draw the same letters a little differently from one start to the
 * next (KNOWN-ISSUES LP-11), so a scene that differs is taken again, at most
 * twice more, and fails when it never matches.  A change of ours differs every
 * time.
 *
 * `--self-test` compares this checkout with itself, then with itself plus one
 * nudged pixel: the first must pass and the second must fail, or a pass of the
 * gate means nothing.
 *
 * It proves "same as DIR", not "same as Obsidian".
 */

import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SKIP, sleep } from '../electron-shell/cdp-drive.mjs'
import { offscreenAt } from '../electron-shell/have-display.mjs'
import { fixture } from '../tests/frontend/_epub-fixture.mjs'
import { decodePng } from './png.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const W = 1200
const H = 800
/** Pictures and positions at these scales ... */
const SCALES = [1, 1.25]
/** ... and the positions of the list scenes at these, which a zoomed window has. */
const ZOOMED = [1.1, 1.3, 1.7]
const MOD = process.platform === 'darwin' ? 4 : 2
const SHIFT = 8

const PNG_1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkYPjPgA0wYRUdtBIAO/8BD2l8wJgAAAAASUVORK5CYII=', 'base64')

// 1000 x 40, wider than a list item of the note.
const PNG_WIDE = 'iVBORw0KGgoAAAANSUhEUgAAA+gAAAAoCAIAAADiwUeaAAAAyUlEQVR42u3WQQ0AAAgDsclB4uRjA5ImVXCvy7QAAMBxkQAAAIw7AABg3AEAwLgDAADGHQAAMO4AAGDcAQAA4w4AABh3AAAw7gAAgHEHAADjDgAAGHcAAMC4AwCAcQcAAIw7AABg3AEAwLgDAADGHQAAMO4AAGDcAQAA4w4AAMYdAAAw7gAAgHEHAADjDgAAGHcAAMC4AwCAcQcAAIw7AAAYdwAAwLgDAADGHQAAjDsAAGDcAQAA4w4AAMYdAAAw7gAAgHEHAIAPFnbP7/d6ki4HAAAAAElFTkSuQmCC'

// The well-known example seed, nobody's credential.
const SEED = 'JBSWY3DPEHPK3PXP'

const NOTE = `---
tags: [river, stone]
status: open
---
# The river
Plain text with **bold**, *italic*, ==marked==, ~~struck~~ and \`code\`.
A [[Second note]] link, a [web link](https://example.com) and https://example.com bare.

## A list
- one
    - nested one
- two
1. first
2. second
- [ ] a task
- [x] a done task

> A quote that runs on for long enough to wrap onto a second line in a pane of this width, or so one hopes.

| Name | Count |
| ---- | ----: |
| river | 12 |
| stone | 3 |

\`\`\`js
const river = 1
\`\`\`

---
### Smaller
${Array.from({ length: 40 }, (_, i) => `Line ${i + 1} about the river and the stone.`).join('\n\n')}
`

const W40 = 'some words that go on '.repeat(9)

/** The shapes a wrapped list line comes in. */
const LISTS = `A first line, for the caret.

- short
- plain ${W40}
    - nested four ${W40}
        - nested eight ${W40}
\t- nested by a tab ${W40}
  and its continuation ${W40}
1. one ${W40}
100. a hundred ${W40}
- [ ] a task ${W40}
    - [x] a done task ${W40}
> - an item in a quote ${W40}
- > a quote in an item ${W40}
> > 12. a number two quotes deep ${W40}
> a plain quote ${W40}

The last line of the lists. ${W40}

${Array.from({ length: 60 }, (_, i) => `${i % 2 ? '    ' : ''}- item ${i} ${W40}`).join('\n')}
`

/** The shapes where a line that has its indent wraps or advances otherwise
 *  than the same line without it. */
const EDGES = `A first line.

- ${'x'.repeat(300)}
- ${'y'.repeat(74)} ${W40}

  \t  a tab outside any list ${W40}

> \t- a tab behind a quote ${W40}

   three spaces, no list ${W40}

${'    '.repeat(11)}- more than half the way ${W40}

${'> '.repeat(70)}a prefix longer than a row ${W40}

- item

> quote

- fenced ${W40}
- fenced too ${W40}

The end.
`

/** A letter with so many accents that it reaches far into the lines above and
 *  below.  Which of two lines is painted over the other shows only there. */
const TALL = 'tall x' + '\u0301\u0323'.repeat(9) + 'g '
const REACHING = `A first line.
${TALL}plain
==marked ${TALL}river== and \`code ${TALL}\` and **bold ${TALL}**
plain ${TALL}
> quote ${TALL}river
> > deeper ${TALL}
plain ${TALL}river
- item ${TALL}
- [ ] task ${TALL}river
1. number ${TALL}
# Heading ${TALL}
plain ${TALL}

\`\`\`js
const river = 1 ${TALL}
const river = 2 ${TALL}
\u2502 \u2502 \u251c\u2500\u2500 ${TALL}
\`\`\`
${TALL}river
![pasted image](data:image/png;base64,${PNG_1.toString('base64')}) ${TALL}
${TALL}river

\`\`\`totp
# Example
${SEED}
\`\`\`
${TALL}
---
${TALL}river
`

/** The caret blinks; nothing else on screen moves by itself.  And the tick of a
 *  done task is a page of its own at scale 1: a font first used while that page
 *  is laid out keeps its metrics (KNOWN-ISSUES LP-11), so lines move by a pixel
 *  as luck has it.  So the app starts on a note without one, and the last scene
 *  shows it. */
const QUIET = `* { caret-color: transparent !important }
.nc-task input:checked::after { -webkit-mask-image: none !important }`

const FILES = {
  'Note.md': NOTE,
  'Lists.md': LISTS,
  'Edges.md': EDGES,
  'Reaching.md': REACHING,
  'Second note.md': 'The river again.\nAnd once more, the river.\n',
  'Memoir.md': 'Today I walked along the river.\n',
  'Codes.md': `Codes.\n\n\`\`\`totp\n# Example\n${SEED}\n# On call\n# comment: the shared phone\n${SEED}\n# Broken\n!!!not-base32!!!\n\`\`\`\n\nThe end.\n`,
  'Keys.md': `---\ncairn-type: secrets\n---\n\n\`\`\`totp\n# Example\n# comment: for work\n${SEED}\n\`\`\`\n\n\`\`\`secret\n# Mail\n# comment: billing\nnot-a-real-one\n# Two lines\nalpha\nbeta\n\`\`\`\n`,
  'Book.epub': Buffer.from(fixture()),
  'Picture.png': PNG_1,
  'Plain.txt': 'A plain text file.\nWith two lines.\n',
  'Folder/Inside.md': 'Inside, a river.\n',
  'Folder/Deeper/Deepest.md': 'Deepest.\n',
  'Archive/Old.md': 'Old.\n',
}

/* ── driving ──────────────────────────────────────────────────────────── */

function driver(app) {
  const at = (expr) => app.evaluate(`(() => { const e = ${expr}; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + Math.min(40, b.width / 2), y: b.top + b.height / 2 } })()`)
  const waitFor = async (what, expr) => {
    for (let i = 0; i < 100; i++) {
      if (await app.evaluate(expr).catch(() => false)) return
      await sleep(50)
    }
    const rows = await app.evaluate(`[...document.querySelectorAll('.tr')].filter((e) => !e.hidden).map((e) => e.textContent).join(', ')`).catch(() => '?')
    throw new Error(`never appeared: ${what} (tree: ${rows})`)
  }
  const chord = async (key, code, modifiers) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await app.send('Input.dispatchKeyEvent', { type, key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers })
    }
  }
  const mouse = async (p, button = 'left') => {
    await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button, clickCount: 1 })
    await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button, clickCount: 1 })
  }
  /** The caret, put at a column of the first line that contains `words`. */
  const caret = async (words, column) => {
    await app.evaluate(`(() => {
      const v = V(), at = v.state.doc.toString().indexOf(${JSON.stringify(words)})
      if (at < 0) throw new Error('no line with ' + ${JSON.stringify(words)})
      const line = v.state.doc.lineAt(at)
      v.focus()
      v.dispatch({ selection: { anchor: ${column} < 0 ? line.to : line.from + ${column} }, scrollIntoView: true })
      return 1
    })()`)
    // The next step may scroll, and this one has to be done scrolling first.
    await app.frames()
  }
  // The extension tag comes first in a row's text.
  const label = `const label = (e) => { const t = e.querySelector('.tr-tag')?.textContent ?? ''; const s = e.textContent; return t && s.startsWith(t) ? s.slice(t.length) : s };`
  const row = (name) => `(() => { ${label} return [...document.querySelectorAll('.tr')].find((e) => !e.hidden && label(e) === ${JSON.stringify(name)}) })()`
  return {
    waitFor, chord, caret,
    /** The sidebar's edge, dragged to `x`. */
    dragSidebar: async (x) => {
      const from = await app.evaluate(`(() => { const b = document.querySelector('.sidebar-resize').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 300 } })()`)
      const event = (type, px) => app.send('Input.dispatchMouseEvent', { type, x: px, y: from.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
      await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
      await event('mousePressed', from.x)
      for (let i = 1; i <= 4; i++) await event('mouseMoved', Math.round(from.x + (x - from.x) * i / 4))
      await event('mouseReleased', x)
    },
    text: (t) => app.send('Input.insertText', { text: t }),
    esc: () => app.key('Escape', 27),
    click: async (expr, button) => {
      await waitFor(expr, `!!(${expr})`)
      await mouse(await at(expr), button)
    },
    clickRow: async (name, button) => {
      await waitFor('row ' + name, `!!(${row(name)})`)
      // A second click too soon is a double click, and the rows are recycled.
      await sleep(400)
      await mouse(await at(row(name)), button)
    },
    /** Off every control, so no hover state leaks into a picture. */
    park: () => app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: W - 3, y: H - 3 }),
  }
}

const SCROLL = (y) => `(V().scrollDOM.scrollTop = ${y}, 1)`
/** All the text of the field that has the caret, and there must be some: a
 *  picture without a selection would match for nothing. */
const SELECT = `(() => {
  const e = document.activeElement
  if (e.select) e.select()
  else getSelection().selectAllChildren(e)
  if ((e.select ? e.value.slice(e.selectionStart, e.selectionEnd) : getSelection().toString()) === '') throw new Error('nothing is selected in ' + e.className)
  return 1
})()`
const TREE = (how) => `(document.querySelector('.tree-scroller').style.visibility = '${how}', 1)`

/** Each scene starts where the one before it ended, and 'lists' anywhere. */
const SCENES = [
  ['note', async (d) => {
    await d.clickRow('Note')
    await d.waitFor('the note', `V().state.doc.toString().includes('# The river')`)
  }],
  ['note-scrolled', async (d, app) => app.evaluate(`(document.querySelector('.cm-scroller').scrollTop = 700, 1)`)],
  ['note-selected', async (d, app) => {
    await app.evaluate(`(V().focus(), V().dispatch({ selection: { anchor: 0, head: V().state.doc.length } }), 1)`)
    await app.evaluate(SCROLL(0))
  }],
  ['note-selected-far', async (d, app) => app.evaluate(SCROLL(500))],
  ['property-selected', async (d, app) => {
    await d.caret('# The river', 0)
    await app.evaluate(SCROLL(0))
    await d.waitFor('the properties', `!!document.querySelector('.metadata-input-longtext')`)
    await app.evaluate(`(document.querySelector('.metadata-input-longtext').focus(), ${SELECT})`)
  }],
  ['folders-open', async (d) => {
    await d.clickRow('Folder')
    await d.clickRow('Deeper')
    await d.waitFor('the deepest row', `[...document.querySelectorAll('.tr')].some((e) => !e.hidden && e.textContent.startsWith('Deepest'))`)
  }],
  ['row-menu', async (d) => {
    await d.clickRow('Second note', 'right')
    await d.waitFor('the menu', `!!document.querySelector('.ctx-menu')`)
  }],
  ['delete-dialog', async (d) => {
    await d.click(`[...document.querySelectorAll('.ctx-item')].find((e) => /^Delete/.test(e.textContent.trim()))`)
    await d.waitFor('the dialog', `!!document.querySelector('.nc-modal')`)
  }],
  ['dialog-closed', async (d) => {
    await d.esc()
    await d.waitFor('no dialog', `!document.querySelector('.nc-modal')`)
  }],
  ['find', async (d) => {
    await d.click(`document.querySelector('.cm-line')`)
    await d.chord('f', 70, MOD)
    await d.waitFor('the find bar', `!!document.querySelector('.find-bar:not([hidden]) .find-input')`)
    await d.text('river')
    await d.waitFor('matches', `/\\d/.test(document.querySelector('.find-bar:not([hidden]) .find-count').textContent)`)
  }],
  ['find-selected', async (d, app) => app.evaluate(SELECT)],
  ['search', async (d) => {
    await d.esc()
    await d.chord('f', 70, MOD | SHIFT)
    await d.waitFor('the search field', `!!document.querySelector('.search-panel input')`)
    await d.text('river')
    await d.waitFor('hits', `/Inside/.test(document.querySelector('.sr-list').textContent)`)
  }],
  ['search-selected', async (d, app) => app.evaluate(SELECT)],
  ['search-closed', async (d) => d.chord('f', 70, MOD | SHIFT)],
  ['book', async (d) => {
    await d.clickRow('Book')
    await d.waitFor('the book', `/\\w/.test(document.querySelector('#reader')?.innerText ?? '')`)
  }],
  // The word under the pointer and the picked one, as the reader marks them.
  ['book-marked', async (d, app) => app.evaluate(`(() => {
    const walk = document.createTreeWalker(document.querySelector('#reader'), NodeFilter.SHOW_TEXT), words = []
    for (let n; (n = walk.nextNode()) && words.length < 24;) {
      if (n.data.trim().length < 12 || n.parentElement.getClientRects().length === 0) continue
      const r = new Range()
      r.setStart(n, 0)
      r.setEnd(n, 9)
      words.push(r)
    }
    if (words.length < 2) throw new Error('no words in the book')
    CSS.highlights.set('cairn-explain-hover', new Highlight(...words.filter((_, i) => i % 3 !== 1)))
    CSS.highlights.set('cairn-explain-mark', new Highlight(...words.filter((_, i) => i % 3 !== 0)))
    return 1
  })()`)],
  ['picture', async (d) => {
    await d.clickRow('Picture')
    await d.waitFor('the picture', `(() => { const i = document.querySelector('#preview img'); return !!i && i.complete && i.naturalWidth > 0 })()`)
  }],
  ['text-file', async (d) => {
    await d.clickRow('Plain')
    await d.waitFor('the text', `/With two lines/.test(document.querySelector('#preview')?.textContent ?? '')`)
  }],
  ['text-file-selected', async (d, app) => app.evaluate(`(getSelection().selectAllChildren(document.querySelector('#preview')), 1)`)],
  ['title-edit', async (d) => {
    await d.clickRow('Second note')
    await d.waitFor('the second note', `V().state.doc.toString().startsWith('The river again')`)
    await d.click(`document.querySelector('.nc-title')`)
    await d.waitFor('the title field', `document.activeElement?.className === 'nc-title-edit'`)
  }],
  ['title-selected', async (d, app) => app.evaluate(SELECT)],
  ['title-refused', async (d, app) => {
    await app.evaluate(`(document.activeElement.select(), 1)`)
    await d.text('Note')
    await app.key('Enter', 13)
    await d.waitFor('the refusal', `!!document.querySelector('.nc-title-error:not([hidden])')`)
    // The red flash lasts 200 ms, less than a picture takes, so it is put back.
    await d.waitFor('the end of the flash', `!document.querySelector('.nc-title-edit.bad')`)
    await app.evaluate(`(document.querySelector('.nc-title-edit').classList.add('bad'), 1)`)
  }],
  ['title-closed', async (d) => {
    await d.esc()
    await d.waitFor('the title at rest', `!document.querySelector('.nc-title-edit')`)
  }],
  ['codes', async (d) => {
    await d.clickRow('Codes')
    await d.waitFor('the codes', `document.querySelectorAll('.nc-totp-row').length === 3`)
  }],
  ['codes-form', async (d, app) => {
    await d.click(`document.querySelector('.nc-totp-add')`)
    await d.waitFor('the form', `!!document.querySelector('.nc-totp-form:not([hidden])')`)
    await app.evaluate(`(document.querySelector('.nc-totp-seed').value = 'not!base32!', 1)`)
    await d.click(`document.querySelector('.nc-totp-save')`)
    await d.waitFor('the refusal', `!!document.querySelector('.nc-totp-msg:not(:empty)')`)
  }],
  ['codes-form-selected', async (d, app) => app.evaluate(`(document.querySelector('.nc-totp-seed').focus(), ${SELECT})`)],
  ['lists', async (d) => {
    await d.clickRow('Lists')
    await d.waitFor('the lists', `V().state.doc.toString().includes('for the caret')`)
  }],
  ['lists-caret', async (d, app) => {
    await d.caret('nested four', 0)
    for (let i = 0; i < 6; i++) await app.key('ArrowRight', 39)
    for (let i = 0; i < 4; i++) await app.key('ArrowDown', 40)
  }],
  ['lists-typed', async (d) => {
    await d.caret('- plain', 30)
    for (const c of 'typed ') await d.text(c)
  }],
  ['lists-undone', async (d) => d.chord('z', 90, MOD)],
  ['lists-new-item', async (d, app) => {
    await d.caret('nested four', -1)
    await app.key('Enter', 13, '\r')
    await d.text('- a new item ' + W40)
  }],
  ['lists-prefix-gone', async (d, app) => {
    await d.caret('nested eight', 0)
    for (let i = 0; i < 10; i++) await app.key('Delete', 46)
  }],
  ['lists-unfocused', async (d, app) => app.evaluate(`(V().contentDOM.blur(), 1)`)],
  ['lists-find', async (d) => {
    await d.caret('- short', 0)
    await d.chord('f', 70, MOD)
    await d.waitFor('the find bar', `!!document.querySelector('.find-bar:not([hidden]) .find-input')`)
    await d.text('on some')
    await d.waitFor('matches', `/\\d/.test(document.querySelector('.find-bar:not([hidden]) .find-count').textContent)`)
  }],
  ['lists-selected', async (d, app) => {
    await d.esc()
    await app.evaluate(`(V().focus(), V().dispatch({ selection: { anchor: 0, head: V().state.doc.length } }), 1)`)
  }],
  ['lists-narrow', async (d) => {
    await d.caret('for the caret', 3)
    await d.dragSidebar(640)
  }],
  ['lists-narrow-typed', async (d) => {
    await d.caret('a done task', 40)
    await d.text('typed ')
  }],
  ['lists-wide', async (d) => d.dragSidebar(240)],
  // The caret stays behind on a wrapped item, far outside the rendered lines.
  ['lists-far', async (d, app) => {
    await d.caret('a hundred', 20)
    await app.evaluate(SCROLL(4000))
  }],
  ['lists-farther', async (d, app) => app.evaluate(SCROLL(4700))],
  ['lists-back', async (d, app) => app.evaluate(SCROLL(0))],
  ['edges', async (d) => {
    await d.clickRow('Edges')
    await d.waitFor('the edges', `V().state.doc.toString().includes('outside any list')`)
  }],
  ['edges-caret', async (d, app) => {
    await d.caret('outside any list', 0)
    for (let i = 0; i < 8; i++) await app.key('ArrowRight', 39)
  }],
  ['edges-typed', async (d, app) => {
    await d.caret('behind a quote', 12)
    await d.text('typed ')
    await d.caret('- item', 6)
    // The item has its indent before the word is too long.  A frame after each
    // piece, as after a key: how many pieces share one is luck otherwise.
    for (const piece of [...Array(18).fill('zzzzzzzz'), ' ' + W40]) {
      await d.text(piece)
      await app.frames()
    }
  }],
  ['edges-undone', async (d) => d.chord('z', 90, MOD)],
  ['edges-spaces-gone', async (d, app) => {
    await d.caret('three spaces', 0)
    for (let i = 0; i < 3; i++) await app.key('Delete', 46)
  }],
  ['edges-picture', async (d, app) => {
    await d.caret('- fenced too', 2)
    await d.text(`![pasted image](data:image/png;base64,${PNG_WIDE})`)
    await d.waitFor('the picture', `document.querySelector('.cm-line .nc-img')?.naturalWidth === 1000`)
    // Whether the picture was there when the typing scrolled is luck.
    await app.frames()
    await app.evaluate(SCROLL(300))
  }],
  // A rule is as wide as its line, and shows only once the caret is elsewhere.
  ['edges-rule', async (d, app) => {
    await d.caret('> quote', 2)
    for (let i = 0; i < 5; i++) await app.key('Delete', 46)
    await d.text('---')
    await d.caret('The end.', 0)
  }],
  ['edges-fenced', async (d) => {
    await d.caret('- fenced ', 0)
    await d.text('```\n')
  }],
  ['edges-unfenced', async (d, app) => {
    for (let i = 0; i < 4; i++) await app.key('Backspace', 8)
  }],
  ['edges-narrow', async (d) => {
    await d.caret('A first line.', 0)
    await d.dragSidebar(640)
  }],
  ['edges-middle', async (d) => d.dragSidebar(412)],
  ['reaching', async (d, app) => {
    await d.clickRow('Reaching')
    await d.waitFor('the tall letters', `document.querySelectorAll('.cm-line .nc-img').length === 1 && !!document.querySelector('.nc-totp-row')`)
    // Where a note opens is not a matter of drawing (`reading-place.test.mjs`):
    // some builds open it where the note before was.
    await app.evaluate(SCROLL(0))
  }],
  ['reaching-find', async (d) => {
    await d.caret('A first line.', 0)
    await d.chord('f', 70, MOD)
    await d.waitFor('the find bar', `!!document.querySelector('.find-bar:not([hidden]) .find-input')`)
    await d.text('river')
    await d.waitFor('matches', `/\\d/.test(document.querySelector('.find-bar:not([hidden]) .find-count').textContent)`)
  }],
  ['reaching-selected', async (d, app) => {
    await d.esc()
    await app.evaluate(`(V().focus(), V().dispatch({ selection: { anchor: 0, head: V().state.doc.length } }), 1)`)
    await app.evaluate(SCROLL(0))
  }],
  ['reaching-caret', async (d, app) => {
    await d.caret('const river = 2', 5)
    await app.evaluate(SCROLL(0))
  }],
  ['secret-note', async (d) => {
    await d.clickRow('Keys')
    await d.waitFor('the secret view', `document.querySelectorAll('.is-secret .nc-secrets-row').length === 3`)
  }],
  ['secret-form', async (d) => {
    await d.click(`document.querySelector('.nc-secrets-show')`)
    await d.waitFor('the value', `!!document.querySelector('.nc-secrets-value.is-shown')`)
    for (const i of [0, 1]) await d.click(`document.querySelectorAll('.nc-secrets-section')[${i}].querySelector('.nc-secrets-add')`)
    await d.waitFor('both forms', `document.querySelectorAll('.nc-secrets-form:not([hidden])').length === 2`)
  }],
  ['secret-form-selected', async (d, app) => app.evaluate(`(() => {
    const field = [...document.querySelectorAll('.nc-secrets-form textarea, .nc-secrets-form input')].filter((e) => e.getClientRects().length > 0 && e.type !== 'button').pop()
    field.value = 'some words to select'
    field.focus()
    return ${SELECT}
  })()`)],
  ['journal', async (d) => {
    await d.click(`[...document.querySelectorAll('.tab')].find((t) => /Memoir/.test(t.textContent))`)
    await d.waitFor('the journal', `/river/.test(document.querySelector('#memoir textarea')?.value ?? '')`)
  }],
  ['journal-selected', async (d, app) => app.evaluate(`(document.querySelector('#memoir textarea').focus(), ${SELECT})`)],
  // The copy the app keeps of a conflict has the time in its name, so from here
  // on the tree shows nothing.
  ['conflict', async (d, app) => {
    await d.clickRow('Second note')
    await app.evaluate(TREE('hidden'))
    await d.waitFor('the second note', `V().state.doc.toString().startsWith('The river again')`)
    await app.evaluate(`(V().dispatch({ changes: { from: 0, insert: 'mine ' }, userEvent: 'input.type' }), 1)`)
    writeFileSync(join(app.vault, 'Second note.md'), 'theirs\n')
    const later = new Date(Date.now() + 5000)
    utimesSync(join(app.vault, 'Second note.md'), later, later)
    await d.waitFor('the conflict bar', `/Keep mine/.test(document.body.innerText)`)
  }],
  ['tick', async (d, app) => {
    await d.click(`[...document.querySelectorAll('button')].find((e) => /^Keep mine/.test(e.textContent.trim()))`)
    await d.waitFor('no conflict bar', `!/Keep mine/.test(document.body.innerText)`)
    await app.evaluate(TREE('visible'))
    await d.clickRow('Lists')
    await d.waitFor('the lists', `V().state.doc.toString().includes('for the caret')`)
    await app.evaluate(TREE('hidden'))
    await app.evaluate(`(document.querySelector('#quiet').textContent = '* { caret-color: transparent !important }', 1)`)
    await app.evaluate(SCROLL(0))
  }],
]

/* ── pictures ─────────────────────────────────────────────────────────── */

async function shoot(app) {
  let last = null
  // Two identical pictures in a row: whatever was still settling has settled.
  // The end of an easing moves less than a pixel per picture, so nothing may be
  // animating either; an endless animation (the caret) does not count.
  const MOVING = `document.getAnimations().some((a) =>
    a.playState === 'running' && Number.isFinite(a.effect.getComputedTiming().endTime))`
  for (let i = 0; i < 25; i++) {
    await app.frames()
    if (await app.evaluate(MOVING)) {
      await sleep(60)
      continue
    }
    const { data } = await app.send('Page.captureScreenshot', { format: 'png' })
    if (data === last) return Buffer.from(data, 'base64')
    last = data
    await sleep(60)
  }
  throw new Error('the picture never settled')
}

/** Where each line of the note is: its box, every row of its text, and the
 *  height CodeMirror believes it has, which decides where a click lands. */
const LINES = `(() => {
  const n = (x) => +x.toFixed(3), box = (b) => [n(b.left), n(b.top), n(b.width), n(b.height)].join(' ')
  const out = {}
  document.querySelectorAll('.cm-line').forEach((e, i) => {
    const r = document.createRange()
    r.selectNodeContents(e)
    out[i + ' ' + e.textContent.trim().slice(0, 24)] = [e.getBoundingClientRect(), ...r.getClientRects()].map(box).join(' | ')
  })
  for (const b of V().viewportLineBlocks) out['block at ' + b.from] = n(b.top) + ' ' + n(b.height)
  return out
})()`

/** The same answer twice in a row, for the reason the pictures have. */
async function positions(app) {
  let last = null
  for (let i = 0; i < 25; i++) {
    await app.frames()
    const now = await app.evaluate(LINES)
    if (JSON.stringify(now) === JSON.stringify(last)) return now
    last = now
    await sleep(40)
  }
  throw new Error('the lines never settled')
}

/**
 * One start of the app at one scale, through the scenes.  `wanted` is a set of
 * scene names, or nothing for all of them.
 *
 * The scale is Chromium's own switch and stays: a font keeps the metrics of the
 * scale it was first used at, and is first used again whenever the garbage
 * collector took it.
 */
async function take(checkout, scale, { wanted, nudge = false }) {
  // Its own launcher, and so its own Electron: a new engine is compared like any other change.
  const { launch } = await import(pathToFileURL(join(checkout, 'electron-shell', 'cdp-drive.mjs')).href)
  const app = await launch({
    files: FILES,
    note: 'Second note.md',
    main: join(checkout, 'electron-shell', 'app-main.mjs'),
    // Without partial raster every picture is painted whole.  With it, a spot
    // where text once was can stay one level off in one colour.
    args: [...offscreenAt(scale), '--disable-partial-raster'],
  })
  const shots = new Map()
  const lines = new Map()
  const pictures = !ZOOMED.includes(scale)
  try {
    const d = driver(app)
    const dpr = await app.evaluate('devicePixelRatio')
    if (Math.abs(dpr - scale) > 0.001) throw new Error(`the app runs at scale ${dpr}, not at ${scale}`)
    // At an odd scale a window without a screen gets a rounded size, and each engine rounds its own way.
    if (!pictures) await app.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 0, mobile: false })
    await app.evaluate(`(document.head.append(Object.assign(document.createElement('style'), { id: 'quiet', textContent: ${JSON.stringify(QUIET)} })), 1)`)
    for (const [name, go] of SCENES) {
      if (!pictures && !/^(lists|edges)/.test(name)) continue
      try {
        await go(d, app)
        await d.park()
        // Every scene settles, a skipped one too, so the next starts from the same.
        const here = await positions(app)
        if (wanted && !wanted.has(name)) continue
        lines.set(name, here)
        if (!pictures) continue
        if (nudge) await app.evaluate(`(document.body.append(Object.assign(document.createElement('div'), { id: 'nudge', style: 'position:fixed;left:600px;top:400px;width:1px;height:1px;background:#f0f;z-index:9999' })), 1)`)
        shots.set(name, await shoot(app))
        if (nudge) break
      } catch (e) {
        throw new Error(`${checkout}: scene '${name}': ${e.message}\n${app.stderr().slice(-600)}`)
      }
    }
    return { shots, lines }
  } finally {
    await app.close()
  }
}

/** Number of pixels that differ, or -1 when the sizes do. */
function different(a, b) {
  if (a.equals(b)) return 0
  const x = decodePng(a)
  const y = decodePng(b)
  if (x.width !== y.width || x.height !== y.height) return -1
  const n = x.data.length / (x.width * x.height)
  let count = 0
  for (let p = 0; p < x.data.length; p += n) {
    for (let c = 0; c < n; c++) if (x.data[p + c] !== y.data[p + c]) { count++; break }
  }
  return count
}

/** The lines that are not where they were, and the first one in full. */
function moved(a, b) {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
  return keys.length === 0 ? null : `${keys.length} lines, first '${keys[0]}'\n    ref ${a[keys[0]]}\n    now ${b[keys[0]]}`
}

/** What differs in one scene, or null. */
function compareScene(name, scale, ref, now, out) {
  const file = `${name}@${scale}`
  const said = []
  const why = now.lines.has(name) ? moved(ref.lines.get(name), now.lines.get(name)) : 'missing'
  if (why !== null) said.push('MOVED     ' + file + '  ' + why)
  const a = ref.shots.get(name)
  if (a) {
    const b = now.shots.get(name)
    const n = b ? different(a, b) : -1
    if (n !== 0) said.push(`DIFFERENT ${file}  ${n < 0 ? '(size or picture missing)' : n + ' px'}`)
    if (n !== 0 || keep) {
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, file + '.ref.png'), a)
      if (b) writeFileSync(join(out, file + '.now.png'), b)
    }
  }
  return said.length === 0 ? null : said.join('\n')
}

/** Both checkouts at one scale, compared; the scenes that differ are taken
 *  again.  The names of those that never matched. */
async function compare(refDir, nowDir, scale, out) {
  let wanted = only ? new Set([only]) : undefined
  let first = null
  for (let i = 0; ; i++) {
    // Settled, not all: when one fails, the other still closes its app.
    const both = await Promise.allSettled([take(refDir, scale, { wanted }), take(nowDir, scale, { wanted })])
    for (const r of both) if (r.status === 'rejected') throw r.reason
    const [ref, now] = both.map((r) => r.value)
    first ??= ref
    const bad = []
    for (const name of ref.lines.keys()) {
      const said = compareScene(name, scale, ref, now, out)
      console.log(said ?? `same      ${name}@${scale}`)
      if (said !== null) bad.push(name)
    }
    if (bad.length === 0 || i === 2) return { ref: first, bad }
    console.log(`taking ${bad.length} again`)
    wanted = new Set(bad)
  }
}

const args = process.argv.slice(2)
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined)
if (SKIP) { console.error('PIXEL-GATE result=NOT-RUN ' + SKIP); process.exit(2) }
const out = resolve(opt('--out') ?? join(tmpdir(), 'cairn-pixel-gate'))
const only = opt('--only')
const keep = args.includes('--keep')
const scales = opt('--scale') ? [Number(opt('--scale'))] : [...SCALES, ...ZOOMED]

if (args.includes('--self-test')) {
  const scale = scales[0]
  const { ref, bad } = await compare(ROOT, ROOT, scale, out)
  const nudged = await take(ROOT, scale, { wanted: only ? new Set([only]) : undefined, nudge: true })
  const caught = nudged.shots.size > 0 && [...nudged.shots].every(([k, v]) => different(ref.shots.get(k), v) > 0)
  const was = [...ref.lines.values()][0]
  const line = Object.keys(was)[0]
  const lineCaught = moved(was, { ...was, [line]: was[line] + '1' }) !== null
  const ok = bad.length === 0 && caught && lineCaught
  console.log(`PIXEL-GATE self-test=${ok ? 'PASS' : 'FAIL'} repeat_differences=${bad.length} one_nudged_pixel_caught=${caught} one_moved_line_caught=${lineCaught}`)
  process.exit(ok ? 0 : 1)
}

const against = opt('--against')
if (!against) { console.error('usage: node tools/pixel-gate.mjs --against DIR | --self-test'); process.exit(2) }
let pictures = 0, positionsRead = 0, bad = 0
for (const scale of scales) {
  const got = await compare(resolve(against), ROOT, scale, out)
  pictures += got.ref.shots.size
  positionsRead += got.ref.lines.size
  bad += got.bad.length
}
console.log(`PIXEL-GATE result=${bad ? 'FAIL' : 'PASS'} scales=${scales.join(',')} pictures=${pictures} positions=${positionsRead} different=${bad}${bad ? ' out=' + out : ''}`)
process.exit(bad ? 1 : 0)
