import assert from 'node:assert/strict'
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import type { EpubBookmark, UiPatch } from '../../src/ipc-types.ts'
import { VaultError } from '../src/error.ts'
import {
  applyPatch,
  EXPLAIN_H_MAX,
  EXPLAIN_H_MIN,
  MAX_BOOKMARK_HREF,
  MAX_BOOKMARK_KEY,
  MAX_BOOKMARKS,
  MAX_EXPANDED,
  MAX_RECENTS,
  parseUiPatch,
  PrefsStore,
  SCHEMA_VERSION,
  SIDEBAR_W_MAX,
  SIDEBAR_W_MIN,
  touchVault,
} from '../src/prefs.ts'
import type { State } from '../src/prefs.ts'
import { patchBuiltin } from './patch-builtin.ts'

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-prefs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const DEFAULTS: State = {
  vault: null,
  recents: [],
  sidebar_w: null,
  explain_h: null,
  vaults: new Map(),
}

const fresh = (): State => structuredClone(DEFAULTS)
const load = (path: string): Readonly<State> => PrefsStore.load(path).snapshot()
const names = (dir: string): string[] => readdirSync(dir).sort()
const modeOf = (path: string): number => statSync(path).mode & 0o777
const badCopies = (dir: string): string[] =>
  names(dir).filter((n) => n.startsWith('state.json.bad-'))

/** The whole trip: what the store writes for this state. */
function written(t: TestContext, edit: (s: State) => void): string {
  const path = join(tempDir(t), 'state.json')
  const store = PrefsStore.load(path)
  store.edit(edit)
  store.flushNow()
  return readFileSync(path, 'utf8')
}

/* ── absent, truncated, corrupt ────────────────────────────────────────────── */

test('a broken state file is always defaults, never an error', (t) => {
  const path = join(tempDir(t), 'state.json')
  assert.deepEqual(load(path), DEFAULTS, 'absent')

  const broken: [string, string | Buffer][] = [
    ['empty', ''],
    ['truncated mid-object', '{"v":1,"recents":['],
    ['not json', Buffer.from('\x00\x01\x02 not json at all', 'latin1')],
    ['json but the wrong shape', '[1,2,3]'],
    ['right shape, wrong types', '{"v":"one","recents":{}}'],
    ['a version from the future', '{"v":99,"vault":"/x"}'],
  ]
  for (const [name, bytes] of broken) {
    writeFileSync(path, bytes)
    assert.deepEqual(load(path), DEFAULTS, name)
  }
})

test('missing fields degrade individually', (t) => {
  const path = join(tempDir(t), 'state.json')
  writeFileSync(
    path,
    '{"v":1,"vault":"/V","vaults":{"/V":{"expanded":["A"]}},"unknown_future_key":42}'
  )
  const st = load(path)
  assert.equal(st.vault, '/V')
  const ui = st.vaults.get('/V')
  assert.deepEqual(ui?.expanded, ['A'])
  assert.equal(ui?.sort, 0)
  assert.equal(ui?.last_note, null)
})

/* ── the sidebar's width and the explanation panel's height ────────────────── */

test('sidebar_w persists with no vault open', () => {
  const st = fresh()
  applyPatch(st, undefined, { sidebarW: 300 })
  assert.equal(st.sidebar_w, 300, 'a resize with no vault open was dropped')
})

test('an insane sidebar_w is refused, not stored', () => {
  for (const bad of [0, -1, NaN, Infinity, 90_000, SIDEBAR_W_MIN - 0.5]) {
    const st = fresh()
    applyPatch(st, undefined, { sidebarW: bad })
    assert.equal(st.sidebar_w, null, `${bad} was stored`)
  }
  for (const ok of [SIDEBAR_W_MIN, 412, SIDEBAR_W_MAX]) {
    const st = fresh()
    applyPatch(st, undefined, { sidebarW: ok })
    assert.equal(st.sidebar_w, ok, `${ok} was refused`)
  }
})

test('a hand-edited sidebar_w is sanitised on load', (t) => {
  const path = join(tempDir(t), 'state.json')
  writeFileSync(path, `{"v":${SCHEMA_VERSION},"sidebar_w":0.0}`)
  assert.equal(load(path).sidebar_w, null, 'a 0px sidebar survived the load')
  writeFileSync(path, `{"v":${SCHEMA_VERSION},"sidebar_w":333.0}`)
  assert.equal(load(path).sidebar_w, 333, 'a good width was thrown away')
})

test('an unresized sidebar serialises no field at all', (t) => {
  const file = written(t, () => {})
  assert.ok(!file.includes('sidebar_w'), `a fresh file names a width nobody set: ${file}`)
})

