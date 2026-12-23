#!/usr/bin/env node
/* Runs the same random sequence of commands through both vault cores, each on
 * its own copy of the same vault, and compares every answer, every event that
 * matters, and every byte on disk.
 *
 *   node tools/core-parity.mjs [--seed N] [--steps N] [--runs N] [--pair rust,ts]
 *
 * One process per core: a core is started once per process. */

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const ROOT = dirname(dirname(SELF))
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i < 0 ? fallback : process.argv[i + 1]
}

/* ── the child: one core, driven by JSON lines ────────────────────────────── */

async function child(which) {
  const core =
    which === 'rust'
      ? createRequire(import.meta.url)(join(ROOT, 'electron-shell', 'cairn.node'))
      : await import(join(ROOT, 'core-ts', 'src', 'client.ts'))
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
  const mtimes = new Map()
  const waiting = new Map()
  const events = []
  core.start(
    (event, payload) => {
      if (event.startsWith('search:')) {
        const got = waiting.get(event)
        got?.messages.push(payload)
        if (payload.kind === 'complete' || payload.kind === 'error') got?.done(got.messages)
      } else events.push([event, payload])
    },
    () => {},
    process.env.PARITY_STATE
  )
  const bytes = (b) => Buffer.from(b).toString('base64')
  let gen = 0
  const run = {
    open: ([root]) => core.openVault(root),
    current: () => core.currentVault(),
    rescan: () => core.rescanAll(),
    tree: async () => bytes(await core.treeSnapshot()),
    sort: ([n]) => core.setSort(n),
    secrets: () => core.secretNotes(),
    read: async ([rel, claim]) => {
      const b = Buffer.from(await core.readNote(rel, claim))
      mtimes.set(rel, Number(b.readBigInt64LE(8)))
      return { flags: b.readUInt32LE(20), body: b.subarray(24).toString('base64') }
    },
    epub: async ([rel]) => bytes(await core.readEpub(rel)),
    file: async ([rel, max]) => {
      const b = Buffer.from(await core.readFile(rel, max))
      b.fill(0, 8, 24)
      return { len: b.length, body: b.toString('base64') }
    },
    write: async ([rel, text, flags, base, create]) => {
      const known = mtimes.get(rel) ?? 0
      const ms = base === 'known' ? known : base === 'stale' ? known - 5000 : null
      const r = await core.writeNote(rel, new Uint8Array(Buffer.from(text, 'base64')), flags, ms, create)
      mtimes.set(rel, r.mtimeMs)
      return { size: r.size, mtimeIsInt: Number.isInteger(r.mtimeMs) }
    },
    createNote: (a) => core.createNote(...a),
    createFolder: (a) => core.createFolder(...a),
    importEpub: (a) => core.importEpub(...a),
    rename: (a) => core.renameEntry(...a),
    remove: (a) => core.deleteEntry(...a),
    move: (a) => core.moveEntry(...a),
    expand: (a) => core.searchExpand(...a),
    ui: async ([patch]) => (await core.saveUiState(patch), null),
    recents: () => core.recentVaults(),
    search: async ([query]) => {
      gen += 1
      const channel = `search:${gen}`
      const all = new Promise((done) => waiting.set(channel, { messages: [], done }))
      await core.searchStart(query, gen, channel)
      const messages = await all
      waiting.delete(channel)
      return messages
    },
    events: () => events.splice(0),
  }
  for await (const line of createInterface({ input: process.stdin })) {
    const { op, args } = JSON.parse(line)
    if (op === 'quit') break
    try {
      say({ ok: (await run[op](args)) ?? null })
    } catch (e) {
      const at = e.message.indexOf('cairn.VaultError:')
      say(at < 0 ? { fault: true, text: e.message.slice(0, 300) } : { err: JSON.parse(e.message.slice(at + 17)) })
    }
  }
  process.exit(0)
}

/** `rust,rust` checks this tool itself: it must say SAME. */
const PAIR = arg('--pair', 'rust,ts').split(',')

/* ── the parent ───────────────────────────────────────────────────────────── */

function rng(seed) {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n) => Math.floor(next() * n)
  return { next, int, pick: (a) => a[int(a.length)], chance: (p) => next() < p }
}

