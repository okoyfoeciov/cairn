// Owner: 03.  `node --test tests/frontend/secret-mode.test.mjs`.
//
// WHEN the note pane becomes the secrets viewer, and when it goes back.  The
// SHIPPED `src/editor.ts` over `_editor-shim.mjs`; what the viewer draws is
// `secrets-writers.test.mjs`, and the real pane is `electron-shell/secrets.test.mjs`.

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { buildBundle } from './_bundle.mjs'
import { viewShim } from './_editor-shim.mjs'
import { ADocument, AElement } from './_minidom.mjs'

const SECRET = '---\ncairn-type: secrets\n---\n\n```totp\n```\n'

/** @type {any} */ let ED
/** @type {any} */ let pane
/** How often the viewer was drawn. */
let draws = 0

before(async () => {
  const bundle = await buildBundle(`export * from './src/editor.ts'`, { plugins: [viewShim] })
  const doc = new ADocument()
  doc.documentElement.style = {}
  doc.addEventListener = () => {}
  AElement.prototype.appendChild ??= function appendChild(kid) { this.append(kid); return kid }
  globalThis.document = doc
  globalThis.window = { __PIXELTEST__: true, addEventListener() {} }
  ED = await import(bundle)
  pane = doc.createElement('div')
  const host = doc.createElement('div')
  pane.append(host)
  ED.mountEditor(host)
  const root = pane.querySelector('.nc-secrets')
  const append = root.appendChild
  root.appendChild = function (kid) {
    if (this.childNodes.length === 0) draws++
    return append.call(this, kid)
  }
})

const files = { 'Keys.md': SECRET, 'Plain.md': 'text\n', 'Props.md': '---\ntitle: x\n---\n' + SECRET }
const open = async (path) => {
  ED.configureEditor({ readNote: async (p) => ({ text: files[p], mtimeMs: 1, flags: 0 }) })
  draws = 0
  assert.equal((await ED.openNote(path)).ok, true)
}
const secret = () => pane.classList.contains('is-secret')
const edit = (changes) => globalThis.window.__CM_VIEW__.dispatch({ changes })

test('a secret note opened first after boot shows the viewer, drawn once', async () => {
  await open('Keys.md')
  assert.equal(secret(), true)
  assert.equal(pane.querySelector('.nc-secrets').hidden, false)
  assert.equal(draws, 1)
})

test('another note takes the viewer away, and coming back brings it', async () => {
  await open('Plain.md')
  assert.equal(secret(), false)
  assert.equal(pane.querySelector('.nc-secrets').hidden, true)
  await open('Keys.md')
  assert.equal(secret(), true)
})

test('a recovered draft of a secret note comes back as the viewer, drawn once', (t) => {
  t.after(() => ED.showEmpty())
  ED.showEmpty()
  assert.equal(secret(), false)
  draws = 0
  assert.equal(ED.restoreDraft({ path: 'Keys.md', text: SECRET, baseMtimeMs: 1, flags: 0, state: 'conflict' }), true)
  assert.equal(secret(), true)
  assert.equal(draws, 1)
})

test('the marker counts only inside the frontmatter, and typing it switches at once', async (t) => {
  t.after(() => ED.showEmpty())
  await open('Props.md')
  assert.equal(secret(), false, 'the marker is in the body')
  edit({ from: 4, insert: 'cairn-type: secrets\n' })
  assert.equal(secret(), true)
  edit({ from: 4, to: 4 + 'cairn-type: secrets\n'.length })
  assert.equal(secret(), false)
  edit({ from: 0, insert: ' ' })
  assert.equal(secret(), false)
})