test('explain_h persists with no vault open', (t) => {
  const st = fresh()
  applyPatch(st, undefined, { explainH: 300 })
  assert.equal(st.explain_h, 300, 'a resize with no vault open was dropped')

  touchVault(st, '/A')
  applyPatch(st, '/A', { explainH: 410 })
  assert.equal(st.explain_h, 410)

  const file = written(t, (s) => {
    touchVault(s, '/A')
    applyPatch(s, '/A', { explainH: 410 })
  })
  const json = JSON.parse(file)
  assert.equal(json.explain_h, 410)
  assert.ok(!('explain_h' in json.vaults['/A']), `the height went per-vault: ${file}`)
})

test('an insane explain_h is refused, not stored', () => {
  const insane = [
    0,
    -1,
    NaN,
    Infinity,
    -Infinity,
    90_000,
    EXPLAIN_H_MIN - 0.5,
    EXPLAIN_H_MAX + 0.5,
  ]
  for (const bad of insane) {
    const st = fresh()
    applyPatch(st, undefined, { explainH: bad })
    assert.equal(st.explain_h, null, `${bad} was stored`)

    st.explain_h = 320
    applyPatch(st, undefined, { explainH: bad })
    assert.equal(st.explain_h, 320, `${bad} overwrote a good height`)
  }
  for (const ok of [EXPLAIN_H_MIN, 320, 333.5, EXPLAIN_H_MAX]) {
    const st = fresh()
    applyPatch(st, undefined, { explainH: ok })
    assert.equal(st.explain_h, ok, `${ok} was refused`)
  }
})

test('explain_h and sidebar_w do not overwrite each other', () => {
  const st = fresh()
  applyPatch(st, undefined, { sidebarW: 500, explainH: 250 })
  applyPatch(st, undefined, { explainH: 260 })
  applyPatch(st, undefined, { sidebarW: 510 })
  assert.deepEqual([st.sidebar_w, st.explain_h], [510, 260])
})

test('a hand-edited explain_h is sanitised on load', (t) => {
  const path = join(tempDir(t), 'state.json')
  for (const bad of ['0.0', '-5', '1e9', '"tall"', 'null']) {
    writeFileSync(path, `{"v":${SCHEMA_VERSION},"explain_h":${bad}}`)
    assert.equal(load(path).explain_h, null, `${bad} survived the load`)
  }
  writeFileSync(path, `{"v":${SCHEMA_VERSION},"explain_h":333.0}`)
  assert.equal(load(path).explain_h, 333, 'a good height was thrown away')

  writeFileSync(path, `{"v":${SCHEMA_VERSION},"explain_h":5.0}`)
  PrefsStore.load(path).flushNow()
  const raw = readFileSync(path, 'utf8')
  assert.ok(!raw.includes('explain_h'), `the bad height was written back: ${raw}`)
})

test('an unresized explain panel serialises no field at all', (t) => {
  const file = written(t, () => {})
  assert.ok(!file.includes('explain_h'), `a fresh file names a height nobody set: ${file}`)
})

/* ── the schema ────────────────────────────────────────────────────────────── */

test('the file is snake_case and the patch is camelCase', (t) => {
  const file = written(t, (s) => {
    touchVault(s, '/Users/me/Notes')
    applyPatch(s, '/Users/me/Notes', {
      lastNote: 'Misc.md',
      sort: 2,
      expanded: ['Projects', 'Projects/2026'],
      scrollTop: 0,
      sidebarW: 300,
      explainH: 280,
    })
  })
  assert.ok(file.includes('"last_note": "Misc.md"'), file)
  assert.ok(file.includes('"scroll_top": 0.0'), file)
  assert.ok(file.includes('"explain_h": 280.0'), file)
  assert.ok(!file.includes('lastNote'), file)
  assert.ok(!file.includes('explainH'), file)

  const message = { lastNote: 'A.md', scrollTop: 12, sort: 3, sidebarW: 300, explainH: 333 }
  assert.deepEqual(parseUiPatch(message), message)
})

/** The layout of the files that are already on the user's machines. Reading one
 *  and writing it back must not change a byte. */
