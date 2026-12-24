// `node --test tests/frontend/*.test.mjs`.
//
// A credential that was typed and not sent waits in `secrets.ts` under the name of
// its note.  The shipped `src/editor.ts` over a recorded `secrets.ts`: under which
// name it draws the viewer, and that the form goes with its note.

import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { buildBundle } from './_bundle.mjs'
import { viewShim } from './_editor-shim.mjs'
import { ADocument, AElement } from './_minidom.mjs'

const SECRET = '---\ncairn-type: secrets\n---\n\n```totp\n```\n'
const files = { 'S.md': SECRET, 'b.md': 'words\n' }

/** @type {any} */ let ED
let log = []
globalThis.__secrets = (...call) => { log.push(call.map((x) => (typeof x === 'string' ? x.replace('\n', ' | ') : x))) }
const secrets = {
  name: 'secrets',
  setup(build) {
    build.onResolve({ filter: /^\.\/secrets$/ }, () => ({ path: 'secrets', namespace: 'secrets' }))
    build.onLoad({ filter: /.*/, namespace: 'secrets' }, () => ({ contents: `
      export const isSecretText = (text) => text.includes('cairn-type: secrets')
      export const renderSecrets = (root, view, key) => globalThis.__secrets('draw', key)
      export const unsentCredentials = () => globalThis.__waiting ?? []
      export const renameCredentialForm = (from, to) => globalThis.__secrets('rename', from, to)
    ` }))
  },
}

before(async () => {
  const bundle = await buildBundle(`
    export * from './src/editor.ts'
    export { vaultApplied } from './src/session.ts'
  `, { plugins: [viewShim, secrets] })
  const doc = new ADocument()
  doc.documentElement.style = {}
  doc.addEventListener = () => {}
  AElement.prototype.appendChild ??= function appendChild(kid) { this.append(kid); return kid }
  globalThis.document = doc
  globalThis.window = { __PIXELTEST__: true, addEventListener() {} }
  ED = await import(bundle)
  const host = doc.createElement('div')
  doc.createElement('div').append(host)
  ED.vaultApplied({ root: '/v' })
  ED.configureEditor({
    readNote: async (path) => ({ text: files[path], mtimeMs: 1, flags: 0 }),
    writeNote: async () => ({ mtimeMs: 2 }),
  })
  ED.mountEditor(host)
})
beforeEach(async () => { await ED.openNote('b.md'); log = [] })

test('the viewer is drawn under the vault and the path of its note', async () => {
  await ED.openNote('S.md')
  assert.deepEqual(log, [['draw', '/v | S.md']])
})

test('a renamed note takes its form along, open or not', async () => {
  ED.adoptRenamedPath('S.md', 'T.md')
  assert.deepEqual(log, [['rename', '/v | S.md', '/v | T.md']])
  await ED.openNote('S.md')
  log = []
  ED.adoptRenamedPath('S.md', 'T.md')
  assert.deepEqual(log[0], ['rename', '/v | S.md', '/v | T.md'])
  log = []
  ED.adoptRenamedPath('T.md', 'dir/T.md')
  assert.deepEqual(log[0], ['rename', '/v | T.md', '/v | dir/T.md'])
})

test('a deleted note takes its form with it, and one that is only read again does not', async () => {
  ED.forgetCursor('S.md')
  assert.deepEqual(log, [['rename', '/v | S.md', null]])
  // It stops being a credentials note, and is one again.
  await ED.openNote('S.md')
  await ED.openNote('b.md')
  log = []
  files['S.md'] = 'no more\n'
  try { await ED.openNote('S.md') } finally { files['S.md'] = SECRET }
  await ED.openNote('b.md')
  await ED.openNote('S.md')
  assert.deepEqual(log, [['draw', '/v | S.md']])
})

test('the question at a quit names the note, and the vault when it is another one', () => {
  try {
    for (const [keys, says] of [
      [[], null],
      [['/v\nS.md'], '\u201cS\u201d'],
      [['/v\ndir/My keys.md', '/home/me/work\nS.md'], '\u201cMy keys\u201d and in \u201cS\u201d of the vault \u201cwork\u201d'],
    ]) {
      globalThis.__waiting = keys
      assert.equal(ED.unsentCredentialPlaces(), says)
    }
  } finally { delete globalThis.__waiting }
})
