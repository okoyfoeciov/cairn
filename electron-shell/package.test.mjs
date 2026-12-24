/**
 * electron-shell/package.test.mjs -- the Linux package.
 *
 * It ASSEMBLES a package and then LAUNCHES it. Assembling is the easy half and
 * proves almost nothing: the failure that matters is a package that builds
 * cleanly and then renders an unstyled page, or cannot find its core, or
 * refuses to start because the entry point points at a file that was never
 * copied. All three are silent at build time and obvious at launch, so the
 * launch is the test.
 *
 * ~15 s: most of it is copying 288 MB of Electron and booting Chromium
 * offscreen. Nothing reaches the display.
 *
 * Run: node --test electron-shell/package.test.mjs
 */

import assert from 'node:assert/strict'
import { test, before } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { NO_DISPLAY } from './have-display.mjs'
import { SHELL_FILES } from './shell-files.mjs'
import { keepPackage } from '../tools/keep-package.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const STAGE = join(ROOT, 'out', `cairn-linux-${process.arch === 'x64' ? 'x64' : process.arch}`)

const SKIP =
  process.platform !== 'linux'
    ? 'the LINUX packager specifically: this file asserts the out/cairn-linux-<arch> ' +
      'stage layout and the .deb it becomes. K8 IS ANSWERED — macOS packaged, ' +
      'ad-hoc signed and launched on 2026-09-09 — so the old reason for this skip ' +
      '("macOS is UNVERIFIED") is retired and no longer true. What is left is that ' +
      'the macOS artefact has a different shape (out/darwin-<arch>/macos/Cairn.app) ' +
      'and needs its own assertions, and that packaging is OUT OF SCOPE for the ' +
      'development phase by user ruling. Not blocked — descoped, and say so'
    : !existsSync(join(HERE, 'core', 'client.mjs'))
      ? 'no core; run node electron-shell/build-core.mjs'
      : !existsSync(join(HERE, 'app', 'index.html'))
        ? 'no bundle; run node electron-shell/build-app.mjs'
        : NO_DISPLAY

before(() => {
  if (SKIP) return
  execFileSync(process.execPath, [join(ROOT, 'tools', 'package-electron.mjs')], {
    cwd: ROOT,
    stdio: 'pipe',
  })
})

test('the package before this one is kept, by the time it was built', () => {
  const out = mkdtempSync(join(tmpdir(), 'cairn-keep-'))
  try {
    const deb = join(out, 'cairn_1.0.0_amd64.deb')
    assert.equal(keepPackage(deb), null, 'a clean folder has nothing to keep')
    // Two builds with one and the same time: neither may take the other's place.
    for (const text of ['the first', 'the second']) {
      writeFileSync(deb, text)
      const built = new Date(2026, 11, 3, 9, 5, 7)
      utimesSync(deb, built, built)
      keepPackage(deb)
    }
    const kept = Object.fromEntries(readdirSync(out).map((f) => [f, readFileSync(join(out, f), 'utf8')]))
    assert.deepEqual(kept, {
      'cairn_1.0.0_amd64.20261203-090507.deb': 'the first',
      'cairn_1.0.0_amd64.20261203-090507-1.deb': 'the second',
    })
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
  assert.match(readFileSync(join(ROOT, 'tools', 'package-electron.mjs'), 'utf8'), /keepPackage\(deb\)/)
})

test('the built bundle is SELF-CONTAINED — no path climbs back into the repo', { skip: SKIP }, () => {
  /* THE SILENT ONE. `build-app.mjs` used to emit six
     `<link href="../../src/styles/…">`, which works from a checkout and renders
     a packaged app COMPLETELY UNSTYLED with no console error, no CSP violation
     and no failed build. Nothing else in the toolchain would notice. */
  const html = readFileSync(join(HERE, 'app', 'index.html'), 'utf8')
  assert.doesNotMatch(html, /\.\.\/\.\.\/src\//, 'index.html still links out to src/')
  assert.match(html, /<style>/, 'the stylesheet is not inlined')
  assert.ok(html.length > 20_000, 'index.html is too small to contain the sheet')
})

test('the staged package is complete and its entry point exists', { skip: SKIP }, () => {
  const app = join(STAGE, 'resources', 'app')
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))

  // An entry point that does not exist is Electron's most confusing failure:
  // it falls back to the welcome screen, or errors about a module deep inside
  // its own bootstrap.
  assert.ok(existsSync(join(app, pkg.main)), `package.json main (${pkg.main}) does not exist`)
  assert.equal(pkg.type, 'module', 'app-main.mjs is ESM; the package must say so')

  // THIRD-PARTY-NOTICES.md: the OFL on the inlined Lora faces asks for its
  // licence text with every copy (CONTRACT §0.56 E109).
  for (const f of [...SHELL_FILES.map((n) => 'electron-shell/' + n), 'electron-shell/app/app.js', 'tools/verify-geometry.js', 'THIRD-PARTY-NOTICES.md']) {
    assert.ok(existsSync(join(app, f)), 'missing from the package: ' + f)
  }

  // A thread of the core starts from its own file, by its path.
  for (const f of ['client', 'worker', 'search-worker']) {
    assert.ok(lstatSync(join(app, 'electron-shell', 'core', f + '.mjs')).isFile(), `core/${f}.mjs is not a real file`)
  }

  // The binary is the product name -- it is what shows in `ps` and in a crash
  // report -- and it must be executable.
  const bin = statSync(join(STAGE, 'cairn'))
  assert.ok(bin.mode & 0o111, 'the packaged binary is not executable')

  /* Electron's "no app was supplied" welcome screen. Left in, a packaging
     mistake renders THAT instead of failing, which is the difference between a
     five-minute bug and an afternoon. */
  assert.ok(
    !existsSync(join(STAGE, 'resources', 'default_app.asar')),
    'default_app.asar was not removed'
  )
})