const GOLDEN = `{
  "v": 1,
  "vault": "/home/me/Notes",
  "recents": [
    "/home/me/Notes",
    "/home/me/Ünïcode 😀"
  ],
  "sidebar_w": 412.0,
  "explain_h": 377.5,
  "vaults": {
    "/home/me/Notes": {
      "sort": 2,
      "expanded": [
        "Projects",
        "a \\"quoted\\" \\\\ name\\twith\\u001fcontrols"
      ],
      "last_note": "日記.md",
      "scroll_top": 1234.5,
      "bookmarks": {
        "10.epub": {
          "chapter": 0,
          "href": "",
          "offset": 0.00001,
          "progress": 1e-6
        },
        "9.epub": {
          "chapter": 4294967295,
          "href": "OEBPS/ch4.xhtml",
          "offset": 1.0,
          "progress": 0.12345678901234568
        },
        "\uffee.epub": {
          "chapter": 1,
          "href": "a",
          "offset": 0.0,
          "progress": 1.5e-7
        },
        "😀.epub": {
          "chapter": 2,
          "href": "b",
          "offset": 0.25,
          "progress": 5e-324
        }
      }
    },
    "/home/me/Ünïcode 😀": {
      "sort": 0,
      "expanded": [],
      "scroll_top": 1.2345678901234568e+17
    }
  }
}`

test('a file is written back byte for byte', (t) => {
  const path = join(tempDir(t), 'state.json')
  writeFileSync(path, GOLDEN)
  const store = PrefsStore.load(path)
  store.flushNow()
  assert.equal(readFileSync(path, 'utf8'), GOLDEN)

  assert.equal(
    written(t, () => {}),
    '{\n  "v": 1,\n  "recents": [],\n  "vaults": {}\n}'
  )
})

test('switching A, B, A keeps the expansion of A', () => {
  const st = fresh()
  touchVault(st, '/A')
  applyPatch(st, '/A', { expanded: ['A/x'] })
  touchVault(st, '/B')
  applyPatch(st, '/B', { expanded: ['B/y'] })
  touchVault(st, '/A')
  assert.deepEqual(st.vaults.get('/A')?.expanded, ['A/x'])
  assert.deepEqual(st.vaults.get('/B')?.expanded, ['B/y'])
})

test('last_note can be cleared and can be left alone', () => {
  const st = fresh()
  touchVault(st, '/A')
  applyPatch(st, '/A', { lastNote: 'n.md' })
  assert.equal(st.vaults.get('/A')?.last_note, 'n.md')
  applyPatch(st, '/A', { scrollTop: 5 })
  assert.equal(st.vaults.get('/A')?.last_note, 'n.md', 'absent leaves it alone')
  applyPatch(st, '/A', { lastNote: null })
  assert.equal(st.vaults.get('/A')?.last_note, null, 'null clears it')
})

/* ── the page's message ────────────────────────────────────────────────────── */

test('a wire null last_note clears and an absent one does not', () => {
  assert.deepEqual(parseUiPatch({ lastNote: null }), { lastNote: null })
  assert.deepEqual(parseUiPatch({ scrollTop: 5 }), { scrollTop: 5 })
  assert.deepEqual(parseUiPatch({ lastNote: 'n.md' }), { lastNote: 'n.md' })
  assert.deepEqual(parseUiPatch({ lastNote: undefined, scrollTop: 5 }), { scrollTop: 5 })
})

test('one wrong field refuses the whole patch', () => {
  const book = { chapter: 1, href: 'a', offset: 0, progress: 0 }
  const refused: unknown[] = [
    undefined,
    null,
    'patch',
    5,
    { lastNote: 5 },
    { sort: '2' },
    { sort: 2.5 },
    { sort: -1 },
    { sort: 256 },
    { expanded: 'Projects' },
    { expanded: ['a', 5] },
    { expanded: [null] },
    { scrollTop: '5' },
    { scrollTop: NaN },
    { sidebarW: Infinity },
    { explainH: [320] },
    { bookmarks: [book] },
    { bookmarks: { 'a.epub': null } },
    { bookmarks: { 'a.epub': { ...book, chapter: 1.5 } } },
    { bookmarks: { 'a.epub': { ...book, chapter: 2 ** 32 } } },
    { bookmarks: { 'a.epub': { ...book, href: null } } },
    { bookmarks: { 'a.epub': book, 'b.epub': { ...book, offset: 'x' } } },
  ]
  for (const bad of refused) {
    assert.equal(typeof parseUiPatch(bad), 'string', JSON.stringify(bad))
  }
})

test('a patch may leave things out, and may say more than this version knows', () => {
  assert.deepEqual(parseUiPatch({}), {})
  assert.deepEqual(
    parseUiPatch({ sort: null, expanded: null, scrollTop: null, bookmarks: null, future: [1] }),
    {}
  )
  assert.deepEqual(parseUiPatch({ sort: 9 }), {}, 'a number that is no sort order')
  assert.deepEqual(parseUiPatch({ bookmarks: { 'a.epub': {} } }), {
    bookmarks: { 'a.epub': { chapter: 0, href: '', offset: 0, progress: 0 } },
  })
})