const WORDS = ['alpha', 'Beta', 'memory', 'naïve', 'ÉCOLE', 'école', '東京', '🙂', 'x10', 'x9', 'Straße', 'İstanbul', 'todo', 'a.b', 'c++']
const NAMES = [
  'Note', 'note 2', 'note 10', 'Ünï', '日本', 'a.b.c', 'trail', 'CON', 'con.md', 'x'.repeat(250), 'é'.repeat(120), '😀 mood',
  'Read me', 'v1.2', ' lead', 'end ', 'end.', '', '.', '..', 'a/b', 'tab\tname', 'q?', 'NUL', 'Foo.MD', 'foo.md', 'Pic.png', 'Book.EPUB', 'Untitled', '.hidden',
]

function body(r) {
  const eol = r.pick(['\n', '\n', '\r\n', '\r'])
  const lines = Array.from({ length: r.int(14) }, () =>
    r.chance(0.04) ? 'long '.repeat(15000) : Array.from({ length: r.int(12) }, () => r.pick(WORDS)).join(' ')
  )
  const head = r.chance(0.12) ? `---${eol}cairn-type: secrets${eol}---${eol}` : ''
  const text = Buffer.from((r.chance(0.1) ? '\ufeff' : '') + head + lines.join(eol) + (r.chance(0.6) ? eol : ''))
  return r.chance(0.03) ? Buffer.concat([text, Buffer.from([0xff, 0xfe])]) : text
}

function seedVault(dir, r) {
  fs.mkdirSync(dir, { recursive: true })
  const dirs = ['']
  for (let i = 0; i < 9; i++) {
    const rel = join(r.pick(dirs), `${r.pick(['Dir', 'dir', 'Émile', '10', '9', 'a b', 'x.md'])}${r.int(4)}`)
    fs.mkdirSync(join(dir, rel), { recursive: true })
    dirs.push(rel)
  }
  for (let i = 0; i < 45; i++) {
    const name = `${r.pick(['n', 'N', 'note ', 'É', '東', 'z.y', '😀', '\ufffd', 'a%20b'])}${r.int(30)}${r.pick(['.md', '.md', '.md', '.MD', '.Md', '.png', '.epub', '.ePub', '', '.asar', '.tar.gz'])}`
    const p = join(dir, r.pick(dirs), name)
    if (!fs.existsSync(p)) fs.writeFileSync(p, body(r), { mode: r.pick([0o644, 0o600, 0o664, 0o444]) })
  }
  fs.writeFileSync(join(dir, '.hidden.md'), 'no')
  fs.mkdirSync(join(dir, '.obsidian'))
  fs.symlinkSync('/etc/hostname', join(dir, 'link.md'))
  spawnSync('mkfifo', [join(dir, 'pipe.md')])
  fs.writeFileSync(join(dir, '.x.md.tmp-999999999-1'), 'debris')
  fs.writeFileSync(join(dir, '.Saved.md.rn-999999999-1'), 'the only copy')
  fs.writeFileSync(Buffer.concat([Buffer.from(dir + '/bad'), Buffer.from([0xff]), Buffer.from('.md')]), 'x')
  if (dirs[1]) spawnSync('python3', ['-c', `import os,sys
for root,_,fs in os.walk(sys.argv[1]):
  for f in fs:
    p=os.path.join(root,f)
    if f.startswith('n') and not os.path.islink(p):
      try: os.setxattr(p,'user.tag',f.encode()[:20])
      except OSError: pass`, dir])
}

