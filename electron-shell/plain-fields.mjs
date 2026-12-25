/**
 * electron-shell/plain-fields.mjs -- every field that takes a secret or a name, for
 * the two suites that type in them: plain-fields.test.mjs plays the event macOS
 * sends, and mac-app.test.mjs presses real keys on a Mac.
 *
 * NO REAL SECRET IS USED.
 */

export const PLAIN_FILES = {
  'Creds.md': '---\ncairn-type: secrets\n---\n\n```totp\n# Hub\nJBSWY3DPEHPK3PXP\n```\n\n```secret\n# Bank\nold-FAKE\n```\n',
  'Codes.md': 'Text\n\n```totp\n# Hub\nJBSWY3DPEHPK3PXP\n```\n\nlast\n',
  'Props.md': '---\nowner: someone\n---\nText\n',
}

const row = (label) => `[...document.querySelectorAll('.nc-secrets-row')].find((r) => r.querySelector('.nc-secrets-label').textContent === '${label}')`
const form = (label) => `${row(label)}.nextElementSibling.querySelectorAll('.nc-secrets-input')`
const add = (i) => `[...document.querySelectorAll('.nc-secrets-form:not(.nc-secrets-editform)')][${i}].querySelectorAll('.nc-secrets-input')`

/** The note, what is clicked in it to open its fields, and the fields by name. */
const three = (list) => ({ label: `${list}[0]`, comment: `${list}[1]`, secret: `${list}[2]` })
export const PLAIN_PLACES = [
  ['Creds', `${row('Hub')}.querySelector('.nc-secrets-edit')`, three(form('Hub'))],
  ['Creds', `${row('Bank')}.querySelector('.nc-secrets-edit')`, three(form('Bank'))],
  ['Creds', `document.querySelectorAll('.nc-secrets-add')[0]`, three(add(0))],
  ['Creds', `document.querySelectorAll('.nc-secrets-add')[1]`, three(add(1))],
  ['Codes', `document.querySelector('.nc-totp-add')`, three(`document.querySelectorAll('.nc-totp-input')`)],
  ['Props', null, {
    'key of a property': `document.querySelector('.metadata-property-key-input')`,
    'value of a property': `document.querySelector('.metadata-input-longtext')`,
  }],
  ['Props', `document.querySelector('.nc-title')`, { title: `document.querySelector('.nc-title-edit')` }],
]

/** The caret in the field, and nothing else in it. */
export const emptied = (field) => `(() => {
  const el = ${field}
  el.focus()
  if ('value' in el) el.value = ''
  else el.textContent = ''
  return document.activeElement === el
})()`
/** What it holds; a value wraps, so the page keeps its spaces as no-break ones. */
export const held = (field) => `(${field}.value ?? ${field}.textContent).replaceAll('\\u00a0', ' ')`
