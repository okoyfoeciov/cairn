/* tests/frontend/credential-unsent.test.mjs — a credential that was typed into the
 * secrets viewer and not sent.  The viewer is built anew at every change of the
 * note and for every other note, and the text has to come back each time.
 *
 * What the forms are and write is `credential-forms.test.mjs`.
 * NO REAL SECRET APPEARS IN THIS FILE. */

import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'
import { ADocument, AElement } from './_minidom.mjs'

/** @type {any} */ let M
before(async () => {
  // Before the DOM globals exist: CM6 sniffs a browser while it is evaluated.
  M = await importBundle(`
    export * from './src/secrets.ts'
    export { blockIndex } from './src/livepreview.ts'
    export { EditorState } from '@codemirror/state'
  `)
  globalThis.document = new ADocument()
  globalThis.window = { setTimeout, clearTimeout }
  AElement.prototype.appendChild ??= function (kid) { this.append(kid); return kid }
  AElement.prototype.setSelectionRange = function (a, b) { this.selectionStart = a; this.selectionEnd = b }
  // As in a browser: a field that is not on the page yet cannot take the caret.
  AElement.prototype.focus = function () {
    let top = this
    while (top.parentElement) top = top.parentElement
    if (top.onPage) document.activeElement = this
  }
})

const SEED = 'JBSWY3DPEHPK3PXP'
const file = (codes, texts) => ['---', 'cairn-type: secrets', '---', '', '```totp', ...codes, '```', '', '```secret', ...texts, '```', ''].join('\n')
const CODES = ['# GitHub', SEED]
const TEXTS = ['# Stripe', '# comment: test mode', 'sk-one', '# Bank', 'old words']
const FILE = file(CODES, TEXTS)
const OTHER = file([], ['# Else', 'x'])

const used = new Set()
beforeEach(() => {
  for (const key of used) M.renameCredentialForm(key, null)
  used.clear()
  document.activeElement = null
  assert.equal(waits(), false)
})

const waits = () => M.unsentCredentials().length > 0
const click = (node) => node.dispatch('click', { preventDefault() {}, target: node })

/** The one viewer of the app: notes come and go in it. */
function viewer(key = 'v\nKeys.md', doc = FILE) {
  const root = Object.assign(document.createElement('div'), { onPage: true })
  const stateOf = (text) => M.EditorState.create({ doc: text, extensions: [M.blockIndex] })
  const view = { state: stateOf(doc), dispatch(spec) { this.state = this.state.update(spec).state; draw() } }
  const draw = () => { used.add(key); M.renderSecrets(root, view, key) }
  draw()
  const form = (el, opener) => {
    const [name, note, field] = el.querySelectorAll('.nc-secrets-input')
    return {
      el, name, note, field, opener,
      open: () => click(opener),
      send: () => click(el.querySelector('.nc-secrets-save')),
      cancel: () => click(el.querySelector('.nc-secrets-cancel')),
      type(what, text) { this[what].value = text; this[what].dispatch('input', {}) },
      get readable() { return !field.classList.contains('is-masked') },
      get seen() { return el.hidden ? null : [name.value, note.value, field.value] },
    }
  }
  const row = (label) => root.querySelectorAll('.nc-secrets-row').find((r) => r.querySelector('.nc-secrets-label').textContent === label)
  return {
    show(k, text = view.state.doc.toString()) { key = k; view.state = stateOf(text); draw() },
    /** Another program changed the note. */
    outside(text) { this.show(key, text) },
    draw,
    get text() { return view.state.doc.toString() },
    add(i) { const s = root.querySelectorAll('.nc-secrets-section')[i]; return form(s.children.at(-1), s.querySelector('.nc-secrets-add')) },
    edit: (label) => form(row(label).nextElementSibling, row(label).querySelector('.nc-secrets-edit')),
    async delete(label) { click(row(label).querySelector('.nc-secrets-delete')); await new Promise((r) => setTimeout(r)) },
    opened: () => root.querySelectorAll('.nc-secrets-form').filter((f) => !f.hidden).length,
  }
}

test('a new credential that was not sent comes back after an outside change and after another note', () => {
  for (const i of [0, 1]) {
    const v = viewer()
    v.add(i).open()
    v.add(i).type('name', 'New ')
    v.add(i).type('field', ' half a secret')
    v.outside(file([...CODES, '# Phone', SEED], TEXTS))
    assert.deepEqual(v.add(i).seen, ['New ', '', ' half a secret'])
    assert.equal(v.add(i).opener.hidden, true)
    v.show('v\nOther.md', OTHER)
    assert.equal(v.opened(), 0, 'it belongs to the other note')
    v.show('w\nKeys.md', FILE)
    assert.equal(v.opened(), 0, 'a note of the same name in another vault')
    assert.equal(waits(), true)
    v.show('v\nKeys.md', FILE)
    assert.deepEqual(v.add(i).seen, ['New ', '', ' half a secret'])
    assert.deepEqual(M.unsentCredentials(), ['v\nKeys.md'])
    M.renameCredentialForm('v\nKeys.md', null)
  }
})