/** Everything on disk: names, kinds, permission bits, contents, attributes. */
function diskOf(dir) {
  const r = spawnSync('python3', ['-c', `import os,sys,hashlib,stat
root=os.fsencode(sys.argv[1]);out=[]
for d,ds,fs in os.walk(root):
  ds.sort()
  for f in sorted(ds+fs):
    p=os.path.join(d,f);s=os.lstat(p);k=stat.S_IFMT(s.st_mode)
    h=hashlib.sha1(open(p,'rb').read()).hexdigest() if k==stat.S_IFREG else ''
    x={n:os.getxattr(p,n,follow_symlinks=False).hex() for n in os.listxattr(p,follow_symlinks=False)} if k!=stat.S_IFLNK else {}
    out.append(repr((os.path.relpath(p,root),oct(s.st_mode),h,sorted(x.items()))))
print('\\n'.join(out))`, dir], { encoding: 'utf8', maxBuffer: 1 << 28 })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

class Core {
  constructor(which, dir) {
    this.which = which
    this.vault = join(dir, 'vault')
    this.state = join(dir, 'state.json')
    this.data = join(dir, 'data')
    fs.mkdirSync(this.data, { recursive: true })
  }
  launch() {
    this.proc = spawn(process.execPath, [SELF, '--child', this.which], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PARITY_STATE: this.state, XDG_DATA_HOME: this.data, HOME: this.data },
    })
    this.log = ''
    this.proc.stderr.on('data', (d) => (this.log += d))
    this.lines = createInterface({ input: this.proc.stdout })[Symbol.asyncIterator]()
  }
  async ask(op, args = []) {
    this.proc.stdin.write(JSON.stringify({ op, args }) + '\n')
    const { value, done } = await this.lines.next()
    if (done) throw new Error(`${this.which} died: ${this.log}`)
    const text = value.replaceAll(this.vault, '<VAULT>')
    return JSON.parse(text)
  }
}

const settle = (ms) => new Promise((done) => setTimeout(done, ms))

function treeOf(b64) {
  const b = Buffer.from(b64, 'base64')
  const n = b.readUInt32LE(8)
  const names = b.subarray(36 + 14 * n)
  const rows = []
  for (let i = 0; i < n; i++) {
    const off = 32 + 8 * n
    const display = names.subarray(b.readUInt32LE(off + 4 * i), b.readUInt32LE(off + 4 * i + 4)).toString()
    const kind = b[36 + 13 * n + i]
    const up = (s, bits) => [...s].map((c, k) => ((bits >> k) & 1 ? c.toUpperCase() : c)).join('')
    const ext = kind & 1 || kind & 0x80 ? '' : kind & 8 ? '.' + up('epub', kind >> 4) : '.' + up('md', kind >> 1)
    const p = b.readInt32LE(32 + 4 * n + 4 * i)
    rows.push({ rel: (p < 0 ? '' : rows[p].rel + '/') + display + ext, dir: (kind & 1) === 1, book: !!(kind & 8), file: !!(kind & 0x80) })
  }
  b.fill(0, 24, 32) // the epoch
  return { rows, bytes: b.toString('base64') }
}

function tame(op, r) {
  const s = structuredClone(r)
  if (s.fault) return { fault: true }
  if (s.err) {
    delete s.err.diskMtimeMs
    /* The addon prints the internals of its trash library here. */
    if (s.err.kind === 'trashUnavailable') s.err.message = typeof s.err.message
    return s
  }
  if (s.ok && typeof s.ok === 'object' && 'epoch' in s.ok) delete s.ok.epoch
  if (s.ok?.info) delete s.ok.info.epoch
  if (op === 'sort') s.ok = typeof s.ok
  if (op === 'search') {
    const last = s.ok.at(-1)
    delete last.elapsedMs
    const groups = s.ok.flatMap((m) => m.groups ?? [])
    const kinds = [...new Set(s.ok.map((m) => m.kind))]
    const rel = new Map(groups.map((g) => [g.id, g.rel]))
    for (const g of groups) delete g.id
    /* Which 200 files make the cut depends on thread timing in both. */
    const order = last.order?.map((id) => rel.get(id))
    delete last.order
    return { kinds, last, order, groups: groups.sort((a, b) => (a.rel < b.rel ? -1 : 1)) }
  }
  return s
}

