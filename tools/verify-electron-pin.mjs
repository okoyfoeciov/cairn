#!/usr/bin/env node
/**
 * tools/verify-electron-pin.mjs -- gate G-PIN: this Electron is the one that Cairn
 * was measured with, and renders with the Chromium build named below.
 *
 * It is of the same major line as Obsidian's newest installer (45.3.4), and not the
 * same build: the line's later releases hold security repairs.
 *
 * Checked at four points that can each drift alone: the declared version, the
 * lockfile's version, the lockfile's hash, and the bytes of the INSTALLED binary.
 * The last one is the one that matters. The others are npm's bookkeeping, and an
 * Electron patch release does not always move Chromium.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const PINNED_VERSION = '45.8.2'
const PINNED_INTEGRITY =
  'sha512-m8Nk0X0bvjDBzMiFaOAW55ZuL/Bd8E76RpWfKCLDnQSNck+pVjAVybLfSAd5ju6boPpZsetOKpTs/7/RND9mTQ=='
const PINNED_CHROME = '156.0.8078.159'

function fail(reason) {
  process.stdout.write(`G-PIN result=FAIL reason=${reason}\n`)
  process.exit(1)
}

function electronBinaryPath() {
  const dist = join(ROOT, 'node_modules', 'electron', 'dist')
  if (process.platform === 'darwin') {
    return join(
      dist,
      'Electron.app',
      'Contents',
      'Frameworks',
      'Electron Framework.framework',
      'Electron Framework'
    )
  }
  if (process.platform === 'linux') return join(dist, 'electron')
  return null
}

// Plain-JS strings scan rather than shelling to `strings(1)` -- a gate must
// not depend on a coreutil that may be absent from a CI image.
function findAsciiPattern(filePath, pattern) {
  const text = readFileSync(filePath).toString('latin1')
  const m = text.match(pattern)
  return m ? m[0] : null
}

// 1. package.json -- an exact pin, not a range.
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const declared = pkg.devDependencies?.electron ?? pkg.dependencies?.electron
if (!declared) fail('electron-not-declared')
if (declared !== PINNED_VERSION) {
  fail(`declared-version-mismatch declared=${declared} expected=${PINNED_VERSION}`)
}

// 2. package-lock.json -- the resolved version npm actually locked.
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
const lockEntry = lock.packages?.['node_modules/electron']
if (!lockEntry) fail('electron-not-in-lockfile')
if (lockEntry.version !== PINNED_VERSION) {
  fail(`lockfile-version-mismatch locked=${lockEntry.version} expected=${PINNED_VERSION}`)
}
if (!String(lockEntry.resolved ?? '').endsWith(`electron-${PINNED_VERSION}.tgz`)) {
  fail(`lockfile-resolved-mismatch resolved=${lockEntry.resolved}`)
}
if (!lockEntry.integrity) fail('lockfile-missing-integrity')
if (lockEntry.integrity !== PINNED_INTEGRITY) {
  fail(`lockfile-integrity-mismatch locked=${lockEntry.integrity}`)
}

// 3. The installed binary -- the number that actually renders.
const binPath = electronBinaryPath()
if (!binPath) fail(`unsupported-platform platform=${process.platform}`)
if (!existsSync(binPath)) fail(`electron-not-installed path=${binPath} run="node node_modules/electron/install.js"`)

const chrome = findAsciiPattern(binPath, /Chrome\/[0-9.]+/)
if (!chrome) fail('chrome-string-not-found')
if (chrome !== `Chrome/${PINNED_CHROME}`) {
  fail(`chrome-version-mismatch found=${chrome} expected=Chrome/${PINNED_CHROME}`)
}
const electronBuild = findAsciiPattern(binPath, /Electron\/[0-9.]+/)

process.stdout.write(
  `G-PIN result=PASS declared=${declared} integrity=ok ` +
    `chrome=${chrome} binary_electron=${electronBuild ?? 'unknown'} ` +
    `platform=${process.platform}\n`
)
process.exit(0)
