#!/usr/bin/env node
/**
 * tools/package-electron.mjs -- assembles the app out of the pinned Electron
 * distribution and `electron-shell/`, and optionally wraps it in a `.deb`. On
 * macOS `tools/sign-macos.sh` has to sign the result before it can start.
 *
 * NO `electron-builder`, AND THAT IS DELIBERATE. Packaging Electron is a directory
 * layout: the prebuilt binary, renamed; your code under `resources/app`; a
 * `package.json` naming the entry point. `electron-builder` is ~100 MB of tooling
 * and a configuration language for that, and this app needs none of its signing or
 * store steps (CONTRACT §9 E5).
 *
 * It does not build `electron-shell/app/`, which must exist: a stale bundle is
 * packaged as it is, so use the npm scripts, which build it first.
 * `electron-shell/core/` it does build, every time: esbuild takes milliseconds,
 * so there is no reason to risk a stale one.
 *
 *   npm run package:deb      or: npm run package:mac
 *   node tools/package-electron.mjs [--deb]
 *
 * Output: out/cairn-linux-<arch>/ and out/cairn_<version>_<arch>.deb, or
 * out/darwin-<arch>/macos/Cairn.app
 */

import { execFileSync } from 'node:child_process'
import {
  chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHELL_FILES } from '../electron-shell/shell-files.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SHELL = join(ROOT, 'electron-shell')
const DIST = join(ROOT, 'node_modules', 'electron', 'dist')
const OUT = join(ROOT, 'out')

const DEB = process.argv.includes('--deb')

/* §9 E1's identity, from `package.json`.  A checkout reads the same field for
   `state.json`'s folder.  The packaged app does not: the package.json staged
   below has no `identifier`, so there the name written in app-main.mjs's
   prefsPath() counts.  Change both together (shell-syntax.test.mjs compares
   them), or the installed app keeps its old folder. */
const conf = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const NAME = conf.productName ?? 'Cairn'
const ID = conf.identifier ?? 'com.cairn.app'
const VERSION = conf.version ?? '0.1.0'
const ARCH = process.arch === 'x64' ? 'x64' : process.arch
const DEB_ARCH = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : process.arch

const fail = (reason, hint) => {
  console.error(`PACKAGE result=FAIL reason=${reason}`)
  if (hint) console.error('  ' + hint)
  process.exit(1)
}

/* ── the preconditions, checked rather than assumed ───────────────────────── */
if (!existsSync(DIST)) fail('no-electron-dist', 'run npm ci')
if (!existsSync(join(SHELL, 'app', 'index.html')))
  fail('no-bundle', 'run: node electron-shell/build-app.mjs')
try {
  execFileSync(process.execPath, [join(SHELL, 'build-core.mjs')], { stdio: 'inherit' })
} catch {
  fail('core-build', 'node electron-shell/build-core.mjs failed')
}

/* THE BUNDLE MUST BE SELF-CONTAINED. A stylesheet that is linked out to
   `../../src/styles/` works from a checkout and renders a packaged app completely
   unstyled, with no error, and nothing else in the build would catch it. */
const indexHtml = readFileSync(join(SHELL, 'app', 'index.html'), 'utf8')
if (indexHtml.includes('../../src/'))
  fail('bundle-not-self-contained', 'electron-shell/app/index.html still links out to src/')

