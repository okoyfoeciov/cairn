// A HELPER, NOT A TEST — no `.test.` segment, so the glob does not run it.
//
// `src/main.ts` is the entry point: it boots on import and exports nothing.  So
// a test of its flows RUNS THE REAL FILE.  It is bundled with every sibling
// module replaced by a recording stub, `boot()` hands its closures to those
// stubs, and the test drives the closures and reads the recorded calls.  What
// that proves is call order and arguments, never a pixel.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import * as esbuild from 'esbuild'
import { importBundle, ROOT } from './_bundle.mjs'

const ENTRY = 'src/main.ts'

/**
 * The files bundled FOR REAL.  Everything they import that is not listed here is
 * a stub.  A flow moved out of main.ts into a module of its own must have that
 * module added here: as a stub it would only record that it was called, and
 * tests of the flow could pass without running a line of it.
 */
export const APP_MODULES = [
  ENTRY, 'src/bookmarks.ts', 'src/entry-flows.ts', 'src/name-prompt.ts', 'src/note-tab.ts', 'src/session.ts',
]

/**
 * Every module `src` imports, and the names it takes from each — parsed out of
 * the source rather than listed by hand, so that a new import cannot leave the
 * harness stubbing the wrong set.  `import type` lines and `type X` members are
 * skipped: esbuild erases them.
 */
function importsOf(src) {
  const mods = new Map()
  const re = /import\s+(type\s+)?(?:\{([^}]*)\}|(\w+))\s+from\s+'([^']+)'/g
  for (const m of src.matchAll(re)) {
    const [, typeOnly, braced, dflt, spec] = m
    if (typeOnly) continue
    const names = mods.get(spec) ?? new Set()
    if (dflt) names.add('default')
    for (const raw of (braced ?? '').split(',')) {
      const part = raw.trim()
      if (part === '' || part.startsWith('type ')) continue
      // `onFlushAndClose as editorFlushAndClose` -> the EXPORTED name.
      names.add(part.split(/\s+as\s+/)[0].trim())
    }
    mods.set(spec, names)
  }
  return mods
}

function stubFor(spec, names) {
  const lines = [`const M = globalThis.__CAIRN_HARNESS__; const K = ${JSON.stringify(spec)};`]
  for (const n of names) {
    lines.push(`export const ${n === 'default' ? '__d' : n} = (...a) => M.call(K, ${JSON.stringify(n)}, a);`)
    if (n === 'default') lines.push('export default __d;')
  }
  return lines.join('\n')
}

/** main.ts as one script: `modules` are real, their other siblings are stubs. */
export async function bundleApp(modules) {
  const real = new Set(modules.map((file) => './' + basename(file, '.ts')))
  // One stub serves every real module, so it exports what ANY of them imports.
  const stubs = new Map()
  for (const file of modules) {
    for (const [spec, names] of importsOf(readFileSync(join(ROOT, file), 'utf8'))) {
      stubs.set(spec, new Set([...(stubs.get(spec) ?? []), ...names]))
    }
  }
  const out = await esbuild.build({
    entryPoints: [join(ROOT, ENTRY)],
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
    plugins: [{
      name: 'stub-siblings',
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === 'entry-point' || real.has(args.path)) return null
          assert.ok(stubs.get(args.path),
            `${relative(ROOT, args.importer)} imports '${args.path}' in a form importsOf() does not read, ` +
              'so this harness does not stub it')
          return { path: args.path, namespace: 'stub' }
        })
        build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
          contents: stubFor(args.path, stubs.get(args.path)), loader: 'js',
        }))
      },
    }],
  })
  return out.outputFiles[0].text
}

const BUNDLE = await bundleApp(APP_MODULES)

/** `MEMOIR_PATH` is a string in `src/tree.ts`, but a stub exports only
 *  functions, so main.ts's `path === MEMOIR_PATH` is never true. */
function withMemoirPath(bundle) {
  const pinned = bundle.replace(/var MEMOIR_PATH = .*?;/, `var MEMOIR_PATH = 'Memoir.md';`)
  assert.match(pinned, /var MEMOIR_PATH = 'Memoir.md';/)
  return pinned
}

/** The recorder every stub funnels through. */
export function makeCalls(log = []) {
  return {
    log,
    /** Names of the calls that matter to the caller, in order. */
    order: (...names) => log.filter((c) => names.includes(c.name)).map((c) => c.name),
    argsOf: (name) => log.filter((c) => c.name === name).map((c) => c.args),
    countOf: (name) => log.filter((c) => c.name === name).length,
    clear: () => { log.length = 0 },
  }
}

/** The closures `boot()` hands out, by the call that hands them. */
const WIRED = {
  './ipc:onVaultOpened': 'applyVault',
  './ipc:onFlushAndClose': 'flushAndClose',
  './ipc:onNoteExternalChange': 'noteExternalChange',
  './editor:setEditorHooks': 'hooks',
  './chrome:wireChrome': 'chromeDeps',
  './tree:createTree': 'treeHost',
}