test('the caret goes back into the field it was in, and is not taken from anywhere else', () => {
  const v = viewer()
  v.add(1).open()
  const { field } = v.add(1)
  v.add(1).type('field', 'half a secret')
  field.focus()
  field.setSelectionRange(2, 5)
  v.outside(FILE + '\n')
  const again = v.add(1).field
  // `ok`, not `equal`: node takes minutes to print two elements that differ.
  assert.ok(again !== field && document.activeElement === again)
  assert.deepEqual([again.selectionStart, again.selectionEnd], [2, 5])
  const elsewhere = Object.assign(document.createElement('input'), { onPage: true })
  elsewhere.focus()
  v.outside(FILE)
  assert.deepEqual(v.add(1).seen, ['', '', 'half a secret'])
  assert.ok(document.activeElement === elsewhere)
})

test('a secret that comes back is dots until it is clicked or typed in, wherever the caret is', () => {
  const v = viewer()
  v.edit('Bank').open()
  assert.equal(v.edit('Bank').readable, true, 'Edit shows it')
  v.edit('Bank').type('note', 'x')
  v.add(0).open()
  v.add(0).type('field', 'half a seed')
  v.edit('Bank').field.focus()
  v.outside(FILE + '\n')
  assert.ok(document.activeElement === v.edit('Bank').field)
  const readable = () => [v.edit('Bank').readable, v.add(0).readable]
  assert.deepEqual(readable(), [false, false])
  v.edit('Bank').field.dispatch('pointerdown', {})
  assert.deepEqual(readable(), [true, false])
  v.add(0).type('field', 'half a seed.')
  assert.deepEqual(readable(), [true, true])
  v.show('v\nOther.md', OTHER)
  v.show('v\nKeys.md', FILE)
  assert.deepEqual(readable(), [false, false])

  v.edit('Bank').cancel()
  v.edit('Bank').open()
  assert.equal(v.edit('Bank').readable, true, 'a new click on Edit')
})

test('what waited for a form comes as dots too', () => {
  const v = viewer()
  v.add(1).open()
  v.add(1).type('name', 'New')
  v.edit('Bank').open()
  v.edit('Bank').type('field', 'new words')
  v.outside(file(CODES, TEXTS.slice(0, 3)))
  v.add(1).cancel()
  assert.deepEqual([v.add(1).seen, v.add(1).readable], [['Bank', '', 'new words'], false])
})

test('a deleted entry takes what was typed to change it along, and nothing else', async () => {
  let sure = false
  M.registerSecretsHost({ confirmDelete: async () => sure, copyText: async () => {}, onError: assert.fail })
  try {
    for (const [i, label] of [[0, 'GitHub'], [1, 'Bank']]) {
      const v = viewer()
      v.edit(label).open()
      v.edit(label).type('note', 'x')
      v.edit('Stripe').open()
      v.edit('Stripe').type('note', 'live')
      sure = false
      await v.delete(label)
      assert.equal(v.edit(label).seen[1], 'x', 'not deleted')
      sure = true
      await v.delete(label)
      assert.equal(v.text.includes('# ' + label), false)
      assert.deepEqual([v.opened(), v.add(i).seen, v.edit('Stripe').seen[1]], [1, null, 'live'], label)
      M.renameCredentialForm('v\nKeys.md', null)
    }
  } finally { M.registerSecretsHost(null) }
})

test('of two entries that are the same, the deleted one takes its own text along', async () => {
  M.registerSecretsHost({ confirmDelete: async () => true, copyText: async () => {}, onError: assert.fail })
  try {
    const twice = file(CODES, ['# Bank', 'old words', '# Bank', 'old words'])
    const v = viewer('v\nKeys.md', twice)
    v.edit('Bank').open()
    v.edit('Bank').type('note', 'the first')
    await v.delete('Bank')
    assert.deepEqual([v.text, v.opened(), waits()], [file(CODES, ['# Bank', 'old words']), 0, false])
  } finally { M.registerSecretsHost(null) }
})

