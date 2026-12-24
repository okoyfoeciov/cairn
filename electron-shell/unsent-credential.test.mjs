/**
 * electron-shell/unsent-credential.test.mjs — a credential that was typed and not
 * sent, in the real engine: what can be READ on the screen when its form comes back,
 * and where the caret is.  Which text comes back, and when, is
 * tests/frontend/credential-unsent.test.mjs.
 *
 * Only buttons and fields are clicked, never a row: a row copies.
 * NO REAL SECRET IS USED.
 */

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const SECRET = 'hunter2-FAKE'
const SEED = 'JBSWY3DPEHPK3PXP'
const CREDS = ['---', 'cairn-type: secrets', '---', '', '```totp', '# Hub', SEED, '```', '',
  '```secret', '# Mail', 'other-FAKE', '# Bank', SECRET, '```', ''].join('\n')

const row = (label) => `[...document.querySelectorAll('.nc-secrets-row')].find((r) => r.querySelector('.nc-secrets-label').textContent === '${label}')`
const button = (label, name) => `${row(label)}.querySelector('.nc-secrets-${name}')`
const field = (label, i) => `${row(label)}.nextElementSibling.querySelectorAll('.nc-secrets-input')[${i}]`
const note = (name) => `[...document.querySelectorAll('.tr')].find((r) => r.textContent.trim() === '${name}')`

/** Does the screen show one of the two secrets in plain letters? */
const READABLE = `[...document.querySelectorAll('.nc-secrets input, .nc-secrets textarea, .nc-secrets-value')].some((e) =>
  ['${SECRET}', '${SEED}'].some((s) => (e.value ?? e.textContent).includes(s)) && e.checkVisibility()
  && getComputedStyle(e).webkitTextSecurity === 'none')`

async function withCreds(run) {
  const app = await launch({ files: { 'Creds.md': CREDS, 'Other.md': 'Other.\n' }, note: 'Creds.md' })
  const until = async (what, expr) => {
    for (let i = 0; i < 100; i++) { if (await app.evaluate(expr)) return; await sleep(100) }
    assert.fail('never: ' + what)
  }
  const click = async (expr) => {
    await until(expr, `Boolean(${expr})`)
    const [x, y] = await app.evaluate(`(() => { const r = ${expr}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
    await app.click(x, y)
    await app.frames()
  }
  const type = async (text) => { await app.send('Input.insertText', { text }); await app.frames() }
  const file = join(app.vault, 'Creds.md')
  try {
    await until('the viewer', `${row('Bank')} !== undefined`)
    await run({ ...app, until, click, type, file, readable: () => app.evaluate(READABLE) })
  } finally { await app.close() }
}

test('an edit that was left comes back with its text, and the secret is dots until it is clicked', { skip: SKIP, timeout: 90_000 }, () =>
  withCreds(async (app) => {
    for (const label of ['Bank', 'Hub']) {
      await app.click(button(label, 'edit'))
      assert.equal(await app.readable(), true, 'Edit shows it')
      await app.click(field(label, 1))
      await app.type('x')
      await app.click(note('Other'))
      await app.until('the other note', `V().state.doc.toString() === 'Other.\\n'`)
      await app.click(note('Creds'))
      await app.until('the form', `${row(label)}?.nextElementSibling.checkVisibility() === true`)
      assert.equal(await app.evaluate(field(label, 1) + '.value'), 'x')
      assert.equal(await app.readable(), false, label + ' can be read by whoever opens the note')
      await app.click(field(label, 2))
      assert.equal(await app.readable(), true, 'a click on the secret shows it')
      await app.click(button(label, 'edit'))
    }
  }))

test('another program changes the note under a form: the caret stays, and the secret is dots', { skip: SKIP, timeout: 90_000 }, () =>
  withCreds(async (app) => {
    await app.click(button('Bank', 'edit'))
    await app.click(field('Bank', 1))
    await app.type('wo')
    writeFileSync(app.file, CREDS.replace('# Mail', '# Post'))
    await app.until('the new text', `${row('Post')} !== undefined`)
    assert.equal(await app.readable(), false)
    await app.type('rk')
    assert.equal(await app.evaluate(field('Bank', 1) + '.value'), 'work')

    await app.click(field('Bank', 2))
    writeFileSync(app.file, CREDS)
    await app.until('the first text', `${row('Mail')} !== undefined`)
    assert.equal(await app.readable(), false, 'also with the caret in it')
    await app.type('!')
    assert.equal(await app.readable(), true, 'nobody types blind')
  }))

test('a deleted entry is gone, also when its edit was begun', { skip: SKIP, timeout: 90_000 }, () =>
  withCreds(async (app) => {
    await app.click(button('Bank', 'edit'))
    await app.click(field('Bank', 1))
    await app.type('x')
    await app.click(button('Bank', 'delete'))
    await app.click(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Delete' && !b.closest('.nc-secrets')).at(-1)`)
    await app.until('the row is gone', `${row('Bank')} === undefined`)
    assert.equal(await app.evaluate(`[...document.querySelectorAll('.nc-secrets-form')].some((f) => f.checkVisibility())`), false)
    assert.equal(await app.readable(), false)
    for (let i = 0; i < 100 && readFileSync(app.file, 'utf8').includes(SECRET); i++) await sleep(100)
    assert.equal(readFileSync(app.file, 'utf8'), CREDS.replace('# Bank\n' + SECRET + '\n', ''))
  }))
