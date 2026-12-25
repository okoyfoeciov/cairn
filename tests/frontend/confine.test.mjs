/**
 * tests/frontend/confine.test.mjs — CONTRACT §0.60 E113's, §0.61 E114's,
 * §0.62 E115's and §0.63 E116's rules, under plain node.
 *
 * `electron-shell/confine.mjs` and `commands.mjs` import no `electron`, so every
 * rule in them runs here with no window and no display.  What app-main.mjs does
 * with them is checked in its source, because it cannot be imported without
 * Electron.
 * `electron-shell/confinement.test.mjs` is the real-engine half.
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  AI_ROUTES, APP_HOST, APP_INDEX, APP_PRIVILEGES, APP_SCHEME, DEAD_PROXY, EGRESS_BLINK_OFF, EGRESS_FEATURES_OFF, SMOOTH_FEATURES_OFF, WEBRTC_POLICY,
  aiOrigins, aiPatterns, appHandler, clipOrigin, createVaultGate, egressAllowed, egressHostRules, egressProxy, explainBase,
  loopbackOrigin, refuseFile, resolveAppPath, withCors, withFeaturesOff,
} from '../../electron-shell/confine.mjs'
// The clip and gesture rules, through the namespace: a missing export fails its
// own test rather than the whole file.
import * as confine from '../../electron-shell/confine.mjs'
import { createServer } from 'node:http'
import { createClipboard, createImportEpub, createInvoke, createOpenExternal, createOpenVault, createPickVault } from '../../electron-shell/commands.mjs'
import { SHELL_FILES } from '../../electron-shell/shell-files.mjs'
import { braceBlock } from './_source.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const appMain = readFileSync(join(ROOT, 'electron-shell', 'app-main.mjs'), 'utf8')
/** Every script the shell ships.  What main does only once, or never, is counted
 *  here: a second call in another file has the same effect as one in app-main.mjs. */
const shipped = SHELL_FILES.filter((f) => /\.[mc]js$/.test(f)).map((f) => readFileSync(join(ROOT, 'electron-shell', f), 'utf8')).join('\n')
const calls = (text) => shipped.split(text).length - 1

/** Catches what is said on stderr for the rest of the test `t`. */
function errorsOf(t) {
  const errors = []
  t.mock.method(console, 'error', (...a) => errors.push(a.join(' ')))
  return errors
}

/* ── the bundle tree U1/U2 resolve against ────────────────────────────────── */

let dir
let appReal
before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-confine-unit-')))
  mkdirSync(join(dir, 'app'))
  mkdirSync(join(dir, 'outside'))
  writeFileSync(join(dir, 'app', 'index.html'), '<!doctype html>')
  writeFileSync(join(dir, 'app', 'app.js'), '1')
  writeFileSync(join(dir, 'app', 'a b ü#.txt'), 'odd name')
  // Named as the undecodable URL spells it: served raw if the decode rule fell through.
  writeFileSync(join(dir, 'app', '%E0%A4%A'), 'raw name')
  writeFileSync(join(dir, 'outside', 'secret.txt'), 'SECRET')
  symlinkSync('../outside/secret.txt', join(dir, 'app', 'link-out'))
  symlinkSync('../outside', join(dir, 'app', 'dir-link'))
  appReal = realpathSync(join(dir, 'app'))
})
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

test('E113 confine — the scheme constants', () => {
  assert.equal(APP_SCHEME, 'app')
  assert.equal(APP_HOST, 'cairn')
  assert.equal(APP_INDEX, 'app://cairn/index.html')
  assert.deepEqual({ ...APP_PRIVILEGES },
    { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true })
  assert.ok(Object.isFrozen(APP_PRIVILEGES))
})

/* U1.  Which rule refuses which case (T-1):
 *  - the three `..` spellings never reach the containment check: the URL parser
 *    collapses `../` and `%2e%2e/`, and normalize() of the absolute decoded path
 *    clamps `..%2f` at `/`, so each lands under the bundle and ends as ENOENT.
 *    They stay null with the startsWith line deleted;
 *  - `link-out`, `dir-link/secret.txt` and `app://cairn/` (the root itself) are
 *    the ONLY cases that pin `startsWith(appReal + sep)`;
 *  - `%E0%A4%A` is the decode rule: a file of that raw name sits in the
 *    bundle, so a decode error that fell back to the raw path would serve it;
 *  - `http://cairn/…` and `file://cairn/…` carry the right host and are the
 *    only rows the protocol rule refuses; `app://other`, `app://cairn:1` and
 *    the `file://<app>/…` row (host '') are the host rule's;
 *  - `%00` guards the combined behaviour, not the NUL line: node's realpath
 *    refuses a NUL path on its own, so that row stays null without it.
 * `app://CAIRN/…` is not asserted: node keeps a non-special scheme's host case
 * (null here) while the engine lowercases it and serves the file. */
test('U1 E113 resolveAppPath — only files strictly inside the bundle\'s realpath', async () => {
  const wrong = []
  const allowed = [
    ['app://cairn/index.html', 'index.html'],
    ['app://cairn/app.js?v=0123abcd#x', 'app.js'],
    ['app://cairn/a%20b%20%C3%BC%23.txt', 'a b ü#.txt'],
  ]
  for (const [url, file] of allowed) {
    const got = await resolveAppPath(appReal, url)
    if (got !== join(appReal, file)) wrong.push(`${url} -> ${got} (want ${join(appReal, file)})`)
  }
  const refused = [
    'app://other/index.html',
    'app://cairn:1/index.html',
    'app://cairn/',
    'app://cairn/../outside/secret.txt',
    'app://cairn/%2e%2e/outside/secret.txt',
    'app://cairn/..%2foutside%2fsecret.txt',
    'app://cairn/link-out',
    'app://cairn/dir-link/secret.txt',
    'app://cairn/%00',
    'app://cairn/%E0%A4%A',
    'http://cairn/index.html',
    'file://cairn/index.html',
    pathToFileURL(join(appReal, 'index.html')).href,
    'not a url',
  ]
  for (const url of refused) {
    const got = await resolveAppPath(appReal, url)
    if (got !== null) wrong.push(`${url} -> ${got} (want null)`)
  }
  assert.deepEqual(wrong, [], 'resolveAppPath answered wrongly')
})

test('U2 E113 appHandler — a refusal is an empty 404 and never touches the file loader', async () => {
  const fetched = []
  const denied = []
  const served = new Response('served')
  const h = appHandler(appReal, async (href, req) => { fetched.push([href, req]); return served }, (u) => denied.push(u))

  const bad = { url: 'app://cairn/link-out', method: 'GET', headers: {} }
  const r = await h(bad)
  assert.deepEqual({ status: r.status, body: await r.text(), denied, fetched: fetched.length },
    { status: 404, body: '', denied: ['app://cairn/link-out'], fetched: 0 })

  const good = { url: 'app://cairn/index.html?v=1', method: 'GET', headers: {} }
  assert.equal(await h(good), served)
  assert.equal(fetched.length, 1)
  assert.equal(fetched[0][0], pathToFileURL(join(appReal, 'index.html')).href, 'not the realpath\'d file')
  assert.equal(fetched[0][1], good, 'the request object was not handed through')
  assert.deepEqual(denied, ['app://cairn/link-out'], 'an allowed request was reported as a refusal')

  const f = refuseFile({ url: 'file:///etc/hosts' })
  assert.deepEqual({ status: f.status, body: await f.text() }, { status: 404, body: '' }, 'the file: backstop serves')
})

test('U3 E113 withCors — one Allow-Origin, the server\'s own headers kept, a preflight becomes 204', () => {
  const d = {
    method: 'GET',
    responseHeaders: { 'Content-Type': ['application/json'], 'access-control-allow-origin': ['http://evil'] },
  }
  const out = withCors(d)
  const acao = Object.keys(out.responseHeaders).filter((k) => k.toLowerCase() === 'access-control-allow-origin')
  assert.equal(acao.length, 1, 'a duplicate Access-Control-Allow-Origin fails CORS: ' + JSON.stringify(out.responseHeaders))
  assert.deepEqual(out.responseHeaders[acao[0]], ['*'])
  assert.deepEqual(out.responseHeaders['Content-Type'], ['application/json'])
  assert.deepEqual(out.responseHeaders['Access-Control-Allow-Headers'], ['content-type'])
  assert.deepEqual(out.responseHeaders['Access-Control-Allow-Methods'], ['GET, POST'])
  assert.equal('statusLine' in out, false, 'a GET must keep its own status')

  const o = withCors({ method: 'OPTIONS', responseHeaders: { 'Content-Type': ['text/plain'] } })
  assert.equal(o.statusLine, 'HTTP/1.1 204 No Content')
  assert.deepEqual(o.responseHeaders['Access-Control-Allow-Origin'], ['*'])

  // A response with no headers at all still gets the three.
  assert.deepEqual(Object.keys(withCors({ method: 'POST' }).responseHeaders).sort(),
    ['Access-Control-Allow-Headers', 'Access-Control-Allow-Methods', 'Access-Control-Allow-Origin'])
})

/** K-2: a webRequest pattern with no port matches EVERY port (measured). */
const PORTED = /^http:\/\/[^/]+:\d+\/api\//

