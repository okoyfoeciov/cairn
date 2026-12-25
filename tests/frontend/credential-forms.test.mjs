/**
 * tests/frontend/credential-forms.test.mjs — the five forms that write a
 * credential: Add in the `totp` widget, and Add and Edit for both kinds in the
 * secrets viewer.  They look alike, and what differs between them is a decision
 * each time, so every difference is written out here.
 *
 * What the entries mean is `totp.test.mjs` and `secrets.test.mjs`; the refusals
 * that protect the file's grammar are `secrets-writers.test.mjs`.
 *
 * NO REAL SECRET APPEARS IN THIS FILE.
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'
import { ADocument, AElement, AText } from './_minidom.mjs'

/** @type {any} */ let M

before(async () => {
  // Before the DOM globals exist: CM6 sniffs a browser while it is evaluated.
  M = await importBundle(`
    export { renderSecrets, registerSecretsHost } from './src/secrets.ts'
    export { totp, totpDecorations, registerTotpHost } from './src/totp.ts'
    export { tables } from './src/tables.ts'
    export { blockIndex } from './src/livepreview.ts'
    export { EditorState } from '@codemirror/state'
  `)
  globalThis.document = new ADocument()
  globalThis.window = { setTimeout, clearTimeout }
  if (!AElement.prototype.appendChild) {
    AElement.prototype.appendChild = function appendChild(kid) { this.append(kid); return kid }
  }
})

const SEED = 'JBSWY3DPEHPK3PXP'
const URI = `otpauth://totp/Issuer:me?secret=${SEED}&digits=8&period=60`

const NOTE = ['prose', '```totp', '# Old', SEED, '```', 'after', ''].join('\n')
const FILE = [
  '---', 'cairn-type: secrets', '---', '',
  '```totp', '# GitHub', '# comment: for work', SEED, '# Bank', URI, '# Forum', SEED + ' # old phone', '# Broken', '```', '',
  '```secret', '# Stripe', '# comment: test mode', 'line one', '', 'line two', '# Empty', '```', '',
].join('\n')

/** A view that remembers what was dispatched. */
function viewOf(doc, extensions, redraw = () => {}) {
  const view = {
    state: M.EditorState.create({ doc, extensions }),
    sent: [],
    dispatch(spec) {
      const tr = this.state.update(spec)
      this.sent.push(spec)
      this.state = tr.state
      redraw(this)
    },
    get text() { return this.state.doc.toString() },
  }
  return view
}

const click = (node) => node.dispatch('click', { preventDefault() {}, target: node })

/** One form, whichever of the five it is. */
function handle(view, form, openBtn, prefix) {
  const [name, note, field] = form.querySelectorAll(`.${prefix}-input`)
  return {
    view, form, name, note, field, openBtn,
    open: () => click(openBtn),
    save: form.querySelector(`.${prefix}-save`),
    cancel: form.querySelector(`.${prefix}-cancel`),
    msg: () => form.querySelector(`.${prefix}-msg`).textContent,
    values: () => [name.value, note.value, field.value],
  }
}

function widgetAdd(doc = NOTE) {
  const view = viewOf(doc, [M.blockIndex, M.tables, M.totp])
  const root = view.state.field(M.totpDecorations).iter().value.spec.widget.toDOM(view)
  return { ...handle(view, root.querySelector('.nc-totp-form'), root.querySelector('.nc-totp-add'), 'nc-totp'), root }
}

function viewer(doc = FILE) {
  const root = document.createElement('div')
  const view = viewOf(doc, [M.blockIndex], (v) => M.renderSecrets(root, v))
  M.renderSecrets(root, view)
  const section = (i) => root.querySelectorAll('.nc-secrets-section')[i]
  return {
    root, view,
    add(i) {
      const s = section(i)
      return handle(view, s.children.find((c) => c.classList.contains('nc-secrets-form')), s.querySelector('.nc-secrets-add'), 'nc-secrets')
    },
    row: (label) => root.querySelectorAll('.nc-secrets-row').find((r) => r.querySelector('.nc-secrets-label').textContent === label),
    edit(label) {
      const r = this.row(label)
      return handle(view, r.nextElementSibling, r.querySelector('.nc-secrets-edit'), 'nc-secrets')
    },
  }
}

