#!/usr/bin/env node
/* Bundles the vault core (`core-ts/src`) for the shell: one file for the main
 * process and one per thread, side by side, because each thread is started from
 * its own file. */

import * as esbuild from 'esbuild'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(dirname(HERE), 'core-ts', 'src')
const OUT = join(HERE, 'core')

rmSync(OUT, { recursive: true, force: true })
await esbuild.build({
  entryPoints: ['client', 'worker', 'search-worker'].map((n) => join(SRC, `${n}.ts`)),
  outdir: OUT,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  /* Electron 39's own Node. */
  target: 'node22',
  logLevel: 'info',
})
