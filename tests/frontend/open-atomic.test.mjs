/**
 * tests/frontend/open-atomic.test.mjs — F42/F84's editor half, pinned
 * INDEPENDENTLY of any trigger fix.
 *
 * The totp safe-decode and the link regex remove two known throws, but the
 * editor invariant is general: ANY exception out of ANY StateField's `create`
 * for a note's text must report `{ok:false}` and keep the previous note
 * bound — never rebind `open` to a note the view does not show. So this file
 * bundles the SHIPPED `src/editor.ts` with `src/totp.ts` substituted by a
 * shim that re-exports the real module except that its `totp` field throws on
 * a sentinel string. A note holding the sentinel is a note no trigger fix
 * can save, and the open must still be atomic.
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { ROOT, buildBundle } from './_bundle.mjs'
import { installSafariNavigator, viewShim } from './_editor-shim.mjs'

/** @type {any} */ let ED

/* The throwing field: identical to the real `totp` extension for every doc
 * except one holding the sentinel, where its `create` throws. Non-sentinel
 * docs get `Decoration.none`, which is behaviourally identical here because
 * the test's plain note holds no totp block. */
const TOTP_SHIM = `
  export * from 'totp__real'
  import { StateField } from '@codemirror/state'
  import { Decoration, EditorView } from '@codemirror/view'
  const throwing = StateField.define({
    create(state) {
      if (state.doc.toString().includes('SENTINEL-THROW')) throw new Error('sentinel decorator boom')
      return Decoration.none
    },
    update(v) { return v },
    provide: (f) => EditorView.decorations.from(f),
  })
  export const totp = [throwing]
`

before(async () => {
  const totpShim = {
    name: 'totp-shim',
    setup(build) {
      build.onResolve({ filter: /(^|\/)\.\/totp$|src\/totp(\.ts)?$/ }, (args) => {
        if (args.path === 'totp__real') return null
        return { path: args.path, namespace: 'totp-shim' }
      })
      build.onLoad({ filter: /.*/, namespace: 'totp-shim' }, () => ({
        contents: TOTP_SHIM,
        loader: 'ts',
        resolveDir: ROOT,
      }))
      build.onResolve({ filter: /^totp__real$/ }, () => ({
        path: join(ROOT, 'src', 'totp.ts'),
      }))
    },
  }

  const bundle = await buildBundle("export * from './src/editor.ts'", { plugins: [viewShim, totpShim] })

  installSafariNavigator()
  const listeners = new Map()
  globalThis.window = {
    __PIXELTEST__: true,
    addEventListener: (t, f) => listeners.set(t, f),
    fire: (t) => listeners.get(t)?.(),
  }
  globalThis.document = {
    hidden: false,
    documentElement: { style: { webkitFontSmoothing: '' } },
    addEventListener: (t, f) => listeners.set('doc:' + t, f),
    fire: (t) => listeners.get('doc:' + t)?.(),
  }

  ED = await import(bundle)
})

function makeIpc(files) {
  const calls = []
  const ipc = {
    files: { ...files },
    calls,
    failWriteWith: null,
    mtime: 1000,
    async readNote(path) {
      calls.push({ op: 'read', path })
      const text = ipc.files[path]
      if (text === undefined) throw { kind: 'notFound' }
      return { text, mtimeMs: ipc.mtime, flags: 0 }
    },
    async writeNote(path, text, flags, baseMtimeMs, create) {
      calls.push({ op: 'write', path, text, flags, baseMtimeMs, create })
      const err = ipc.failWriteWith
      if (err) { ipc.failWriteWith = null; throw err }
      ipc.files[path] = text
      ipc.mtime += 1
      return { mtimeMs: ipc.mtime }
    },
  }
  return ipc
}

let mounted = false
function mount(ipc) {
  if (mounted) ED.showEmpty()
  ED.configureEditor(ipc)
  ED.setEditorHooks({})
  if (!mounted) { ED.mountEditor({}); mounted = true }
}

const view = () => globalThis.window.__CM_VIEW__
const doc = () => view().state.doc.toString()
const settle = () => new Promise((r) => setImmediate(r))

test('a note whose decorations throw reports ok:false and keeps the old note bound', async () => {
  const bad = 'hello\nSENTINEL-THROW\nworld\n'
  const ipc = makeIpc({ 'a.md': 'alpha\n', 'bad.md': bad })
  mount(ipc)
  const r1 = await ED.openNote('a.md')
  assert.equal(r1.ok, true)
  const r2 = await ED.openNote('bad.md')
  assert.equal(r2.ok, false)
  assert.match(String(r2.err?.message ?? r2.err?.kind ?? ''), /sentinel|boom|could not open/i)
  assert.equal(ED.currentPath(), 'a.md')
  assert.equal(doc(), 'alpha\n')
  view().dispatch({ changes: { from: view().state.doc.length, insert: 'more\n' } })
  await ED.flushNow('manual')
  await settle()
  assert.equal(ipc.files['bad.md'], bad)
  assert.equal(ipc.files['a.md'], 'alpha\nmore\n')
  assert.ok(!ipc.calls.some((c) => c.op === 'write' && c.path === 'bad.md'))
})

test('a failed external reload keeps the old base so the next write conflicts instead of clobbering', async () => {
  const ipc = makeIpc({ 'a.md': 'alpha\n' })
  mount(ipc)
  assert.equal((await ED.openNote('a.md')).ok, true)
  // The disk version gains a line AND the sentinel: the reload must fail.
  ipc.files['a.md'] = 'alpha\nexternal\nSENTINEL-THROW\n'
  await ED.noteExternalChange('a.md')
  assert.equal(doc(), 'alpha\n')
  view().dispatch({ changes: { from: view().state.doc.length, insert: 'mine\n' } })
  // The write must carry the PRE-reload base (1000), so the core would conflict
  // rather than overwrite the external version.
  await ED.flushNow('manual').catch(() => {})
  await settle()
  const w = ipc.calls.filter((c) => c.op === 'write').at(-1)
  assert.ok(w, 'a write was attempted')
  assert.equal(w.baseMtimeMs, 1000)
})

/* The next vault may hold a note at the same path, and the text on screen would
 * be saved into it. */
test('a note still being read when its vault closes opens nothing, and the next open works', async () => {
  const ipc = makeIpc({ 'a.md': 'alpha\n', 'b.md': 'beta\n' })
  mount(ipc)
  const read = ipc.readNote.bind(ipc)
  let land
  ipc.readNote = async (path) => { await new Promise((r) => { land = r }); return read(path) }
  const opening = ED.openNote('a.md')
  await settle()
  ED.cancelOpen()
  ED.showEmpty()
  land()
  const r = await opening
  assert.equal(r.ok, false)
  assert.equal(ED.currentPath(), null)
  assert.equal(doc(), '')

  ipc.readNote = read
  assert.equal((await ED.openNote('b.md')).ok, true)
  assert.equal(doc(), 'beta\n')
})