const FORMS = {
  'widget Add': () => widgetAdd(),
  'viewer Add code': () => viewer().add(0),
  'viewer Add text': () => viewer().add(1),
  'viewer Edit code': () => viewer().edit('GitHub'),
  'viewer Edit text': () => viewer().edit('Stripe'),
}
const CODE_FORMS = ['widget Add', 'viewer Add code', 'viewer Edit code']
const TEXT_FORMS = ['viewer Add text', 'viewer Edit text']
const isEdit = (which) => which.includes('Edit')

/* ═══ 1.  The markup ══════════════════════════════════════════════════════ */

/** An element as one line per node: tag, classes, and every property the code
 *  may set, spelled as set. */
function markup(node, depth = 0) {
  const pad = '  '.repeat(depth)
  if (node instanceof AText) return [pad + JSON.stringify(node.data)]
  const props = ['type', 'placeholder', 'rows', 'autocomplete', 'spellcheck', 'tabIndex']
    .filter((k) => node[k] !== undefined).map((k) => ` ${k}=${JSON.stringify(node[k])}`)
  const attrs = [...node.attrs].map(([k, v]) => ` [${k}=${JSON.stringify(v)}]`)
  return [
    pad + node.tagName.toLowerCase() + '.' + node.className.split(' ').join('.') + props.join('') + attrs.join(''),
    ...node.childNodes.flatMap((c) => markup(c, depth + 1)),
  ]
}

/** Of every field: a secret and its name stay as they were typed (plain-field.ts). */
const PLAIN = ' spellcheck=false [autocomplete="off"] [autocorrect="off"] [autocapitalize="off"]'

const fields = (prefix, { form = '', comment = '', hint, field, save }) => [
  `div.${prefix}-form${form} [hidden=""]`,
  `  div.${prefix}-formrow`,
  `    input.${prefix}-input type="text" placeholder="Label (e.g. ${hint})"${PLAIN}`,
  `    input.${prefix}-input${comment} type="text" placeholder="Comment (optional, e.g. for work)"${PLAIN}`,
  '    ' + field,
  `    button.${prefix}-save type="button"`,
  `      "${save}"`,
  `    button.${prefix}-cancel type="button"`,
  '      "Cancel"',
  `  span.${prefix}-msg`,
]
const seedField = (prefix) =>
  `input.${prefix}-input.${prefix}-seed type="text" placeholder="Base32 secret, or otpauth://totp/… URI"${PLAIN}`
const textArea = (placeholder) =>
  `textarea.nc-secrets-input.nc-secrets-area${placeholder} rows=3${PLAIN}`

const MARKUP = {
  'widget Add': fields('nc-totp', { comment: '.nc-totp-comment-input', hint: 'GitHub', field: seedField('nc-totp'), save: 'Add' }),
  'viewer Add code': fields('nc-secrets', { hint: 'GitHub', field: seedField('nc-secrets'), save: 'Add' }),
  'viewer Add text': fields('nc-secrets', { hint: 'Stripe API key', field: textArea(' placeholder="Secret text — one line or many"'), save: 'Add' }),
  'viewer Edit code': fields('nc-secrets', { form: '.nc-secrets-editform', hint: 'GitHub', field: seedField('nc-secrets'), save: 'Save' }),
  'viewer Edit text': fields('nc-secrets', { form: '.nc-secrets-editform', hint: 'Stripe API key', field: textArea(''), save: 'Save' }),
}

for (const [which, make] of Object.entries(FORMS)) {
  test(`${which}: its markup`, () => {
    assert.deepEqual(markup(make().form), MARKUP[which])
  })
}

