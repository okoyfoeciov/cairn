// Owner: 07.  `node --test tests/frontend/*.test.mjs`.
//
// ===========================================================================
// WHY A SYNTAX CHECK IS A TEST
// ===========================================================================
// Each probe in `electron-shell/harness/` hands the renderer a page script as a
// TEMPLATE LITERAL. A backtick inside a comment in one of those scripts ends the
// string, and the file becomes a `SyntaxError` at module load.
//
// THAT FAILURE DOES NOT LOOK LIKE A SYNTAX ERROR. Electron opens a modal error
// dialog the run cannot reach, so what a caller sees is **a launch that hangs
// with no output until its timeout** — spike R §0's exact failure class, one
// file further out. It cost minutes three separate times in one session, and
// the third occurrence was inside a comment explaining the first.
//
// `node --check` finds it in ~40ms. There is no reason for that to be a thing
// somebody remembers to run.
//
// It covers every script in `electron-shell/` and `harness/`: the hazard is the
// technique, not the file.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHELL_FILES } from '../../electron-shell/shell-files.mjs'
import { loadHarness, PROBES } from '../../electron-shell/harness/index.mjs'
import { menuTemplate } from '../../electron-shell/menu.mjs'
import { braceBlock, declLine, functionSource } from './_source.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const SHELL = join(ROOT, 'electron-shell')

// Not app/ or core/: both are built.
const files = ['', 'harness/']
  .filter((d) => existsSync(join(SHELL, d)))
  .flatMap((d) => readdirSync(join(SHELL, d)).map((f) => d + f))
  .filter((f) => f.endsWith('.mjs') || f.endsWith('.cjs'))

test('electron-shell: every shell script parses', () => {
  for (const d of ['app-main.mjs', 'harness/index.mjs']) assert.ok(files.includes(d), `${d} was not checked`)
  for (const f of files) {
    try {
      execFileSync(process.execPath, ['--check', join(SHELL, f)], { stdio: 'pipe' })
    } catch (e) {
      const out = String(e.stderr ?? e.stdout ?? e.message)
      assert.fail(
        `electron-shell/${f} does not parse — a launch using it will HANG with no output.\n` +
        'The usual cause is a backtick inside a comment in a page script passed to ' +
        'executeJavaScript(`…`).\n' + out
      )
    }
  }
})

/**
 * ONE DISPLAY PREDICATE, AND NOBODY GETS TO COPY IT AGAIN.
 *
 * `electron-shell/have-display.mjs` exists because five suites had guarded
 * themselves with, verbatim:
 *
 *     Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
 *
 * which asks whether an X11 or Wayland server is reachable. On macOS neither
 * variable is ever set and neither ever will be — the window server is Quartz —
 * so the guard was not "no display", it was **"not Linux" wearing a display
 * check's clothes**, and it skipped 16 passing tests on the first macOS run.
 * CONTRACT §0.22.2 E40 is the ruling.
 *
 * SIX SUITES WRITTEN AFTER THAT FIX RE-INTRODUCED IT, by copying the old
 * literal: live-preview, indent, fold, empty-pane, totp and pane-paint — which
 * between them are the entire engine coverage of live preview and the
 * Properties block. So `KNOWN-ISSUES` V-1 was not "untested on macOS", it was
 * "would report a clean green run having executed nothing".
 *
 * A comment in `have-display.mjs` did not stop that happening, so this does.
 * Verified by construction rather than by intention: the literal may appear in
 * exactly one file, the one that owns the predicate.
 *
 * **A SKIP IS A THIRD KIND OF GREEN** (CONTRACT §0.22.2 E40): nothing in a
 * summary line distinguishes "16 skipped" from "16 that cannot fail here", and
 * no CI run on one platform ever will.
 *
 * ── IT CAUGHT THE PROSE FIRST, WHICH IS THE THIRD TIME HERE ────────────────
 * Its own first run failed against `indent.test.mjs`, whose header had just
 * been written to explain this defect and QUOTED THE LITERAL while doing it.
 * §0.49 E97 records the same shape — `geometry-probe.test.mjs` failed on a
 * REASON STRING containing `devicePixelRatio`, and its comment notes that that
 * had already happened once before.
 *
 * Left as a flat scan of the file's bytes, deliberately: stripping comments is
 * what `geometry-probe.test.mjs` does and it is exactly what let a string
 * literal through. A rule that is trivial to satisfy — do not quote the name —
 * and impossible to fudge is worth more than a smarter scanner.
 */
test('electron-shell: the display predicate lives in exactly one file', () => {
  const OWNER = 'have-display.mjs'
  const LITERAL = 'WAYLAND_DISPLAY'
  const offenders = []
  for (const f of files) {
    if (f === OWNER) continue
    if (readFileSync(join(SHELL, f), 'utf8').includes(LITERAL)) offenders.push(f)
  }
  assert.deepEqual(offenders, [],
    `these files spell the display check themselves instead of importing it from ` +
    `${OWNER}:\n  ${offenders.join('\n  ')}\n` +
    `On macOS neither DISPLAY nor WAYLAND_DISPLAY is ever set, so a local copy does not mean ` +
    `"no display" — it means "not Linux", and every test in the file SKIPS there while ` +
    `reporting a green run. Import { NO_DISPLAY } from './${OWNER}' instead.`)

  // …and the owner really does own it, so this cannot pass by the literal
  // having been renamed out of existence everywhere.
  assert.ok(readFileSync(join(SHELL, OWNER), 'utf8').includes(LITERAL),
    `${OWNER} no longer contains the predicate this test exists to centralise`)
})