test('U4 E113 aiPatterns — the three page routes per origin, the port always written', () => {
  assert.deepEqual([...AI_ROUTES], ['/api/pron*', '/api/explain*', '/api/memoir/*'])
  const got = aiPatterns(['http://127.0.0.1:8770', 'http://127.0.0.1:8770', 'http://localhost:5', 'http://[::1]:7'])
  assert.deepEqual(got.slice().sort(), [
    'http://127.0.0.1:8770/api/pron*', 'http://127.0.0.1:8770/api/explain*', 'http://127.0.0.1:8770/api/memoir/*',
    'http://localhost:5/api/pron*', 'http://localhost:5/api/explain*', 'http://localhost:5/api/memoir/*',
    'http://[::1]:7/api/pron*', 'http://[::1]:7/api/explain*', 'http://[::1]:7/api/memoir/*',
  ].sort())
  for (const p of got) assert.match(p, PORTED, `a pattern without its port: ${p}`)
  // K-1: never the whole origin.
  assert.deepEqual(got.filter((p) => /^http:\/\/[^/]+\/\*$/.test(p)), [], 'an origin-wide pattern')

  // A default port is dropped by URL.origin; it must come back as :80.
  for (const o of ['http://127.0.0.1', 'http://localhost:80']) {
    const ps = aiPatterns([o])
    assert.equal(ps.length, 3, o)
    for (const p of ps) assert.match(p, /^http:\/\/(127\.0\.0\.1|localhost):80\/api\//, `${o} -> ${p}`)
    assert.deepEqual(ps.filter((p) => p.startsWith('http://127.0.0.1/') || p.startsWith('http://localhost/')), [], o)
  }
  // Not http, or not a URL: no pattern at all.
  assert.deepEqual(aiPatterns(['https://127.0.0.1:1', 'app://cairn', 'nonsense', '']), [])
})

const LOOPBACK = [
  ['http://127.0.0.1:9123', 'http://127.0.0.1:9123'],
  ['http://127.0.0.1:9123/', 'http://127.0.0.1:9123'],
  ['http://localhost:9000/api/explain?x=1#y', 'http://localhost:9000'],
  ['http://LOCALHOST:9000', 'http://localhost:9000'],
  ['http://[::1]:7000/', 'http://[::1]:7000'],
  ['http://[0:0:0:0:0:0:0:1]:7000', 'http://[::1]:7000'],
  ['http://127.0.0.1', 'http://127.0.0.1'],
  ['http://127.0.0.1:80', 'http://127.0.0.1'],
  ['http://user:secret@127.0.0.1:5/', 'http://127.0.0.1:5'],
  // The URL parser normalises these to 127.0.0.1 — still the loopback.
  ['http://127.1:8770', 'http://127.0.0.1:8770'],
  ['http://0x7f000001:8770', 'http://127.0.0.1:8770'],
]
const ELSEWHERE = [
  'https://127.0.0.1:9123',
  'ws://127.0.0.1:9123',
  'file:///tmp/fake',
  'javascript:alert(1)',
  'http://example.com',
  'http://127.0.0.1.example.com',
  'http://localhost.example.com',
  'http://localhost.',
  'http://example.com@evil.example',
  'http://127.0.0.1@evil.example',
  'http://192.168.1.20:8770',
  'http://10.0.0.1:8770',
  'http://0.0.0.0:8770',
  'http://[::2]:8770',
  'localhost:8770',
  '127.0.0.1:8770',
  'not a url',
]

test('E109/E116 loopbackOrigin — one rule for every variable that moves a service', () => {
  for (const [raw, origin] of LOOPBACK) {
    for (const f of [loopbackOrigin, explainBase, clipOrigin]) assert.equal(f(raw), origin, `${f.name} ${raw}`)
  }
  for (const raw of ELSEWHERE) {
    assert.equal(loopbackOrigin(raw), null, raw)
    // Fail closed: a dead port for the panel, no clip at all for the badge.
    assert.equal(explainBase(raw), 'http://127.0.0.1:9', raw)
    assert.equal(clipOrigin(raw), null, raw)
  }
  // Not set is not refused.
  for (const raw of [undefined, '']) {
    assert.equal(loopbackOrigin(raw), null)
    assert.equal(explainBase(raw), null)
    assert.equal(clipOrigin(raw), 'https://media.merriam-webster.com')
  }
})

test('U5 E113 aiOrigins — ai-service\'s fixed origin plus the reduced CAIRN_AI_BASE', () => {
  assert.deepEqual(aiOrigins(undefined), ['http://127.0.0.1:8770'])
  assert.deepEqual(aiOrigins('http://127.0.0.1:40000/x'),
    ['http://127.0.0.1:8770', 'http://127.0.0.1:40000'])
  // Refused (not loopback): the hook follows the panel to the dead port 9.
  assert.deepEqual(aiOrigins('http://0.0.0.0:8770'),
    ['http://127.0.0.1:8770', 'http://127.0.0.1:9'])
  // `CAIRN_AI_BASE=http://localhost` must not widen the hook to every localhost port.
  for (const raw of ['http://127.0.0.1', 'http://localhost', 'http://127.0.0.1:80']) {
    const ps = aiPatterns(aiOrigins(raw))
    assert.ok(ps.length >= 6, `${raw}: ${JSON.stringify(ps)}`)
    assert.deepEqual(ps.filter((p) => !PORTED.test(p)), [], `${raw} produced a portless pattern`)
  }
})

test('U6 E113 createVaultGate — an exact string the user chose, nothing else', async () => {
  let asked = 0
  const g = createVaultGate({ recentRoots: async () => { asked += 1; return ['/r'] }, envVault: '/env' })
  g.notePicked('/p')
  g.noteOpened('/o')
  for (const p of ['/env', '/p', '/o']) assert.equal(await g.allows(p), true, p)
  assert.equal(asked, 0, 'recentRoots was asked although a chosen root matched')
  assert.equal(await g.allows('/r'), true, 'a recent root')
  assert.equal(asked, 1)
  for (const p of ['/p/', '/p/../p', '/r/', '/o/.', '', 42, null, undefined, {}, ['/p']]) {
    assert.equal(await g.allows(p), false, `admitted ${JSON.stringify(p)}`)
  }
  // Non-strings and '' never join the chosen set.
  g.notePicked(''); g.noteOpened(undefined); g.notePicked(7)
  assert.equal(await g.allows(''), false)

  const failing = createVaultGate({ recentRoots: async () => { throw new Error('core gone') }, envVault: undefined })
  assert.equal(await failing.allows('/r'), false, 'a failing recents read must refuse')
  const odd = createVaultGate({ recentRoots: async () => '/r', envVault: '' })
  assert.equal(await odd.allows('/r'), false, 'a non-array recents answer must refuse')
  assert.equal(await odd.allows(''), false, 'an empty CAIRN_VAULT admits nothing')
})

/** U7: commands 1 and 2, on fakes that write down what is asked and when. */
function vaultCommands({ dialogResult, gate }) {
  const log = []
  let win = null
  const dialog = {
    showOpenDialog: async (w, opts) => {
      assert.equal(w, win)
      assert.deepEqual(opts, { title: 'Open folder as vault', properties: ['openDirectory', 'createDirectory'] })
      log.push('dialog')
      return dialogResult
    },
  }
  const vaultGate = {
    notePicked: (p) => { log.push('picked:' + p); gate.notePicked(p) },
    allows: (p) => gate.allows(p),
  }
  const pickVault = createPickVault({ dialog, getWindow: () => win, vaultGate, openRoot: () => null })
  const openVault = createOpenVault({
    vaultGate,
    openVault: async (args) => { log.push('native:' + JSON.stringify(args)); return { root: args.path } },
    beforeOpen: async () => { await null; log.push('probe') },
  })
  // As in app-main.mjs: the commands are made before there is a window.
  win = { fake: 'win' }
  return { pickVault, openVault, log }
}

const REASON = 'Cairn only opens a folder you chose in the folder picker or the vault list.'

test('U7 E113 pick_vault registers the pick before the renderer sees it; open_vault refuses before the core', async (t) => {
  const errors = errorsOf(t)
  const gate = createVaultGate({ recentRoots: async () => ['/recent'], envVault: undefined })
  const h = vaultCommands({ dialogResult: { canceled: false, filePaths: ['/picked', '/second'] }, gate })
  const got = await h.pickVault()
  h.log.push('resolved:' + got)
  assert.deepEqual(h.log, ['dialog', 'picked:/picked', 'resolved:/picked'], 'the pick was not registered before it was returned')

  // A refusal: the §1.5 envelope, and neither the probe nor the core is reached.
  h.log.length = 0
  for (const [path, shown] of [['/elsewhere', '/elsewhere'], ['/picked/', '/picked/'], [42, ''], [undefined, '']]) {
    await assert.rejects(h.openVault({ path }), (e) => {
      assert.equal(e.message, 'cairn.VaultError:' + JSON.stringify({ kind: 'invalidPath', path: shown, reason: REASON }))
      return true
    }, `admitted ${JSON.stringify(path)}`)
  }
  assert.deepEqual(h.log, [], 'a refused open reached the probe or the core')
  assert.deepEqual(errors, ['cairn: open_vault refused a folder the user did not choose (shown once)'], 'not logged exactly once')

  // Allowed: the probe first, then the core with the caller's own args.
  for (const path of ['/picked', '/recent']) {
    h.log.length = 0
    assert.deepEqual(await h.openVault({ path }), { root: path })
    assert.deepEqual(h.log, ['probe', 'native:' + JSON.stringify({ path })], path)
  }

  // A cancelled dialog registers nothing and returns null.
  for (const dialogResult of [{ canceled: true, filePaths: [] }, { canceled: false, filePaths: [] }]) {
    const c = vaultCommands({ dialogResult, gate: createVaultGate({ recentRoots: async () => [], envVault: undefined }) })
    assert.equal(await c.pickVault(), null)
    assert.deepEqual(c.log, ['dialog'], 'a cancel registered a path')
  }
})

test('pick_vault and import_epub start where their last pick was, not in Downloads', async () => {
  const from = []
  let answer
  const dialog = { showOpenDialog: async (_w, o) => { from.push(o.defaultPath); return answer } }
  let root = null
  const pick = createPickVault({ dialog, getWindow: () => null, vaultGate: { notePicked() {} }, openRoot: () => root })
  answer = { canceled: true, filePaths: [] }
  await pick()
  root = '/home/me/Notes'
  await pick()
  answer = { canceled: false, filePaths: ['/mnt/disk/Work'] }
  await pick()
  await pick()
  assert.deepEqual(from.splice(0), [undefined, '/home/me', '/home/me', '/mnt/disk'], 'beside the open vault, then beside the last pick; a cancel changes nothing')

  const imported = []
  const importEpub = createImportEpub({ dialog, getWindow: () => null, importEpub: async (...a) => { imported.push(a); return 'made' } })
  answer = { canceled: true, filePaths: [] }
  assert.equal(await importEpub({ parent: 'Books' }), null)
  answer = { canceled: false, filePaths: ['/mnt/disk/in/a.epub'] }
  assert.equal(await importEpub({ parent: 'Books' }), 'made')
  await importEpub({})
  assert.deepEqual(from, [undefined, undefined, '/mnt/disk/in'])
  assert.deepEqual(imported, [['/mnt/disk/in/a.epub', 'Books'], ['/mnt/disk/in/a.epub', '']])
})

/** Commands 23, 26 and 27 on a clipboard that answers as it is told to. */
function clipboardOn({ write = async () => {}, read = async () => 'text' } = {}) {
  const written = []
  const clipboard = {
    writeText: (t) => { written.push(t); return write() },
    write: (items) => { written.push(...items); return write() },
    readText: () => read(),
  }
  class ClipboardItem { constructor(data) { this.data = data } }
  const nativeImage = {
    createFromDataURL: (u) => ({ isEmpty: () => u.endsWith(',EMPTY'), toPNG: () => Buffer.from('png of ' + u) }),
  }
  const { commands, stillReading } = createClipboard({ clipboard, ClipboardItem, nativeImage })
  return { ...commands, stillReading, written }
}
const PNG_URL = 'data:image/png;base64,AAAA'

test('a copy is answered only when it is done, and one that fails fails the command', async () => {
  for (const [name, args] of [['copy_text', { text: 'a secret' }], ['copy_image', { data_url: PNG_URL }]]) {
    let done
    const slow = clipboardOn({ write: () => new Promise((r) => { done = r }) })
    let answered = false
    const p = slow[name](args).then(() => { answered = true })
    await new Promise(setImmediate)
    assert.equal(answered, false, name + ' answered before the write was over')
    done()
    await p
    assert.equal(slow.written.length, 1)
    await assert.rejects(clipboardOn({ write: async () => { throw new Error('no clipboard') } })[name](args), /no clipboard/, name)
  }
})

test('copy_image writes the decoded picture as one PNG, and refuses what it cannot decode', async () => {
  const c = clipboardOn()
  await c.copy_image({ data_url: PNG_URL })
  const [item] = c.written
  assert.deepEqual(Object.keys(item.data), ['image/png'])
  assert.equal(item.data['image/png'].type, 'image/png')
  assert.equal(await item.data['image/png'].text(), 'png of ' + PNG_URL)
  for (const data_url of ['data:image/png;base64,EMPTY', 'data:image/gif;base64,AAAA', 7]) {
    await assert.rejects(c.copy_image({ data_url }), /invalidPath/)
  }
  for (const text of ['', undefined, 'x'.repeat(4097)]) await assert.rejects(c.copy_text({ text }), /invalidPath/)
  assert.equal(c.written.length, 1, 'a refused copy reached the clipboard')
})

test('read_text does not wait for ever for a program that never hands its text over', async (t) => {
  assert.equal(await clipboardOn().read_text(), 'text')
  await assert.rejects(clipboardOn({ read: async () => { throw new Error('no clipboard') } }).read_text(), /no clipboard/)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let got
  const p = clipboardOn({ read: () => new Promise(() => {}) }).read_text().then((x) => { got = x })
  t.mock.timers.tick(999)
  await new Promise(setImmediate)
  assert.equal(got, undefined)
  t.mock.timers.tick(1)
  await p
  assert.equal(got, '', 'the menu then opens without Paste')
})

test('a read that is still out is known, because the engine does not end before it does', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let answer
  const c = clipboardOn({ read: () => new Promise((r) => { answer = r }) })
  assert.equal(c.stillReading(), false)
  const p = c.read_text()
  t.mock.timers.tick(1000)
  assert.equal(await p, '')
  assert.equal(c.stillReading(), true, 'the command has given up, the engine has not')
  answer('too late')
  await new Promise(setImmediate)
  assert.equal(c.stillReading(), false)
  const failing = clipboardOn({ read: async () => { throw new Error('no clipboard') } })
  await assert.rejects(failing.read_text(), /no clipboard/)
  await new Promise(setImmediate)
  assert.equal(failing.stillReading(), false)
})