test('text that is not valid Unicode never reaches the file', (t) => {
  const path = join(tempDir(t), 'state.json')
  const patch = parseUiPatch({ lastNote: 'a\ud83d.md', expanded: ['\udc00'] }) as UiPatch
  const store = PrefsStore.load(path)
  store.edit((s) => {
    touchVault(s, '/A')
    applyPatch(s, '/A', patch)
  })
  store.flushNow()
  const ui = load(path).vaults.get('/A')
  assert.equal(ui?.last_note, 'a\ufffd.md')
  assert.deepEqual(ui?.expanded, ['\ufffd'])
})

/* ── limits and pruning ────────────────────────────────────────────────────── */

test('recents are MRU, deduplicated and capped at eight', () => {
  const st = fresh()
  for (let i = 0; i < 12; i++) touchVault(st, `/v${i}`)
  assert.equal(st.recents.length, MAX_RECENTS)
  assert.equal(st.recents[0], '/v11')
  touchVault(st, '/v5')
  assert.equal(st.recents[0], '/v5')
  assert.equal(st.recents.filter((r) => r === '/v5').length, 1)
})

test('recents are tidied on load: first of each, no empty one, eight', (t) => {
  const path = join(tempDir(t), 'state.json')
  const recents = ['/b', '', '/a', '/b', '/c', '/d', '/e', '/f', '/g', '/h', '/i']
  writeFileSync(path, JSON.stringify({ v: 1, recents }))
  assert.deepEqual(load(path).recents, ['/b', '/a', '/c', '/d', '/e', '/f', '/g', '/h'])
})

test('expanded is capped at two thousand', (t) => {
  const many = Array.from({ length: MAX_EXPANDED + 500 }, (_, i) => `d${i}`)
  const st = fresh()
  touchVault(st, '/A')
  applyPatch(st, '/A', { expanded: many })
  assert.deepEqual(st.vaults.get('/A')?.expanded, many.slice(0, MAX_EXPANDED))

  const path = join(tempDir(t), 'state.json')
  writeFileSync(path, JSON.stringify({ v: 1, vault: '/A', vaults: { '/A': { expanded: many } } }))
  assert.equal(load(path).vaults.get('/A')?.expanded.length, MAX_EXPANDED)
})

test('the vaults map is pruned to recents but keeps the open vault', (t) => {
  const path = join(tempDir(t), 'state.json')
  const store = PrefsStore.load(path)
  store.edit((s) => {
    for (let i = 0; i < 12; i++) {
      touchVault(s, `/v${i}`)
      applyPatch(s, `/v${i}`, { expanded: ['x'] })
    }
  })
  store.flushNow()
  for (const st of [store.snapshot(), load(path)]) {
    assert.equal(st.vaults.size, MAX_RECENTS)
    assert.ok(!st.vaults.has('/v0'), 'an evicted vault kept its entry')
    assert.ok(st.vaults.has('/v11'))
  }

  const other = PrefsStore.load(join(tempDir(t), 'state.json'))
  other.edit((s) => {
    s.vault = '/open'
    applyPatch(s, '/open', { sort: 1 })
  })
  other.flushNow()
  assert.equal(
    other.snapshot().vaults.get('/open')?.sort,
    1,
    "the OPEN vault's state was pruned away"
  )
})

test('an out-of-range sort is clamped, not trusted', (t) => {
  const path = join(tempDir(t), 'state.json')
  for (const bad of ['250', '4', '-1', '2.0', '"2"']) {
    writeFileSync(path, `{"v":1,"vault":"/A","vaults":{"/A":{"sort":${bad}}}}`)
    assert.equal(load(path).vaults.get('/A')?.sort, 0, bad)
  }
  const st = fresh()
  touchVault(st, '/A')
  applyPatch(st, '/A', { sort: 2 })
  applyPatch(st, '/A', { sort: 9 } as unknown as UiPatch)
  assert.equal(st.vaults.get('/A')?.sort, 2, 'a bogus sort overwrote a good one')
})

test('non-finite numbers are dropped', () => {
  const st = fresh()
  touchVault(st, '/A')
  applyPatch(st, '/A', { scrollTop: Infinity })
  assert.equal(st.vaults.get('/A')?.scroll_top, 0)
})

/* ── the store ─────────────────────────────────────────────────────────────── */

test('a flush is atomic and leaves nothing behind', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'state.json')
  const store = PrefsStore.load(path)
  store.edit((s) => touchVault(s, '/A'))
  store.flushNow()
  const inode = statSync(path).ino
  assert.deepEqual(names(dir), ['state.json'])
  assert.equal(load(path).vault, '/A')

  store.flushNow()
  assert.notEqual(statSync(path).ino, inode, 'the file was rewritten in place, not replaced')
  assert.deepEqual(names(dir), ['state.json'])
})