test("the rows around the viewer's edit forms: their markup", () => {
  const copyable = (tip) => ` tabIndex=0 [role="button"] [title="${tip}"]`
  const main = (label, comment) => [
    '  div.nc-secrets-main', '    span.nc-secrets-label', `      "${label}"`,
    ...(comment ? ['    span.nc-secrets-comment', `      "${comment}"`] : []),
  ]
  const actions = [
    '  button.nc-secrets-edit type="button" [title="Edit label, comment and secret"]', '    "Edit"',
    '  button.nc-secrets-delete type="button" [title="Delete this entry"]', '    "Delete"',
  ]
  const pill = '  span.nc-secrets-copied [aria-hidden="true"]'
  const bad = (label, error) => [
    'div.nc-secrets-row.is-bad', ...main(label), '  span.nc-secrets-error', `    "${error}"`, ...actions,
  ]
  const v = viewer()
  assert.deepEqual(markup(v.row('GitHub')), [
    'div.nc-secrets-row.is-copyable' + copyable('Click to copy a fresh code'),
    ...main('GitHub', 'for work'), ...actions, pill,
  ])
  assert.deepEqual(markup(v.row('Stripe')), [
    'div.nc-secrets-row.is-copyable' + copyable('Click to copy the secret'),
    ...main('Stripe', 'test mode'),
    '  span.nc-secrets-value', '    "••••••••"',
    '  button.nc-secrets-show type="button" [title="Show the secret"]', '    "Show"',
    ...actions, pill,
  ])
  assert.deepEqual(markup(v.row('Broken')), bad('Broken', 'no secret for this label'))
  assert.deepEqual(markup(v.row('Empty')), bad('Empty', 'no secret text for this label'))
  for (const label of ['GitHub', 'Broken', 'Stripe', 'Empty']) {
    assert.equal(v.row(label).nextElementSibling.classList.contains('nc-secrets-editform'), true,
      label + ': its edit form follows it, outside the row')
  }
})

/* ═══ 2.  Opening ═════════════════════════════════════════════════════════ */

test('an Add form opens empty, with the caret in the label and its button away', () => {
  for (const which of ['widget Add', 'viewer Add code', 'viewer Add text']) {
    const f = FORMS[which]()
    f.name.value = f.note.value = f.field.value = 'left over'
    click(f.save)
    f.open()
    assert.deepEqual([f.form.hidden, f.openBtn.hidden, f.msg()], [false, true, ''], which)
    assert.deepEqual(f.values(), ['', '', ''], which)
    assert.equal(document.activeElement, f.name, which)
  }
})

test('an Edit form opens on what the document says now, and its button closes it again', () => {
  for (const [label, want] of [
    ['GitHub', ['GitHub', 'for work', SEED]],
    ['Bank', ['Bank', '', URI]],                    // the URI, not the seed inside it
    ['Forum', ['Forum', 'old phone', SEED]],        // a trailing note becomes the comment
    ['Broken', ['Broken', '', '']],
    ['Stripe', ['Stripe', 'test mode', 'line one\n\nline two']],
    ['Empty', ['Empty', '', '']],
  ]) {
    const f = viewer().edit(label)
    f.open()
    assert.deepEqual([f.form.hidden, f.openBtn.hidden, f.msg()], [false, false, ''], label)
    assert.deepEqual(f.values(), want, label)
    assert.equal(document.activeElement, f.name, label)
    f.name.value = 'typed'
    click(f.openBtn)
    assert.equal(f.form.hidden, true, label)
    click(f.openBtn)
    assert.deepEqual(f.values(), want, label + ': opened again, it reads the entry again')
  }
})

/* ═══ 3.  Leaving without a write ═════════════════════════════════════════ */

const press = (node, key, over = {}) => {
  let prevented = false
  node.dispatch('keydown', { key, isComposing: false, keyCode: 0, preventDefault() { prevented = true }, ...over })
  return prevented
}