test('sent, cancelled, closed or emptied: nothing is left to come back', () => {
  const ends = {
    sent: (f) => f.send(),
    cancelled: (f) => f.cancel(),
    emptied: (f) => { for (const x of ['name', 'note', 'field']) f.type(x, '') },
    escaped: (f) => f.name.dispatch('keydown', { key: 'Escape', preventDefault() {} }),
  }
  for (const [how, end] of Object.entries(ends)) {
    const v = viewer()
    v.add(1).open()
    v.add(1).type('name', 'New')
    v.add(1).type('field', 'words')
    assert.equal(waits(), true, how)
    end(v.add(1))
    assert.equal(waits(), false, how)
    v.draw()
    assert.equal(v.opened(), 0, how)
    assert.equal(v.text.split('# New').length - 1, how === 'sent' ? 1 : 0, how)
  }
})

test('a refused credential is not sent, so it is still remembered', () => {
  const v = viewer()
  v.add(0).open()
  v.add(0).type('name', 'New')
  v.add(0).type('field', 'not base32!')
  v.add(0).send()
  v.draw()
  assert.deepEqual(v.add(0).seen, ['New', '', 'not base32!'])
})

test('an open form that holds nothing new is not remembered', () => {
  const v = viewer()
  v.add(1).open()
  v.edit('Bank').open()
  v.edit('Bank').type('field', 'other')
  v.edit('Bank').type('field', 'old words')
  assert.equal(waits(), false)
  v.edit('Bank').type('name', '')
  v.edit('Bank').type('field', '')
  assert.equal(waits(), false)
  v.draw()
  assert.equal(v.opened(), 0)
})

test('an edit comes back as the edit of the same entry, wherever it is now', () => {
  const v = viewer()
  v.edit('Bank').open()
  v.edit('Bank').type('field', 'new words')
  v.outside(file(CODES, ['# Aaa', 'first', ...TEXTS]))
  assert.deepEqual(v.edit('Bank').seen, ['Bank', '', 'new words'])
  assert.equal(v.opened(), 1)
  v.edit('Bank').send()
  assert.equal(v.text, file(CODES, ['# Aaa', 'first', '# Stripe', '# comment: test mode', 'sk-one', '# Bank', 'new words']))
  assert.equal(waits(), false)
  assert.equal(v.opened(), 0, 'what was sent does not come back as a new entry')
  v.edit('GitHub').open()
  v.edit('GitHub').type('note', 'work')
  v.edit('GitHub').send()
  assert.deepEqual([v.text.includes('# comment: work'), v.opened()], [true, 0])
})

test('a code that was sent does not come back', () => {
  const v = viewer()
  v.add(0).open()
  v.add(0).type('name', 'New')
  v.add(0).type('field', SEED)
  v.add(0).send()
  assert.deepEqual([v.text.split('# New').length, v.opened()], [2, 0])
})

test('an edit whose entry was changed or removed comes back as a new entry, and writes over nothing', () => {
  for (const [what, texts] of [
    ['another secret', ['# Stripe', '# comment: test mode', 'sk-one', '# Bank', 'theirs']],
    ['another comment', ['# Stripe', '# comment: test mode', 'sk-one', '# Bank', '# comment: theirs', 'old words']],
    ['another label', ['# Stripe', '# comment: test mode', 'sk-one', '# My bank', 'old words']],
    ['removed', ['# Stripe', '# comment: test mode', 'sk-one']],
  ]) {
    const v = viewer()
    v.edit('Bank').open()
    v.edit('Bank').type('field', 'new words')
    v.outside(file(CODES, texts))
    assert.equal(v.opened(), 1, what)
    assert.deepEqual(v.add(1).seen, ['Bank', '', 'new words'], what)
    v.add(1).send()
    assert.equal(v.text, file(CODES, [...texts, '# Bank', 'new words']), what)
  }
})

test('several open forms all come back; two for one place come one after the other', () => {
  const v = viewer()
  v.add(0).open()
  v.add(0).type('name', 'A code')
  v.add(1).open()
  v.add(1).type('name', 'A text')
  v.edit('Stripe').open()
  v.edit('Stripe').type('note', 'live')
  v.edit('Bank').open()
  v.edit('Bank').type('field', 'new words')
  v.outside(file(CODES, TEXTS.slice(0, 3)))   // no Bank any more
  assert.deepEqual([v.add(0).seen, v.add(1).seen, v.edit('Stripe').seen],
    [['A code', '', ''], ['A text', '', ''], ['Stripe', 'live', 'sk-one']])
  v.add(1).cancel()
  assert.deepEqual(v.add(1).seen, ['Bank', '', 'new words'])
  v.add(1).cancel()
  assert.equal(v.add(1).seen, null)
  assert.deepEqual([v.add(0).seen?.[0], v.edit('Stripe').seen?.[1]], ['A code', 'live'])
})

