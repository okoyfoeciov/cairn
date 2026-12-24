/* The secrets viewer's Add on a file that has no block of that kind yet: the
 * credential goes into a new block at the end, and the words above it stay. */

import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { importBundle } from './_bundle.mjs'
import { ADocument, AElement } from './_minidom.mjs'

let M
before(async () => {
  // Before the DOM globals: CodeMirror reads them while it is evaluated.
  M = await importBundle(`
    export { renderSecrets } from './src/secrets.ts'
    export { blockIndex } from './src/livepreview.ts'
    export { EditorState } from '@codemirror/state'
  `)
  globalThis.document = new ADocument()
  globalThis.window = { setTimeout, clearTimeout }
  AElement.prototype.appendChild ??= function (kid) { this.append(kid); return kid }
})

/** Types one credential into the Add form of section `i`: 0 codes, 1 texts. */
function add(doc, i, values) {
  const root = document.createElement('div')
  const view = {
    state: M.EditorState.create({ doc, extensions: [M.blockIndex] }),
    dispatch(spec) { this.state = this.state.update(spec).state; M.renderSecrets(root, this) },
  }
  M.renderSecrets(root, view)
  const section = root.querySelectorAll('.nc-secrets-section')[i]
  const click = (el) => el.dispatch('click', { preventDefault() {}, target: el })
  click(section.querySelector('.nc-secrets-add'))
  section.querySelectorAll('.nc-secrets-form').at(-1).querySelectorAll('.nc-secrets-input').forEach((f, n) => { f.value = values[n] })
  click(section.querySelectorAll('.nc-secrets-form').at(-1).querySelector('.nc-secrets-save'))
  return { text: view.state.doc.toString(), rows: root.querySelectorAll('.nc-secrets-label').map((l) => l.textContent) }
}

const HEAD = '---\ncairn-type: secrets\n---'
const CODE = ['GitHub', '', 'JBSWY3DPEHPK3PXP']
const TEXT = ['Bank', 'at home', 'not a real secret']

for (const [end, name] of [['', 'without a last line break'], ['\n', 'with one']]) {
  test(`the first credential of a file ${name}`, () => {
    assert.deepEqual(add(HEAD + end, 0, CODE), {
      text: HEAD + '\n```totp\n# GitHub\nJBSWY3DPEHPK3PXP\n```\n', rows: ['GitHub'],
    })
    assert.deepEqual(add(HEAD + '\nwords' + end, 1, TEXT), {
      text: HEAD + '\nwords\n```secret\n# Bank\n# comment: at home\nnot a real secret\n```\n', rows: ['Bank'],
    })
  })
}
