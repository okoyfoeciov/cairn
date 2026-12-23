#!/usr/bin/env node
/* Bundles the vault core (`core-ts/src`) for the shell: one file for the main
 * process and one per thread, side by side, because each thread is started from
 * its own file.
 *
 * The files are built next door and renamed into place.  A Cairn that runs from
 * this checkout starts threads from them at any time, and must never find one
 * missing or half written. */

import * as esbuild from 'esbuild'
import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(dirname(HERE), 'core-ts', 'src')
const OUT = join(HERE, 'core')
const NEW = `${OUT}.new-${process.pid}`

try {
  await esbuild.build({
    entryPoints: ['client', 'worker', 'search-worker'].map((n) => join(SRC, `${n}.ts`)),
    outdir: NEW,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    /* Electron 39's own Node. */
    target: 'node22',
    logLevel: 'warning',
  })
  const files = readdirSync(NEW)
  mkdirSync(OUT, { recursive: true })
  for (const f of files) renameSync(join(NEW, f), join(OUT, f))
  // The package takes the whole folder, so nothing old may stay in it.
  for (const f of readdirSync(OUT)) if (!files.includes(f)) rmSync(join(OUT, f), { recursive: true })
  const bytes = files.reduce((sum, f) => sum + statSync(join(OUT, f)).size, 0)
  console.log(`BUILD-CORE result=PASS files=${files.length} bytes=${bytes} out=${OUT}`)
} catch (e) {
  console.error('BUILD-CORE result=FAIL ' + (e && e.message))
  process.exitCode = 1
} finally {
  rmSync(NEW, { recursive: true, force: true })
}