test('what waits for a form gets the one on the screen, and never one with text or an old one', () => {
  const v = viewer()
  v.add(1).open()
  v.add(1).type('name', 'New')
  v.add(1).type('field', 'words')
  for (const label of ['Stripe', 'Bank']) {
    v.edit(label).open()
    v.edit(label).type('field', 'new ' + label)
  }
  v.outside(file(CODES, ['# Else', 'x']))
  assert.equal(v.add(1).seen?.[0], 'New')
  v.add(1).send()
  assert.deepEqual(v.add(1).seen, ['Stripe', 'test mode', 'new Stripe'])
  for (const what of ['name', 'note', 'field']) v.add(1).type(what, '')
  assert.deepEqual(v.add(1).seen, ['', '', ''], 'an open form is not filled under the hand')
  v.add(1).cancel()
  assert.deepEqual(v.add(1).seen, ['Bank', '', 'new Bank'])
})

test('sending one form leaves the text of the others', () => {
  const v = viewer()
  v.edit('Stripe').open()
  v.edit('Stripe').type('note', 'live')
  v.add(1).open()
  v.add(1).type('name', 'New')
  v.add(1).type('field', 'words')
  v.add(1).send()
  assert.deepEqual([v.edit('Stripe').seen, v.add(1).seen], [['Stripe', 'live', 'sk-one'], null])
  assert.equal(v.text, file(CODES, [...TEXTS, '# New', 'words']))
})

test('a rename takes the text along, also while the form is open; a deleted note takes it away', () => {
  const v = viewer()
  v.add(1).open()
  v.add(1).type('name', 'New')
  M.renameCredentialForm('v\nKeys.md', 'v\nSub/Keys.md')
  used.add('v\nSub/Keys.md')
  v.add(1).type('field', 'words')
  v.show('v\nKeys.md')
  assert.equal(v.opened(), 0)
  v.show('v\nSub/Keys.md')
  assert.deepEqual(v.add(1).seen, ['New', '', 'words'])
  M.renameCredentialForm('v\nSub/Keys.md', null)
  assert.equal(waits(), false)
  v.draw()
  assert.equal(v.opened(), 0)
})

test('a renamed folder takes the text of the notes in it along, and a deleted one takes it away', () => {
  const v = viewer('v\nDir/Sub/Keys.md')
  v.add(1).open()
  v.add(1).type('name', 'New')
  v.show('v\nDirt/Keys.md')
  v.add(1).open()
  v.add(1).type('name', 'Beside it')
  for (const key of ['v\nNew/Sub/Keys.md', 'v\nNew']) used.add(key)
  M.renameCredentialForm('v\nDir', 'v\nNew')
  v.show('v\nDir/Sub/Keys.md')
  assert.equal(v.opened(), 0)
  v.show('v\nNew/Sub/Keys.md')
  assert.deepEqual(v.add(1).seen, ['New', '', ''])

  // The note on the screen, and a form that nobody has typed into yet.
  M.renameCredentialForm('v\nNew', 'v\nDir')
  v.add(0).open()
  v.add(0).type('name', 'Later')
  v.show('v\nDir/Sub/Keys.md')
  assert.deepEqual([v.add(0).seen, v.add(1).seen], [['Later', '', ''], ['New', '', '']])

  M.renameCredentialForm('v\nDir', null)
  v.show('v\nDir/Sub/Keys.md')
  assert.equal(v.opened(), 0)
  v.show('v\nDirt/Keys.md')
  assert.deepEqual(v.add(1).seen, ['Beside it', '', ''], 'a name that only begins alike')
})

test('words typed after they were forgotten are remembered again', () => {
  const v = viewer()
  v.add(1).open()
  v.add(1).type('name', 'New')
  M.renameCredentialForm('v\nKeys.md', null)
  v.add(1).type('field', 'words')
  v.draw()
  assert.deepEqual(v.add(1).seen, ['New', '', 'words'])
})

test('a form first typed into after a rename belongs to the new name', () => {
  const v = viewer()
  M.renameCredentialForm('v\nKeys.md', 'v\nNew.md')
  used.add('v\nNew.md')
  v.add(1).open()
  v.add(1).type('name', 'New')
  v.show('v\nNew.md')
  assert.deepEqual(v.add(1).seen, ['New', '', ''])
})

test('without a key nothing is remembered', () => {
  const v = viewer('')
  v.add(1).open()
  v.add(1).type('name', 'New')
  assert.equal(waits(), false)
  v.draw()
  assert.equal(v.opened(), 0)
})