test('the first flush creates the config directory', (t) => {
  const nested = join(tempDir(t), 'com.cairn.app')
  const store = PrefsStore.load(join(nested, 'state.json'))
  store.edit((s) => touchVault(s, '/A'))
  store.flushNow()
  assert.ok(statSync(join(nested, 'state.json')).isFile())
})

test('state.json is not world-readable', (t) => {
  const path = join(tempDir(t), 'state.json')
  const store = PrefsStore.load(path)
  store.flushNow()
  assert.equal(modeOf(path), 0o600)
  store.flushNow()
  assert.equal(modeOf(path), 0o600, 'a rewrite widened it')
  chmodSync(path, 0o640)
  store.flushNow()
  assert.equal(modeOf(path), 0o640, "a rewrite changed the user's own mode")
})

test("a symlinked state.json is written through with the target's mode", (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'dotfiles'))
  mkdirSync(join(dir, 'cfg'))
  const target = join(dir, 'dotfiles/state.json')
  PrefsStore.load(target).flushNow()
  assert.equal(modeOf(target), 0o600)
  const link = join(dir, 'cfg/state.json')
  symlinkSync(target, link)

  const store = PrefsStore.load(link)
  store.edit((s) => touchVault(s, '/B'))
  store.flushNow()

  assert.ok(lstatSync(link).isSymbolicLink(), 'the link was replaced')
  assert.equal(modeOf(target), 0o600)
  assert.deepEqual(load(target).recents, ['/B'], 'the target was not updated')
  assert.deepEqual(names(join(dir, 'cfg')), ['state.json'])

  /* A dangling link becomes a private regular file, never a 0777 one. */
  const dangling = join(dir, 'cfg/dangling.json')
  symlinkSync(join(dir, 'nowhere/state.json'), dangling)
  PrefsStore.load(dangling).flushNow()
  assert.ok(lstatSync(dangling).isFile())
  assert.equal(modeOf(dangling), 0o600)
})

test('the debounce coalesces and the last value wins', async (t) => {
  const path = join(tempDir(t), 'state.json')
  const store = PrefsStore.load(path, 30)
  for (let i = 0; i < 20; i++) {
    store.edit((s) => touchVault(s, `/v${i}`))
    store.saveDebounced()
  }
  assert.ok(!existsSync(path), 'the debounce wrote immediately')
  await sleep(300)
  assert.equal(load(path).vault, '/v19')
  const { ino } = statSync(path)
  await sleep(100)
  assert.equal(statSync(path).ino, ino, 'one burst was written twice')

  store.edit((s) => touchVault(s, '/later'))
  store.saveDebounced()
  await sleep(300)
  assert.equal(load(path).vault, '/later', 'only the first burst was written')
})

test('every call starts the quiet period again', async (t) => {
  const path = join(tempDir(t), 'state.json')
  const store = PrefsStore.load(path, 400)
  for (let i = 0; i < 6; i++) {
    store.saveDebounced()
    await sleep(100)
    assert.ok(!existsSync(path), 'written in the middle of a burst')
  }
  await sleep(700)
  assert.ok(existsSync(path))
})

test('flushNow does not wait for the debounce', async (t) => {
  const path = join(tempDir(t), 'state.json')
  const store = PrefsStore.load(path, 50)
  store.edit((s) => touchVault(s, '/A'))
  store.saveDebounced()
  store.flushNow()
  assert.equal(load(path).vault, '/A')
  rmSync(path)
  await sleep(150)
  assert.ok(!existsSync(path), 'the flush left a second write behind')
})

test('a write that fails is an error from flushNow and only a log line from the timer', async (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'file'), '')
  const store = PrefsStore.load(join(dir, 'file/state.json'), 10)
  assert.throws(
    () => store.flushNow(),
    (e: unknown) => e instanceof VaultError && e.kind === 'io'
  )
  store.saveDebounced()
  await sleep(100)
})

test('a full state round-trips through the file', (t) => {
  const path = join(tempDir(t), 'state.json')
  const store = PrefsStore.load(path)
  store.edit((s) => {
    touchVault(s, '/Users/me/Notes')
    applyPatch(s, '/Users/me/Notes', {
      lastNote: 'Misc.md',
      sort: 3,
      expanded: ['Projects', 'Projects/2026'],
      scrollTop: 432,
      sidebarW: 340,
      explainH: 377.5,
    })
  })
  store.flushNow()
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).v, SCHEMA_VERSION)
  assert.deepEqual(load(path), {
    vault: '/Users/me/Notes',
    recents: ['/Users/me/Notes'],
    sidebar_w: 340,
    explain_h: 377.5,
    vaults: new Map([
      [
        '/Users/me/Notes',
        {
          sort: 3,
          last_note: 'Misc.md',
          expanded: ['Projects', 'Projects/2026'],
          scroll_top: 432,
          bookmarks: new Map(),
        },
      ],
    ]),
  })
})

