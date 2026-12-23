// `_main-harness.mjs` decides which files the main.ts tests really run.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { APP_MODULES, bundleApp, importMain } from './_main-harness.mjs'

/** The files a bundle holds, as esbuild names them: `src/x.ts` or `stub:./x`. */
const filesIn = (bundle) => new Set([...bundle.matchAll(/^\/\/ (src\/\S+\.ts|stub:\.\/\S+)$/gm)].map((m) => m[1]))

test('the bundle under test runs every APP_MODULES file for real, and stubs the rest', async () => {
  const files = filesIn(await bundleApp(APP_MODULES))
  assert.deepEqual([...files].filter((f) => !f.startsWith('stub:')).sort(), [...APP_MODULES].sort())
  assert.ok(files.has('stub:./ipc'), 'the shell seam is not a stub')
})

test('adding a file to APP_MODULES turns its stub into the real file, imports included', async () => {
  // vaultbar.ts takes `closeMenu` from `./menu` and main.ts does not: the build
  // fails unless the stub exports what every real module imports.
  const files = filesIn(await bundleApp(['src/main.ts', 'src/vaultbar.ts']))
  assert.ok(files.has('src/vaultbar.ts') && !files.has('stub:./vaultbar'), 'vaultbar.ts is still a stub')
  assert.ok(files.has('stub:./menu'), 'a real module dragged its own sibling in with it')
})

test('the path rules main.ts decides with are the real ones, not stubs that answer undefined', async () => {
  const lost = []
  const el = () => ({ addEventListener() {}, classList: { add() {}, remove() {} } })
  const { got } = await importMain({
    returns: {
      './editor:currentPath': () => null,
      './reader:mountReader': () => ({ path: () => 'dir/B.epub', lost: () => { lost.push('lost') } }),
    },
    document: {
      readyState: 'complete', addEventListener() {}, querySelector: el,
      getElementById: () => ({ ...el(), parentElement: el() }),
    },
  })
  got.treeHost.onActiveVanished('di')
  assert.deepEqual(lost, [])
  got.treeHost.onActiveVanished('dir')
  assert.deepEqual(lost, ['lost'], 'a folder that vanished with the open book in it was not noticed')
})
