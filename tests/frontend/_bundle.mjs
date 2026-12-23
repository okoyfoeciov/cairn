// A HELPER, NOT A TEST — no `.test.` segment, so the glob does not run it.
//
// The modules under test are TypeScript, so a test bundles them with the same
// esbuild the app ships with (CONTRACT §6.3 pins the version) and imports the
// result.  These options decide what is under test; a test that needs different
// ones calls esbuild itself.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')

/**
 * Bundle `entry`, the text of a TypeScript module whose imports resolve from
 * the repo root (`export * from './src/ipc.ts'`), and return the file URL to
 * import.  Building and importing are separate for the tests that must set up
 * `window`, `document` or `navigator` first: `@codemirror/view` reads them while
 * the module is evaluated.
 */
export async function buildBundle(entry, { plugins } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-bundle-'))
  // Registered before the build, so a failing build still takes its folder away.
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch {} })
  const outfile = join(dir, 'bundle.mjs')
  await esbuild.build({
    // stdin, not an entry file in the temp folder: `@codemirror/state` must
    // resolve against the repo's node_modules, and a temp folder has none.
    stdin: { contents: entry, resolveDir: ROOT, sourcefile: 'test-entry.ts', loader: 'ts' },
    outfile, bundle: true, format: 'esm', platform: 'neutral',
    mainFields: ['module', 'main'], conditions: ['import', 'default'],
    target: 'es2021', absWorkingDir: ROOT, plugins, logLevel: 'silent',
  })
  return pathToFileURL(outfile).href
}

/** Build and import at once.  Two modules that must share state (a StateField is
 *  matched by identity) belong in ONE entry. */
export const importBundle = async (entry, options) => import(await buildBundle(entry, options))
