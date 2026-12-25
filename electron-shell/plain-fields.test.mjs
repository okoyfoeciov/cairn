/**
 * electron-shell/plain-fields.test.mjs -- every field for a secret or a name tells
 * macOS to leave its text alone.  This runs on every system and finds a field that
 * was forgotten; mac-app.test.mjs presses real keys in the same fields.
 *
 * Run: node --test electron-shell/plain-fields.test.mjs
 */

import { strict as assert } from 'node:assert'
import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'
import { emptied, held, PLAIN_FILES, PLAIN_PLACES } from './plain-fields.mjs'

test('no field for a secret or a name lets the system change its text', { skip: SKIP, timeout: 90_000 }, async () => {
  const app = await launch({ files: PLAIN_FILES, note: 'Creds.md' })
  const until = async (what, expr) => {
    for (let i = 0; i < 100; i++) { if (await app.evaluate(expr).catch(() => false)) return; await sleep(50) }
    assert.fail('never: ' + what)
  }
  const click = async (expr) => {
    await until(expr, `(${expr}).checkVisibility()`)
    const [x, y] = await app.evaluate(`(() => { const e = ${expr}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + Math.min(20, r.width / 2), r.y + r.height / 2] })()`)
    await app.click(x, y)
    await app.frames()
  }
  let fields = 0
  const look = async (what, field) => {
    await until(what, `(${field}).checkVisibility()`)
    // Chromium asks the first of these, and no other, before it replaces a word.
    assert.deepEqual(await app.evaluate(`['autocorrect', 'autocapitalize', 'spellcheck'].map((a) => ${field}.getAttribute(a))`), ['off', 'off', 'false'], what)
    await until(what, emptied(field))
    for (const c of 'a  b') await app.key(c, c === ' ' ? 32 : c.toUpperCase().charCodeAt(0), c)
    assert.equal(await app.evaluate(held(field)), 'a  b', what)
    fields += 1
  }
  const row = (note) => `[...document.querySelectorAll('.tr')].find((r) => r.textContent.trim() === '${note}')`
  try {
    for (const [note, open, names] of PLAIN_PLACES) {
      await click(row(note))
      if (open) await click(open)
      for (const [name, field] of Object.entries(names)) await look(`${name} in ${note}, ${open ?? 'open'}`, field)
    }
    assert.equal(fields, 18)

    await app.key('Escape', 27)
    await click(row('Codes'))
    await app.evaluate(`(${row('Codes')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 })), 1)`)
    await click(`[...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent.trim().startsWith('Rename'))`)
    await look('a name in the sidebar', `document.querySelector('.sidebar .inline-edit-input')`)
    await app.key('Escape', 27)

    // The name dialog: "Save as…", for a note whose file is gone.
    unlinkSync(join(app.vault, 'Codes.md'))
    await click(`document.querySelector('.note-saveas')`)
    await look('the name dialog', `document.querySelector('body > div > div > .inline-edit-input')`)
    assert.equal(fields, 20)
  } finally { await app.close() }
})