/**
 * `inline-edit.ts` is a stub, but the flows BRANCH on its pure rules: with an
 * `undefined` for "is this path under that folder", a test could pass without
 * the flow doing anything.  So a stub of one of these answers with the real one.
 */
const PURE_RULES = ['isBookPath', 'isNotePath', 'isUnderPath', 'kindOf', 'rebasePath']
const INLINE_EDIT = await importBundle(`export { ${PURE_RULES.join(', ')} } from './src/inline-edit.ts'`)

const resolved = () => Promise.resolve()

/** What `boot()` needs back from its siblings to get through at all.  §7.5: the
 *  vault state is 'none', so boot applies NO vault — a test applies one through
 *  the event, which is the only path the app uses. */
const BOOT_RETURNS = {
  './ipc:onVaultOpened': resolved,
  './ipc:onTreeChanged': resolved,
  './ipc:onVaultLost': resolved,
  './ipc:onWatchDegraded': resolved,
  './ipc:onNoteExternalChange': resolved,
  './ipc:onFlushAndClose': resolved,
  './ipc:onFlushForReload': resolved,
  './ipc:crashDrafts': () => [],
  './ipc:currentVault': () => Promise.resolve({ state: 'none' }),
  './ipc:treeSnapshot': () => Promise.resolve(new ArrayBuffer(64)),
  './ipc:showMainWindow': resolved,
  './editor:isDirty': () => false,
  ...Object.fromEntries(PURE_RULES.map((name) => [`./inline-edit:${name}`, (args) => INLINE_EDIT[name](...args)])),
}

let bootSeq = 0

/**
 * Boot the real main.ts and return `{ calls, got }`: everything recorded so far,
 * and the closures of `WIRED`.
 *
 * `returns` is what the caller's stubs answer, on top of `BOOT_RETURNS`: keyed
 * `'<spec>:<name>'` for a module's export, and `'<tag>:<method>'` for a method of
 * what a factory returned (`'tree:beginRename'`).  Anything not named answers
 * undefined, and some flows BRANCH on that.
 *
 * `document` is the caller's own fake.  Each test file keeps its own on purpose:
 * a method missing from it is a method main.ts must not call there.
 */
export async function importMain({ calls = makeCalls(), returns = {}, document, pinMemoirPath = false }) {
  const got = {}
  const call = (mod, name, args) => {
    const key = `${mod}:${name}`
    calls.log.push({ mod, name, args })
    if (key in WIRED) got[WIRED[key]] = args[0]
    const r = answers[key]
    return r ? r(args) : undefined
  }
  // The five FACTORIES: main.ts keeps what they return in module-level bindings
  // and calls methods on it all through the flow, so each is an object whose
  // every method records.
  const recorder = (tag) => () => new Proxy({}, {
    get: (_t, prop) => (typeof prop === 'string' ? (...a) => call(tag, prop, a) : undefined),
  })
  const answers = {
    ...BOOT_RETURNS,
    './chrome:wireChrome': recorder('chrome'),
    './tree:createTree': recorder('tree'),
    './search:mountSearch': recorder('search'),
    './tabstrip:createTabStrip': recorder('tabs'),
    './vaultbar:createVaultBar': recorder('bar'),
    ...returns,
  }

  const g = globalThis
  const saved = {
    document: g.document,
    __CAIRN_HARNESS__: g.__CAIRN_HARNESS__,
  }
  g.__CAIRN_HARNESS__ = { call }
  g.document = document
  // Inert: §6.1's show-on-first-frame is not under test, and running it would
  // put an unawaited promise in every test's tail.  It stays after boot, because
  // the page asks for the frame with the first note when a vault is applied.
  g.requestAnimationFrame = () => 0
  try {
    // A UNIQUE module URL per boot: ESM caches by specifier, and a second boot
    // over the same bytes would silently reuse the first one's module.
    const src = (pinMemoirPath ? withMemoirPath(BUNDLE) : BUNDLE) + `\n//# boot=${bootSeq += 1}\n`
    await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v }
  }
  // `currentVault()` resolves on a microtask; let boot()'s tail run.
  await Promise.resolve()
  await Promise.resolve()
  for (const [key, name] of Object.entries(WIRED)) assert.ok(got[name], `boot() never called ${key}`)
  return { calls, got }
}

/** Let `turns` rounds of the event loop pass.  The event handlers `boot()`
 *  registers return nothing to await, so a test drains instead. */
export async function drainTurns(turns) {
  for (let i = 0; i < turns; i += 1) await new Promise((r) => setImmediate(r))
}

/** §1.5's `VaultInfo`. */
export const vaultInfo = (over = {}) => ({
  root: '/tmp/A',
  name: 'A',
  nNotes: 3,
  nDirs: 2,
  sort: 0,
  epoch: 1,
  lastNote: null,
  expanded: [],
  scrollTop: 0,
  watching: true,
  truncated: false,
  truncatedDepth: false,
  bookmarks: {},
  ...over,
})
