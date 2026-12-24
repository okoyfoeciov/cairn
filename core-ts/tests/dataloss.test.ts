/* The data-loss cases of CONTRACT §7.3, through the commands the page calls. The
 * other test files prove each rule in its own module; the worst mistakes were
 * always between two of them.
 *
 * Where a claim is about a crash or about another program, that is a real second
 * process. `guard` and `guardTrash` keep every write of this file, and everything
 * it puts in a trash, inside the system's temp folder. */

import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ts from 'typescript'

import type { RenameResult, VaultInfo, WriteReceipt } from '../../src/ipc-types.ts'
import { seams as saveSeams } from '../src/atomic-write.ts'
import * as client from '../src/client.ts'
import { Core } from '../src/core.ts'
import { VaultError } from '../src/error.ts'
import type { VaultErrorWire } from '../src/error.ts'
import { FLAG_BOM, FLAG_CRLF, MAX_NOTE_BYTES } from '../src/note-frame.ts'
import { mtimeMs } from '../src/stat.ts'
import { parseRenameTmp, parseTempPid } from '../src/temp-names.ts'
import { trashWithMounts } from '../src/trash.ts'
import { seams as watchSeams } from '../src/watcher.ts'
import { decodeNote } from './decode-note.ts'
import type { PageNote } from './decode-note.ts'
import { test } from './watching-test.ts'

const REPO = realpathSync(new URL('../..', import.meta.url))
const IS_ROOT = process.getuid?.() === 0
const PREFIX = 'cairn-dataloss-'

/* ── staying inside the temp folder ───────────────────────────────────────── */

const isUnder = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`)

/** Throws unless `path` is one of this file's own temp folders. */
function guard(path: string): void {
  const real = realpathSync(path)
  const temp = realpathSync(tmpdir())
  assert.ok(real !== temp && isUnder(real, temp), `${real} is not inside ${temp}`)
  assert.ok(real.includes(PREFIX), `${real} was not made by this file`)
  const never = [realpathSync(homedir()), '/Users', '/Library', '/System', '/Applications']
  for (const dir of never) assert.ok(!isUnder(real, dir), `${real} is under ${dir}`)
}

/** Every delete that is not permanent asks this first: with another
 *  XDG_DATA_HOME the note would go to the trash of whoever runs the tests. */
function guardTrash(): string {
  const data = process.env['XDG_DATA_HOME']
  assert.ok(data, 'XDG_DATA_HOME is not set')
  guard(data)
  return join(data, 'Trash')
}

const DATA_HOME = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)))
process.env['XDG_DATA_HOME'] = DATA_HOME
after(() => rmSync(DATA_HOME, { recursive: true, force: true }))

function moveToOurTrash(abs: string): void {
  guardTrash()
  trashWithMounts(abs, ['/'])
}

/** What a file manager offers to put back: where each thing was, and what a file
 *  holds now. */
function trashed(): { from: string; text: string }[] {
  const trash = guardTrash()
  if (!existsSync(trash)) return []
  return entries(join(trash, 'info')).map((info) => {
    const from = /^Path=(.*)$/m.exec(read(join(trash, 'info', info)))?.[1] ?? ''
    const text = read(join(trash, 'files', info.slice(0, -'.trashinfo'.length)))
    return { from: decodeURIComponent(from), text }
  })
}

/* ── a vault, and a core on it ────────────────────────────────────────────── */

const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text))
const read = (abs: string): string => readFileSync(abs, 'utf8')
const entries = (dir: string): string[] => readdirSync(dir).sort()
const diskMtime = (abs: string): number => mtimeMs(statSync(abs, { bigint: true }))

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
}

/** Our own working files, which nobody may ever find in their vault. */
function leftovers(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((path) => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    return parseTempPid(name) !== undefined || parseRenameTmp(name) !== undefined
  })
}

class Session {
  readonly events: { event: string; payload: unknown }[] = []
  readonly core: Core
  #markers = 0

  constructor(prefsPath: string | null) {
    this.core = new Core(
      {
        emit: (event, payload) => this.events.push({ event, payload }),
        trash: moveToOurTrash,
        setLoading: () => {},
        probeDir: () => Promise.resolve('unknown'),
        mayStartPrograms: () => true,
      },
      prefsPath
    )
  }

  get info(): VaultInfo {
    const now = this.core.currentVault()
    assert.equal(now.state, 'open')
    return now.info
  }

  /** What the page is told about its open note. */
  get outsideChanges(): { path: string; mtimeMs: number; size: number }[] {
    return this.payloads('nc://note-external-change') as { path: string; mtimeMs: number; size: number }[]
  }

  payloads(event: string): unknown[] {
    return this.events.filter((e) => e.event === event).map((e) => e.payload)
  }

  /** Opens a note as the page does, which also makes it the open one. */
  read(rel: string): PageNote {
    return decodeNote(this.core.readNote(rel, true))
  }

  /** An autosave, or the flush on blur, on delete and on quit. They never
   *  create. A null base is "Keep mine". */
  save(rel: string, text: string | Uint8Array, baseMtimeMs: number | null, flags = 0): WriteReceipt {
    const body = typeof text === 'string' ? bytes(text) : text
    return this.core.writeNote({ rel, flags, baseMtimeMs, create: false }, body)
  }

  saveAs(rel: string, text: string): WriteReceipt {
    return this.core.writeNote({ rel, flags: 0, baseMtimeMs: null, create: true }, bytes(text))
  }

  /** Read and written straight back, with nothing typed. */
  roundTrip(rel: string): void {
    const note = this.read(rel)
    this.save(rel, note.text, note.mtimeMs, note.flags)
  }

  has(rel: string): boolean {
    try {
      this.core.readNote(rel, false)
      return true
    } catch (e) {
      if (e instanceof VaultError && e.kind === 'notFound') return false
      throw e
    }
  }

  async until(what: string, done: () => boolean): Promise<void> {
    const end = performance.now() + 10_000
    while (!done()) {
      if (performance.now() > end) assert.fail(`${what}: ${JSON.stringify(this.events)}`)
      await sleep(5)
    }
  }

  /** Until every change made so far has been dealt with: the system reports them
   *  in order, so a file made now is noticed last. Twice, because the first one
   *  can be found by a re-read that an older change caused. */
  async settled(): Promise<void> {
    for (let i = 0; i < 2; i++) {
      const marker = `marker-${++this.#markers}.md`
      const abs = join(this.info.root, marker)
      writeFileSync(abs, '')
      await this.until(`${marker} was never noticed`, () => this.has(marker))
      unlinkSync(abs)
    }
  }
}

class Fixture {
  /** Beside the vault, for whatever must not be in it. */
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)))
  readonly root = join(this.dir, 'vault')
  readonly #sessions: Session[] = []

  constructor(t: TestContext) {
    guard(this.dir)
    t.after(async () => {
      for (const s of this.#sessions) await s.core.dispose()
      rmSync(this.dir, { recursive: true, force: true })
    })
    mkdirSync(join(this.root, 'Notes'), { recursive: true })
    mkdirSync(join(this.root, 'A/B'), { recursive: true })
    writeFileSync(this.abs('Misc.md'), 'before\n')
    writeFileSync(this.abs('Notes/Deep.md'), 'deep\n')
    writeFileSync(this.abs('A/B/n.md'), 'nested\n')
    rmSync(guardTrash(), { recursive: true, force: true })
  }

  abs(rel: string): string {
    return join(this.root, rel)
  }

  open(path = this.root, prefsPath: string | null = null): Session {
    const s = new Session(prefsPath)
    this.#sessions.push(s)
    s.core.openVault(path)
    return s
  }
}