function nextOp(r, rows) {
  const files = rows.filter((x) => !x.dir)
  const notes = files.filter((x) => !x.book && !x.file)
  const dirs = ['', ...rows.filter((x) => x.dir).map((x) => x.rel)]
  const odd = ['../x.md', '/etc/passwd', 'a//b', 'nope.md', '', 'link.md', 'pipe.md', '.hidden.md', 'x/', 'a\0b', '.']
  const any = () => (r.chance(0.07) || rows.length === 0 ? r.pick(odd) : r.pick(rows).rel)
  /* Never the vault root: the new core refuses to rename, move or delete it. */
  const entry = () => any() || 'nope.md'
  const note = () => (r.chance(0.07) || notes.length === 0 ? any() : r.pick(notes).rel)
  const dir = () => (r.chance(0.07) ? any() : r.pick(dirs))
  const roll = r.int(100)
  if (roll < 14) return ['read', [note(), r.chance(0.8)]]
  if (roll < 36) {
    const create = r.chance(0.2)
    const d = dir()
    const rel = create ? (d ? d + '/' : '') + r.pick(NAMES) + r.pick(['.md', '.md', '']) : note()
    return ['write', [rel, body(r).toString('base64'), r.int(4), r.pick(['known', 'known', 'known', 'stale', 'force']), create]]
  }
  if (roll < 43) return ['createNote', [dir(), r.chance(0.4) ? null : r.pick(NAMES)]]
  if (roll < 48) return ['createFolder', [dir(), r.chance(0.4) ? null : r.pick(NAMES)]]
  if (roll < 58) {
    const from = entry()
    const base = from.slice(from.lastIndexOf('/') + 1)
    return ['rename', [from, r.chance(0.3) ? (r.chance(0.5) ? base.toUpperCase() : base.toLowerCase()) : r.pick(NAMES)]]
  }
  if (roll < 67) return ['move', [entry(), dir()]]
  if (roll < 72) return ['remove', [entry(), r.chance(0.5)]]
  if (roll < 84) {
    const w = r.pick(WORDS)
    const q = r.pick([w, `${w} ${r.pick(WORDS)}`, w.toLowerCase(), w.slice(0, 2), '', ' ', '/x\\d+/', '/(?i)BETA/', '/[/', '/^a.*b$/', 'n', '"alpha beta"', '/\\bmemory\\b/', '/(?:東京|école)/', 'zzz'])
    return ['search', [q]]
  }
  if (roll < 87) return ['expand', [r.pick(WORDS), note()]]
  if (roll < 89) return ['secrets', []]
  if (roll < 91) return ['file', [any(), r.pick([0, 10, 100000])]]
  if (roll < 92) return ['epub', [any()]]
  /* Not the two time orders: the copies are written at different seconds. */
  if (roll < 93) return ['sort', [r.pick([0, 1, 4])]]
  if (roll < 95) {
    return ['ui', [r.pick([
      { sidebarW: r.int(5000) }, { lastNote: note() }, { lastNote: null }, { expanded: dirs.slice(1, 4) },
      { scrollTop: r.int(900) + 0.5 }, { explainH: r.int(600) }, { bookmarks: { 'a.epub': { chapter: 1, href: 'x', offset: 0.25, progress: 0.5 } } }, { sort: r.int(2) },
    ])]]
  }
  if (roll < 97) return ['current', []]
  if (roll < 98) return ['recents', []]
  return ['rescan', []]
}

/** Changes made behind the cores' backs, the same in both copies. */
function outside(r, rows, cores) {
  const target = rows.length ? r.pick(rows) : undefined
  const kind = r.int(5)
  const text = body(r)
  const name = `outside ${r.int(1000)}`
  for (const c of cores) {
    try {
      const p = target ? join(c.vault, target.rel) : undefined
      if (kind === 0 || !p) fs.writeFileSync(join(c.vault, name + '.md'), text)
      else if (kind === 1 && !target.dir) fs.writeFileSync(p, text)
      else if (kind === 2) fs.rmSync(p, { recursive: true })
      else if (kind === 3) fs.renameSync(p, join(c.vault, name + (target.dir ? '' : '.md')))
      else {
        fs.mkdirSync(join(c.vault, name, 'deep', 'er'), { recursive: true })
        fs.writeFileSync(join(c.vault, name, 'deep', 'er', 'in.md'), text)
      }
    } catch { /* read-only file: the same in both */ }
  }
  return kind
}

