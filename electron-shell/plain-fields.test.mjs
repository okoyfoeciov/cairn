/**
 * electron-shell/plain-fields.test.mjs -- a secret and its name stay as they were
 * typed.  macOS turns a second space into ". ": it sends that text over the first
 * space, before the key press itself.  Here the same event is played, so the test
 * runs on every system; mac-app.test.mjs has the real one.
 *
 * Run: node --test electron-shell/plain-fields.test.mjs
 */

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'
import { emptied, held, PLAIN_FILES, PLAIN_PLACES } from './plain-fields.mjs'

test('no field for a secret or a name changes what is typed', { skip: SKIP, timeout: 90_000 }, async (t) => {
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
  const press = (c) => app.key(c, c === '.' ? 190 : c.toUpperCase().charCodeAt(0), c)
  /** The character before the caret is selected, as the system does it. */
  const back = (field) => app.evaluate(`(() => {
    const el = ${field}
    if ('value' in el) el.setSelectionRange(el.value.length - 1, el.value.length)
    else getSelection().modify('extend', 'backward', 'character')
    return 1
  })()`)
  try {
    let fields = 0
    for (const [note, open, names] of PLAIN_PLACES) {
      await click(`[...document.querySelectorAll('.tr')].find((r) => r.textContent.trim() === '${note}')`)
      if (open) await click(open)
      for (const [name, field] of Object.entries(names)) {
        const what = `${name} in ${note}, ${open ?? 'open'}`
        await until(what, `(${field}).checkVisibility()`)
        // Chromium asks this attribute, and no other, before it replaces a word.
        assert.deepEqual(await app.evaluate(`['autocorrect', 'autocapitalize', 'spellcheck'].map((a) => ${field}.getAttribute(a))`), ['off', 'off', 'false'], what)

        await until(what, emptied(field))
        await press('a')
        await press(' ')
        await back(field)
        await app.send('Input.insertText', { text: '. ' })
        assert.equal(await app.evaluate(held(field)), 'a  ', what)
        await press('b')
        assert.equal(await app.evaluate(held(field)), 'a  b', what + ': the caret')

        // The user's own full stop over a space is not the system's.
        await until(what, emptied(field))
        await press('a')
        await press(' ')
        await back(field)
        await press('.')
        assert.equal(await app.evaluate(held(field)), 'a.', what)
        fields += 1
      }
    }
    t.diagnostic(`${fields} fields`)
    assert.equal(fields, 18)
  } finally { await app.close() }
})