test('Escape in any field, and Cancel, close the form and write nothing', () => {
  for (const [which, make] of Object.entries(FORMS)) {
    for (const how of ['name', 'note', 'field', 'cancel']) {
      const f = make()
      const before = f.view.text
      f.open()
      f.name.value = 'L'; f.note.value = 'C'; f.field.value = '#'
      click(f.save)
      assert.notEqual(f.msg(), '', which)
      if (how === 'cancel') click(f.cancel)
      else assert.equal(press(f[how], 'Escape'), true)
      assert.equal(f.form.hidden, true, `${which}, ${how}`)
      assert.equal(f.openBtn.hidden, false, `${which}, ${how}`)
      // Add is cleared as it closes; Edit is filled again as it opens.
      if (!isEdit(which)) assert.deepEqual([...f.values(), f.msg()], ['', '', '', ''], `${which}, ${how}`)
      assert.equal(f.view.text, before, `${which}, ${how}`)
    }
  }
})

test('a key that belongs to the IME does nothing', () => {
  for (const [which, make] of Object.entries(FORMS)) {
    for (const over of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ['Enter', 'Escape']) {
        for (const at of ['name', 'note', 'field']) {
          const f = make()
          f.open()
          f.name.value = 'L'; f.field.value = SEED
          assert.equal(press(f[at], key, { ctrlKey: true, ...over }), false, `${which}, ${at}, ${key}`)
          assert.deepEqual([f.form.hidden, f.view.sent.length], [false, 0], `${which}, ${at}, ${key}`)
        }
      }
    }
  }
})

/* ═══ 4.  Refusals, in order ══════════════════════════════════════════════ */

/** The message for a label and a field, with the form still open. */
function refusal(which, label, field) {
  const f = FORMS[which]()
  const before = f.view.text
  f.open()
  f.name.value = label
  f.field.value = field
  click(f.save)
  assert.equal(f.view.text, before, `${which}: a refusal wrote something`)
  assert.equal(f.form.hidden, false, `${which}: a refusal closed the form`)
  return f.msg()
}

test('a code: what each form says, and what it says first', () => {
  const seedFaults = [
    ['not base32!', 'Not base32 (use A-Z and 2-7).'],
    ['A', 'Secret is too short.'],
    ['otpauth://hotp/x?secret=' + SEED, 'only otpauth://totp is supported'],
    ['otpauth://totp/x', 'otpauth URI has no secret'],
    ['OTPAUTH:', 'only otpauth://totp is supported'],
    ['otpauth://totp/x?secret=A', 'secret is too short'],
    ['otpauth://[', 'Not a valid otpauth URI.'],
  ]
  for (const which of CODE_FORMS) {
    assert.equal(refusal(which, 'L', '  '), 'Enter a secret.', which)
    assert.equal(refusal(which, '', '  '), 'Enter a secret.', which + ': the empty seed comes before the label')
    for (const [seed, says] of seedFaults) assert.equal(refusal(which, 'L', seed), says, `${which}: ${seed}`)
  }
  // Both wrong: Add looks at the seed first, because a URI may bring the label.
  for (const [seed, says] of seedFaults) {
    assert.equal(refusal('widget Add', '', seed), says)
    assert.equal(refusal('viewer Add code', ' ', seed), says)
    assert.equal(refusal('viewer Edit code', ' ', seed), 'Enter a label.')
  }
  // Only the label missing: the widget takes an unnamed code, the viewer does not.
  assert.equal(refusal('viewer Add code', '', SEED), 'Enter a label.')
  assert.equal(refusal('viewer Add code', '', 'otpauth://totp/?secret=' + SEED), 'Enter a label.')
  assert.equal(refusal('viewer Edit code', '', SEED), 'Enter a label.')
  assert.equal(refusal('viewer Edit code', '', URI), 'Enter a label.', "Edit does not take the URI's name")
})

test('a text: what each form says, and what it says first', () => {
  for (const which of TEXT_FORMS) {
    assert.equal(refusal(which, 'L', ' \n\n '), 'Enter the secret text.', which)
    assert.match(refusal(which, 'L', '\nok\n#x'), /^Line 2 starts with "#"/, which + ': counted after the blank ends go')
    assert.match(refusal(which, 'L', '```'), /^Line 1 looks like a code fence/, which)
    assert.equal(refusal(which, '', '#x'), 'Enter a label.', which)
    assert.equal(refusal(which, '', ''), 'Enter a label.', which)
  }
})

