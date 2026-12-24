/**
 * electron-shell/core-rebuild.test.mjs -- a rebuild must not break a Cairn that
 * runs from this checkout.
 *
 * A running core starts its search thread from `electron-shell/core` again and
 * again, so a build may not take a file away or show half of one, not even for a
 * moment.  A child process stands in for the app: it has a vault open while the
 * real `build-core.mjs` runs, and then saves and searches.
 *
 * It rebuilds `electron-shell/core`, as `npm run build` does.  No window opens.
 *
 * Run: node --test electron-shell/core-rebuild.test.mjs
 */

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const HERE = dirname(fileURLToPath(import.meta.url))
const CORE = join(HERE, 'core')
const BUILD = join(HERE, 'build-core.mjs')

const CHILD = `
import { loadCore } from ${JSON.stringify(pathToFileURL(join(HERE, 'native.mjs')).href)}
const core = loadCore()
const found = Promise.withResolvers()
core.start((event, payload) => {
  if (event !== 'search:1') return
  console.log(JSON.stringify(payload))
  if (payload.kind === 'complete') found.resolve()
  if (payload.kind === 'error') found.reject(new Error(payload.message))
}, () => {}, null)
await core.openVault(process.argv[2])
console.log('READY')
process.stdin.once('data', async () => {
  await core.writeNote('a.md', new TextEncoder().encode('a river, after the rebuild\\n'), 0, null, false)
  await core.searchStart('river', 1, 'search:1')
  await found.promise
  process.exit(0)
})
`

// The threads are started from the text of these files, not from their paths: an
// import of a file beside them would have nothing to start from.
test('each file of the core stands alone: it imports nothing but Node itself', async () => {
  execFileSync(process.execPath, [BUILD], { stdio: 'pipe' })
  for (const f of ['client.mjs', 'worker.mjs', 'search-worker.mjs']) {
    const { metafile } = await esbuild.build({
      entryPoints: [join(CORE, f)], bundle: true, format: 'esm', platform: 'neutral',
      external: ['*'], metafile: true, write: false, logLevel: 'silent',
    })
    const imports = Object.values(metafile.inputs).flatMap((i) => i.imports.map((x) => x.path))
    assert.notDeepEqual(imports, [], `${f}: the test sees no import at all`)
    assert.deepEqual(imports.filter((path) => !path.startsWith('node:')), [], f)
  }
})

test('a rebuild takes no file of the core away, and a core that runs goes on working', { timeout: 60_000 }, async () => {
  // Once before, so that the second build writes the same bytes and a size can be compared.
  execFileSync(process.execPath, [BUILD], { stdio: 'pipe' })
  const files = readdirSync(CORE).sort()
  assert.deepEqual(files, ['client.mjs', 'search-worker.mjs', 'worker.mjs'])
  const size = new Map(files.map((f) => [f, statSync(join(CORE, f)).size]))

  const work = mkdtempSync(join(tmpdir(), 'cairn-core-rebuild-'))
  const vault = join(work, 'vault')
  mkdirSync(vault)
  writeFileSync(join(vault, 'a.md'), 'hello\n')
  writeFileSync(join(work, 'child.mjs'), CHILD)
  const child = spawn(process.execPath, [join(work, 'child.mjs'), vault], { stdio: 'pipe' })
  const gone = once(child, 'exit')
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { said += d })
  try {
    while (!said.includes('READY')) {
      assert.equal(child.exitCode, null, `the child never opened its vault\n${said}`)
      await nextTurn()
    }

    const build = spawn(process.execPath, [BUILD], { stdio: 'ignore' })
    const broken = new Set()
    while (build.exitCode === null && build.signalCode === null) {
      for (const f of files) {
        const now = statSync(join(CORE, f), { throwIfNoEntry: false })?.size
        if (now !== size.get(f)) broken.add(now === undefined ? `${f} was gone` : `${f} was cut short`)
      }
      await nextTurn()
    }
    assert.equal(build.exitCode, 0, 'build-core.mjs failed')
    assert.deepEqual([...broken], [])
    assert.deepEqual(readdirSync(CORE).sort(), files, 'the build left something behind')

    child.stdin.write('go\n')
    const [code] = await gone
    assert.equal(code, 0, `the core did not go on after the rebuild\n${said}`)
    assert.match(said, /river, after the rebuild/, 'the search found nothing')
    assert.equal(readFileSync(join(vault, 'a.md'), 'utf8'), 'a river, after the rebuild\n')
  } finally {
    child.kill('SIGKILL')
    rmSync(work, { recursive: true, force: true })
  }
})