/** The error as the page gets it. */
function refusal(op: () => unknown): VaultErrorWire {
  try {
    op()
  } catch (e) {
    assert.ok(e instanceof VaultError, `not a VaultError: ${String(e)}`)
    return e.wire
  }
  assert.fail('it was not refused')
}

function assertRefused(kind: VaultErrorWire['kind'], op: () => unknown, why?: string): void {
  assert.equal(refusal(op).kind, kind, why)
}

/** Runs `run` while nothing can be added to `dir` or taken from it. */
async function whileReadOnly<T>(dir: string, run: () => T | Promise<T>): Promise<T> {
  chmodSync(dir, 0o555)
  try {
    return await run()
  } finally {
    chmodSync(dir, 0o755)
  }
}

/* ── the other programs ───────────────────────────────────────────────────── */

const sh = (script: string, ...args: string[]): void => {
  execFileSync('/bin/sh', ['-c', script, 'sh', ...args])
}

/** An edit by another program. It gets another time than the last write, in the
 *  milliseconds that the conflict check compares: file times come from a clock
 *  that can stand still for 10 ms. */
function outsideWrite(abs: string, text: string): void {
  const before = diskMtime(abs)
  do sh('printf %s "$2" > "$1"', abs, text)
  while (diskMtime(abs) === before)
}

const src = (name: string): string => JSON.stringify(new URL(`../src/${name}.ts`, import.meta.url).href)

function script(f: Fixture, name: string, body: string): string {
  const path = join(f.dir, name)
  writeFileSync(path, body)
  return path
}

/* ── the core in its own thread ───────────────────────────────────────────── */

/** The main process's half, for what depends on the order of calls. There is one
 *  core per process, so the tests that use it share this one. */
const quits: number[] = []
const closeEvents: unknown[] = []
let trashRequests = 0
client.start(
  (event, payload) => {
    if (event === 'nc://flush-and-close') closeEvents.push(payload)
  },
  (code) => quits.push(code),
  null,
  {
    /* Only asked on macOS. */
    trashItem: async (abs) => {
      trashRequests += 1
      moveToOurTrash(abs)
    },
  }
)

const VAULT_ERROR = 'cairn.VaultError:'

/** A refusal as it leaves the main process. */
async function refusedCall(call: Promise<unknown>): Promise<VaultErrorWire> {
  let message: string
  try {
    await call
  } catch (e) {
    message = e instanceof Error ? e.message : String(e)
    assert.ok(message.startsWith(VAULT_ERROR), message)
    return JSON.parse(message.slice(VAULT_ERROR.length)) as VaultErrorWire
  }
  assert.fail('it was not refused')
}

/** The time the page holds for a note it has just opened. */
async function openedAt(rel: string): Promise<number> {
  return decodeNote((await client.readNote(rel, true)) as Uint8Array).mtimeMs
}

/* ══ the fences of this file ══ */

test('the fixtures are refused anywhere but in the temp folder', (t) => {
  const f = new Fixture(t)
  guard(f.root)
  for (const path of [homedir(), join(homedir(), 'Documents'), tmpdir(), '/', REPO]) {
    if (existsSync(path)) assert.throws(() => guard(path), assert.AssertionError, path)
  }
})

test('nothing goes to the trash while the trash is not ours', (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const home = homedir()
  try {
    process.env['XDG_DATA_HOME'] = join(home, '.local/share')
    assert.throws(guardTrash)
    /* Should the fence be broken, the note must still not leave the fixture. */
    process.env['HOME'] = f.dir
    for (const elsewhere of [undefined, '', tmpdir()]) {
      if (elsewhere === undefined) delete process.env['XDG_DATA_HOME']
      else process.env['XDG_DATA_HOME'] = elsewhere
      assertRefused('trashUnavailable', () => s.core.deleteEntry('Notes/Deep.md', false))
      assert.equal(read(f.abs('Notes/Deep.md')), 'deep\n')
    }
  } finally {
    process.env['XDG_DATA_HOME'] = DATA_HOME
    process.env['HOME'] = home
  }
  assert.equal(guardTrash(), join(DATA_HOME, 'Trash'))
})

/* ══ case 1: killed in the middle of a save ══ */

/** On macOS a save starts `cp` with paths, and that goes on for a moment when the core
 *  is killed. It can make the temporary file anew after the sweep; the next open takes
 *  it. Here there is no next one. */
async function orphansEnded(dir: string): Promise<void> {
  if (process.platform !== 'darwin') return
  while (spawnSync('pgrep', ['-f', `/bin/cp .*${basename(dir)}`]).status === 0) await sleep(5)
}

