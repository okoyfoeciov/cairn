/**
 * tests/frontend/explain-persist.test.mjs — CONTRACT §0.56 E109's shell seam.
 *
 * The explanation panel's height (`state.json` `explain_h`, wire `explainH`)
 * and the `CAIRN_AI_BASE` test origin travel main process → `additionalArguments`
 * → sandboxed preload → page global.  The core's half is pinned in
 * `core-ts/tests/prefs.test.ts`.
 *
 * Everything here EXECUTES the shipped code: `state.ts` is bundled and the
 * preload runs with a fake `contextBridge`.  No window, no display.  Main's side
 * of the seam is in window-args.test.mjs.
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

const preloadSrc = read('electron-shell/preload.cjs')
const globalsDts = read('src/globals.d.ts')

/** Run the real preload with `argv`; returns what it exposed to the page. */
function runPreload(argv, { platform = 'darwin', env = {}, drafts = [] } = {}) {
  const exposed = new Map()
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name, value) => {
        assert.ok(!exposed.has(name), `${name} exposed twice`)
        exposed.set(name, value)
      },
    },
    ipcRenderer: {
      sendSync: (channel) => {
        assert.equal(channel, 'cairn:drafts', 'the one synchronous question the preload asks')
        return drafts
      },
    },
  }
  const req = (m) => {
    assert.equal(m, 'electron', 'the sandboxed preload may require nothing but electron')
    return electron
  }
  // eslint-disable-next-line no-new-func
  new Function('require', 'process', preloadSrc)(req, { platform, env, argv: ['electron', ...argv] })
  return exposed
}

test('E117 preload — a crashed page\'s text is published, and an ordinary launch publishes nothing', () => {
  assert.equal(runPreload([]).has('__CAIRN_DRAFTS__'), false)
  const held = [{ kind: 'note', path: 'a.md', text: 'mine' }]
  assert.deepEqual(runPreload([], { drafts: held }).get('__CAIRN_DRAFTS__'), held)
})

/* ── state.ts: the patch carries explainH ─────────────────────────────────── */

/** @type {any} */ let S

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-explain-persist-'))
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch {} })
  const out = join(dir, 'bundle.mjs')
  await esbuild.build({
    stdin: {
      contents: 'export * as S from ' + JSON.stringify(join(ROOT, 'src', 'state.ts')) + '\n',
      resolveDir: ROOT,
      sourcefile: 'explain-persist-entry.ts',
      loader: 'ts',
    },
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2021',
    absWorkingDir: ROOT,
    logLevel: 'silent',
  })
  S = (await import(pathToFileURL(out).href)).S
})

test('E109 state.ts — explainH is queued, coalesced last-writer-wins, and sent', async () => {
  const sent = []
  S.configurePersist(async (p) => { sent.push(structuredClone(p)) })
  S.patchUi({ explainH: 300 })
  S.patchUi({ sidebarW: 500 })
  S.patchUi({ explainH: 310 })
  await S.flushUi()
  assert.deepEqual(sent, [{ explainH: 310, sidebarW: 500 }])

  // A later patch that does not name it leaves it out of the wire patch:
  // absent means "not mentioned", never "reset".
  S.patchUi({ sort: 2 })
  await S.flushUi()
  assert.deepEqual(sent[1], { sort: 2 })
})

/* ── preload.cjs: the page globals ────────────────────────────────────────── */

test('E109 preload — publishes the height as a number and the base as a string', () => {
  const g = runPreload(['--cairn-explain-h=333.5', '--cairn-ai-base=http://127.0.0.1:9123'])
  assert.equal(g.get('__CAIRN_EXPLAIN_H__'), 333.5)
  assert.equal(typeof g.get('__CAIRN_EXPLAIN_H__'), 'number')
  assert.equal(g.get('__CAIRN_AI_BASE__'), 'http://127.0.0.1:9123')
})

test('E109 preload — absent or malformed arguments publish nothing', () => {
  let g = runPreload([])
  assert.ok(!g.has('__CAIRN_EXPLAIN_H__'), 'a first run must leave the panel at its default')
  assert.ok(!g.has('__CAIRN_AI_BASE__'), 'a normal launch must leave the panel at :8770')

  g = runPreload(['--cairn-explain-h=tall', '--cairn-ai-base='])
  assert.ok(!g.has('__CAIRN_EXPLAIN_H__'), 'a non-number height was published')
  assert.ok(!g.has('__CAIRN_AI_BASE__'), 'an empty base was published')
})

test('E109 preload — the sidebar width is still published beside them', () => {
  const g = runPreload(['--cairn-sidebar-w=333', '--cairn-explain-h=250'], { platform: 'linux' })
  assert.equal(g.get('__CAIRN_SIDEBAR_W__'), 333)
  assert.equal(g.get('__CAIRN_EXPLAIN_H__'), 250)
  assert.equal(g.get('__CAIRN_OS__'), 'linux')
  assert.equal(typeof g.get('cairn')?.invoke, 'function')
})

test('E109 preload — the globals it publishes are the ones globals.d.ts declares', () => {
  for (const name of ['__CAIRN_EXPLAIN_H__', '__CAIRN_AI_BASE__']) {
    assert.match(globalsDts, new RegExp(`^\\s*${name}\\?:`, 'm'), `globals.d.ts does not declare ${name}`)
    assert.match(preloadSrc, new RegExp(`exposeInMainWorld\\('${name}'`), `preload.cjs does not publish ${name}`)
  }
})