test('a snapshot does not change with a later edit', (t) => {
  const store = PrefsStore.load(join(tempDir(t), 'state.json'))
  store.edit((s) => touchVault(s, '/A'))
  const before = store.snapshot()
  store.edit((s) => {
    touchVault(s, '/B')
    applyPatch(s, '/A', { expanded: ['x'] })
  })
  assert.deepEqual(before.recents, ['/A'])
  assert.deepEqual(before.vaults.get('/A')?.expanded, [])
})

/* ── one bad value costs that value; an unusable file is kept aside ────────── */

test('one wrong-typed value costs only that value', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'state.json')
  writeFileSync(
    path,
    `{"v":1,"vault":"/A","recents":["/A","/B",7],
      "sidebar_w":"wide",
      "explain_h":[320],
      "vaults":{
        "/A":{"sort":2,"last_note":"n.md","expanded":["x",5,"y"],"scroll_top":12},
        "/B":{"scroll_top":null,"sort":256,"last_note":3},
        "/C":5}}`
  )
  const st = load(path)
  assert.equal(st.vault, '/A')
  assert.deepEqual(st.recents, ['/A', '/B'])
  assert.equal(st.sidebar_w, null)
  assert.equal(st.explain_h, null)
  const none = new Map()
  assert.deepEqual(
    st.vaults,
    new Map([
      ['/A', { sort: 2, last_note: 'n.md', expanded: ['x', 'y'], scroll_top: 12, bookmarks: none }],
      ['/B', { sort: 0, last_note: null, expanded: [], scroll_top: 0, bookmarks: none }],
    ])
  )

  PrefsStore.load(path).flushNow()
  assert.deepEqual(badCopies(dir), [], 'nothing was unusable')
})

test('a leading BOM does not lose the file', (t) => {
  const path = join(tempDir(t), 'state.json')
  writeFileSync(path, '\ufeff{"v":1,"vault":"/A","recents":["/A"]}')
  assert.deepEqual(load(path).recents, ['/A'])
})

test('an unusable state file is kept aside before the first flush replaces it', (t) => {
  const unusable: [string, string | Buffer][] = [
    ['truncated', '{"v":1,"vault":"/A","recents":["/A","/B"'],
    ['another version', '{"v":2,"vault":"/A","recents":["/A"]}'],
    ['not an object', '["/A","/B"]'],
    ['a version that is not an integer', '{"v":1.0,"recents":["/A"]}'],
    ['two vaults fields', '{"v":1,"recents":["/A"],"vaults":{},"vaults":{}}'],
    ['half a surrogate pair', '{"v":1,"recents":["/\\ud83d"]}'],
    ['bytes that are not UTF-8', Buffer.from('{"v":1,"recents":["/\xff"]}', 'latin1')],
    ['a number too large', '{"v":1,"sidebar_w":1e999}'],
  ]
  for (const [name, bytes] of unusable) {
    const dir = tempDir(t)
    const path = join(dir, 'state.json')
    writeFileSync(path, bytes)

    const store = PrefsStore.load(path)
    assert.deepEqual(store.snapshot().recents, [], name)
    store.edit((s) => touchVault(s, '/New'))
    store.flushNow()

    const kept = badCopies(dir)
    assert.equal(kept.length, 1, name)
    const copy = join(dir, kept[0] as string)
    assert.deepEqual(readFileSync(copy), Buffer.from(bytes), `${name}: not the original`)
    assert.equal(modeOf(copy), 0o600, name)
    assert.equal(load(path).vault, '/New', name)

    store.flushNow()
    assert.equal(badCopies(dir).length, 1, `${name}: a second flush copied again`)
  }

  for (const bytes of ['', ' \n\t']) {
    const dir = tempDir(t)
    writeFileSync(join(dir, 'state.json'), bytes)
    PrefsStore.load(join(dir, 'state.json')).flushNow()
    assert.deepEqual(badCopies(dir), [], 'there was nothing to keep')
  }
})

test('a state file that cannot be read is moved aside, not replaced', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads anything')
  const dir = tempDir(t)
  const path = join(dir, 'state.json')
  const original = '{"v":1,"vault":"/A","recents":["/A"]}'
  writeFileSync(path, original)
  chmodSync(path, 0o000)

  const store = PrefsStore.load(path)
  store.edit((s) => touchVault(s, '/New'))
  store.flushNow()
  assert.equal(load(path).vault, '/New')
  const kept = badCopies(dir)
  assert.equal(kept.length, 1)
  const aside = join(dir, kept[0] as string)
  chmodSync(aside, 0o600)
  assert.equal(readFileSync(aside, 'utf8'), original)

  store.flushNow()
  assert.equal(badCopies(dir).length, 1, 'a second flush moved the new file')
})