async function runOnce(seed, steps) {
  const work = fs.mkdtempSync(join(tmpdir(), 'cairn-parity-'))
  const cores = PAIR.map((which, i) => new Core(which, join(work, `core${i}`)))
  const [a, b] = cores
  const r = rng(seed)
  const trail = []
  const counts = {}
  let last
  try {
    seedVault(a.vault, r)
    assert.equal(spawnSync('cp', ['-a', a.vault, b.vault]).status, 0)
    for (const c of cores) c.launch()
    const both = async (op, argsOf) => {
      trail.push(JSON.stringify([op, argsOf(a)]).slice(0, 300))
      const [x, y] = await Promise.all(cores.map((c) => c.ask(op, argsOf(c))))
      counts[op] = (counts[op] ?? 0) + 1
      if (x.fault || y.fault) counts.fault = (counts.fault ?? 0) + 1
      if (x.err) counts[`${op}!${x.err.kind}`] = (counts[`${op}!${x.err.kind}`] ?? 0) + 1
      last = [x, y]
      assert.deepEqual(tame(op, y), tame(op, x), `${op} differs`)
      return x
    }
    const compareTree = async () => {
      const [x, y] = await Promise.all(cores.map((c) => c.ask('tree')))
      const [t, u] = [treeOf(x.ok), treeOf(y.ok)]
      assert.deepEqual(u.rows, t.rows, 'tree rows differ')
      assert.equal(u.bytes, t.bytes, 'tree bytes differ')
      return t.rows
    }
    await both('open', (c) => [c.vault])
    let rows = await compareTree()
    for (let i = 0; i < steps; i++) {
      if (r.chance(0.04)) {
        trail.push(`outside ${outside(r, rows, cores)}`)
        /* Past the watcher's longest delay, so both have seen it. */
        await settle(1000)
      } else {
        const [op, args] = nextOp(r, rows)
        const source = op === 'epub' && r.chance(0.5)
        if (source) {
          for (const c of cores) fs.writeFileSync(join(c.vault, '..', 'In.epub'), 'book')
          await both('importEpub', (c) => [join(c.vault, '..', 'In.epub'), args[0]])
        } else await both(op, () => args)
      }
      rows = await compareTree()
      if (i % 5 === 4 || i === steps - 1) assert.equal(diskOf(b.vault), diskOf(a.vault), 'the disk differs')
    }
    /* The addon writes its settings up to 2 s after the last change. */
    await settle(2300)
    assert.equal(diskOf(b.vault), diskOf(a.vault), 'the disk differs at the end')
    const trash = cores.map((c) => {
      const info = join(c.data, 'Trash', 'info')
      const list = fs.existsSync(info) ? fs.readdirSync(info).sort() : []
      return list.map((f) => [f, fs.readFileSync(join(info, f), 'utf8').replace(/DeletionDate=.*/, 'DATE').replaceAll(encodeURI(c.vault), '<VAULT>')])
    })
    assert.deepEqual(trash[1], trash[0], 'the trash differs')
    const saved = cores.map((c) => fs.readFileSync(c.state, 'utf8').replaceAll(c.vault, '<VAULT>'))
    assert.equal(saved[1], saved[0], 'state.json differs')
    const kinds = await Promise.all(cores.map(async (c) => [...new Set((await c.ask('events')).ok.map((e) => e[0]))].sort()))
    assert.deepEqual(kinds[1], kinds[0], 'the kinds of events differ')
    for (const c of cores) c.proc.stdin.end(JSON.stringify({ op: 'quit' }) + '\n')
    fs.rmSync(work, { recursive: true, force: true })
    return { counts, trashed: trash[0].length }
  } catch (e) {
    for (const c of cores) c.proc?.kill()
    console.error(`seed ${seed} FAILED after ${trail.length} steps in ${work}`)
    console.error(trail.slice(-6).join('\n'))
    console.error(e.message.slice(0, 3000))
    if (last) console.error('first:', JSON.stringify(last[0]).slice(0, 700), '\nother:', JSON.stringify(last[1]).slice(0, 700))
    for (const c of cores) if (c.log) console.error(`${c.which} log: ${c.log.slice(-600)}`)
    return null
  }
}

if (process.argv.includes('--child')) await child(arg('--child'))
else {
  const seed = Number(arg('--seed', 1))
  const steps = Number(arg('--steps', 120))
  const runs = Number(arg('--runs', 1))
  const total = {}
  let bad = 0
  for (let i = 0; i < runs; i++) {
    const got = await runOnce(seed + i, steps)
    if (got === null) bad += 1
    else for (const [k, v] of Object.entries({ ...got.counts, trashed: got.trashed })) total[k] = (total[k] ?? 0) + v
  }
  console.log(`${bad === 0 ? 'SAME' : 'DIFFERENT'}: ${runs - bad}/${runs} runs of ${steps} steps`)
  console.log(JSON.stringify(total))
  process.exit(bad === 0 ? 0 : 1)
}