test('E113 app-main — the wiring the unit rules depend on', () => {
  const has = (re, why) => assert.ok(re.test(appMain), why)
  // The handler, the backstop and the hook are installed, and the page is loaded from the scheme.
  has(/protocol\.registerSchemesAsPrivileged\(\[\{ scheme: APP_SCHEME, privileges: APP_PRIVILEGES \}\]\)/, 'app: is not registered privileged')
  has(/protocol\.handle\(APP_SCHEME, (withClips\([\s\S]{0,1500}?)?appHandler\(/, 'app: has no confined handler')
  has(/protocol\.handle\('file', refuseFile\)/, 'the file: backstop is not installed')
  has(/^  const origins = aiOrigins\(process\.env\.CAIRN_AI_BASE\)$/m, 'the hooks do not share one aiOrigins() reading')
  has(/webRequest\.onHeadersReceived\(\{ urls: aiPatterns\(origins\) \}/, 'the CORS hook is not scoped by aiPatterns(origins)')
  has(/await win\.loadURL\(APP_INDEX\)/, 'the page is not loaded from APP_INDEX')
  assert.equal(calls('.loadFile('), 0, 'a loadFile survives: the page would be file:// again')
  // Every renderer open goes through the gate, and every open the core reports is recorded.
  has(/^COMMANDS\.open_vault = createOpenVault\(\{\n  vaultGate,\n  openVault: COMMANDS\.open_vault,\n  beforeOpen: \(\) => harness\?\.beforeOpenVault\(win\),\n\}\)$/m,
    'open_vault is not the gated wrapper')
  has(/^ {2}pick_vault: createPickVault\(\{ dialog, getWindow: \(\) => win, vaultGate, openRoot: \(\) => openRoot \}\),$/m, 'pick_vault does not tell the gate what was picked')
  has(/^ {2}import_epub: createImportEpub\(\{ dialog, getWindow: \(\) => win, importEpub: \(file, parent\) => core\.importEpub\(file, parent\) \}\),$/m, 'import_epub is not createImportEpub')
  has(/^const systemClipboard = createClipboard\(\{ clipboard, ClipboardItem, nativeImage \}\)$/m, 'the clipboard is not createClipboard')
  has(/^ {2}\.\.\.systemClipboard\.commands,$/m, 'commands 23, 26 and 27 are not its commands')
  has(/if \(event === 'nc:\/\/vault-opened'\) \{\n {6}vaultGate\.noteOpened\(payload\?\.root\)\n {6}openRoot = payload\?\.root \?\? null\n/, 'opened roots are not recorded')
})

/* K-4: §0.60 holds only while the window keeps these. The page cannot see the
 * sandbox (C1b stays green without it), so the source is what pins it. */
test('E113 app-main — the window keeps sandbox, contextIsolation and no Node', () => {
  const at = appMain.indexOf('win = new BrowserWindow(')
  assert.ok(at >= 0, 'app-main.mjs no longer creates the window as `win = new BrowserWindow(`')
  const wp = braceBlock(appMain, appMain.indexOf('webPreferences: {', at), 'webPreferences')
  for (const line of ['contextIsolation: true,', 'nodeIntegration: false,', 'sandbox: true,']) {
    assert.match(wp, new RegExp(`^\\s*${line}$`, 'm'), `the window's webPreferences lost \`${line}\``)
  }
  for (const key of ['contextIsolation', 'nodeIntegration', 'sandbox']) {
    assert.equal(wp.split(`${key}:`).length - 1, 1, `\`${key}\` is set more than once`)
  }
  for (const bad of ['webSecurity', 'nodeIntegrationInWorker', 'nodeIntegrationInSubFrames', 'allowRunningInsecureContent']) {
    assert.ok(!wp.includes(`${bad}:`), `the window sets \`${bad}\`; §0.60 assumes Electron's default`)
  }
})

/* Rule (4): the gate is built with CAIRN_VAULT and the core's recents, lifted
 * and run, because U6 tests createVaultGate only on its own. */
test('E113 app-main — the gate is built from CAIRN_VAULT and the core\'s recents', async () => {
  const m = appMain.match(/^const vaultGate = (createVaultGate\(\{[\s\S]*?^\}\))$/m)
  assert.ok(m, 'app-main.mjs no longer declares `const vaultGate = createVaultGate({…})`')
  const core = { recentVaults: async () => [{ root: '/r1', name: 'r1' }, { root: '/r2', name: 'r2' }] }
  // eslint-disable-next-line no-new-func
  const args = new Function('createVaultGate', 'core', 'process', 'return ' + m[1])(
    (a) => a, core, { env: { CAIRN_VAULT: '/work/./A' } })
  assert.equal(args.envVault, '/work/./A', 'rule (4) is not wired to CAIRN_VAULT')
  assert.deepEqual(await args.recentRoots(), ['/r1', '/r2'], 'rule (2) is not wired to the core\'s recents')
})

/* ── §0.61 E114: the page sends to ai-service's three routes and nowhere else ── */

const AI = ['http://127.0.0.1:8770', 'http://127.0.0.1:40000']

/** Every row that is not `want` is named, so one run shows every wrong answer. */
function judge(origins, rows, want) {
  return rows.filter((u) => egressAllowed(u, origins) !== want).map((u) => `${u} -> ${!want}`)
}

test('U8 E114 egressAllowed — the three routes on exactly an ai origin\'s host and port', () => {
  const allowed = [
    'http://127.0.0.1:8770/api/pron?word=caf%C3%A9',
    'http://127.0.0.1:8770/api/explain',
    'http://127.0.0.1:8770/api/memoir/check',
    'http://127.0.0.1:40000/api/explain',
    'http://127.0.0.1:40000/api/pron',
    // The URL parser makes these 127.0.0.1:8770 before the rule sees them, as Chromium does.
    'http://127.1:8770/api/pron?word=x',
    'http://0x7f.0.0.1:8770/api/explain',
    'http://127.0.0.1.:8770/api/explain',
    // The CORS hook's `/api/pron*` admits it; ai-service routes exact paths, so it is a 404 there.
    'http://127.0.0.1:8770/api/pronX',
    'http://127.0.0.1:8770/api/explainer',
    'http://127.0.0.1:8770/api/memoir/anything/else',
    // Only the path is judged; the query is the request's own business.
    'http://127.0.0.1:8770/api/explain?then=/api/credits',
    'http://127.0.0.1:8770/api/pron?%2F..%2Fcredits',
  ]
  const refused = [
    // host spellings that are another host to the rule (and to the CORS hook)
    'http://localhost:8770/api/pron?word=x',
    'http://LOCALHOST:8770/api/pron?word=x',
    'http://[::1]:8770/api/pron?word=x',
    'http://0.0.0.0:8770/api/pron?word=x',
    'http://127.0.0.2:8770/api/pron?word=x',
    'http://127.0.0.2:40000/api/explain',
    'http://127.0.0.10:8770/api/pron?word=x',
    'http://127.0.0.1.example:8770/api/pron?word=x',
    // userinfo
    'http://user@127.0.0.1:8770/api/pron?word=x',
    'http://user:pw@127.0.0.1:8770/api/explain',
    'http://:pw@127.0.0.1:8770/api/explain',
    // ports: the default, and any other
    'http://127.0.0.1/api/pron?word=x',
    'http://127.0.0.1:80/api/pron?word=x',
    'http://127.0.0.1:8771/api/pron?word=x',
    'http://127.0.0.1:4000/api/explain',
    // encoded paths: ai-service decodes them, the rule does not guess
    'http://127.0.0.1:8770/api/pro%6E?word=x',
    'http://127.0.0.1:8770/api/pron%2F..%2Fcredits',
    'http://127.0.0.1:8770/api%2Fexplain',
    'http://127.0.0.1:8770/api/memoir%2Fcheck',
    // `..` collapsed by the parser into a route that is not one of the three
    'http://127.0.0.1:8770/api/explain/../credits',
    'http://127.0.0.1:8770/api/memoir/%2e%2e/screenshot',
    'http://127.0.0.1:8770/api/pron/./../ask',
    // prefix lookalikes and neighbours
    'http://127.0.0.1:8770/api/memoirX',
    'http://127.0.0.1:8770/api/memoir',
    'http://127.0.0.1:8770/api/memoir?x=1',
    'http://127.0.0.1:8770/api/pro',
    'http://127.0.0.1:8770/API/PRON?word=x',
    'http://127.0.0.1:8770/api/credits?then=/api/pron',
    'http://127.0.0.1:8770/api/screenshot',
    'http://127.0.0.1:8770/api/transcribe-verbatim',
    'http://127.0.0.1:8770/',
    'http://127.0.0.1:8770/audio/glimmer.wav',
    // the other network schemes, to the same host and port
    'https://127.0.0.1:8770/api/pron?word=x',
    'ws://127.0.0.1:8770/api/pron',
    'wss://127.0.0.1:8770/api/explain',
    'ws://127.0.0.1:40000/api/memoir/check',
    'ftp://127.0.0.1:8770/api/pron',
    'gopher://127.0.0.1:8770/api/pron',
    'cairn-unknown://127.0.0.1:8770/api/pron',
    // anywhere else, including the pronunciation clips ai-service's answers name
    'https://media.merriam-webster.com/audio/prons/en/us/mp3/g/glimme01.mp3',
    'http://example.com/api/pron',
    'not a url',
    '',
  ]
  assert.deepEqual([...judge(AI, allowed, true), ...judge(AI, refused, false)], [], 'egressAllowed answered wrongly')
})

test('U8b E114 egressAllowed — local schemes pass the hook; no origins means no network', () => {
  const local = [
    'app://cairn/index.html', 'app://cairn/app.js?v=1', 'blob:app://cairn/0b1d9a52-2305-4d2d-b942-facf3d7fa6bc',
    'data:text/html,<title>focus thief</title>', 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html',
    'chrome://resources/css/roboto.css', 'devtools://devtools/bundled/devtools_app.html',
    // The clip route is the app's own origin; main judges it (U12, U13), not the hook.
    'app://cairn/mw-clip?src=https%3A%2F%2Fmedia.merriam-webster.com%2Faudio%2Fprons%2Fen%2Fus%2Fmp3%2Fg%2Fglimme01.mp3',
    // Passed here, refused by the file: backstop (E113).
    'file:///etc/hosts',
  ]
  assert.deepEqual(judge(AI, local, true), [], 'a local scheme was cancelled')
  assert.deepEqual(judge([], local, true), [], 'a local scheme was cancelled with no origins')
  assert.deepEqual(judge([], ['http://127.0.0.1:8770/api/pron?word=x'], false), [], 'no origins, yet a network request passed')
  // An origin that is not http admits nothing, and a junk one is skipped.
  assert.deepEqual(judge(['https://127.0.0.1:8770', 'ws://127.0.0.1:8770', 'app://cairn', 'nonsense', ''],
    ['http://127.0.0.1:8770/api/pron', 'https://127.0.0.1:8770/api/pron', 'ws://127.0.0.1:8770/api/pron'], false), [])
})

test('U8c E114 egressAllowed — accepted and refused CAIRN_AI_BASE values, through aiOrigins', () => {
  const rows = [
    // [CAIRN_AI_BASE, allowed, refused]
    [undefined, ['http://127.0.0.1:8770/api/memoir/check'], ['http://127.0.0.1:40000/api/explain', 'http://127.0.0.1:9/api/explain']],
    ['http://127.0.0.1:40000/x', ['http://127.0.0.1:40000/api/explain', 'http://127.0.0.1:8770/api/memoir/check'],
      ['http://127.0.0.1:40001/api/explain', 'http://localhost:40000/api/explain']],
    ['http://localhost:5555', ['http://localhost:5555/api/pron?word=x'],
      ['http://127.0.0.1:5555/api/pron?word=x', 'http://localhost:5556/api/pron', 'http://localhost.example:5555/api/pron']],
    ['http://[::1]:7777', ['http://[::1]:7777/api/explain'], ['http://127.0.0.1:7777/api/explain', 'http://localhost:7777/api/explain']],
    // A default port is :80 and nothing else: `http://localhost` cannot widen to every port.
    ['http://localhost', ['http://localhost/api/pron', 'http://localhost:80/api/pron'], ['http://localhost:8080/api/pron', 'http://localhost:5555/api/pron']],
    // Refused values fail closed onto the dead port 9 (the engine refuses that port itself).
    ['http://0.0.0.0:8770', ['http://127.0.0.1:9/api/explain'], ['http://0.0.0.0:8770/api/explain']],
    ['https://127.0.0.1:40000', ['http://127.0.0.1:9/api/explain'], ['https://127.0.0.1:40000/api/explain', 'http://127.0.0.1:40000/api/explain']],
    ['http://example.com:80', ['http://127.0.0.1:9/api/explain'], ['http://example.com/api/explain']],
    ['ws://127.0.0.1:40000', ['http://127.0.0.1:9/api/explain'], ['ws://127.0.0.1:40000/api/explain', 'http://127.0.0.1:40000/api/explain']],
  ]
  const wrong = []
  for (const [raw, yes, no] of rows) {
    const o = aiOrigins(raw)
    for (const w of [...judge(o, yes, true), ...judge(o, no, false)]) wrong.push(`${raw}: ${w}`)
  }
  assert.deepEqual(wrong, [], 'a CAIRN_AI_BASE variant was judged wrongly')
})

test('U9 E114 egressProxy — a dead proxy, loopback not bypassed, the ai origins bypassed for http with their ports', () => {
  assert.equal(DEAD_PROXY, 'socks5://127.0.0.1:1')
  assert.deepEqual(egressProxy(AI),
    { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1', proxyBypassRules: '<-loopback>,http://127.0.0.1:8770,http://127.0.0.1:40000' })
  assert.equal(egressProxy(['http://127.0.0.1:8770', 'http://127.0.0.1:8770']).proxyBypassRules, '<-loopback>,http://127.0.0.1:8770')
  assert.equal(egressProxy(['http://127.0.0.1', 'http://localhost:5', 'http://[::1]:7']).proxyBypassRules,
    '<-loopback>,http://127.0.0.1:80,http://localhost:5,http://[::1]:7')
  // Not http, or not a URL: no bypass at all, and loopback stays proxied.
  assert.equal(egressProxy(['https://127.0.0.1:1', 'ws://127.0.0.1:2', 'nonsense', '']).proxyBypassRules, '<-loopback>')
  for (const o of [AI, aiOrigins('http://localhost')]) {
    const rules = egressProxy(o).proxyBypassRules.split(',')
    assert.equal(rules[0], '<-loopback>', 'the implicit loopback bypass is kept')
    assert.deepEqual(rules.slice(1).filter((r) => !/:\d+$/.test(r)), [], 'a bypass without its port: ' + rules)
    // Unqualified, a bypass also lets https, FedCM and WebRTC's TCP to that port skip the proxy (measured).
    assert.deepEqual(rules.slice(1).filter((r) => !r.startsWith('http://')), [], 'a bypass not limited to http: ' + rules)
  }
})

test('U11 E114 egressHostRules — no name resolves but an ai host\'s, and a .local name never reaches mDNS', () => {
  const MAP = 'MAP *.local 127.0.0.1, MAP * ~NOTFOUND'
  assert.equal(egressHostRules(AI), `${MAP}, EXCLUDE 127.0.0.1`)
  assert.equal(egressHostRules(['http://127.0.0.1:8770', 'http://localhost:5555', 'http://localhost:5556']),
    `${MAP}, EXCLUDE 127.0.0.1, EXCLUDE localhost`)
  // Chromium matches a host without its IPv6 brackets.
  assert.equal(egressHostRules(['http://127.0.0.1:8770', 'http://[::1]:7']), `${MAP}, EXCLUDE 127.0.0.1, EXCLUDE ::1`)
  // Not http, or not a URL: no exclusion; every name still fails.
  assert.equal(egressHostRules(['https://example.com', 'ws://localhost:1', 'nonsense', '']), MAP)
  // Through aiOrigins: memoir's 127.0.0.1 always stays, and a refused CAIRN_AI_BASE adds nothing.
  for (const raw of [undefined, 'http://127.0.0.1:40000', 'http://0.0.0.0:8770', 'https://127.0.0.1:1', 'http://example.com:80']) {
    const o = aiOrigins(raw)
    assert.equal(egressHostRules(o), `${MAP}, EXCLUDE 127.0.0.1`, String(raw))
  }
  assert.equal(egressHostRules(aiOrigins('http://localhost:5555')), `${MAP}, EXCLUDE 127.0.0.1, EXCLUDE localhost`)
})

test('U10 E114 the levers for what the hook cannot see', () => {
  assert.equal(EGRESS_BLINK_OFF, 'SharedWorker')
  assert.equal(WEBRTC_POLICY, 'disable_non_proxied_udp')
  assert.equal(EGRESS_FEATURES_OFF, 'FedCm')
  // Not a lever: one switch carries every feature that is turned off.
  assert.equal(SMOOTH_FEATURES_OFF, 'DeferImplInvalidation')
  // Added to what the command line already turned off, never replacing it.
  assert.equal(withFeaturesOff(''), 'FedCm,DeferImplInvalidation')
  assert.equal(withFeaturesOff(undefined), 'FedCm,DeferImplInvalidation')
  assert.equal(withFeaturesOff('A,B'), 'A,B,FedCm,DeferImplInvalidation')
  assert.equal(withFeaturesOff(' A , FedCm ,'), 'A,FedCm,DeferImplInvalidation')
})

test('E114 app-main — one filterless onBeforeRequest, and every lever, before the window', () => {
  const has = (re, why) => assert.ok(re.test(appMain), why)
  // Electron keeps ONE listener per event per session: a second would replace this one.
  assert.equal(calls('.onBeforeRequest('), 1, 'onBeforeRequest must be registered exactly once')
  // No filter: a pattern list that omits a scheme lets that scheme through unseen.
  has(/session\.defaultSession\.webRequest\.onBeforeRequest\(\(d, done\) => \{?[\s\S]{0,40}egressAllowed\(d\.url, aiOrigins\(process\.env\.CAIRN_AI_BASE\)\)|session\.defaultSession\.webRequest\.onBeforeRequest\(\(d, done\) =>[\s\S]{0,200}egressAllowed\(d\.url, origins\)/,
    'the egress hook is not a filterless onBeforeRequest deciding by egressAllowed(d.url, …)')
  has(/await session\.defaultSession\.setProxy\(egressProxy\(origins\)\)/, 'the dead proxy is not set from egressProxy(origins)')
  has(/^\s*disableBlinkFeatures: \[EGRESS_BLINK_OFF, NEW_LOOKS_OFF\]\.join\(','\),$/m, 'the window does not turn SharedWorker off')
  has(/win\.webContents\.setWebRTCIPHandlingPolicy\(WEBRTC_POLICY\)/, 'WebRTC\'s UDP is not turned off')
  const win = appMain.indexOf('win = new BrowserWindow(')
  const load = appMain.indexOf('await win.loadURL(APP_INDEX)')
  for (const s of ['.onBeforeRequest(', 'setProxy(egressProxy(origins))']) {
    const at = appMain.indexOf(s)
    assert.ok(at >= 0 && at < win, `${s} is not installed before the window`)
  }
  // Read when the network service starts: at module top, never inside whenReady.
  const hrr = appMain.indexOf("app.commandLine.appendSwitch('host-resolver-rules', egressHostRules(aiOrigins(process.env.CAIRN_AI_BASE)))")
  assert.ok(hrr >= 0, 'the host resolver rules are not appended from egressHostRules(aiOrigins(…))')
  assert.ok(hrr < appMain.indexOf('app.whenReady()'), 'the host resolver rules are appended after whenReady')
  assert.ok(/^app\.commandLine\.appendSwitch\('host-resolver-rules'/m.test(appMain), 'the host resolver rules are not appended at module top')
  // FedCM: read with the feature list at startup, so module top too.
  const fedcm = "app.commandLine.appendSwitch('disable-features', withFeaturesOff(app.commandLine.getSwitchValue('disable-features')))"
  assert.ok(appMain.includes('\n' + fedcm + '\n'), 'FedCM is not turned off at module top through withFeaturesOff')
  assert.ok(appMain.indexOf(fedcm) < appMain.indexOf('app.whenReady()'), 'FedCM is turned off after whenReady')
  assert.equal(calls("appendSwitch('disable-features'"), 1, 'a second disable-features would replace the first')
  const rtc = appMain.indexOf('setWebRTCIPHandlingPolicy(WEBRTC_POLICY)')
  assert.ok(rtc > win && rtc < load, 'the WebRTC policy is not set between the window and its first load')
})

/* ── The pronunciation clip, §0.63 E116: main fetches it, the page never
 *    reaches Merriam-Webster.  The page plays `app://cairn/mw-clip?src=<the MW
 *    URL ai-service gave>`; main judges that URL, fetches the path with Node
 *    and serves the bytes on the app's own origin. ── */

const MW = 'https://media.merriam-webster.com/audio/prons/en/us/mp3/'

test('U12 clipPath — ai-service\'s audioURL with MW\'s own names, and nothing a crafted address could add', () => {
  assert.equal(confine.MW_ORIGIN, 'https://media.merriam-webster.com')
  const accepted = [
    // ai-service's own test (internal/mw/mw_test.go) and its README-shaped names
    ['b/bureau03', '/audio/prons/en/us/mp3/b/bureau03.mp3'],
    ['f/flier01'], ['m/mate0001'], ['g/glimme01'], ['l/lanter01'],
    // MW's subdirectory rule: bix, gg, number (a digit or `_`), else the first letter
    ['bix/bixapp01'], ['gg/ggame001'], ['number/3d000001'], ['number/9won0001'], ['number/_hello01'],
    // shapes seen among real names: digits early, `_n` suffixes, hyphenated phrases, three letters
    ['a/a0000001'], ['c/coma_101'], ['l/lantern_1'], ['w/well-being_1'], ['g/gui'], ['m/misco2s3'],
    // the longest name admitted is 48 characters
    ['p/' + 'p'.repeat(48)],
  ]
  const wrong = []
  for (const [tail, want] of accepted) {
    const got = confine.clipPath(MW + tail + '.mp3')
    const expect = want ?? '/audio/prons/en/us/mp3/' + tail + '.mp3'
    if (got !== expect) wrong.push(`${tail}: ${got}`)
  }
  const refused = [
    // other hosts, and the right host spelled another way
    'https://media.merriam-webster.com.evil.example/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://evil.example/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://www.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://media.merriam-webster.com./audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://MEDIA.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://xn--media-merriam-webster-com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'http://127.0.0.1:8770/audio/prons/en/us/mp3/b/bureau03.mp3',
    // schemes
    'http://media.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'HTTPS://media.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    '//media.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'wss://media.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    // userinfo
    'https://user@media.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://user:pw@media.merriam-webster.com/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://media.merriam-webster.com@evil.example/audio/prons/en/us/mp3/b/bureau03.mp3',
    // ports, the default one written out included
    'https://media.merriam-webster.com:443/audio/prons/en/us/mp3/b/bureau03.mp3',
    'https://media.merriam-webster.com:8443/audio/prons/en/us/mp3/b/bureau03.mp3',
    // traversal and other paths
    MW + 'b/../../../../../api/credits.mp3',
    MW + 'b/./bureau03.mp3',
    MW + 'b//bureau03.mp3',
    MW + 'b/bureau03.mp3/../x.mp3',
    'https://media.merriam-webster.com/audio/prons/en/us/mp3/../../../../secret.mp3',
    'https://media.merriam-webster.com/api/credits',
    'https://media.merriam-webster.com/',
    'https://media.merriam-webster.com/audio/prons/en/us/mp3/b/',
    'https://media.merriam-webster.com/audio/prons/en/us/mp3/b/sub/bureau03.mp3',
    // encodings: nothing is decoded before the judgement
    MW + 'b/bureau%30%33.mp3',
    MW + '%62/bureau03.mp3',
    MW + 'b/bureau03%2Emp3',
    MW + 'b%2Fbureau03.mp3',
    MW + 'b/%2e%2e/bureau03.mp3',
    MW + 'b/bureau03.mp3%00',
    MW + 'b/büreau01.mp3',
    MW + 'b/Bureau03.mp3',
    MW + 'b\\bureau03.mp3',
    MW + 'b/bureau 03.mp3',
    MW + 'b/bureau+03.mp3',
    // a query, a fragment, an empty query
    MW + 'b/bureau03.mp3?d=DATA',
    MW + 'b/bureau03.mp3#DATA',
    MW + 'b/bureau03.mp3?',
    MW + 'b/bureau03.mp3;DATA',
    // the subdirectory must be the one MW's rule gives the name
    MW + 'a/bureau03.mp3',
    MW + 'b/bixapp01.mp3',
    MW + 'bix/bureau03.mp3',
    MW + 'g/ggame001.mp3',
    MW + 'gg/gold0001.mp3',
    MW + 'number/bureau03.mp3',
    MW + 'b/3d000001.mp3',
    MW + '3/3d000001.mp3',
    MW + '_/_hello01.mp3',
    MW + 'numbers/3d000001.mp3',
    // other languages, countries and formats
    'https://media.merriam-webster.com/audio/prons/es/me/mp3/b/bureau03.mp3',
    'https://media.merriam-webster.com/audio/prons/en/gb/mp3/b/bureau03.mp3',
    'https://media.merriam-webster.com/audio/prons/en_us/mp3/b/bureau03.mp3',
    'https://media.merriam-webster.com/audio/prons/en/us/wav/b/bureau03.wav',
    'https://media.merriam-webster.com/audio/prons/en/us/ogg/b/bureau03.ogg',
    MW + 'b/bureau03.wav',
    MW + 'b/bureau03.MP3',
    MW + 'b/bureau03.mp3.mp3',
    // names: over-long, empty, a leading hyphen, whitespace around the URL
    MW + 'p/' + 'p'.repeat(49) + '.mp3',
    MW + 'p/' + 'p'.repeat(4000) + '.mp3',
    MW + 'b/.mp3',
    MW + 'number/-bureau.mp3',
    ' ' + MW + 'b/bureau03.mp3',
    MW + 'b/bureau03.mp3 ',
    MW + 'b/bureau03.mp3\n',
    '',
  ]
  for (const u of refused) if (confine.clipPath(u) !== null) wrong.push(`ADMITTED ${JSON.stringify(u).slice(0, 140)}`)
  for (const v of [null, undefined, 42, {}, [MW + 'b/bureau03.mp3'], new String(MW + 'b/bureau03.mp3')]) {
    if (confine.clipPath(v) !== null) wrong.push(`ADMITTED a ${typeof v}`)
  }
  assert.deepEqual(wrong, [], 'clipPath answered wrongly')
})

const clipReq = (src, extra = '') => `app://cairn/mw-clip?src=${encodeURIComponent(src)}${extra}`

test('U13 clipSource / isClipRoute — the app:// request names exactly one clip, and nothing else reaches the rule', () => {
  const good = MW + 'g/glimme01.mp3'
  assert.equal(confine.CLIP_ROUTE, '/mw-clip')
  assert.equal(confine.clipSource(clipReq(good)), '/audio/prons/en/us/mp3/g/glimme01.mp3')
  // Unencoded is the same string once the query is read.
  assert.equal(confine.clipSource('app://cairn/mw-clip?src=' + good), '/audio/prons/en/us/mp3/g/glimme01.mp3')
  const refused = [
    clipReq(good, '&x=1'), clipReq(good, '&src=' + encodeURIComponent(good)), 'app://cairn/mw-clip',
    'app://cairn/mw-clip?', 'app://cairn/mw-clip?url=' + encodeURIComponent(good),
    'app://other/mw-clip?src=' + encodeURIComponent(good), 'app://cairn/mw-clip/?src=' + encodeURIComponent(good),
    'app://cairn/mw-clip/x?src=' + encodeURIComponent(good), 'app://cairn:1/mw-clip?src=' + encodeURIComponent(good),
    'http://cairn/mw-clip?src=' + encodeURIComponent(good), 'app://cairn/MW-CLIP?src=' + encodeURIComponent(good),
    // double encoding stays encoded after one read, and `+` is a space
    'app://cairn/mw-clip?src=' + encodeURIComponent(encodeURIComponent(good)),
    'app://cairn/mw-clip?src=' + good.replace('glimme01', 'glim+me01'),
    clipReq(MW + 'g/../../../../../../api/credits.mp3'), clipReq('http://127.0.0.1:8770/api/credits'),
    clipReq(MW + 'g/glimme01.mp3?d=DATA'), 'not a url', '',
  ]
  const wrong = refused.filter((u) => confine.clipSource(u) !== null)
  assert.deepEqual(wrong, [], 'clipSource admitted a request')
  // The route test decides which handler answers, not what is fetched.
  assert.equal(confine.isClipRoute(clipReq(good)), true)
  assert.equal(confine.isClipRoute('app://cairn/mw-clip?src=x'), true)
  for (const u of ['app://cairn/index.html', 'app://cairn/app.js', 'app://cairn/mw-clip/x', 'app://other/mw-clip?src=x', 'nonsense']) {
    assert.equal(confine.isClipRoute(u), false, u)
  }
})

test('U14 clipOrigin — Merriam-Webster, or a loopback http stand-in the test names; anything else fetches nothing', () => {
  assert.equal(confine.clipOrigin(undefined), 'https://media.merriam-webster.com')
  assert.equal(confine.clipOrigin(''), 'https://media.merriam-webster.com')
  assert.equal(confine.clipOrigin('http://127.0.0.1:40000/x?y'), 'http://127.0.0.1:40000')
  assert.equal(confine.clipOrigin('http://localhost:5'), 'http://localhost:5')
  assert.equal(confine.clipOrigin('http://[::1]:7'), 'http://[::1]:7')
  for (const raw of ['https://127.0.0.1:40000', 'http://0.0.0.0:1', 'http://127.0.0.2:1', 'http://example.com',
    'https://media.merriam-webster.com', 'http://media.merriam-webster.com', 'ws://127.0.0.1:1', 'file:///tmp', 'nonsense']) {
    assert.equal(confine.clipOrigin(raw), null, raw)
  }
})

test('U15 clipHandler — a refused request is a 404 that fetches nothing; a clip is served as audio/mpeg; at most four at once', async () => {
  const fetched = []
  const denied = []
  const failed = []
  let hold = null
  const fetchPath = async (p) => {
    fetched.push(p)
    if (p.endsWith('/f/fails001.mp3')) { const e = new Error('upstream'); e.why = 'status 403'; throw e }
    if (hold) await hold
    return Buffer.from('ID3-CLIP-BYTES')
  }
  const serve = confine.clipHandler(fetchPath, { onDeny: () => denied.push(1), onFail: (why) => failed.push(why) })
  const ok = await serve({ method: 'GET', url: clipReq(MW + 'g/glimme01.mp3') })
  assert.equal(ok.status, 200)
  assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), 'ID3-CLIP-BYTES')
  assert.equal(ok.headers.get('content-type'), 'audio/mpeg')
  assert.equal(ok.headers.get('content-length'), String('ID3-CLIP-BYTES'.length))
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(ok.headers.get('set-cookie'), null)
  assert.deepEqual(fetched, ['/audio/prons/en/us/mp3/g/glimme01.mp3'])
  for (const req of [
    { method: 'GET', url: clipReq('https://evil.example/audio/prons/en/us/mp3/g/glimme01.mp3') },
    { method: 'GET', url: clipReq(MW + 'g/../../x.mp3') },
    { method: 'POST', url: clipReq(MW + 'g/glimme01.mp3') },
    { method: 'HEAD', url: clipReq(MW + 'g/glimme01.mp3') },
  ]) {
    const r = await serve(req)
    assert.equal(r.status, 404, `${req.method} ${req.url}`)
    assert.equal(r.body, null, 'a refusal carries a body')
  }
  assert.deepEqual(fetched, ['/audio/prons/en/us/mp3/g/glimme01.mp3'], 'a refused request was fetched')
  assert.equal(denied.length, 4)
  // An upstream failure is a network error, not a status: Chromium's media
  // loader keeps an app:// status response as the clip and replays it (C27).
  const bad = await serve({ method: 'GET', url: clipReq(MW + 'f/fails001.mp3') })
  assert.equal(bad.type, 'error', `an upstream failure was a ${bad.status}, not a network error`)
  assert.deepEqual(failed, ['status 403'])
  // At most CLIP_MAX_INFLIGHT fetches at once; the rest are refused, not queued.
  assert.equal(confine.CLIP_MAX_INFLIGHT, 4)
  let open
  hold = new Promise((r) => { open = r })
  fetched.length = 0
  const many = Array.from({ length: 6 }, (_, i) => serve({ method: 'GET', url: clipReq(MW + `m/many000${i}.mp3`) }))
  await new Promise((r) => setImmediate(r))
  assert.equal(fetched.length, 4, 'more than four clips were fetched at once')
  open()
  const statuses = (await Promise.all(many)).map((r) => (r.type === 'error' ? 'error' : r.status)).sort()
  assert.deepEqual(statuses, [200, 200, 200, 200, 'error', 'error'], 'a clip past the four was not a network error')
  hold = null
  assert.equal((await serve({ method: 'GET', url: clipReq(MW + 'g/glimme01.mp3') })).status, 200, 'the slots were not given back')
  // withClips: the clip route to the clip handler, everything else to the bundle.
  const routed = []
  const both = confine.withClips(async () => { routed.push('clip'); return new Response(null, { status: 204 }) },
    async () => { routed.push('bundle'); return new Response(null, { status: 404 }) })
  for (const u of [clipReq(MW + 'g/glimme01.mp3'), 'app://cairn/index.html', 'app://cairn/mw-clip/x', 'app://cairn/mw-clip?src=x']) {
    await both({ method: 'GET', url: u })
  }
  assert.deepEqual(routed, ['clip', 'bundle', 'bundle', 'clip'])
})

/** A loopback stand-in for Merriam-Webster: `routes[path]` answers, every
 *  request is logged with the headers main sent. */
function standIn(routes) {
  const log = []
  const server = createServer((req, res) => {
    log.push({ method: req.method, url: req.url, headers: req.headers })
    const r = routes[req.url]
    if (!r) { res.writeHead(404); res.end(); return }
    r(req, res)
  })
  return {
    log,
    listen: () => new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(() => ok()) }),
  }
}

/** How fetchClip settled: 'FETCHED', its reason, or 'NO SETTLE' when it has
 *  not within `ms`, so a lost timeout fails the test instead of hanging it. */
async function settles(p, ms = 3000) {
  let timer
  const late = new Promise((r) => { timer = setTimeout(() => r('NO SETTLE'), ms) })
  try {
    return await Promise.race([p.then(() => 'FETCHED', (e) => e.why ?? 'NO REASON: ' + e.message), late])
  } finally {
    clearTimeout(timer)
  }
}

test('U16 fetchClip — no redirect, a size cap, a timeout, an audio type, no cookies, a generic User-Agent', { timeout: 60_000 }, async () => {
  const CLIP = Buffer.alloc(3000, 7)
  const P = '/audio/prons/en/us/mp3/'
  const other = standIn({ '/x.mp3': (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.end(CLIP) } })
  const otherBase = await other.listen()
  const s = standIn({
    [P + 'g/glimme01.mp3']: (req, res) => {
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': CLIP.length, 'set-cookie': 'mw=TRACK; Path=/' })
      res.end(CLIP)
    },
    [P + 'm/mp3type1.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'Audio/MPEG; charset=binary' }); res.end(CLIP) },
    [P + 'r/redir001.mp3']: (req, res) => { res.writeHead(302, { location: otherBase + '/x.mp3' }); res.end() },
    [P + 'r/redir002.mp3']: (req, res) => { res.writeHead(301, { location: P + 'g/glimme01.mp3' }); res.end() },
    [P + 'h/html0001.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<script>x</script>') },
    [P + 'n/notype01.mp3']: (req, res) => { res.removeHeader('content-type'); res.writeHead(200); res.end(CLIP) },
    [P + 'z/gzip0001.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-encoding': 'gzip' }); res.end(CLIP) },
    // An empty coding list is no coding.
    [P + 'e/encempt1.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-encoding': '' }); res.end(CLIP) },
    [P + 'p/partial1.mp3']: (req, res) => { res.writeHead(206, { 'content-type': 'audio/mpeg' }); res.end(CLIP) },
    [P + 'b/bigdecl1.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': 5000 }); res.end(Buffer.alloc(5000)) },
    [P + 'b/bigchnk1.mp3']: (req, res) => {
      res.writeHead(200, { 'content-type': 'audio/mpeg' })
      const t = setInterval(() => { if (!res.write(Buffer.alloc(1000))) {} }, 5)
      res.on('close', () => clearInterval(t))
    },
    [P + 's/slow0001.mp3']: () => { /* never answers */ },
    [P + 's/slowbody.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.write(Buffer.alloc(10)) },
  })
  const base = await s.listen()
  try {
    const opts = { timeoutMs: 400, maxBytes: 4096 }
    const got = await confine.fetchClip(base, P + 'g/glimme01.mp3', opts)
    assert.ok(Buffer.isBuffer(got) && got.equals(CLIP), 'the clip bytes did not come back whole')
    const sent = s.log[0]
    assert.equal(sent.method, 'GET')
    assert.equal(sent.url, P + 'g/glimme01.mp3')
    assert.equal(sent.headers['user-agent'], confine.CLIP_USER_AGENT)
    assert.equal(confine.CLIP_USER_AGENT, 'Mozilla/5.0')
    for (const h of ['cookie', 'referer', 'origin', 'authorization', 'range']) assert.equal(sent.headers[h], undefined, `main sent ${h}`)
    // A cookie the server set is never sent back.
    await confine.fetchClip(base, P + 'g/glimme01.mp3', opts)
    assert.equal(s.log[1].headers.cookie, undefined, 'a cookie came back')
    assert.ok((await confine.fetchClip(base, P + 'm/mp3type1.mp3', opts)).equals(CLIP), 'audio/mpeg with a parameter and another case')
    const why = (path, o = opts) => settles(confine.fetchClip(base, path, o))
    const t0 = Date.now()
    const reasons = {
      redirectAway: await why(P + 'r/redir001.mp3'),
      redirectSame: await why(P + 'r/redir002.mp3'),
      html: await why(P + 'h/html0001.mp3'),
      noType: await why(P + 'n/notype01.mp3'),
      gzip: await why(P + 'z/gzip0001.mp3'),
      emptyEncoding: await why(P + 'e/encempt1.mp3'),
      partial: await why(P + 'p/partial1.mp3'),
      bigDeclared: await why(P + 'b/bigdecl1.mp3'),
      bigChunked: await why(P + 'b/bigchnk1.mp3'),
      slow: await why(P + 's/slow0001.mp3'),
      slowBody: await why(P + 's/slowbody.mp3'),
      missing: await why(P + 'q/missing1.mp3'),
    }
    assert.deepEqual(reasons, {
      redirectAway: 'status 302', redirectSame: 'status 301', html: 'type text/html', noType: 'type none',
      gzip: 'encoding gzip', emptyEncoding: 'FETCHED', partial: 'status 206', bigDeclared: 'too large', bigChunked: 'too large',
      slow: 'timeout', slowBody: 'timeout', missing: 'status 404',
    })
    assert.ok(Date.now() - t0 < 6000, 'a timeout did not hold')
    assert.deepEqual(other.log, [], 'a redirect was followed to another server')
    assert.equal(s.log.filter((l) => l.url === P + 'g/glimme01.mp3').length, 2, 'a same-server redirect was followed')
    // The defaults: 1 MiB and 10 s (U16b checks fetchClip really uses them).
    assert.equal(confine.CLIP_MAX_BYTES, 1024 * 1024)
    assert.equal(confine.CLIP_TIMEOUT_MS, 10_000)
    // clipFetcher binds the origin; a refused one (null) fetches nothing.
    const n = s.log.length
    assert.ok((await confine.clipFetcher(base, opts)(P + 'g/glimme01.mp3')).equals(CLIP))
    await assert.rejects(confine.clipFetcher(null, opts)(P + 'g/glimme01.mp3'), (e) => e.why === 'no origin')
    assert.equal(s.log.length, n + 1, 'a refused origin fetched something')
  } finally {
    await s.close()
    await other.close()
  }
})

/* app-main.mjs calls clipFetcher(CLIP_ORIGIN) with no options, so the limits
 * main really holds a clip to are fetchClip's defaults, not U16's small ones. */
test('U16b the limits main uses — clipFetcher with no options: 1 MiB passes, one byte more does not, and 10 s is the timeout', { timeout: 60_000 }, async (t) => {
  const P = '/audio/prons/en/us/mp3/'
  const MIB = 1024 * 1024
  const s = standIn({
    [P + 'e/exact001.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': MIB }); res.end(Buffer.alloc(MIB)) },
    [P + 'b/bigdecl2.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': MIB + 1 }); res.end(Buffer.alloc(MIB + 1)) },
    [P + 'b/bigchnk2.mp3']: (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.end(Buffer.alloc(MIB + 1)) },
    [P + 's/slow0002.mp3']: () => { /* never answers */ },
  })
  const base = await s.listen()
  try {
    const main = confine.clipFetcher(base)
    assert.deepEqual({
      exact: await settles(main(P + 'e/exact001.mp3')),
      declared: await settles(main(P + 'b/bigdecl2.mp3')),
      chunked: await settles(main(P + 'b/bigchnk2.mp3')),
    }, { exact: 'FETCHED', declared: 'too large', chunked: 'too large' }, 'the default size cap is not 1 MiB')
    // The timeout on a mocked clock: not at 10 s less 1 ms, then at 10 s.
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let got = null
    main(P + 's/slow0002.mp3').then(() => { got = 'FETCHED' }, (e) => { got = e.why })
    const turn = () => new Promise((r) => setImmediate(r))
    for (let i = 0; i < 2000 && !s.log.some((l) => l.url === P + 's/slow0002.mp3'); i += 1) await turn()
    assert.ok(s.log.some((l) => l.url === P + 's/slow0002.mp3'), 'the slow clip was never asked for')
    t.mock.timers.tick(confine.CLIP_TIMEOUT_MS - 1)
    for (let i = 0; i < 20; i += 1) await turn()
    assert.equal(got, null, 'the clip settled before the default timeout')
    t.mock.timers.tick(1)
    for (let i = 0; i < 20 && got === null; i += 1) await turn()
    assert.equal(got, 'timeout', 'the default timeout is not 10 s')
  } finally {
    t.mock.timers.reset()
    await s.close()
  }
})