test('a state file that answers with an error once or twice is read all the same', (t) => {
  const path = join(tempDir(t), 'state.json')
  writeFileSync(path, '{"v":1,"vault":"/A","recents":["/A"]}')
  const { readFileSync: real } = fs
  const vaultAfter = (errors: number, code = 'EIO'): string | null => {
    let left = errors
    const restore = patchBuiltin(t, fs, {
      readFileSync: ((...args: Parameters<typeof real>) => {
        if (args[0] !== path || left-- <= 0) return real(...args)
        throw Object.assign(new Error(code), { code })
      }) as typeof real,
    })
    const { vault } = load(path)
    restore()
    return vault
  }
  assert.equal(vaultAfter(1), '/A')
  assert.equal(vaultAfter(2), '/A')
  assert.equal(vaultAfter(3), null)
  assert.equal(vaultAfter(1, 'ENOENT'), null, 'a first start does not wait')
})

test('half a state file that a crash left behind is deleted at the start', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'state.json')
  /* No system has a process with this number. */
  const dead = 4_000_000_000
  const live = `.state.json.tmp-${process.pid}-1`
  const others = ['.other.json.tmp-1-1x', live, 'state.json.bad-1']
  for (const name of [`.state.json.tmp-${dead}-3`, ...others]) writeFileSync(join(dir, name), '{')
  load(path)
  assert.deepEqual(names(dir), [...others].sort())
  assert.equal(load(join(dir, 'no/such/state.json')).vault, null)
})

test('what cannot be moved aside is not replaced, and leaves nothing behind', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'state.json')
  mkdirSync(path)
  const store = PrefsStore.load(path)
  assert.throws(() => store.flushNow(), VaultError)
  assert.deepEqual(names(dir), ['state.json'])
})

test('a state file that cannot be read and then goes away does not stop the next write', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads anything')
  const dir = tempDir(t)
  const path = join(dir, 'state.json')
  writeFileSync(path, 'x')
  chmodSync(path, 0o000)
  const store = PrefsStore.load(path)
  rmSync(path)
  store.flushNow()
  assert.deepEqual(names(dir), ['state.json'])
})

/* Not an endless loop, for which every save of a note would wait. */
test('a folder that cannot be made ends the write with an error', (t) => {
  const path = join(tempDir(t), 'a/b/state.json')
  const store = PrefsStore.load(path)
  store.edit((s) => touchVault(s, '/New'))
  const restore = patchBuiltin(t, fs, {
    mkdirSync: (() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT', errno: -2 })
    }) as typeof fs.mkdirSync,
  })
  assert.throws(() => store.flushNow(), VaultError)
  restore()
  store.flushNow()
  assert.equal(load(path).vault, '/New')
})

test('an earlier copy is never overwritten', (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'state.json'), '{"v":2}')
  const now = Math.floor(Date.now() / 1000)
  const taken = [0, 1, 2, 3, 4, 5].map((s) => `state.json.bad-${now + s}`)
  for (const name of taken) writeFileSync(join(dir, name), 'earlier')
  PrefsStore.load(join(dir, 'state.json')).flushNow()
  for (const name of taken) assert.equal(readFileSync(join(dir, name), 'utf8'), 'earlier')
  const added = badCopies(dir).filter((n) => !taken.includes(n))
  assert.equal(added.length, 1)
  assert.match(added[0] as string, /^state\.json\.bad-\d+-1$/)
})

test('a file that cannot be kept aside is not replaced', (t) => {
  if (process.getuid?.() === 0) return t.skip('root writes anywhere')
  const dir = tempDir(t)
  const path = join(dir, 'state.json')
  writeFileSync(path, '{"v":2}')
  const store = PrefsStore.load(path)
  chmodSync(dir, 0o500)
  assert.throws(
    () => store.flushNow(),
    (e: unknown) => e instanceof VaultError && e.wire.kind === 'io' && /\.bad-/.test(e.wire.path)
  )
  assert.equal(readFileSync(path, 'utf8'), '{"v":2}')
  chmodSync(dir, 0o700)
  store.flushNow()
  assert.equal(badCopies(dir).length, 1, 'the second try forgot the original')
})

/* ── what the page reads back ──────────────────────────────────────────────── */

test('viewState gives the defaults for a vault never seen', (t) => {
  const store = PrefsStore.load(join(tempDir(t), 'state.json'))
  assert.deepEqual(store.viewState('/nowhere/at/all'), { expanded: [], scrollTop: 0 })
  assert.deepEqual(store.bookmarks('/nowhere/at/all'), {})
})