test('killed at any moment, the note is whole and the next open cleans up', async (t) => {
  const text = Buffer.from('NEW '.repeat(1024 * 1024))
  let wrote = 0
  let debris = 0
  for (let round = 0; round < 8; round++) {
    const f = new Fixture(t)
    const writer = script(
      f,
      'writer.mjs',
      `import { writeSync } from 'node:fs'
       import { seams } from ${src('atomic-write')}
       import { Core } from ${src('core')}
       const core = new Core({ emit() {}, trash() {}, setLoading() {}, mayStartPrograms: () => true }, null)
       core.openVault(process.argv[2])
       const text = Buffer.from('NEW '.repeat(1024 * 1024))
       /* One round is sure to end between the new file and the rename. */
       if (process.argv[3] === '0') seams.beforeRecheck = () => process.kill(process.pid, 'SIGKILL')
       writeSync(1, 'ready')
       for (let i = 0; i < 1000; i++) {
         core.writeNote({ rel: 'Misc.md', flags: 0, baseMtimeMs: null, create: false }, text)
       }
       process.exit(1)`
    )
    const child = spawn(process.execPath, [writer, f.root, String(round)], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const ended = new Promise<string | null>((done) => child.once('exit', (_, signal) => done(signal)))
    await Promise.race([new Promise((ready) => child.stdout.once('data', ready)), ended])
    /* The first save, and the middle of many, are different moments. */
    if (round > 0) {
      await sleep(round * 7)
      child.kill('SIGKILL')
    }
    assert.equal(await ended, 'SIGKILL', 'the writer ended by itself')
    await orphansEnded(f.root)

    const now = readFileSync(f.abs('Misc.md'))
    const isNew = now.equals(text)
    assert.ok(isNew || now.toString() === 'before\n', `round ${round}: torn, ${now.length} bytes`)
    if (isNew) wrote += 1
    if (leftovers(f.root).length > 0) debris += 1

    const s = f.open()
    assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'], `round ${round}`)
    assert.ok(s.read('Misc.md').text === now.toString(), 'the note does not open as it is on the disk')
  }
  assert.ok(wrote > 0, 'no save finished, so nothing was killed among saves')
  assert.ok(debris > 0, 'no kill left a file behind, so there was nothing to clean up')
  t.diagnostic(`8 kills: ${wrote} after a finished save, ${debris} with a file left behind`)
})

test('opening a vault deletes what a dead process left, and nothing else', (t) => {
  const f = new Fixture(t)
  const { pid: dead } = spawnSync('/bin/sh', ['-c', ':'])
  const left = f.abs(`Notes/.Deep.md.tmp-${dead}-0`)
  const live = f.abs(`Notes/.Deep.md.tmp-${process.pid}-1`)
  const theirs = f.abs('.hidden.tmp-notes')
  writeFileSync(left, 'half a note')
  writeFileSync(live, 'another window is writing this')
  writeFileSync(theirs, "the user's own file")
  /* The middle of a case-only rename: the only copy of that note. */
  writeFileSync(f.abs(`.Renamed.md.rn-${dead}-0`), 'the only copy\n')

  const s = f.open()
  assert.ok(!existsSync(left), 'the leftover is still there')
  assert.ok(existsSync(live), 'the file of a running program was deleted')
  assert.equal(read(theirs), "the user's own file")
  assert.equal(s.read('Renamed.md').text, 'the only copy\n')
})

/* ══ case 2: quit with unsaved text ══ */

test('text saved on quit is on the disk when the app is gone', (t) => {
  const f = new Fixture(t)
  const app = script(
    f,
    'app.mjs',
    `import * as core from ${src('client')}
     const [, , root, statePath] = process.argv
     core.start(
       async (event) => {
         if (event !== 'nc://flush-and-close') return
         await core.writeNote('Misc.md', new TextEncoder().encode('typed but not yet saved\\n'), 0, null, false)
         await core.confirmClose(true, null)
       },
       (code) => process.exit(code),
       statePath
     )
     await core.openVault(root)
     await core.saveUiState({ sidebarW: 333 })
     if (!core.beginClose()) process.exit(9)`
  )
  const state = join(f.dir, 'state.json')
  execFileSync(process.execPath, [app, f.root, state])
  assert.equal(read(f.abs('Misc.md')), 'typed but not yet saved\n')
  assert.equal((JSON.parse(read(state)) as { sidebar_w: number }).sidebar_w, 333)
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])
})

test('a save that cannot reach the disk is refused, and leaves everything as it was', async (t) => {
  if (IS_ROOT) return t.skip('root can write anywhere')
  const f = new Fixture(t)
  const s = f.open()
  const { mtimeMs: base } = s.read('Notes/Deep.md')
  await whileReadOnly(f.abs('Notes'), () => {
    for (const b of [base, null]) {
      const wire = refusal(() => s.save('Notes/Deep.md', 'typed\n', b))
      assert.equal(wire.kind, 'io')
      assert.equal(wire.kind === 'io' && wire.code, 13)
    }
  })
  assert.equal(read(f.abs('Notes/Deep.md')), 'deep\n')
  assert.deepEqual(entries(f.abs('Notes')), ['Deep.md'])
  s.save('Notes/Deep.md', 'typed\n', base)
  assert.equal(read(f.abs('Notes/Deep.md')), 'typed\n', 'the text could not be saved afterwards')
})

test('a refused save on quit keeps the app open, and the text can still be saved', async (t) => {
  if (IS_ROOT) return t.skip('root can write anywhere')
  const f = new Fixture(t)
  await client.openVault(f.root)
  const base = await openedAt('Notes/Deep.md')
  const typed = bytes('typed\n')

  closeEvents.length = 0
  assert.equal(client.beginClose(), true, 'the window closed without asking the page')
  assert.deepEqual(closeEvents, [{ deadlineMs: 2_000 }])
  const wire = await whileReadOnly(f.abs('Notes'), () =>
    refusedCall(client.writeNote('Notes/Deep.md', typed, 0, base, false))
  )
  assert.equal(wire.kind, 'io')
  await client.confirmClose(false, wire.kind)

  assert.deepEqual(quits, [])
  await client.writeNote('Notes/Deep.md', typed, 0, base, false)
  assert.equal(read(f.abs('Notes/Deep.md')), 'typed\n')
  assert.equal(client.beginClose(), true, 'the next close would not ask the page')
  await client.confirmClose(false, 'the test is over')
  assert.deepEqual(quits, [])
})

/* ══ case 3: the open note is deleted while it has unsaved text ══ */

test('a late autosave never brings a deleted note back', async (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const opened = s.read('Misc.md')
  assert.equal(opened.text, 'before\n')
  assert.equal(s.info.lastNote, 'Misc.md')

  s.core.deleteEntry('Misc.md', true)
  assert.equal(s.info.lastNote, null, 'the deleted note is still the open one')

  const late = (when: string): void => {
    for (const base of [opened.mtimeMs, null]) {
      const wire = refusal(() => s.save('Misc.md', 'typed\n', base))
      assert.deepEqual(wire, { kind: 'notFound', path: 'Misc.md' }, when)
    }
    assert.deepEqual(entries(f.root), ['A', 'Notes'], `the note came back ${when}`)
  }
  late('right after the delete')
  await s.settled()
  late('after the watcher has seen it')
  s.core.rescanAll()
  late('after a refresh')

  /* The same call with the create bit does make the file, so it is that bit, and
   * not a mistake in this test, that kept it away. */
  s.saveAs('Misc.md', 'typed\n')
  assert.equal(read(f.abs('Misc.md')), 'typed\n')
})

test('a note another program deleted does not come back, before or after that is noticed', async (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const { mtimeMs: base } = s.read('Misc.md')
  sh('rm "$1"', f.abs('Misc.md'))
  /* The tree still lists it here, so only the look at the disk can refuse. */
  for (const b of [base, null]) assertRefused('notFound', () => s.save('Misc.md', 'typed\n', b))
  await s.settled()
  for (const b of [base, null]) assertRefused('notFound', () => s.save('Misc.md', 'typed\n', b))
  assert.deepEqual(entries(f.root), ['A', 'Notes'])
})