/* ── §0.62 E115, the gesture rule: a link opens only right after a real click
 *    or key press.  Main reads the page's transient user activation in an
 *    isolated world of its own, which page script cannot reach. ── */

/** A fake IPC event whose webContents answers the isolated-world read with `result`. */
function gestureEvent(result, { destroyed = false, frame = 'main' } = {}) {
  const calls = []
  const mainFrame = { name: 'main' }
  const sender = {
    mainFrame,
    isDestroyed: () => destroyed,
    executeJavaScriptInIsolatedWorld: async (world, scripts, userGesture) => {
      calls.push({ world, scripts, userGesture })
      if (result instanceof Error) throw result
      return result
    },
  }
  const senderFrame = frame === 'main' ? mainFrame : frame
  return { e: { sender, senderFrame }, calls }
}

test('U17 hasUserActivation — true only when the main frame says exactly true, read in main\'s own world', async () => {
  assert.equal(confine.GESTURE_WORLD, 1009)
  const yes = gestureEvent(true)
  assert.equal(await confine.hasUserActivation(yes.e), true)
  // Not the page's world (0) and not the preload's (999); never a gesture of its own.
  assert.deepEqual(yes.calls, [{ world: 1009, scripts: [{ code: 'navigator.userActivation.isActive' }], userGesture: false }])
  for (const r of [false, 'true', 1, {}, { isActive: true }, null, undefined, new Error('frame gone')]) {
    assert.equal(await confine.hasUserActivation(gestureEvent(r).e), false, `result ${String(r)}`)
  }
  for (const [what, g] of [['destroyed', gestureEvent(true, { destroyed: true })], ['a subframe', gestureEvent(true, { frame: { name: 'sub' } })],
    ['no frame', gestureEvent(true, { frame: null })]]) {
    assert.equal(await confine.hasUserActivation(g.e), false, what)
    assert.deepEqual(g.calls, [], `${what} was still asked`)
  }
  for (const e of [undefined, null, {}, { sender: null }]) assert.equal(await confine.hasUserActivation(e), false)
})