test('the PACKAGED app boots, renders the vault, and writes a note to disk', { skip: SKIP }, () => {
  const work = mkdtempSync(join(tmpdir(), 'cairn-pkg-'))
  try {
  const vault = join(work, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Welcome.md'), '# Welcome\n\nfirst note\n')

  /* THE REAL TEST. It drives the shipped binary, not the checkout: a real tree
     row click, a real contenteditable insertion, then the BYTES ON DISK --
     because an editor that shows the edit and never writes it is exactly the
     failure a package can introduce (a missing core, a stale bundle, an entry
     point that resolved to the welcome screen). */
  const r = spawnSync(join(STAGE, 'cairn'), [], {
    env: {
      ...process.env,
      CAIRN_HEADLESS: '1',
      CAIRN_BOOT_PROBE: '1',
      CAIRN_TYPE_PROBE: '1',
      CAIRN_VAULT: vault,
      CAIRN_STATE_DIR: work,
      CAIRN_ELECTRON_GEOM: '',
    },
    encoding: 'utf8',
    timeout: 120_000,
  })

  const line = (tag) => (r.stdout ?? '').split('\n').find((l) => l.startsWith(tag + ' '))
  const boot = line('BOOT_PROBE')
  assert.ok(boot, `the packaged app never reported\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`)
  const probe = JSON.parse(boot.slice('BOOT_PROBE '.length))

  assert.equal(probe.codeMirrorMounted, true, 'CodeMirror did not mount in the package')
  assert.equal(probe.vaultName, 'vault', 'the vault did not open')
  assert.ok(probe.treeRowNames.includes('Welcome'), 'the tree did not render the note')
  // Unstyled would show up here: the tree scroller gets its height from the CSS.
  assert.ok(probe.scrollerClientHeight > 100, 'the tree scroller has no height -- unstyled?')

  const disk = JSON.parse(line('TYPE_PROBE_DISK').slice('TYPE_PROBE_DISK '.length))
  assert.equal(disk.containsTypedText, true, 'the packaged app did not autosave to disk')

  assert.ok(existsSync(join(work, 'state.json')), '§7.6 was not written by the packaged app')
  } finally {
    try { rmSync(work, { recursive: true, force: true }) } catch {}
  }
})

test('both threads of the packaged core start', { skip: SKIP }, () => {
  const work = mkdtempSync(join(tmpdir(), 'cairn-pkg-core-'))
  try {
    const vault = join(work, 'vault')
    mkdirSync(vault)
    writeFileSync(join(vault, 'Welcome.md'), 'a river note\n')
    const client = pathToFileURL(join(STAGE, 'resources', 'app', 'electron-shell', 'core', 'client.mjs')).href
    // A search is answered by the search thread, which the core thread starts.
    writeFileSync(join(work, 'ask.mjs'), `
      import * as core from ${JSON.stringify(client)}
      const answer = Promise.withResolvers()
      setTimeout(() => process.exit(3), 20_000) // the core's threads do not keep a process alive
      core.start((event, payload) => {
        if (event !== 'search:1') return
        console.log(JSON.stringify(payload))
        if (payload.kind === 'complete' || payload.kind === 'error') answer.resolve()
      }, () => {}, null)
      await core.openVault(${JSON.stringify(vault)})
      await core.searchStart('river', 1, 'search:1')
      await answer.promise
      process.exit(0)
    `)
    const r = spawnSync(join(STAGE, 'cairn'), [join(work, 'ask.mjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30_000,
    })
    assert.equal(r.status, 0, `the core never answered\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`)
    assert.match(r.stdout, /Welcome/, 'the search thread found nothing')
    assert.match(r.stdout, /"complete"/, 'the search did not finish')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

/** Runs the packaged binary on its own vault and state, and gives back what it printed. */
function runPackaged(env) {
  const work = mkdtempSync(join(tmpdir(), 'cairn-pkg-'))
  try {
    const vault = join(work, 'vault')
    mkdirSync(vault)
    writeFileSync(join(vault, 'Welcome.md'), 'Body line one, deliberately not a heading.\n')
    return spawnSync(join(STAGE, 'cairn'), [], {
      env: { ...process.env, CAIRN_HEADLESS: '1', CAIRN_VAULT: vault, CAIRN_STATE_DIR: work, ...env },
      encoding: 'utf8',
      timeout: 60_000,
    })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

test('gate G9 can be asked of the PACKAGED app', { skip: SKIP }, () => {
  const r = runPackaged({ CAIRN_PIXELTEST: '1', CAIRN_PIXELTEST_NOTE: 'Welcome.md', CAIRN_ELECTRON_GEOM: '' })
  const line = (r.stdout ?? '').split('\n').filter((l) => l.startsWith('{')).pop()
  assert.ok(line, `no report\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`)
  const report = JSON.parse(line)
  // Not its verdict: this vault has no folders, so the tree rows it wants are not there.
  assert.equal(report.error, undefined, 'the probe never reached a verdict')
  assert.equal(report.inner, '1920x964')
  assert.ok(report.results.length > 50, 'the report has no rows')
})

test('a probe the package does not carry is refused at once, by name', { skip: SKIP }, () => {
  const r = runPackaged({ CAIRN_TOTP_PROBE: '1', CAIRN_ELECTRON_GEOM: '' })
  assert.equal(r.status, 1, `it did not stop\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`)
  assert.match(r.stderr, /CAIRN_TOTP_PROBE: harness\/totp\.mjs did not load/)
})