test('viewState comes back already truncated and already clamped', (t) => {
  const store = PrefsStore.load(join(tempDir(t), 'state.json'))
  const expanded = Array.from({ length: MAX_EXPANDED + 500 }, (_, i) => `d${i}`)
  store.edit((s) => {
    applyPatch(s, '/V', { expanded, scrollTop: 90 })
    applyPatch(s, '/V', { scrollTop: NaN })
    applyPatch(s, '/V', { scrollTop: -5 })
  })
  const view = store.viewState('/V')
  assert.equal(view.expanded.length, MAX_EXPANDED)
  assert.equal(view.scrollTop, 90)
})

test('a negative scroll_top on disk is zero by the time it is read', (t) => {
  const path = join(tempDir(t), 'state.json')
  writeFileSync(path, '{"v":1,"vault":"/V","vaults":{"/V":{"expanded":["A"],"scroll_top":-17.5}}}')
  assert.deepEqual(PrefsStore.load(path).viewState('/V'), { expanded: ['A'], scrollTop: 0 })
})

/* ── bookmarks ─────────────────────────────────────────────────────────────── */

test('bookmarks round-trip through the file and the read path', (t) => {
  const path = join(tempDir(t), 'state.json')
  const books: Record<string, EpubBookmark> = {
    'Books/A.epub': { chapter: 3, href: 'OEBPS/ch4.xhtml', offset: 0.25, progress: 0.5 },
    'Books/B.epub': { chapter: 0, href: 'ch1.xhtml', offset: 0, progress: 0.01 },
  }
  const store = PrefsStore.load(path)
  store.edit((s) => {
    touchVault(s, '/V')
    applyPatch(s, '/V', { bookmarks: books })
  })
  store.flushNow()
  assert.deepEqual(PrefsStore.load(path).bookmarks('/V'), books)
  assert.deepEqual(store.bookmarks('/V'), books)
  assert.deepEqual(store.bookmarks('/other'), {}, 'bookmarks are per-vault keyed')

  store.edit((s) => applyPatch(s, '/V', { bookmarks: {} }))
  assert.deepEqual(store.bookmarks('/V'), {}, 'an empty map clears them')
})

test('a bad bookmark is dropped or clamped, not the whole map', (t) => {
  const path = join(tempDir(t), 'state.json')
  writeFileSync(
    path,
    `{"v":1,"vault":"/V","vaults":{"/V":{"bookmarks":{
      "ok.epub":{"chapter":2,"href":"a.xhtml","offset":4,"progress":-1},
      "float.epub":{"chapter":2.0},
      "null.epub":{"offset":null},
      "bad.epub":"not an object"
    }}}}`
  )
  assert.deepEqual(PrefsStore.load(path).bookmarks('/V'), {
    'ok.epub': { chapter: 2, href: 'a.xhtml', offset: 1, progress: 0 },
  })
})

test('bookmarks have limits, counted in bytes', () => {
  const st = fresh()
  const book = { chapter: 1, href: '', offset: 0, progress: 0 }
  applyPatch(st, '/V', {
    bookmarks: {
      '': book,
      ['é'.repeat(MAX_BOOKMARK_KEY / 2)]: { ...book, href: 'é'.repeat(MAX_BOOKMARK_HREF / 2) },
      [`${'é'.repeat(MAX_BOOKMARK_KEY / 2)}x`]: book,
      'long.epub': { ...book, href: `${'é'.repeat(MAX_BOOKMARK_HREF / 2)}x` },
    },
  })
  const kept = st.vaults.get('/V')?.bookmarks
  assert.deepEqual([...(kept?.keys() ?? [])], ['long.epub', 'é'.repeat(MAX_BOOKMARK_KEY / 2)])
  assert.equal(kept?.get('long.epub')?.href, '', 'a chapter name too long is forgotten')
  assert.equal(kept?.get('é'.repeat(MAX_BOOKMARK_KEY / 2))?.href.length, MAX_BOOKMARK_HREF / 2)

  /* The ones kept are the first in byte order: U+FFEE comes before an emoji. */
  const many = Object.fromEntries(
    Array.from({ length: MAX_BOOKMARKS - 1 }, (_, i) => [`${i}.epub`, book])
  )
  applyPatch(st, '/V', { bookmarks: { '😀': book, '\uffee': book, ...many } })
  const after = st.vaults.get('/V')?.bookmarks
  assert.equal(after?.size, MAX_BOOKMARKS)
  assert.ok(after?.has('\uffee'))
  assert.ok(!after?.has('😀'))
})
