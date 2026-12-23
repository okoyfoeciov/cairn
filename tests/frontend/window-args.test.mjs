/**
 * tests/frontend/window-args.test.mjs — what main makes the window with: its
 * size (CONTRACT §5.11), and the saved sizes and the ai-service base that the
 * preload hands to the page (§0.7 E9, §0.56 E109).
 *
 * `electron-shell/window-args.mjs` imports no `electron`, so it runs here.  The
 * preload's half is in explain-persist.test.mjs.
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXPLAIN_H_BAND, pageArguments, savedSizes, windowSize } from '../../electron-shell/window-args.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const appMain = readFileSync(join(ROOT, 'electron-shell', 'app-main.mjs'), 'utf8')

const NONE = { sidebarW: null, explainH: null }

let dir
before(() => { dir = mkdtempSync(join(tmpdir(), 'cairn-window-args-')) })
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

/** savedSizes of a state.json that holds exactly `text`. */
function sizesIn(text) {
  const file = join(dir, 'state.json')
  writeFileSync(file, text)
  return savedSizes(file)
}

test('windowSize — the gate\'s window, the ordinary one, and a deliberate one', () => {
  assert.deepEqual(windowSize({}), { width: 1000, height: 700 })
  assert.deepEqual(windowSize({ CAIRN_PIXELTEST: '1' }), { width: 1920, height: 964 })
  assert.deepEqual(windowSize({ CAIRN_ELECTRON_GEOM: '1200x800' }), { width: 1200, height: 800 })
  assert.deepEqual(windowSize({ CAIRN_ELECTRON_GEOM: '1200x800', CAIRN_PIXELTEST: '1' }), { width: 1200, height: 800 })
  // §5.11.1: ignored, not defaulted.
  for (const bad of ['', '1200', '1200x', 'x800', '1200X800', ' 1200x800', '1200.5x800', '-1x1']) {
    assert.deepEqual(windowSize({ CAIRN_ELECTRON_GEOM: bad }), { width: 1000, height: 700 }, JSON.stringify(bad))
    assert.deepEqual(windowSize({ CAIRN_ELECTRON_GEOM: bad, CAIRN_PIXELTEST: '1' }), { width: 1920, height: 964 }, JSON.stringify(bad))
  }
})

test('savedSizes — both sizes are read from state.json, and the height is banded', () => {
  assert.deepEqual(sizesIn(JSON.stringify({ v: 1, sidebar_w: 333, explain_h: 250 })), { sidebarW: 333, explainH: 250 })
  const height = (h) => sizesIn(JSON.stringify({ v: 1, explain_h: h })).explainH
  const [min, max] = EXPLAIN_H_BAND
  for (const ok of [min, 333, 377.5, max]) assert.equal(height(ok), ok)
  for (const bad of [0, -5, min - 0.1, max + 0.5, 90000, 'tall', null, [320], {}, true]) {
    assert.equal(height(bad), null, JSON.stringify(bad))
  }
  const width = (w) => sizesIn(JSON.stringify({ v: 1, sidebar_w: w })).sidebarW
  for (const ok of [120, 412.5, 4000]) assert.equal(width(ok), ok)
  for (const bad of ['wide', null, [320], {}, true]) assert.equal(width(bad), null, JSON.stringify(bad))
})

test('savedSizes — no state file, or a broken one, is the default and never an error', () => {
  assert.deepEqual(savedSizes(join(dir, 'no such file.json')), NONE)
  assert.deepEqual(savedSizes(dir), NONE)
  for (const text of ['', '{"v":1,"explain_h":3', 'null', '5', '"x"', '[]', '{}', '{"v":1}']) {
    assert.deepEqual(sizesIn(text), NONE, text)
  }
})

test('savedSizes — one bad value does not lose the other', () => {
  assert.deepEqual(sizesIn('{"sidebar_w":"wide","explain_h":333}'), { sidebarW: null, explainH: 333 })
  assert.deepEqual(sizesIn('{"sidebar_w":500,"explain_h":5}'), { sidebarW: 500, explainH: null })
})

test('E109 — the panel\'s band is prefs.rs\'s band', () => {
  const prefsRs = readFileSync(join(ROOT, 'core', 'src', 'prefs.rs'), 'utf8')
  const num = (name) => {
    const m = prefsRs.match(new RegExp(`pub const ${name}: f64 = ([0-9_.]+);`))
    assert.ok(m, `prefs.rs no longer declares ${name}`)
    return Number(m[1].replace(/_/g, ''))
  }
  assert.deepEqual(EXPLAIN_H_BAND, [num('EXPLAIN_H_MIN'), num('EXPLAIN_H_MAX')],
    'window-args.mjs and prefs.rs disagree about which heights are sane')
})

test('pageArguments — what reaches the preload, and in which order', () => {
  const said = []
  const args = (saved, aiBase) => pageArguments({ saved, aiBase, refuse: (line) => said.push(line) })

  assert.deepEqual(args(NONE, undefined), [])
  assert.deepEqual(args(NONE, ''), [])
  assert.deepEqual(args({ sidebarW: 500, explainH: 333 }, 'http://127.0.0.1:9123/api'),
    ['--cairn-sidebar-w=500', '--cairn-explain-h=333', '--cairn-ai-base=http://127.0.0.1:9123'])
  // The refused address itself, given on purpose, is a loopback one.
  assert.deepEqual(args(NONE, 'http://127.0.0.1:9'), ['--cairn-ai-base=http://127.0.0.1:9'])
  assert.deepEqual(said, [], 'an unset or a good CAIRN_AI_BASE is no error')

  assert.deepEqual(args(NONE, 'http://user:secret@evil.example:80'), ['--cairn-ai-base=http://127.0.0.1:9'],
    'a refused base must fail closed, never fall back to the billed :8770')
  assert.deepEqual(said, ['CAIRN_AI_BASE refused: not a loopback http origin; the panel gets http://127.0.0.1:9'],
    'a refused CAIRN_AI_BASE must be said, once, without its value')
})

test('app-main.mjs makes the window with them, and gate G9 never sees a saved size', () => {
  // Every x the gate asserts — sidebar 412, editor 412, scroller 409, gutter
  // 401, tab 430 — is a function of --sidebar-w: a width dragged yesterday
  // would report failures that mean nothing about the code.
  const read = '  const saved = PIXELTEST ? { sidebarW: null, explainH: null } : savedSizes(prefsPath())\n'
  const made = '  win = new BrowserWindow({\n'
  assert.ok(appMain.includes(read), 'app-main.mjs no longer withholds the saved sizes under --pixeltest')
  assert.equal(appMain.split('savedSizes(').length - 1, 1, 'state.json is read a second time')
  assert.ok(appMain.indexOf(read) < appMain.indexOf(made), 'the sizes are read after the window is made')
  const options = appMain.slice(appMain.indexOf(made), appMain.indexOf('\n  })\n', appMain.indexOf(made)))
  assert.match(options, /additionalArguments: pageArguments\(\{\s*saved,\s*aiBase: process\.env\.CAIRN_AI_BASE,/)
  assert.match(options, /^ {4}width,\n {4}height,$/m)
  assert.match(appMain, /^ {2}const size = windowSize\(process\.env\)\n {2}const \{ width, height \} = size$/m)
})