/* ═══ 5.  The bytes ═══════════════════════════════════════════════════════ */

/** Fill the form, commit it, and answer the document. */
function written(f, [label, comment, field], commit = () => click(f.save)) {
  f.open()
  f.name.value = label
  f.note.value = comment
  f.field.value = field
  commit()
  return f.view.text
}
const after = (text, line, added) => {
  assert.equal(text.split(line).length, 2, 'the fixture holds this once: ' + line)
  return text.replace(line, () => line + added)
}

test('the widget writes after the last entry of its own block', () => {
  for (const [typed, entry] of [
    [['New', 'for work', 'jbsw y3dp ehpk 3pxp '], '# New\n# comment: for work\njbswy3dpehpk3pxp'],
    [['', '', SEED], SEED],
    [['', '', URI], '# me\n' + URI],
    [['Mine', '', URI], '# Mine\n' + URI],
  ]) {
    const f = widgetAdd()
    assert.equal(written(f, typed), after(NOTE, SEED, '\n' + entry))
    assert.deepEqual(f.view.sent.map((s) => s.userEvent), ['input.totp'])
    assert.deepEqual([f.form.hidden, f.openBtn.hidden, ...f.values()], [true, false, '', '', ''])
  }
})

test("the viewer's Add writes after the last entry of the first fence of its kind", () => {
  for (const [typed, entry] of [
    [['New', 'for work', 'jbsw y3dp ehpk 3pxp '], '# New\n# comment: for work\njbswy3dpehpk3pxp'],
    [['', '', URI], '# me\n' + URI],
  ]) {
    const f = viewer().add(0)
    assert.equal(written(f, typed), after(FILE, '# Broken', '\n' + entry))
    assert.deepEqual(f.view.sent.map((s) => s.userEvent), ['input.secret'])
  }
  const f = viewer().add(1)
  assert.equal(written(f, [' New ', ' c ', '\n\n  spaced  \n\nend \n \n']), after(FILE, '# Empty', '\n# New\n# comment: c\n  spaced  \n\nend '))
  assert.deepEqual(f.view.sent.map((s) => s.userEvent), ['input.secret'])
})

test("Edit replaces the entry's own lines and nothing beside them", () => {
  for (const [label, typed, from, to] of [
    ['GitHub', ['Git Hub', '', 'jbsw y3dp'], `# GitHub\n# comment: for work\n${SEED}\n# Bank`, '# Git Hub\njbswy3dp\n# Bank'],
    ['Bank', ['Bank', 'joint', URI], `# Bank\n${URI}`, `# Bank\n# comment: joint\n${URI}`],
    ['Stripe', ['Stripe', '', '\nx\n\ny \n'], '# Stripe\n# comment: test mode\nline one\n\nline two', '# Stripe\nx\n\ny '],
    ['Empty', ['Full', 'c', 'z'], '# Empty', '# Full\n# comment: c\nz'],
  ]) {
    const f = viewer().edit(label)
    const got = written(f, typed)
    assert.equal(got, FILE.replace(from, () => to), label)
    assert.notEqual(got, FILE)
    assert.deepEqual(f.view.sent.map((s) => s.userEvent), ['input.secret'])
    assert.equal(f.form.hidden, true)
  }
})

test('Enter commits from every single-line field; in the text it is a newline until Ctrl or Cmd', () => {
  for (const [which, make] of Object.entries(FORMS)) {
    const typed = ['L', 'C', SEED]
    const want = written(make(), typed)
    for (const at of ['name', 'note', 'field']) {
      const textarea = TEXT_FORMS.includes(which) && at === 'field'
      const keys = textarea ? [{ ctrlKey: true }, { metaKey: true }] : [{}]
      for (const over of keys) {
        const f = make()
        assert.equal(written(f, typed, () => assert.equal(press(f[at], 'Enter', over), true)), want, `${which}, ${at}`)
      }
      if (!textarea) continue
      const f = make()
      written(f, typed, () => assert.equal(press(f.field, 'Enter'), false, 'the platform inserts the newline'))
      assert.equal(f.view.sent.length, 0, which)
    }
  }
})
