/**
 * tools/pixel-gate.mjs -- two builds of Cairn, the same screens, zero different
 * pixels.
 *
 *   node tools/pixel-gate.mjs --against DIR [--out DIR] [--only SCENE] [--keep]
 *   node tools/pixel-gate.mjs --self-test
 *
 * DIR is a built checkout of the version to match (its electron-shell/app and
 * its core).  Both apps run headless on their own temp vault and state, are
 * driven by real mouse and key events through the screens below, and every
 * screen is compared byte for byte at 1x and 1.25x.  A difference writes both
 * pictures to --out and fails; `--keep` writes them all, to look at.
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
import { fileURLToPath } from 'node:url'
import { launch, SKIP, sleep } from '../electron-shell/cdp-drive.mjs'
import { fixture } from '../tests/frontend/_epub-fixture.mjs'
import { decodePng } from './png.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const W = 1200
const H = 800
const DPRS = [1, 1.25]
const MOD = process.platform === 'darwin' ? 4 : 2
const SHIFT = 8

const PNG_1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkYPjPgA0wYRUdtBIAO/8BD2l8wJgAAAAASUVORK5CYII=', 'base64')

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

const FILES = {
  'Note.md': NOTE,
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
  // The extension tag comes first in a row's text.
  const label = `const label = (e) => { const t = e.querySelector('.tr-tag')?.textContent ?? ''; const s = e.textContent; return t && s.startsWith(t) ? s.slice(t.length) : s };`
  const row = (name) => `(() => { ${label} return [...document.querySelectorAll('.tr')].find((e) => !e.hidden && label(e) === ${JSON.stringify(name)}) })()`
  return {
    waitFor, chord,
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

/** Each scene starts where the one before it ended. */
const SCENES = [
  ['note', async (d) => d.waitFor('the note', `V().state.doc.toString().includes('The river')`)],
  ['note-scrolled', async (d, app) => app.evaluate(`(document.querySelector('.cm-scroller').scrollTop = 700, 1)`)],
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
  ['search', async (d) => {
    await d.esc()
    await d.chord('f', 70, MOD | SHIFT)
    await d.waitFor('the search field', `!!document.querySelector('.search-panel input')`)
    await d.text('river')
    await d.waitFor('hits', `/Inside/.test(document.querySelector('.sr-list').textContent)`)
  }],
  ['search-closed', async (d) => d.chord('f', 70, MOD | SHIFT)],
  ['book', async (d) => {
    await d.clickRow('Book')
    await d.waitFor('the book', `/\\w/.test(document.querySelector('#reader')?.innerText ?? '')`)
  }],
  ['picture', async (d) => {
    await d.clickRow('Picture')
    await d.waitFor('the picture', `(() => { const i = document.querySelector('#preview img'); return !!i && i.complete && i.naturalWidth > 0 })()`)
  }],
  ['text-file', async (d) => {
    await d.clickRow('Plain')
    await d.waitFor('the text', `/With two lines/.test(document.querySelector('#preview')?.textContent ?? '')`)
  }],
  ['title-edit', async (d) => {
    await d.clickRow('Second note')
    await d.waitFor('the second note', `V().state.doc.toString().startsWith('The river again')`)
    await d.click(`document.querySelector('.nc-title')`)
    await d.waitFor('the title field', `document.activeElement?.className === 'nc-title-edit'`)
  }],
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
  ['journal', async (d) => {
    await d.click(`[...document.querySelectorAll('.tab')].find((t) => /Memoir/.test(t.textContent))`)
    await d.waitFor('the journal', `/river/.test(document.querySelector('#memoir textarea')?.value ?? '')`)
  }],
  ['conflict', async (d, app) => {
    await d.clickRow('Second note')
    await d.waitFor('the second note', `V().state.doc.toString().startsWith('The river again')`)
    await app.evaluate(`(V().dispatch({ changes: { from: 0, insert: 'mine ' }, userEvent: 'input.type' }), 1)`)
    writeFileSync(join(app.vault, 'Second note.md'), 'theirs\n')
    const later = new Date(Date.now() + 5000)
    utimesSync(join(app.vault, 'Second note.md'), later, later)
    await d.waitFor('the conflict bar', `/Keep mine/.test(document.body.innerText)`)
  }],
]

/* ── pictures ─────────────────────────────────────────────────────────── */

async function shoot(app, dpr) {
  await app.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: dpr, mobile: false })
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

async function take(checkout, { only, nudge = false }) {
  const app = await launch({ files: FILES, note: 'Note.md', main: join(checkout, 'electron-shell', 'app-main.mjs') })
  const shots = new Map()
  try {
    const d = driver(app)
    // The caret blinks; nothing else on screen moves by itself.
    await app.evaluate(`(document.head.append(Object.assign(document.createElement('style'), { textContent: '* { caret-color: transparent !important }' })), 1)`)
    for (const [name, go] of SCENES) {
      try {
        await go(d, app)
        await d.park()
        if (only && only !== name) continue
        if (nudge) await app.evaluate(`(document.body.append(Object.assign(document.createElement('div'), { id: 'nudge', style: 'position:fixed;left:600px;top:400px;width:1px;height:1px;background:#f0f;z-index:9999' })), 1)`)
        for (const dpr of DPRS) shots.set(`${name}@${dpr}`, await shoot(app, dpr))
        if (nudge) return shots
      } catch (e) {
        throw new Error(`${checkout}: scene '${name}': ${e.message}\n${app.stderr().slice(-600)}`)
      }
    }
    return shots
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

function report(ref, now, out) {
  let bad = 0
  for (const [name, a] of ref) {
    const b = now.get(name)
    const n = b ? different(a, b) : -1
    console.log(`${n === 0 ? 'same     ' : 'DIFFERENT'} ${name}${n === 0 ? '' : n < 0 ? '  (size or picture missing)' : `  ${n} px`}`)
    if (n !== 0) bad++
    else if (!keep) continue
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, name + '.ref.png'), a)
    if (b) writeFileSync(join(out, name + '.now.png'), b)
  }
  return bad
}

const args = process.argv.slice(2)
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined)
if (SKIP) { console.error('PIXEL-GATE result=NOT-RUN ' + SKIP); process.exit(2) }
const out = resolve(opt('--out') ?? join(tmpdir(), 'cairn-pixel-gate'))
const only = opt('--only')
const keep = args.includes('--keep')

if (args.includes('--self-test')) {
  const [a, b, c] = await Promise.all([take(ROOT, { only }), take(ROOT, { only }), take(ROOT, { only, nudge: true })])
  const same = report(a, b, out)
  const caught = [...c].every(([k, v]) => different(a.get(k), v) > 0)
  console.log(`PIXEL-GATE self-test=${same === 0 && caught ? 'PASS' : 'FAIL'} repeat_differences=${same} one_nudged_pixel_caught=${caught}`)
  process.exit(same === 0 && caught ? 0 : 1)
}

const against = opt('--against')
if (!against) { console.error('usage: node tools/pixel-gate.mjs --against DIR | --self-test'); process.exit(2) }
const [ref, now] = await Promise.all([take(resolve(against), { only }), take(ROOT, { only })])
const bad = report(ref, now, out)
console.log(`PIXEL-GATE result=${bad ? 'FAIL' : 'PASS'} pictures=${ref.size} different=${bad}${bad ? ' out=' + out : ''}`)
process.exit(bad ? 1 : 0)