const NO_GESTURE = 'Cairn opens a link only right after a click or a key press.'

/** Command 22 on a fake OS. */
function openExternalOn() {
  const opened = []
  return { open: createOpenExternal({ shell: { openExternal: async (u) => { opened.push(u) } } }), opened }
}

test('U18 open_external — the scheme allowlist first, then a real gesture, then the OS; a refusal is quiet and typed', async (t) => {
  const errors = errorsOf(t)
  const click = gestureEvent(true)
  const on = openExternalOn()
  await on.open({ url: 'https://example.com/a b' }, click.e)
  await on.open({ url: 'mailto:a@example.com?subject=x' }, click.e)
  assert.deepEqual(on.opened, ['https://example.com/a%20b', 'mailto:a@example.com?subject=x'])
  assert.equal(click.calls.length, 2, 'the gesture was not read from the caller\'s own event')

  const none = gestureEvent(false)
  const off = openExternalOn()
  for (const url of ['https://example.com/?d=DATA', 'http://127.0.0.1:1/x', 'mailto:a@example.com?body=DATA']) {
    await assert.rejects(off.open({ url }, none.e), (e) => {
      assert.equal(e.message, 'cairn.VaultError:' + JSON.stringify({ kind: 'invalidPath', path: url, reason: NO_GESTURE }))
      return true
    }, url)
  }
  assert.deepEqual(off.opened, [], 'a link opened with no gesture')
  assert.deepEqual(errors, ['cairn: open_external refused a link with no click or key press (shown once)'])
  // No event at all (a caller outside IPC) is no gesture.
  await assert.rejects(off.open({ url: 'https://example.com/' }), /invalidPath/)

  // The allowlist (E85) answers before the gesture is read: a bad scheme never asks.
  const unasked = gestureEvent(true)
  const any = openExternalOn()
  for (const url of ['ftp://example.com/x', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url']) {
    await assert.rejects(any.open({ url }, unasked.e), /invalidPath/)
  }
  assert.deepEqual(unasked.calls, [], 'the gesture was read for a refused scheme')
  assert.deepEqual(any.opened, [])
})

test('U19 cairn:invoke — only an own string key names a command, and the command gets the IPC event', async () => {
  const calls = []
  const commands = { open_external: (args, e) => { calls.push({ args, e }); return 'opened' } }
  const invoke = createInvoke(commands)
  const evt = { tag: 'ipc event' }
  assert.deepEqual(await invoke(evt, 'open_external', { url: 'u' }), { ok: true, value: 'opened' })
  assert.deepEqual(await invoke(evt, 'open_external', null), { ok: true, value: 'opened' })
  assert.deepEqual(calls, [{ args: { url: 'u' }, e: evt }, { args: {}, e: evt }])
  // `['open_external']` coerces to the key; prototype names are not commands.
  for (const c of [['open_external'], { toString: () => 'open_external' }, '__proto__', 'constructor', 'toString', 'hasOwnProperty', 42, null]) {
    await assert.rejects(invoke(evt, c, { url: 'u' }), /unknown command/, JSON.stringify(c))
  }
  assert.equal(calls.length, 2, 'a non-string command reached a command')
})

test('cairn:invoke — a command put in the table later is the one that runs, and a §1.5 condition is an answer', async (t) => {
  errorsOf(t)
  // app-main.mjs wraps open_vault and write_note after the table is made.
  const commands = { open_vault: () => 'ungated' }
  const invoke = createInvoke(commands)
  commands.open_vault = () => 'gated'
  assert.deepEqual(await invoke({}, 'open_vault', {}), { ok: true, value: 'gated' })

  commands.open_vault = createOpenVault({ vaultGate: { allows: async () => false }, openVault: assert.fail, beforeOpen: assert.fail })
  assert.deepEqual(await invoke({}, 'open_vault', { path: '/x' }), { ok: false, error: { kind: 'invalidPath', path: '/x', reason: REASON } })
  commands.open_vault = () => { throw new Error('a fault, not a condition') }
  await assert.rejects(invoke({}, 'open_vault', {}), /a fault, not a condition/)
})

test('the clip and the gesture — app-main\'s wiring', () => {
  const has = (re, why) => assert.ok(re.test(appMain), why)
  has(/^const CLIP_ORIGIN = clipOrigin\(process\.env\.CAIRN_MW_ORIGIN\)$/m, 'the clip origin is not clipOrigin(CAIRN_MW_ORIGIN)')
  has(/protocol\.handle\(APP_SCHEME, withClips\(\s*clipHandler\(clipFetcher\(CLIP_ORIGIN\)/, 'app: does not route the clip route to clipHandler(clipFetcher(CLIP_ORIGIN))')
  has(/^ipcMain\.handle\('cairn:invoke', createInvoke\(COMMANDS\)\)$/m, 'cairn:invoke is not createInvoke(COMMANDS)')
  has(/^ {2}open_external: createOpenExternal\(\{ shell \}\),$/m, 'command 22 is not createOpenExternal')
  // Nothing else in main hands a URL to the OS, and Electron's own hand-off of
  // a mailto: or custom-scheme navigation is refused, before the window.
  assert.equal(calls('shell.openExternal('), 1, 'shell.openExternal is called somewhere else too')
  assert.equal(calls('shell.openPath('), 0, 'main opens a path for the page')
  const perm = "session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission !== 'openExternal'))"
  assert.equal(appMain.split(perm).length - 1, 1, 'the openExternal permission is not refused (exactly once)')
  assert.equal(calls('setPermissionRequestHandler('), 1, 'a second permission handler would replace the first')
  assert.ok(appMain.indexOf(perm) < appMain.indexOf('win = new BrowserWindow('), 'the permission handler is installed after the window')
  has(/win\.webContents\.on\('will-navigate', \(e\) => e\.preventDefault\(\)\)/, 'the main frame may navigate')
})