test('the page asks for a new file in exactly one place: Save As', () => {
  const places: string[] = []
  for (const file of entries(join(REPO, 'src'))) {
    /* The wrapper passes the flag on; it never chooses it. */
    if (!file.endsWith('.ts') || file.endsWith('.d.ts') || file === 'ipc.ts') continue
    const tree = ts.createSourceFile(file, read(join(REPO, 'src', file)), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee
        const create = node.arguments.at(-1)
        if (name.getText() === 'writeNote' && create?.kind !== ts.SyntaxKind.FalseKeyword) {
          let at: ts.Node | undefined = node
          while (at !== undefined && !ts.isFunctionDeclaration(at)) at = at.parent
          places.push(`${file} ${at?.name?.text} ${create?.getText()}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }
  assert.deepEqual(places, ['editor.ts doSaveAs true'])
})

/** Until a save is at work in `dir`; `false` if it was over too soon to see. */
function sawSaveAtWork(dir: string, note: string, newSize: number): boolean {
  const end = performance.now() + 5_000
  while (!readdirSync(dir).some((name) => parseTempPid(name) !== undefined)) {
    if (statSync(join(dir, note)).size === newSize) return false
    assert.ok(performance.now() < end, 'the save never started')
  }
  return true
}

test('a delete during a save waits for it, and the note stays deleted', async (t) => {
  const f = new Fixture(t)
  const rounds = [0, 1, 2, 3, 4, 5, 6, 7, 8]
  for (const n of rounds) writeFileSync(f.abs(`n${n}.md`), 'before\n')
  await client.openVault(f.root)
  /* Large, so that writing it takes a while. */
  const body = new Uint8Array(6 * 1024 * 1024).fill(0x78)
  let during = 0
  for (const n of rounds) {
    const rel = `n${n}.md`
    const base = await openedAt(rel)
    const saved = client.writeNote(rel, body, 0, base, false)
    if (sawSaveAtWork(f.root, rel, body.length)) during += 1
    /* In the last rounds the page waits for its save first, as it should. */
    if (n >= 6) await saved
    const deleted = client.deleteEntry(rel, true)
    const [receipt] = await Promise.all([saved, deleted])
    assert.equal((receipt as WriteReceipt).size, body.length, 'the save was not finished')
    assert.ok(!existsSync(f.abs(rel)), `round ${n}: the save brought the note back`)
    assert.deepEqual(leftovers(f.root), [])
  }
  assert.ok(during > 0, 'no delete was asked for during a save')
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])
})

/* How a title is typed while an autosave runs. */
test('a rename during a save waits for it, and takes the newest text along', async (t) => {
  const f = new Fixture(t)
  const rounds = [0, 1, 2, 3, 4, 5]
  for (const n of rounds) writeFileSync(f.abs(`n${n}.md`), 'before\n')
  await client.openVault(f.root)
  const body = Buffer.alloc(6 * 1024 * 1024, 'x')
  let during = 0
  for (const n of rounds) {
    const [from, to] = [`n${n}.md`, `My title ${n}.md`]
    const saved = client.writeNote(from, body, 0, await openedAt(from), false)
    if (sawSaveAtWork(f.root, from, body.length)) during += 1
    const renamed = client.renameEntry(from, `My title ${n}`)
    const [, { path }] = (await Promise.all([saved, renamed])) as [WriteReceipt, RenameResult]
    assert.equal(path, to)
    assert.ok(!existsSync(f.abs(from)), `round ${n}: the save brought the old name back`)
    assert.ok(readFileSync(f.abs(to)).equals(body), `round ${n}: not the newest text`)
    assert.deepEqual(leftovers(f.root), [])
    const now = await client.currentVault()
    assert.equal(now.state === 'open' && now.info.lastNote, to)
  }
  assert.ok(during > 0, 'no rename was asked for during a save')
})

test('what goes to the trash is what the button said', async (t) => {
  const BEFORE = 'before\n'
  const AFTER = 'before\nedited\n'
  const copiesOf = (f: Fixture, text: string): string[] =>
    [f.dir, DATA_HOME].flatMap(filesUnder).filter((abs) => read(abs) === text)

  await t.test('Cancel: nothing happens', (t) => {
    const f = new Fixture(t)
    const s = f.open()
    const was = diskMtime(f.abs('Misc.md'))
    s.read('Misc.md')
    assert.equal(read(f.abs('Misc.md')), BEFORE)
    assert.equal(diskMtime(f.abs('Misc.md')), was)
    assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])
    assert.deepEqual(trashed(), [])
  })

  await t.test('Delete without saving: the old text, and the new one is nowhere', (t) => {
    const f = new Fixture(t)
    const s = f.open()
    const { mtimeMs: base, flags } = s.read('Misc.md')
    const { ino } = statSync(f.abs('Misc.md'))
    s.core.deleteEntry('Misc.md', false)
    assertRefused('notFound', () => s.save('Misc.md', AFTER, base, flags))

    const inTrash = join(guardTrash(), 'files/Misc.md')
    assert.deepEqual(copiesOf(f, BEFORE), [inTrash])
    assert.equal(statSync(inTrash).ino, ino, 'it was copied, not moved')
    assert.deepEqual(copiesOf(f, AFTER), [])
    assert.deepEqual(entries(f.root), ['A', 'Notes'])
  })

  await t.test('Save and delete: the new text', (t) => {
    const f = new Fixture(t)
    const s = f.open()
    const { mtimeMs: base } = s.read('Misc.md')
    assert.ok(s.save('Misc.md', AFTER, base).mtimeMs >= base)
    const { ino } = statSync(f.abs('Misc.md'))
    s.core.deleteEntry('Misc.md', false)
    const inTrash = join(guardTrash(), 'files/Misc.md')
    assert.deepEqual(copiesOf(f, AFTER), [inTrash])
    assert.equal(statSync(inTrash).ino, ino, 'it was copied, not moved')
    assert.deepEqual(copiesOf(f, BEFORE), [])
    assert.deepEqual(entries(f.root), ['A', 'Notes'])
  })

  await t.test('Save and delete, but the save is refused: the note stays', async (t) => {
    if (IS_ROOT) return t.skip('root can write anywhere')
    const f = new Fixture(t)
    const s = f.open()
    const { mtimeMs: base } = s.read('Misc.md')
    await whileReadOnly(f.root, () => assertRefused('io', () => s.save('Misc.md', AFTER, base)))
    assert.deepEqual(copiesOf(f, BEFORE), [f.abs('Misc.md')])
    assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])
    assert.deepEqual(trashed(), [])
  })
})

test('a refused trash keeps the note, and an accepted one holds it', async (t) => {
  if (IS_ROOT) return t.skip('root can write anywhere')
  const f = new Fixture(t)
  await client.openVault(f.root)
  const { ino, mtimeMs: time } = statSync(f.abs('Notes/Deep.md'))
  trashRequests = 0

  const wire = await whileReadOnly(f.abs('Notes'), () =>
    refusedCall(client.deleteEntry('Notes/Deep.md', false))
  )
  assert.equal(wire.kind, 'trashUnavailable')
  assert.equal(wire.kind === 'trashUnavailable' && wire.path, 'Notes/Deep.md')
  const kept = statSync(f.abs('Notes/Deep.md'))
  assert.deepEqual([kept.ino, kept.mtimeMs], [ino, time])
  assert.equal(read(f.abs('Notes/Deep.md')), 'deep\n')
  assert.deepEqual(trashed(), [])

  /* It is still in the tree, so it still opens and saves. */
  await client.writeNote('Notes/Deep.md', bytes('deeper\n'), 0, await openedAt('Notes/Deep.md'), false)
  await client.deleteEntry('Notes/Deep.md', false)
  assert.deepEqual(entries(f.abs('Notes')), [])
  await client.deleteEntry('A', true)
  assert.deepEqual(trashed(), [{ from: f.abs('Notes/Deep.md'), text: 'deeper\n' }])
  assert.equal(trashRequests, process.platform === 'darwin' ? 2 : 0)
})

test('a refused trash leaves nothing in the trash either', async (t) => {
  if (IS_ROOT) return t.skip('root can write anywhere')
  const f = new Fixture(t)
  const s = f.open()
  await whileReadOnly(f.abs('Notes'), () =>
    assertRefused('trashUnavailable', () => s.core.deleteEntry('Notes/Deep.md', false))
  )
  assert.deepEqual(filesUnder(guardTrash()), [])
})

/* On macOS the core's thread sleeps until the main process has moved the note.
 * Everything around that is the same on Linux, so the child only has to believe
 * that it runs on macOS. */
test('on macOS too, a refused trash keeps the note and a late save does not bring it back', (t) => {
  const f = new Fixture(t)
  const mac = script(f, 'mac.mjs', `Object.defineProperty(process, 'platform', { value: 'darwin' })`)
  const app = script(
    f,
    'app.mjs',
    `import { existsSync, readFileSync, renameSync } from 'node:fs'
     import { setTimeout as sleep } from 'node:timers/promises'
     import * as core from ${src('client')}
     const [, , root, inTrash] = process.argv
     const note = root + '/Misc.md'
     let trashItem
     const wire = (call) => call.then(
       () => 'done',
       (e) => JSON.parse(e.message.slice(${VAULT_ERROR.length}))
     )
     const save = () => core.writeNote('Misc.md', new TextEncoder().encode('typed\\n'), 0, null, false)
     core.start(() => {}, () => {}, null, { trashItem: (abs) => trashItem(abs) })
     await core.openVault(root)

     trashItem = async () => { throw new Error('the disk is full') }
     const refused = await wire(core.deleteEntry('Misc.md', false))
     const kept = readFileSync(note, 'utf8')

     let asked
     trashItem = async (abs) => {
       asked = abs
       await sleep(50)
       renameSync(abs, inTrash)
     }
     const [deleted, late] = await Promise.all([wire(core.deleteEntry('Misc.md', false)), wire(save())])
     console.log(JSON.stringify({ refused, kept, asked, deleted, late, back: existsSync(note) }))
     process.exit(0)`
  )
  const inTrash = join(f.dir, 'trashed.md')
  const out = execFileSync(process.execPath, ['--import', mac, app, f.root, inTrash], {
    encoding: 'utf8',
  })
  assert.deepEqual(JSON.parse(out), {
    refused: { kind: 'trashUnavailable', path: 'Misc.md', message: 'the disk is full' },
    kept: 'before\n',
    asked: f.abs('Misc.md'),
    deleted: 'done',
    late: { kind: 'notFound', path: 'Misc.md' },
    back: false,
  })
  assert.equal(read(inTrash), 'before\n')
})

/* ══ cases 4 to 6: the open note is renamed, moved, or its folder is deleted ══ */

test('a renamed or moved open note still hears of outside edits, once each', async (t) => {
  const f = new Fixture(t)
  const s = f.open()
  s.read('Misc.md')
  const steps: [() => { path: string }, string][] = [
    [() => s.core.renameEntry('Misc.md', 'Renamed'), 'Renamed.md'],
    [() => s.core.moveEntry('Renamed.md', 'A/B'), 'A/B/Renamed.md'],
    [() => (s.core.renameEntry('A', 'Archive'), { path: 'Archive/B/Renamed.md' }), 'Archive/B/Renamed.md'],
  ]
  for (const [change, rel] of steps) {
    assert.equal(change().path, rel)
    assert.equal(s.info.lastNote, rel)
    await s.settled()
    assert.deepEqual(s.outsideChanges, [], 'our own rename was reported as an outside edit')

    outsideWrite(f.abs(rel), `edited at ${rel}\n`)
    await s.until('the edit was never reported', () => s.outsideChanges.length > 0)
    await s.settled()
    const { size } = statSync(f.abs(rel))
    assert.deepEqual(s.outsideChanges, [{ path: rel, mtimeMs: diskMtime(f.abs(rel)), size }])
    s.events.length = 0
  }
})

test('after an outside rename neither name is written, and Save As is the way out', async (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const { mtimeMs: base } = s.read('Misc.md')
  sh('mv "$1" "$2"', f.abs('Misc.md'), f.abs('Other.md'))

  const nothingIsWritten = (): void => {
    for (const b of [base, null]) assertRefused('notFound', () => s.save('Misc.md', 'dirty\n', b))
    const wire = refusal(() => s.saveAs('Other.md', 'dirty\n'))
    assert.deepEqual(wire, { kind: 'alreadyExists', path: 'Other.md' })
    assert.deepEqual(entries(f.root), ['A', 'Notes', 'Other.md'])
    assert.equal(read(f.abs('Other.md')), 'before\n')
  }
  nothingIsWritten()
  await s.settled()
  assert.ok(s.has('Other.md') && !s.has('Misc.md'), 'the rename was not noticed')
  nothingIsWritten()

  assert.equal(s.saveAs('Rescued.md', 'dirty\n').size, 6)
  assert.equal(read(f.abs('Rescued.md')), 'dirty\n')
  assert.equal(s.info.lastNote, 'Rescued.md')
  assert.deepEqual(entries(f.root), ['A', 'Notes', 'Other.md', 'Rescued.md'])
})

test('with the folder of the open note deleted, nothing under it comes back', async (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const { mtimeMs: base, flags } = s.read('A/B/n.md')
  s.core.deleteEntry('A', true)
  assert.equal(s.info.lastNote, null)
  for (const settle of [() => {}, () => s.settled()]) {
    await settle()
    for (const b of [base, null]) {
      assertRefused('notFound', () => s.save('A/B/n.md', 'typed\n', b, flags))
    }
    /* Not even Save As makes the folder again. */
    assertRefused('notFound', () => s.saveAs('A/B/n.md', 'typed\n'))
  }
  assert.deepEqual(entries(f.root), ['Misc.md', 'Notes'])
})

test('no command can rename, move or delete the vault itself', (t) => {
  const f = new Fixture(t)
  const s = f.open()
  for (const change of [
    () => s.core.deleteEntry('', true),
    () => s.core.deleteEntry('', false),
    () => s.core.renameEntry('', 'Elsewhere'),
    () => s.core.moveEntry('', 'A'),
  ]) {
    assertRefused('invalidPath', change)
  }
  assert.deepEqual(entries(f.dir), ['vault'])
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])
  assert.deepEqual(trashed(), [])
})

/* ══ case 7: another program edits the same note ══ */

test('an outside edit is never overwritten without asking', (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const { mtimeMs: base } = s.read('Misc.md')
  outsideWrite(f.abs('Misc.md'), 'written by Obsidian\n')
  const disk = diskMtime(f.abs('Misc.md'))
  assert.notEqual(disk, base)

  /* Refused again and again: the check does not wear off. */
  for (let i = 0; i < 3; i++) {
    const wire = refusal(() => s.save('Misc.md', 'typed in Cairn\n', base))
    assert.deepEqual(wire, { kind: 'conflict', path: 'Misc.md', diskMtimeMs: disk })
  }
  assert.equal(read(f.abs('Misc.md')), 'written by Obsidian\n')
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])

  /* "Keep mine", which somebody has to click. */
  assert.equal(s.save('Misc.md', 'typed in Cairn\n', null).size, 15)
  assert.equal(read(f.abs('Misc.md')), 'typed in Cairn\n')
})

test('an outside edit or delete in the middle of a save is not undone by it', (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const abs = f.abs('Misc.md')
  const { mtimeMs: base } = s.read('Misc.md')
  t.after(() => {
    saveSeams.beforeRecheck = undefined
  })
  saveSeams.beforeRecheck = () => outsideWrite(abs, 'written by Obsidian\n')
  assertRefused('conflict', () => s.save('Misc.md', 'typed in Cairn\n', base))
  assert.equal(read(abs), 'written by Obsidian\n')
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])

  saveSeams.beforeRecheck = () => sh('rm "$1"', abs)
  assertRefused('notFound', () => s.save('Misc.md', 'typed in Cairn\n', null))
  assert.deepEqual(entries(f.root), ['A', 'Notes'])
})

test('our own saves are not reported as outside edits, and a real one is', async (t) => {
  const f = new Fixture(t)
  const s = f.open()
  let { mtimeMs: base } = s.read('Misc.md')
  for (let i = 0; i < 5; i++) {
    base = s.save('Misc.md', `save ${i}\n`, base).mtimeMs
    await sleep(60)
  }
  await s.settled()
  assert.deepEqual(s.outsideChanges, [])
  outsideWrite(f.abs('Misc.md'), 'and now somebody else\n')
  await s.until('the outside edit was never reported', () => s.outsideChanges.length > 0)
})

test('of two saves with the same base sent at once, only one lands', async (t) => {
  const f = new Fixture(t)
  await client.openVault(f.root)
  const abs = f.abs('Misc.md')
  for (let round = 0; round < 100; round++) {
    writeFileSync(abs, `start ${round}\n`)
    /* An old base, as after a stall: the new time can never equal it. */
    utimesSync(abs, 1_700_000_000, 1_700_000_000)
    const base = diskMtime(abs)
    const texts = [`older ${round}\n`, `newer ${round}\n`]
    const [first, second] = await Promise.allSettled(
      texts.map((text) => client.writeNote('Misc.md', bytes(text), 0, base, false))
    )
    assert.ok(first?.status === 'fulfilled' && second?.status === 'rejected', `round ${round}`)
    assert.equal(read(abs), texts[0], `round ${round}`)
    const disk = { mtimeMs: diskMtime(abs), size: statSync(abs).size }
    assert.deepEqual(first.value, disk, `round ${round}: the receipt is not the disk`)
    const wire = await refusedCall(Promise.reject(second.reason))
    assert.deepEqual(wire, { kind: 'conflict', path: 'Misc.md', diskMtimeMs: disk.mtimeMs })
  }
  assert.deepEqual(leftovers(f.root), [])
})

/* ══ case 8: the vault goes away ══ */

test('a vault that vanished is reported, and nothing is written where it was', async (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const { mtimeMs: base } = s.read('Misc.md')
  rmSync(f.root, { recursive: true })

  const every = (): VaultErrorWire['kind'][] =>
    [
      () => s.save('Misc.md', 'late\n', base),
      () => s.save('Misc.md', 'late\n', null),
      () => s.saveAs('Rescued.md', 'late\n'),
      () => s.core.createNote('', null),
      () => s.core.createFolder('', null),
    ].map((write) => refusal(write).kind)
  /* The watcher has not looked yet. */
  assert.deepEqual(every(), ['notFound', 'notFound', 'io', 'notADirectory', 'notADirectory'])

  await s.until('the loss was never reported', () => s.payloads('nc://vault-lost').length > 0)
  assert.deepEqual(s.payloads('nc://vault-lost'), [{ path: f.root }])
  assert.deepEqual(s.core.currentVault(), { state: 'none' })
  assert.deepEqual(new Set(every()), new Set(['notFound']))
  assert.deepEqual(entries(f.dir), [], 'the vault was made again')
})

test('a vault opened through a symlink hears of outside edits and not of its own', async (t) => {
  const f = new Fixture(t)
  const link = join(f.dir, 'link')
  symlinkSync(f.root, link)
  const s = f.open(link)
  /* The system reports changes under the real path. With the other spelling no
   * change would match the open note, and nothing would say so. */
  assert.equal(s.info.root, f.root)
  assert.equal(s.info.watching, true)

  const { mtimeMs: base } = s.read('Misc.md')
  s.save('Misc.md', 'saved through the link\n', base)
  await s.settled()
  assert.equal(s.outsideChanges.length, 0)
  outsideWrite(join(link, 'Misc.md'), 'edited through the link\n')
  await s.until('the watcher is deaf', () => s.outsideChanges.length > 0)
  assert.equal(s.outsideChanges[0]?.path, 'Misc.md')
})

/* ══ cases 14 and 15, and §2.4: the bytes ══ */

test('reading and saving with no edit is byte-identical', (t) => {
  const f = new Fixture(t)
  const BOM = '\ufeff'
  const cases: Record<string, string> = {
    'lf.md': 'plain\nlf\n',
    'crlf.md': 'windows\r\nendings\r\n',
    'bom lf.md': `${BOM}bom then lf\n`,
    'bom crlf.md': `${BOM}bom then\r\ncrlf\r\n`,
    'no last newline.md': 'no newline at eof',
    'empty.md': '',
    'bom only.md': BOM,
    'two boms.md': `${BOM}${BOM}the second one is text\n`,
    'lone cr.md': 'old mac\rendings\rhere',
    'utf8.md': 'héllo — 日本語 🎉\n',
  }
  for (const [name, text] of Object.entries(cases)) writeFileSync(f.abs(name), text)
  const s = f.open()
  for (const [name, text] of Object.entries(cases)) {
    s.roundTrip(name)
    assert.deepEqual(readFileSync(f.abs(name)), Buffer.from(text), name)
  }
  assert.deepEqual(leftovers(f.root), [])
})

/* One flag cannot describe a mixed file. This is the accepted loss: the line
 * endings become the same, and no `\r` disappears. */
test('mixed line endings are unified on CRLF by the first save, and stay so', (t) => {
  const f = new Fixture(t)
  writeFileSync(f.abs('mixed.md'), 'crlf\r\nbare\nboth\r\n\nend')
  const s = f.open()
  for (const time of ['first', 'second']) {
    s.roundTrip('mixed.md')
    assert.equal(read(f.abs('mixed.md')), 'crlf\r\nbare\r\nboth\r\n\r\nend', `the ${time} save`)
  }
})

test('a note that is not UTF-8 is not opened, and its bytes are not touched', (t) => {
  const f = new Fixture(t)
  const raw = Buffer.from('latin-1 caf\xe9 and a lone \xff byte\n', 'latin1')
  writeFileSync(f.abs('latin1.md'), raw)
  const s = f.open()
  s.read('Misc.md')
  assert.deepEqual(refusal(() => s.read('latin1.md')), { kind: 'notUtf8', path: 'latin1.md' })
  assert.deepEqual(readFileSync(f.abs('latin1.md')), raw)
  assert.equal(s.info.lastNote, 'Misc.md', 'a refused note became the open one')
})

test('the 8 MiB limit holds for reading and for what a save would put on the disk', (t) => {
  const f = new Fixture(t)
  const cap = MAX_NOTE_BYTES
  assert.equal(cap, 8 * 1024 * 1024)
  const full = Buffer.alloc(cap, 'x')
  writeFileSync(f.abs('Full.md'), full)
  writeFileSync(f.abs('Over.md'), Buffer.alloc(cap + 1, 'x'))
  const s = f.open()
  assert.equal(s.read('Full.md').text.length, cap)
  const over = (path: string, size: number): VaultErrorWire => ({
    kind: 'tooLarge',
    path,
    bytes: size,
    limit: cap,
  })
  assert.deepEqual(refusal(() => s.read('Over.md')), over('Over.md', cap + 1))

  const save = (body: Uint8Array, flags: number) => () => s.save('Full.md', body, null, flags)
  const y = (size: number, end = ''): Uint8Array =>
    Buffer.concat([Buffer.alloc(size - end.length, 'y'), Buffer.from(end)])
  assert.deepEqual(refusal(save(y(cap + 1), 0)), over('Full.md', cap + 1))
  /* What is put back around the text counts too: a BOM is 3 bytes, and each line
   * ending gets one more. */
  assert.deepEqual(refusal(save(y(cap), FLAG_BOM)), over('Full.md', cap + 3))
  assert.deepEqual(refusal(save(y(cap, '\n\n\n\n'), FLAG_CRLF)), over('Full.md', cap + 4))
  assert.ok(readFileSync(f.abs('Full.md')).equals(full), 'a refused save changed the note')
  assert.deepEqual(leftovers(f.root), [])

  save(y(cap - 3), FLAG_BOM)()
  assert.equal(statSync(f.abs('Full.md')).size, cap)
  assert.equal(s.read('Full.md').text.length, cap - 3, 'a save made a note that does not open')
})

/* ══ cases 10 to 13: names, links and paths ══ */

test('a rename that only changes the case keeps the note, and never merges two', (t) => {
  const f = new Fixture(t)
  writeFileSync(f.abs('Case.md'), 'the first note\n')
  const caseInsensitive = existsSync(f.abs('cASE.md'))
  const s = f.open()
  s.read('Case.md')
  const { ino } = lstatSync(f.abs('Case.md'))

  assert.equal(s.core.renameEntry('Case.md', 'CASE').path, 'CASE.md')
  assert.equal(lstatSync(f.abs('CASE.md')).ino, ino, 'it is another file')
  assert.equal(read(f.abs('CASE.md')), 'the first note\n')
  assert.deepEqual(entries(f.root), ['A', 'CASE.md', 'Misc.md', 'Notes'])
  assert.equal(s.info.lastNote, 'CASE.md')

  writeFileSync(f.abs('Taken.md'), 'the second note\n')
  if (caseInsensitive) {
    assertRefused('alreadyExists', () => s.core.renameEntry('CASE.md', 'tAKEN'))
    assert.equal(read(f.abs('CASE.md')), 'the first note\n')
  } else {
    assert.equal(s.core.renameEntry('CASE.md', 'tAKEN').path, 'tAKEN.md')
    assert.equal(read(f.abs('tAKEN.md')), 'the first note\n')
  }
  assert.equal(read(f.abs('Taken.md')), 'the second note\n')
  /* The tree does not know the second note yet. The disk decides. */
  const mine = caseInsensitive ? 'CASE.md' : 'tAKEN.md'
  assertRefused('alreadyExists', () => s.core.renameEntry(mine, 'Taken'))
  assert.equal(read(f.abs(mine)), 'the first note\n')
  assert.equal(read(f.abs('Taken.md')), 'the second note\n')
})

test('a name the app would never make still opens, saves, renames and deletes', (t) => {
  const f = new Fixture(t)
  const folders = ['Archive ', 'v1.', 'star*', 'pipe|', 'quote"']
  for (const name of folders) {
    mkdirSync(f.abs(name))
    writeFileSync(f.abs(`${name}/inside.md`), 'inside\n')
  }
  writeFileSync(f.abs('CON.md'), 'awkward\n')
  const s = f.open()
  for (const rel of [...folders.map((name) => `${name}/inside.md`), 'CON.md']) {
    s.save(rel, 'edited\n', s.read(rel).mtimeMs)
    assert.equal(read(f.abs(rel)), 'edited\n')
    const renamed = s.core.renameEntry(rel, 'fine').path
    assert.equal(s.read(renamed).text, 'edited\n')
    s.core.deleteEntry(renamed, true)
    assert.ok(!existsSync(f.abs(renamed)))
  }
})

test('the app never makes a name that Windows cannot hold', (t) => {
  const f = new Fixture(t)
  const s = f.open()
  const bad = ['CON', 'Archive ', 'v1.', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a<b', 'a|b', '..', '.']
  for (const name of bad) {
    assertRefused('invalidName', () => s.core.createNote('', name), name)
    assertRefused('invalidName', () => s.core.createFolder('', name), name)
    assertRefused('invalidName', () => s.core.renameEntry('Misc.md', name), name)
    assertRefused('invalidName', () => s.core.renameEntry('A', name), name)
  }
  for (const rel of ['CON.md', ' lead.md', 'a:b.md', 'Notes/aux.md']) {
    assertRefused('invalidName', () => s.saveAs(rel, 'x'), rel)
  }
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])
  assert.deepEqual(entries(f.abs('Notes')), ['Deep.md'])
})

test('links are not followed, and no command reaches a file outside the vault', (t) => {
  const f = new Fixture(t)
  const outside = join(f.dir, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret.md'), 'not in the vault\n')
  writeFileSync(join(outside, 'book.epub'), 'PK')
  symlinkSync('..', f.abs('loop'))
  symlinkSync(f.root, f.abs('self'))
  symlinkSync(outside, f.abs('escape'))
  symlinkSync('../../outside/secret.md', f.abs('Notes/link.md'))

  const s = f.open()
  assert.deepEqual([s.info.nNotes, s.info.nDirs], [3, 3], 'the walk went through a link')

  const everyCommand = (path: string): (() => unknown)[] => [
    () => s.read(path),
    () => s.core.readFile(path, 10),
    () => s.core.readEpub(path),
    () => s.save(path, 'typed\n', null),
    () => s.saveAs(`${path}/new.md`, 'typed\n'),
    () => s.core.createNote(path, 'new'),
    () => s.core.createFolder(path, 'new'),
    () => s.core.importEpub(join(outside, 'book.epub'), path),
    () => s.core.renameEntry(path, 'new'),
    () => s.core.moveEntry(path, 'A'),
    () => s.core.moveEntry('Misc.md', path),
    () => s.core.deleteEntry(path, true),
    () => s.core.deleteEntry(path, false),
  ]
  const kinds = (path: string): string[] => [
    ...new Set(everyCommand(path).map((command) => refusal(command).kind)),
  ]
  for (const path of ['loop', 'self', 'self/Misc.md', 'escape', 'escape/secret.md', 'Notes/link.md']) {
    assert.deepEqual(kinds(path), ['notFound'], path)
  }
  const secret = join(outside, 'secret.md')
  for (const path of [
    '../outside/secret.md',
    secret,
    'loop/../../outside/secret.md',
    'Notes/../../outside/secret.md',
    '..',
    'a/../..',
  ]) {
    assert.deepEqual(kinds(path), ['invalidPath'], path)
  }
  /* A name is not a way out either, and a link holds its own name. */
  assertRefused('invalidName', () => s.core.createNote('', '../new'))
  assertRefused('invalidName', () => s.core.renameEntry('Misc.md', '../new.md'))
  assertRefused('alreadyExists', () => s.saveAs('Notes/link.md', 'typed\n'))

  assert.deepEqual(entries(f.dir), ['outside', 'vault'])
  assert.deepEqual(entries(outside), ['book.epub', 'secret.md'])
  assert.equal(read(secret), 'not in the vault\n')
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes', 'escape', 'loop', 'self'])
  assert.deepEqual(trashed(), [])
})

/* ══ case 16: a vault that cannot be watched ══ */

test('a vault that cannot be watched says so, still works, and Refresh catches up', async (t) => {
  const f = new Fixture(t)
  const watch = watchSeams.watch
  t.after(() => {
    watchSeams.watch = watch
  })
  watchSeams.watch = () => {
    throw Object.assign(new Error('no more watches'), { code: 'ENOSPC' })
  }
  const s = f.open()
  assert.equal(s.info.watching, false, 'the page thinks the tree is live')
  const [degraded] = s.payloads('nc://watch-degraded') as { reason: string }[]
  assert.equal(degraded?.reason, 'watch-limit')

  const { mtimeMs: base } = s.read('Misc.md')
  s.save('Misc.md', 'edited with no watcher\n', base)
  assert.equal(read(f.abs('Misc.md')), 'edited with no watcher\n')
  const { path } = s.core.createNote('', 'New')
  s.core.deleteEntry(s.core.renameEntry(path, 'Newer').path, true)
  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes'])

  sh('printf x > "$1"', f.abs('Theirs.md'))
  assert.ok(!s.has('Theirs.md'))
  assert.equal(s.core.rescanAll().watching, false)
  assert.ok(s.has('Theirs.md'))

  watchSeams.watch = watch
  assert.equal(s.core.rescanAll().watching, true)
  outsideWrite(f.abs('Misc.md'), 'edited outside\n')
  await s.until('Refresh did not start the watcher', () => s.outsideChanges.length > 0)
})

/* ══ G8: the vault holds notes and nothing else ══ */

test("a whole session leaves exactly the user's notes", async (t) => {
  const f = new Fixture(t)
  const link = join(f.dir, 'link')
  symlinkSync(f.root, link)
  const config = join(f.dir, 'config')
  mkdirSync(config)
  const statePath = join(config, 'state.json')

  const s = f.open(link, statePath)
  s.core.createFolder('', 'Projects')
  const note = s.core.createNote('Projects', null)
  assert.equal(note.path, 'Projects/Untitled.md')
  s.save(note.path, '# Ideas\n', s.read(note.path).mtimeMs)
  s.core.renameEntry(note.path, 'Ideas')
  s.core.deleteEntry(s.core.createNote('', 'Scratch').path, true)
  s.core.deleteEntry(s.core.createNote('', 'Scratch').path, false)
  s.core.moveEntry(s.core.createNote('', 'Plan').path, 'Projects')
  outsideWrite(f.abs('Misc.md'), 'and somebody else edited this\n')
  s.core.saveUiState({ lastNote: 'Projects/Ideas.md', scrollTop: 12 })
  await s.settled()
  s.core.flushPrefs()
  await s.core.dispose()

  assert.deepEqual(entries(f.root), ['A', 'Misc.md', 'Notes', 'Projects'])
  assert.deepEqual(entries(f.abs('Projects')), ['Ideas.md', 'Plan.md'])
  assert.equal(read(f.abs('Projects/Ideas.md')), '# Ideas\n')
  assert.deepEqual(leftovers(f.root), [])
  assert.deepEqual(entries(config), ['state.json'])
  const state = JSON.parse(read(statePath)) as { vaults: Record<string, { last_note: string }> }
  assert.equal(state.vaults[f.root]?.last_note, 'Projects/Ideas.md')
})

/* ══ the quit handshake, at both ends (§1.6) ══ */

/* What it does is proved above and in `electron-shell/close-handshake.test.mjs`.
 * Nothing that runs can notice that a link was taken out, so this reads the
 * source of the shell and of the page. */
test('every way to close the window goes through the flush, and the page answers both ways', () => {
  const text = (rel: string): string => read(join(REPO, rel))
  const shell = text('electron-shell/app-main.mjs')
  const commands = text('electron-shell/native.mjs')

  assert.equal(shell.split('core.beginClose()').length - 1, 1, 'one place asks the page')
  assert.ok(shell.includes('if (core.beginClose()) e.preventDefault()'))
  assert.ok(!shell.includes('win.destroy()'), '`destroy` skips the close event, and the flush with it')
  assert.match(shell, /case 'close':\s+win\.close\(\)/, 'the close button has another way out')
  assert.match(shell, /default:/, 'an unknown window action must do nothing')
  assert.match(shell, /trashItem: \(abs\) => shell\.trashItem\(abs\)/)
  assert.match(commands, /confirm_close: .*core\.confirmClose\(ok, reason \?\? null\)/)
  assert.equal(client.CLOSE_DEADLINE_MS, 2_000)

  const calls = [shell, commands].map((source) =>
    [...source.matchAll(/\bcore\.(\w+)\(/g)].map(([, name]) => name ?? '')
  )
  /* With another name for the core, the search would find nothing and pass. */
  assert.ok(calls[0]?.includes('beginClose'), 'no call to the core found in the shell')
  assert.ok(calls[1]?.includes('confirmClose'), 'no call to the core found in the commands')
  const missing = calls.flat().filter((name) => {
    return typeof (client as Record<string, unknown>)[name] !== 'function'
  })
  assert.deepEqual(missing, [], 'the shell calls what the core does not have')

  /* The open note, then the journal, then `state.json`, then yes: the app is gone
   * a moment after that answer. */
  const page = text('src/main.ts')
  const flush = page.split('async function flushAndClose()')[1]?.split('\n}\n')[0] ?? ''
  const order = [
    flush.indexOf('await editorFlushAndClose()'),
    flush.indexOf('await flushMemoirForClose()'),
    flush.indexOf('await flushUi()'),
    flush.lastIndexOf('await confirmClose(true)\n'),
  ]
  assert.ok(!order.includes(-1), `a step is gone: ${order.join()}`)
  assert.deepEqual(order, order.toSorted((a, b) => a - b), 'the steps are in another order')
  assert.ok(flush.includes('await confirmClose(false, r.kind)'), 'a refused save must cancel')
  assert.ok(flush.includes('await confirmClose(false, m.kind)'), 'a refused journal must cancel')
  assert.ok(flush.includes('This note could not be saved.'))
  assert.ok(text('src/editor.ts').includes('export async function onFlushAndClose'))

  /* The page has no other way to close a window. */
  for (const option of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true']) {
    assert.ok(shell.includes(option), option)
  }
  const preload = text('electron-shell/preload.cjs')
  assert.ok(preload.includes("contextBridge.exposeInMainWorld('cairn'"))
  assert.doesNotMatch(preload, /exposeInMainWorld\('(require|fs|ipcRenderer)'/)
})