/* ── the app payload: what goes under resources/app ───────────────────────── */
function stageApp(appDir) {
  mkdirSync(join(appDir, 'electron-shell'), { recursive: true })
  for (const f of SHELL_FILES) cpSync(join(SHELL, f), join(appDir, 'electron-shell', f), { recursive: true })

  /* CONTRACT §5.11's probe, shipped, so that gate G9 can be asked of the PACKAGED
     app too. It is inert without `--pixeltest`. */
  mkdirSync(join(appDir, 'tools'), { recursive: true })
  cpSync(join(ROOT, 'tools', 'verify-geometry.js'), join(appDir, 'tools', 'verify-geometry.js'))

  /* The notices travel with every copy: the OFL that covers the inlined Lora
     faces (CONTRACT §0.56 E109) asks for its copyright line AND its licence
     text, and the MIT/ISC/Apache notices ask the same. */
  cpSync(join(ROOT, 'THIRD-PARTY-NOTICES.md'), join(appDir, 'THIRD-PARTY-NOTICES.md'))

  writeFileSync(
    join(appDir, 'package.json'),
    JSON.stringify(
      {
        name: 'cairn',
        productName: NAME,
        version: VERSION,
        description: conf.description,
        // Electron sets CHROME_DESKTOP (which Chromium uses for the Wayland app_id) from this; it names the installed cairn.desktop.
        desktopName: 'cairn.desktop',
        // ESM, because app-main.mjs is. Electron 39 loads an ESM entry point.
        type: 'module',
        main: 'electron-shell/app-main.mjs',
      },
      null,
      2
    ) + '\n'
  )
}

/* ── Linux ────────────────────────────────────────────────────────────────── */
function packageLinux() {
  const stage = join(OUT, `cairn-linux-${ARCH}`)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  cpSync(DIST, stage, { recursive: true, dereference: false })

  // The binary IS the product name on Linux -- it is what shows in `ps`, in the
  // task switcher's fallback label, and in a crash report.
  renameSync(join(stage, 'electron'), join(stage, 'cairn'))
  chmodSync(join(stage, 'cairn'), 0o755)

  // `default_app.asar` is Electron's "no app was supplied" welcome screen. It
  // is dead weight the moment resources/app exists, and leaving it in means a
  // packaging mistake shows up as that screen instead of as an error.
  rmSync(join(stage, 'resources', 'default_app.asar'), { force: true })

  stageApp(join(stage, 'resources', 'app'))
  return stage
}