/* A file that only the package lacks is a red run nowhere: a checkout has it,
 * and CI never starts the package. */
test('the package ships every file the shell loads by name', () => {
  const shipped = (f) => SHELL_FILES.some((n) => f === n || f.startsWith(n + '/'))
  const NAMED = /\b(?:from|import|require)\b\s*\(?\s*(['"])(\.{1,2}\/[^'"]+)\1/g
  const seen = new Set()
  const walk = (f, by) => {
    assert.ok(shipped(f), `${by} loads electron-shell/${f}, which is not in shell-files.mjs: ` +
      'a checkout starts and the installed app does not')
    // Built folders are shipped whole, and may not be built here.
    if (seen.has(f) || /^(?:app|core)\//.test(f) || !/\.[mc]js$/.test(f)) return
    seen.add(f)
    for (const m of readFileSync(join(SHELL, f), 'utf8').matchAll(NAMED)) {
      walk(posix.join(posix.dirname(f), m[2]), f)
    }
  }
  walk('app-main.mjs', 'package.json')
  walk('preload.cjs', 'app-main.mjs')
  for (const f of ['confine.mjs', 'drafts.mjs', 'native.mjs']) {
    assert.ok(seen.has(f), `the walk never reached ${f}, so it proves nothing`)
  }
  /* The walk does not open these, so it cannot say that one is gone: the addon, the
     page and the core are loaded by path, a shipped probe by harness/index.mjs's
     table.  The probes that read the clipboard, secrets or codes stay out. */
  assert.deepEqual(SHELL_FILES.filter((f) => !seen.has(f)).sort(),
    ['app', 'cairn.node', 'core', 'harness/boot.mjs', 'harness/pixeltest.mjs'],
    'shell-files.mjs lost a file that no import names, or ships one that nothing loads')
  for (const f of SHELL_FILES.filter((n) => /\.[mc]js$/.test(n))) {
    assert.ok(existsSync(join(SHELL, f)), `shell-files.mjs names ${f}, which does not exist`)
    walk(f, 'shell-files.mjs')
  }
})

/* =========================================================================
 * Step-1 shell conformance: shapes no unit test can see, each pinned so a
 * well-meaning edit cannot silently reintroduce the bug. Every row below
 * fails on the pre-fix source (verified by stashing) and passes on it.
 * ====================================================================== */

const APP_MAIN = readFileSync(join(ROOT, 'electron-shell', 'app-main.mjs'), 'utf8')

/** Electron's ready-made menus that may be used.  Each brings items of its own
 *  (viewMenu: Reload and Force Reload), so look at them before adding one. */
const READY_MADE_MENUS = []

test('F27: the application menu cannot reload the page, on either system', () => {
  const roles = (items) => items.flatMap((item) => {
    // An accelerator or a click of our own would be a second way in.
    assert.deepEqual(Object.keys(item).filter((k) => !['label', 'role', 'submenu', 'type'].includes(k)), [])
    // Electron reads a role in any letter case.
    return [...(item.role ? [item.role.toLowerCase()] : []), ...roles(item.submenu ?? [])]
  })
  for (const platform of ['linux', 'darwin']) {
    const all = roles(menuTemplate(platform))
    assert.ok(all.includes('quit') && all.includes('paste'), `${platform}: the walk found no menu`)
    assert.deepEqual(all.filter((r) => ['reload', 'forcereload', 'viewmenu'].includes(r)), [], platform)
    assert.deepEqual(all.filter((r) => r.endsWith('menu') && !READY_MADE_MENUS.includes(r)), [], platform)
  }
})

test('F27: that menu is the one installed, before the window, and Mod-R never reaches the page', () => {
  const menu = '\n  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(process.platform)))\n'
  // Counted over every script: a second menu, set in any of them, replaces this one.
  const all = files.filter((f) => !f.endsWith('.test.mjs')).map((f) => readFileSync(join(SHELL, f), 'utf8')).join('\n')
  assert.equal(all.split('Menu.setApplicationMenu(').length - 1, 1, 'the application menu is set some other way too')
  assert.ok(APP_MAIN.includes(menu), 'no explicit menu is installed at all')
  assert.ok(APP_MAIN.indexOf(menu) < APP_MAIN.indexOf('win = new BrowserWindow('), 'the window opens with the default menu')
  assert.ok(!/'reload'/.test(APP_MAIN), 'a reload role is back in app-main.mjs')
  assert.ok(!/'forceReload'/.test(APP_MAIN), 'a forceReload role is back in app-main.mjs')
  assert.match(APP_MAIN, /before-input-event/, 'the Mod-R guard is gone')
})

test('F31: a crashed renderer reloads instead of sitting blank', () => {
  assert.match(APP_MAIN, /render-process-gone/, 'no crash listener is registered')
  assert.match(APP_MAIN, /unresponsive/, 'no hang listener is registered')
})

test('F59: a CAIRN_VAULT launch is hermetic, a plain launch is untouched', () => {
  assert.match(APP_MAIN, /process\.env\.CAIRN_VAULT/, 'CAIRN_VAULT no longer implies a temp state dir')
  assert.match(APP_MAIN, /cairn-dev-/, 'the dev temp prefix is gone')
})

test('the installed app and a checkout keep state.json in the same folder', () => {
  // The packaged package.json has no `identifier`, so there the written name counts.
  const { identifier } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.ok(identifier, 'package.json has no identifier')
  assert.ok(functionSource(APP_MAIN, 'prefsPath', 'app-main.mjs').includes(`let identifier = '${identifier}'\n`),
    `prefsPath() does not fall back to ${identifier}`)
})

test('F60: the totp/secrets probes give the clipboard back', () => {
  for (const f of ['totp.mjs', 'secrets.mjs']) {
    const src = readFileSync(join(SHELL, 'harness', f), 'utf8')
    // harness-page.test.mjs runs both halves.
    assert.match(src, /^  const putBack = keepClipboard\(\)$/m, `${f} takes no snapshot when it is armed`)
    assert.match(src, /clipboard\.readText\(\)\n\s*putBack\(\)/, `${f} does not put it back after the read`)
  }
})

/* ── electron-shell/harness/ ──────────────────────────────────────────── */

test('only the harness keeps what the page logs', () => {
  // An app open for days would hold every line until it quits.
  const where = files.filter((f) => !f.endsWith('.test.mjs') && readFileSync(join(SHELL, f), 'utf8').includes("'console-message'"))
  assert.deepEqual(where, ['harness/boot.mjs'])
})

/** app-main.mjs's own test for "is a probe asked for". */
const HARNESS_VARIABLE = new RegExp(
  declLine(APP_MAIN, 'const', 'PROBES_ASKED', 'app-main.mjs').match(/\/(\^.*\$)\/\.test\(k\)/)[1],
)

test('every probe a suite asks for is in the table, its file exists, and its suite reads it', () => {
  const table = new Map(PROBES.map((p) => [p.env, p]))
  for (const f of files.filter((n) => n.endsWith('.test.mjs'))) {
    for (const [env] of readFileSync(join(SHELL, f), 'utf8').matchAll(/\bCAIRN_[A-Z_]+_PROBE\b/g)) {
      // Read inside the boot probe, which every run that sets it asks for as well.
      if (env === 'CAIRN_TYPE_PROBE') continue
      assert.ok(table.has(env), `${f} sets ${env}, which no probe answers: the run would wait for its timeout`)
    }
  }
  for (const { env, file, test: reader } of PROBES) {
    assert.ok(existsSync(join(SHELL, 'harness', file)), `${env}: harness/${file} does not exist`)
    assert.ok(readFileSync(join(ROOT, reader), 'utf8').includes(env), `${reader} no longer sets ${env}`)
    assert.ok(HARNESS_VARIABLE.test(env), `app-main.mjs does not load the harness for ${env}`)
  }
  // The packaged app is driven with these, and has no such probe to load.
  for (const env of ['CAIRN_PIXELTEST_NOTE', 'CAIRN_PIXELTEST_EXPANDED', 'CAIRN_VAULT', 'CAIRN_HEADLESS']) {
    assert.ok(!HARNESS_VARIABLE.test(env), `${env} loads the harness`)
  }
})

test('the harness is the only thing app-main.mjs loads late, and only when asked', () => {
  const code = APP_MAIN.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert.deepEqual(code.match(/\bimport\s*\([^)]*\)/g), ["import('./harness/index.mjs')"])
  const guard = 'if (PROBES_ASKED.length > 0) {'
  assert.ok(braceBlock(APP_MAIN, APP_MAIN.indexOf(guard), guard).includes("import('./harness/index.mjs')"))
})

test('a probe that cannot be loaded says which one and why', async () => {
  process.env.CAIRN_TOTP_PROBE = '1'
  try {
    // Under plain node `electron` has no `clipboard` to import.
    await assert.rejects(loadHarness(), /^Error: CAIRN_TOTP_PROBE: harness\/totp\.mjs did not load: .+/)
  } finally {
    delete process.env.CAIRN_TOTP_PROBE
  }
})

test('F64: scroll-bench kills only the child it spawned', () => {
  const bench = readFileSync(join(ROOT, 'tools', 'scroll-bench.mjs'), 'utf8')
  const code = bench.replace(/\/\/.*$/gm, '')
  assert.ok(!/['"]pkill['"]/.test(code), 'a pkill invocation survives')
  assert.ok(code.includes('process.kill(-child.pid'), 'the process-group kill is gone')
})