function buildDeb(stage) {
  const debRoot = join(OUT, `deb-${ARCH}`)
  rmSync(debRoot, { recursive: true, force: true })
  const libDir = join(debRoot, 'usr', 'lib', 'cairn')
  mkdirSync(libDir, { recursive: true })
  cpSync(stage, libDir, { recursive: true })

  mkdirSync(join(debRoot, 'usr', 'bin'), { recursive: true })
  // Two launcher policies, both measured, both impossible in app code (see
  // tools/verify-launcher.mjs for the gate that pins them):
  //
  // 1. Wayland-first on a Wayland session whose X layer isn't up yet. This
  //    Electron (39.8.3) already picks Wayland there by itself, with DISPLAY
  //    set or not, while a forced X11 backend dies with no X server ("Missing
  //    X server or $DISPLAY", measured), so the flag pins the choice rather
  //    than making it. Chromium reads the ozone backend before app code runs
  //    -- an appendSwitch in app-main was measured too late while the
  //    identical command-line flag works.
  //
  // 2. Software rendering on a virtual (virtio) GPU. MEASURED 2026-09-30 on
  //    the portability VM: with the virtio adapter, GPU-process init fails
  //    and Chromium's own SwiftShader fallback never presents a frame -- the
  //    window is there in Electron's state (isVisible() true) but never
  //    appears on screen, and roughly half the launches leave no renderer at
  //    all. VS Code on the same guest paints, so the box can render; it is
  //    the virtio GL path this Electron build cannot initialise.
  //    `--disable-gpu` (software compositing) paints reliably, screenshot-
  //    verified. Gated on the DRM driver reading `virtio-pci` so a real
  //    adapter (i915/amdgpu/nvidia) keeps hardware acceleration untouched.
  //    POSIX sh: this runs on machines whose /bin/sh is dash.
  writeFileSync(
    join(debRoot, 'usr', 'bin', 'cairn'),
    [
      '#!/bin/sh',
      'if [ -n "${WAYLAND_DISPLAY:-}" ] && [ -z "${DISPLAY:-}" ]; then',
      '  set -- --ozone-platform=wayland "$@"',
      'fi',
      'for d in /sys/class/drm/card[0-9]*/device/driver; do',
      '  [ -e "$d" ] || continue',
      '  if [ "$(basename "$(readlink -f "$d")")" = virtio-pci ]; then',
      '    set -- --disable-gpu "$@"',
      '    break',
      '  fi',
      'done',
      'exec /usr/lib/cairn/cairn "$@"',
      '',
    ].join('\n')
  )
  chmodSync(join(debRoot, 'usr', 'bin', 'cairn'), 0o755)

  const appsDir = join(debRoot, 'usr', 'share', 'applications')
  mkdirSync(appsDir, { recursive: true })
  writeFileSync(
    join(appsDir, 'cairn.desktop'),
    [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${NAME}`,
      `Comment=${conf.description}`,
      'Exec=/usr/bin/cairn %U',
      'Icon=cairn',
      'Terminal=false',
      `Categories=${conf.category ?? 'Utility'};`,
      'StartupWMClass=Cairn',
      '',
    ].join('\n')
  )

  // The sized PNGs are the shipped assets (icons/<n>x<n>.png), resampled
  // from its source/logo-tight-native.png -- the v1_original_blue
  // stone as a tight transparent cutout re-squared on a ~4% padded canvas
  // (see source/VERSION.json). No dark tile, no bounding box: just the stone
  // at dock weight, like Chrome/VS Code. No scalable SVG source exists.
  for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const iconDir = join(debRoot, 'usr', 'share', 'icons', 'hicolor', `${n}x${n}`, 'apps')
    mkdirSync(iconDir, { recursive: true })
    cpSync(join(SHELL, 'icons', `${n}x${n}.png`), join(iconDir, 'cairn.png'))
  }

  mkdirSync(join(debRoot, 'DEBIAN'), { recursive: true })
  /* NO `Depends:` LINE, AND IT IS A DECISION. A dependency list is a promise
     about machines this package will be installed on, and CONTRACT §9 E5 says
     there is exactly one class of those: machines the author owns and builds on.
     A wrong list turns `dpkg -i` into a puzzle; an omitted one cannot. */
  writeFileSync(
    join(debRoot, 'DEBIAN', 'control'),
    [
      'Package: cairn',
      `Version: ${VERSION}`,
      `Architecture: ${DEB_ARCH}`,
      'Maintainer: Cairn <cairn@localhost>',
      'Priority: optional',
      'Section: editors',
      `Description: ${conf.description}`,
        ' Built locally for the author\u2019s own machines (CONTRACT §9 E5).',
      '',
    ].join('\n')
  )

  /* Chromium's setuid sandbox helper. Debian 13 has unprivileged user
     namespaces on, so Electron takes the namespace sandbox and this is not
     load-bearing today -- but a machine with `kernel.unprivileged_userns_clone`
     off refuses to start at all without it, with a message about the SUID
     helper that reads like a build error. One chmod is cheaper than that. */
  writeFileSync(
    join(debRoot, 'DEBIAN', 'postinst'),
    '#!/bin/sh\nset -e\nchown root:root /usr/lib/cairn/chrome-sandbox || true\n' +
      'chmod 4755 /usr/lib/cairn/chrome-sandbox || true\n'
  )
  chmodSync(join(debRoot, 'DEBIAN', 'postinst'), 0o755)

  // The build umask (and Electron's own 775 dist) would otherwise install group-writable paths under /usr beside a setuid helper.
  execFileSync('find', [debRoot, '-type', 'd', '-exec', 'chmod', '755', '{}', '+'])
  execFileSync('find', [debRoot, '-type', 'f', '-perm', '/111', '-exec', 'chmod', '755', '{}', '+'])
  execFileSync('find', [debRoot, '-type', 'f', '!', '-perm', '/111', '-exec', 'chmod', '644', '{}', '+'])

  const deb = join(OUT, `cairn_${VERSION}_${DEB_ARCH}.deb`)
  rmSync(deb, { force: true })
  execFileSync('fakeroot', ['dpkg-deb', '--build', debRoot, deb], { stdio: 'inherit' })
  return deb
}

/* ── macOS ────────────────────────────────────────────────────────────────
   Electron's own distribution is an `Electron.app` already, so this is a rename, a
   few Info.plist keys and the app under Contents/Resources/app.
   `tools/sign-macos.sh`'s ad-hoc `codesign -s -` is the FINAL signature (§9 E5);
   there is no notarisation step to add. ───────────────────────────────────── */
function packageMac() {
  // `tools/sign-macos.sh` takes this folder and looks for macos/Cairn.app in it.
  const stage = join(OUT, `darwin-${ARCH}`)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(join(stage, 'macos'), { recursive: true })
  const src = join(DIST, 'Electron.app')
  if (!existsSync(src)) fail('no-electron-app', `expected ${src} -- is this really macOS?`)
  const app = join(stage, 'macos', `${NAME}.app`)
  // `dereference: false` is load-bearing: `Contents/Frameworks/Electron
  // Framework.framework` is a symlink farm, and flattening it breaks both the
  // launch and the signature.
  cpSync(src, app, { recursive: true, dereference: false, verbatimSymlinks: true })

  const contents = join(app, 'Contents')
  renameSync(join(contents, 'MacOS', 'Electron'), join(contents, 'MacOS', NAME))
  rmSync(join(contents, 'Resources', 'default_app.asar'), { force: true })
  // macOS uses the SAME tight transparent stone as Linux
  // (`icons/icon.icns` is the Linux cutout re-packed: 16/32/64/128/256/512
  // slots are the sized Linux PNGs byte for byte, 1024 is
  // `source/logo-tight-native.png` centred on a transparent 1024 canvas at the
  // same ~4% padded framing; retina slots duplicate their base size). No dark
  // tile, no bounding box: Tahoe plates the bare stone itself, like Linux.
  cpSync(join(SHELL, 'icons', 'icon.icns'), join(contents, 'Resources', 'cairn.icns'))
  stageApp(join(contents, 'Resources', 'app'))

  const plist = join(contents, 'Info.plist')
  let text = readFileSync(plist, 'utf8')
  // Electron's plist does not carry every key: a missing one is inserted.
  const setKey = (key, value) => {
    // `\\s`, because this is a template literal and not a regex literal.
    const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`)
    if (re.test(text)) {
      text = text.replace(re, `$1${value}$2`)
      return
    }
    const at = text.lastIndexOf('</dict>')
    if (at < 0) fail('plist-malformed', 'no </dict> in Info.plist')
    text = `${text.slice(0, at)}\t<key>${key}</key>\n\t<string>${value}</string>\n${text.slice(at)}`
  }
  setKey('CFBundleName', NAME)
  setKey('CFBundleDisplayName', NAME)
  setKey('CFBundleExecutable', NAME)
  setKey('CFBundleIdentifier', ID)
  setKey('CFBundleIconFile', 'cairn.icns')
  setKey('CFBundleShortVersionString', VERSION)
  setKey('CFBundleVersion', VERSION)
  writeFileSync(plist, text)
  return app
}

const du = (p) => {
  try {
    return execFileSync('du', ['-sh', p]).toString().split('\t')[0]
  } catch {
    return statSync(p).size + 'B'
  }
}

if (process.platform === 'linux') {
  const stage = packageLinux()
  const deb = DEB ? buildDeb(stage) : null
  console.log(
    `PACKAGE result=PASS platform=linux arch=${ARCH} app=${stage} size=${du(stage)}` +
      (deb ? ` deb=${deb} size=${du(deb)}` : ' deb=skipped (pass --deb)')
  )
} else if (process.platform === 'darwin') {
  const app = packageMac()
  const bundle = join(OUT, `darwin-${ARCH}`)
  console.log(
    `PACKAGE result=PASS platform=darwin arch=${ARCH} app=${app} size=${du(app)}`
  )
  console.log('  Next, in this order:')
  console.log(`    bash tools/sign-macos.sh ${bundle}`)
  console.log(`    open "${app}"`)
  console.log('  The Electron HELPER bundles keep their own name and identifier. Cosmetic')
  console.log('  (Activity Monitor will say "Electron Helper"), and left alone on purpose:')
  console.log('  renaming them means rewriting three more Info.plists inside a framework')
  console.log('  that is about to be signed again.')
} else {
  fail('unsupported-platform', process.platform)
}
