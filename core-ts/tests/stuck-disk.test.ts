/* Vaults on a disk that does not answer, like a network mount whose server is
 * gone. A pipe that nobody writes to stands in for the disk: a thread that opens
 * it waits in the kernel, where nothing but the "disk" can end the call. */

import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { stat } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Worker, WorkerOptions } from 'node:worker_threads'

import type { RecentVault, VaultInfo } from '../../src/ipc-types.ts'
import { DISK_ANSWER_MS, LAST_FLUSH_MS } from '../src/client.ts'
import type { StartOptions } from '../src/client.ts'
import { diskAnswers, probeDir } from '../src/disk-probe.ts'
import { SELF_WRITE_TTL_MS } from '../src/self-writes.ts'
import { test } from './watching-test.ts'

type Client = typeof import('../src/client.ts')
type DiskProbe = typeof import('../src/disk-probe.ts')

const LINUX_ONLY = { skip: process.platform !== 'linux' }

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-stuck-')))
process.env['XDG_DATA_HOME'] = join(scratch, 'data')
/** What to do at the moment the client says that it gives up on a vault. */
const whenGivenUp = new Map<string, () => void>()
console.error = (line: string) => {
  for (const [vault, act] of whenGivenUp) if (line.includes(vault)) act()
}

async function until(what: string, done: () => boolean | Promise<boolean>): Promise<void> {
  const end = performance.now() + 15_000
  while (!(await done())) {
    if (performance.now() > end) assert.fail(what)
    await sleep(5)
  }
}

const manyNotes = (n: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`${i}.md`, 'x']))

/* ── the disk ─────────────────────────────────────────────────────────────── */

/** `<scratch>/<name>/` is one disk. While it holds a file `dead`, every call to
 *  something under `vault` waits for the pipe beside it. */
class Disk {
  readonly #dir: string
  readonly vault: string

  constructor(name: string, files: Record<string, string> = { 'Top.md': 'old\n' }) {
    this.#dir = mkdtempSync(join(scratch, `${name}-`))
    this.vault = join(this.#dir, 'vault')
    execFileSync('mkfifo', [join(this.#dir, 'pipe')])
    mkdirSync(this.vault)
    for (const [rel, text] of Object.entries(files)) writeFileSync(join(this.vault, rel), text)
  }
  text(rel: string): string {
    return readFileSync(join(this.vault, rel), 'utf8')
  }
  /** `to: 'thread'` holds the core's thread only, as slow work on a healthy disk
   *  does: whoever asks whether the disk is alive gets an answer. */
  die(to: 'everybody' | 'thread' = 'everybody'): void {
    writeFileSync(join(this.#dir, 'dead'), to)
  }
  /** Every call takes a moment, and ends. */
  getSlow(): void {
    writeFileSync(join(this.#dir, 'slow'), '')
  }
  /** The core's thread waits for this disk now, or one of Node's own does while
   *  the core's is free. */
  async holds(who: 'the core' | 'a Node thread'): Promise<void> {
    await until(`${who} is held`, () => existsSync(join(this.#dir, who)))
  }
  /** Lets everybody go on. */
  revive(): void {
    rmSync(join(this.#dir, 'dead'), { force: true })
    try {
      closeSync(openSync(join(this.#dir, 'pipe'), constants.O_WRONLY | constants.O_NONBLOCK))
    } catch {
      /* Nobody is waiting. */
    }
  }
}

const disks: Disk[] = []
const newDisk = (...args: ConstructorParameters<typeof Disk>): Disk => {
  const disk = new Disk(...args)
  disks.push(disk)
  return disk
}

/** In front of the core's thread: its calls to a dead disk do not come back. */
const heldThread = (url: URL): URL =>
  new URL(
    'data:text/javascript,' +
      encodeURIComponent(`
        import childProcess from 'node:child_process'
        import fs from 'node:fs'
        import { syncBuiltinESMExports } from 'node:module'
        const scratch = ${JSON.stringify(scratch)}
        const { appendFileSync, closeSync, existsSync, openSync, readlinkSync, writeFileSync } = fs
        const pipeOf = (path) => {
          const [, dir] = String(path).startsWith(scratch) ? String(path).split(scratch) : []
          const [, disk, vault] = dir?.split('/') ?? []
          return vault === 'vault' && existsSync(scratch + '/' + disk + '/dead')
            ? scratch + '/' + disk + '/pipe'
            : undefined
        }
        for (const [name, real] of Object.entries(fs)) {
          if (!name.endsWith('Sync')) continue
          const held = (path, ...rest) => {
            const pipe = pipeOf(path)
            if (pipe !== undefined) {
              writeFileSync(pipe.replace(/pipe$/, 'the core'), '')
              closeSync(openSync(pipe, 'r'))
            }
            const slow = String(path).replace(/vault.*/, 'slow')
            if (String(path).startsWith(scratch) && existsSync(slow)) {
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
            }
            return real(path, ...rest)
          }
          fs[name] = Object.assign(held, real)
        }
        const { lstat, open } = fs
        fs.lstat = (path, ...rest) => {
          const pipe = pipeOf(path)
          if (pipe === undefined) return lstat(path, ...rest)
          writeFileSync(pipe.replace(/pipe$/, 'a Node thread'), '')
          open(pipe, 'r', (e, fd) => {
            closeSync(fd)
            lstat(path, ...rest)
          })
        }
        const { spawn, spawnSync } = childProcess
        const log = (what) => appendFileSync(scratch + '/programs', what + '\\n')
        childProcess.spawn = (command, ...rest) => {
          log(command)
          return spawn(command, ...rest)
        }
        childProcess.spawnSync = (command, args, options) => {
          const onLinux = process.platform === 'linux'
          log(command + (onLinux ? ' ' + readlinkSync('/proc/self/fd/' + options.stdio[3]) : ''))
          return spawnSync(command, args, options)
        }
        syncBuiltinESMExports()
        await import(${JSON.stringify(url.href)})`)
  )

const workerThreads = createRequire(import.meta.url)('node:worker_threads') as {
  Worker: new (url: URL, options: WorkerOptions) => Worker
}
class Thread extends workerThreads.Worker {
  keepsProcessAlive = true

  constructor(url: URL, options: WorkerOptions) {
    super(heldThread(url), options)
    threads.push(this)
  }
  override ref(): void {
    this.keepsProcessAlive = true
    super.ref()
  }
  override unref(): void {
    this.keepsProcessAlive = false
    super.unref()
  }
}
workerThreads.Worker = Thread
/* The client keeps its threads to itself. */
const threads: Thread[] = []

/* A thread that waits for a disk cannot be ended, so all the disks come back. */
after(async () => {
  const reviving = setInterval(() => disks.forEach((disk) => disk.revive()), 10)
  await Promise.all(threads.map((thread) => thread.terminate()))
  clearInterval(reviving)
  rmSync(scratch, { recursive: true, force: true })
})

/** What the core's threads started, with the file that it was for. */
const programs = (vault: string): string[] => {
  const log = join(scratch, 'programs')
  const all = existsSync(log) ? readFileSync(log, 'utf8').split('\n') : []
  return all.filter((line) => !line.includes(' ') || line.includes(vault)).filter(Boolean)
}

/** Every question to a disk, by path. */
const asked: string[] = []
/** Paths whose question cannot even be put. */
const unaskable = new Set<string>()
/** What this process started. It stands in for the main one of the app. */
const shells: ChildProcess[] = []
const realSpawn = childProcess.spawn as (...args: unknown[]) => ChildProcess
/** What a busy computer does before the shell runs. */
let beforeShell = ''
childProcess.spawn = ((...args: unknown[]) => {
  assert.equal(args[0], '/bin/sh', 'the disk was not asked through the shell')
  const [program, options] = args
  const shell = realSpawn(program, ['-c', `${beforeShell} exec /bin/sh`], options)
  shells.push(shell)
  const { stdin } = shell
  assert.ok(stdin)
  const write = stdin.write.bind(stdin) as (line: string) => boolean
  stdin.write = ((line: string) => {
    const question = /(\/bin\/df|test -d) '(.*)'/s
    if (line.startsWith('echo ')) return write(line)
    const path = question.exec(line)?.[2] ?? assert.fail(line)
    asked.push(path)
    if (unaskable.has(path)) return write(line.replace(question, '/no/such/program'))
    const disk = join(path, '..')
    const dead = existsSync(join(disk, 'dead')) && readFileSync(join(disk, 'dead'), 'utf8')
    return write(dead === 'everybody' ? line.replace(question, `/bin/cat '${disk}/pipe'`) : line)
  }) as typeof stdin.write
  return shell
}) as typeof childProcess.spawn
syncBuiltinESMExports()

/* ── the app ──────────────────────────────────────────────────────────────── */

let copies = 0

class App {
  readonly client: Client
  /** The one it starts with. */
  readonly thread: Thread
  readonly prefs: string
  /** Events and answers, in the order they came. */
  readonly log: string[] = []
  readonly epochs: number[] = []
  readonly quits: boolean[] = []

  private constructor(client: Client, state: object, options: StartOptions) {
    this.client = client
    this.prefs = join(mkdtempSync(join(scratch, 'state-')), 'state.json')
    writeFileSync(this.prefs, JSON.stringify({ v: 1, recents: [], vaults: {}, ...state }))
    client.start(
      (event, payload) => {
        const { path, root, epoch } = payload as { path?: string; root?: string; epoch?: number }
        this.log.push([event, path ?? root].filter(Boolean).join(' '))
        if (epoch !== undefined) this.epochs.push(epoch)
      },
      (_code, stuck) => this.quits.push(stuck),
      this.prefs,
      options
    )
    this.thread = threads.at(-1) ?? assert.fail('no thread was started')
  }
  static async start(state: object = {}, options: StartOptions = {}): Promise<App> {
    return new App((await import(`../src/client.ts?${++copies}.ts`)) as Client, state, options)
  }
  save(rel: string, text: string): Promise<unknown> {
    return this.client.writeNote(rel, new TextEncoder().encode(text), 0, null, false)
  }
  /** Until a change of another program is told. On macOS a new watch hears nothing for
   *  a moment; what it missed is looked for, but not on a disk that is dead by then. */
  async watches(vault: string): Promise<void> {
    const told = this.epochs.length
    writeFileSync(join(vault, 'Before.md'), 'x')
    await until('the watcher tells', () => this.epochs.length > told)
  }
  /** Another program makes a note, and the watcher has heard of it when this ends.
   *  It waits for more before it says so. */
  async noteAppears(vault: string): Promise<void> {
    await this.watches(vault)
    writeFileSync(join(vault, 'New.md'), 'x')
    for (let i = 0; i < 2; i++) await this.client.currentVault()
  }
  /** Notes in the log how `answer` ended, and returns that. */
  end(name: string, answer: Promise<unknown>): Promise<string> {
    const wire = (e: Error): string => {
      const { kind, message } = JSON.parse(e.message.slice(e.message.indexOf('{'))) as {
        kind: string
        message: string
      }
      return `${kind}: ${message}`
    }
    const ended = answer.then(() => 'done', wire)
    void ended.then((how) => this.log.push(`${name} ${how}`))
    return ended
  }
}

const NO_ANSWER = 'io: the disk does not answer'

/* ── the thread is held ───────────────────────────────────────────────────── */

describe('a dead disk', { concurrency: true, timeout: 30_000 }, () => {
  test('a save that never ends does not keep another vault from opening', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    const { client, log } = app
    await client.openVault(nas.vault)
    log.length = 0

    nas.die()
    const [lost, opened] = await Promise.all([
      app.end('save', app.save('Top.md', 'never saved\n')),
      client.openVault(local.vault) as Promise<VaultInfo>,
    ])
    assert.equal(lost, NO_ANSWER)
    assert.equal(opened.root, local.vault)
    assert.deepEqual(log, [
      `nc://vault-lost ${nas.vault}`,
      `save ${NO_ANSWER}`,
      `nc://vault-opened ${local.vault}`,
    ])
    assert.equal(app.thread.keepsProcessAlive, false)

    /* The disk is back. The thread ends where it stood, before the save. */
    log.length = 0
    nas.revive()
    const reopened = (await client.openVault(nas.vault)) as VaultInfo
    assert.equal(reopened.nNotes, 1)
    assert.equal(nas.text('Top.md'), 'old\n')
    await app.save('Top.md', 'saved\n')
    assert.equal(nas.text('Top.md'), 'saved\n')
    assert.ok(log.every((line) => !line.includes('lost')))
    await client.confirmClose(true, null)
    assert.deepEqual(app.quits, [false], 'that thread is no longer in the way')
  })

  test('the app does not wait at its end for a thread that was given up', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(nas.vault)
    await until('state.json names it', () => readFileSync(app.prefs, 'utf8').includes(nas.vault))
    nas.die()
    await Promise.all([
      app.end('save', app.save('Top.md', 'never saved\n')),
      app.client.saveUiState({ sidebarW: 333, scrollTop: 5 }),
      app.client.openVault(local.vault),
    ])
    await app.client.confirmClose(true, null)
    assert.deepEqual(app.quits, [true])
    const state = JSON.parse(readFileSync(app.prefs, 'utf8')) as {
      sidebar_w: number
      vault: string
      vaults: Record<string, { scroll_top: number }>
    }
    assert.deepEqual([state.sidebar_w, state.vault], [333, local.vault])
    assert.notEqual(state.vaults[nas.vault]?.scroll_top, 5, 'that vault was no longer open')
  })

  test('two calls that wait at the same time give up one thread', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start({ recents: [local.vault] })
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.die()
    await Promise.all([
      app.end('save', app.save('Top.md', 'never saved\n')),
      app.client.recentVaults(),
      app.client.openVault(local.vault),
    ])
    assert.deepEqual(app.log, [
      `nc://vault-lost ${nas.vault}`,
      `save ${NO_ANSWER}`,
      `nc://vault-opened ${local.vault}`,
    ])
  })

  test('what a thread says after it was given up is not heard', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.die()
    /* The disk is back just too late, and the thread goes on for a moment. */
    whenGivenUp.set(nas.vault, () => {
      nas.revive()
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
    })
    await Promise.all([
      app.end('save', app.save('Top.md', 'saved, but nobody knows\n')),
      app.client.openVault(local.vault),
    ])
    assert.deepEqual(app.log, [
      `nc://vault-lost ${nas.vault}`,
      `save ${NO_ANSWER}`,
      `nc://vault-opened ${local.vault}`,
    ])
  })

  test('until its disk answers no program is started, and saves go on without one', LINUX_ONLY, async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start({ recents: [nas.vault, local.vault] })
    await app.client.openVault(nas.vault)
    await app.save('Top.md', 'one\n')
    const cp = [`/usr/bin/cp ${nas.vault}/Top.md`]
    assert.deepEqual(programs(nas.vault), cp)
    nas.die()
    await Promise.all([
      app.end('save', app.save('Top.md', 'never saved\n')),
      app.client.openVault(local.vault),
    ])
    await app.save('Top.md', 'two\n')
    assert.equal(local.text('Top.md'), 'two\n')
    assert.equal((await app.client.recentVaults() as RecentVault[]).length, 2)
    assert.deepEqual(programs(local.vault), [])
    assert.equal(shells.length, 1, 'the main process started something')

    nas.revive()
    await until('programs are started again', async () => {
      await app.save('Top.md', 'three\n')
      return programs(local.vault).length > 0
    })
  })

  test('the numbers of the events go on after a thread was given up', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(nas.vault)
    await app.client.createNote('', null)
    nas.die()
    await Promise.all([
      app.end('save', app.save('Top.md', 'never saved\n')),
      app.client.openVault(local.vault),
    ])
    await app.client.createNote('', null)
    assert.deepEqual(app.epochs, [1, 2, 3, 4])
  })

  test('what the page said just before the next vault hangs is not lost', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(local.vault)
    void app.client.saveUiState({ scrollTop: 432 })
    nas.die()
    const opening = app.end('open', app.client.openVault(nas.vault))
    await app.client.recentVaults()
    assert.equal(await opening, NO_ANSWER)
    await app.client.openVault(local.vault)
    await app.client.confirmClose(true, null)
    const state = JSON.parse(readFileSync(app.prefs, 'utf8')) as {
      vaults: Record<string, { scroll_top: number }>
    }
    assert.equal(state.vaults[local.vault]?.scroll_top, 432)
  })

  test('one file that never answers is given up on a disk that does', LINUX_ONLY, async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start({}, { oneWaitMs: 1_000 })
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.die('thread')
    await Promise.all([
      app.end('read', app.client.readNote('Top.md', true)),
      app.client.openVault(local.vault),
    ])
    assert.deepEqual(app.log, [
      `nc://vault-lost ${nas.vault}`,
      `read ${NO_ANSWER}`,
      `nc://vault-opened ${local.vault}`,
    ])
  })

  test('a long reading that gets on is left alone', async () => {
    const nas = newDisk('nas', manyNotes(80))
    const app = await App.start({}, { oneWaitMs: 1_000 })
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.getSlow()
    const from = performance.now()
    const reading = app.end('reading', app.client.rescanAll())
    await app.client.recentVaults()
    /* Else it was over before anybody looked twice. */
    const ms = performance.now() - from
    assert.ok(ms > 3_000, `${ms} ms`)
    assert.equal(await reading, 'done')
    assert.deepEqual(app.log, ['nc://tree-changed', `nc://vault-opened ${nas.vault}`, 'reading done'])
  })

  test('a save, and then the close, do not wait for the look for the marks', async () => {
    const nas = newDisk('nas', manyNotes(80))
    const app = await App.start()
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.getSlow()
    void app.end('marks', app.client.secretNotes())
    /* It is in the middle of it when the save comes. */
    await sleep(500)
    await app.end('save', app.save('0.md', 'the last line\n'))
    assert.deepEqual(app.log, ['save done'])
    assert.equal(nas.text('0.md'), 'the last line\n')
    await app.client.confirmClose(true, null)
    assert.deepEqual([app.log, app.quits], [['save done'], [false]])
  })

  test('a disk that dies during the look for the marks is given up', async () => {
    const nas = newDisk('nas', manyNotes(80))
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.getSlow()
    const marks = app.end('marks', app.client.secretNotes())
    await sleep(500)
    nas.die()
    await nas.holds('the core')
    await app.client.openVault(local.vault)
    assert.equal(await marks, NO_ANSWER)
    assert.deepEqual(app.log, [
      `nc://vault-lost ${nas.vault}`,
      `marks ${NO_ANSWER}`,
      `nc://vault-opened ${local.vault}`,
    ])
  })

  test('long work on a disk that answers is left alone', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    /* Also when it is one wait, as the flush of a big note is. */
    const app = await App.start({}, { oneWaitMs: 1 })
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.die('thread')
    const save = app.end('save', app.save('Top.md', 'a slow save\n'))
    const opened = app.end('open', app.client.openVault(local.vault))
    await until('the disk was asked, twice', () => {
      return asked.filter((path) => path === nas.vault).length === 2
    })
    await sleep(100)
    assert.deepEqual(app.log, [])
    nas.revive()
    await Promise.all([save, opened])
    assert.deepEqual(app.log, ['save done', `nc://vault-opened ${local.vault}`, 'open done'])
    assert.equal(nas.text('Top.md'), 'a slow save\n')
    await app.client.confirmClose(true, null)
    assert.deepEqual(app.quits, [false])
  })

  test('while a book is on its way the disk gets more time to answer', async () => {
    const nas = newDisk('nas')
    const app = await App.start({ recents: [nas.vault] })
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.die()
    const book = join(newDisk('stick', { 'b.epub': 'a book' }).vault, 'b.epub')
    const imported = app.end('import', app.client.importEpub(book, ''))
    const list = app.end('list', app.client.recentVaults())
    await until('the disk was asked', () => asked.includes(nas.vault))
    await sleep(DISK_ANSWER_MS + 500)
    assert.deepEqual(app.log, [])
    nas.revive()
    await Promise.all([imported, list])
    assert.deepEqual(app.log, ['nc://tree-changed', 'import done', 'list done'])
    assert.equal(nas.text('b.epub'), 'a book')
  })

  test('while a note is saved a disk that is only slow is not called lost', async () => {
    const nas = newDisk('nas')
    const app = await App.start({ recents: [nas.vault] })
    await app.client.openVault(nas.vault)
    app.log.length = 0
    nas.die()
    const save = app.end('save', app.save('Top.md', 'a slow save\n'))
    const list = app.end('list', app.client.recentVaults())
    await until('the disk was asked', () => asked.includes(nas.vault))
    await sleep(3 * DISK_ANSWER_MS)
    assert.deepEqual(app.log, [])
    nas.revive()
    await Promise.all([save, list])
    assert.deepEqual(app.log, ['save done', 'list done'])
    assert.equal(nas.text('Top.md'), 'a slow save\n')
  })

  test('a vault that does not open leaves the list of the others usable', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start({ recents: [nas.vault, local.vault] })
    nas.die()
    const opening = app.end('open', app.client.openVault(nas.vault))
    const recents = (await app.client.recentVaults()) as RecentVault[]
    assert.deepEqual(recents.map((r) => [r.root, r.exists]), [
      [nas.vault, false],
      [local.vault, true],
    ])
    assert.equal(await opening, NO_ANSWER)
    assert.deepEqual(app.log.slice(0, 2), [`nc://vault-lost ${nas.vault}`, `open ${NO_ANSWER}`])
    assert.deepEqual(await app.client.currentVault(), { state: 'none' })
  })

  test('an older call that is only half done does not hide what holds the thread', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start({ recents: [local.vault] })
    await app.client.openVault(local.vault)
    nas.die()
    /* The core asks about the folders, and takes the next call meanwhile. */
    const recents = app.client.recentVaults() as Promise<RecentVault[]>
    const opening = app.end('open', app.client.openVault(nas.vault))
    assert.deepEqual((await recents).map((r) => r.exists), [true])
    assert.equal(await opening, NO_ANSWER)
    assert.ok(app.log.includes(`nc://vault-lost ${nas.vault}`))
  })

  test('a vault that opens slowly is waited for while nobody asks for anything else', async () => {
    const nas = newDisk('nas')
    const app = await App.start()
    nas.die()
    const opening = app.end('open', app.client.openVault(nas.vault))
    await sleep(3_500) // longer than any other call would wait
    assert.deepEqual(app.log, [])
    nas.revive()
    assert.equal(await opening, 'done')
    assert.deepEqual(app.log, [`nc://vault-opened ${nas.vault}`, 'open done'])
  })

  test('a disk that dies while the core reads the vault again by itself', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(nas.vault)
    await app.watches(nas.vault)
    writeFileSync(join(nas.vault, 'New.md'), 'x')
    nas.die()
    await nas.holds('the core')
    /* So it is not a call that the thread got stuck in. */
    const { root } = (await app.client.openVault(local.vault)) as VaultInfo
    assert.equal(root, local.vault)
    assert.ok(app.log.includes(`nc://vault-lost ${nas.vault}`))
  })

  test('a call that is only half done does not hide such a reading', async () => {
    const nas = newDisk('nas')
    const app = await App.start({ recents: [nas.vault] })
    await app.client.openVault(nas.vault)
    await app.noteAppears(nas.vault)
    nas.die()
    /* The core waits longer for an answer about the folder than the watcher does
     * for more changes, so the reading starts in the middle of this call. */
    const recents = (await app.client.recentVaults()) as RecentVault[]
    assert.deepEqual(recents.map((r) => r.exists), [false])
    assert.ok(app.log.includes(`nc://vault-lost ${nas.vault}`))
  })

  test('another vault opens although the last one still had a change to report', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(nas.vault)
    await app.noteAppears(nas.vault)
    nas.die()
    const { root } = (await app.client.openVault(local.vault)) as VaultInfo
    assert.equal(root, local.vault)
  })

  test('a save does not ask the disk of the vault that was open before', async () => {
    const nas = newDisk('nas')
    const local = newDisk('local')
    const app = await App.start()
    await app.client.openVault(nas.vault)
    await app.save('Top.md', 'saved there\n')
    await app.client.openVault(local.vault)
    nas.die()
    await sleep(SELF_WRITE_TTL_MS + 100)
    await app.save('Top.md', 'saved here\n')
    assert.equal(local.text('Top.md'), 'saved here\n')
  })

  test('two dead disks among the recent vaults cost the others nothing', async () => {
    const [nas, usb, local] = [newDisk('nas'), newDisk('usb'), newDisk('local')]
    const recents = [nas.vault, usb.vault, local.vault]
    const app = await App.start({ vault: local.vault, recents })
    nas.die()
    usb.die()
    await app.client.startupOpen()
    await until('the last vault is open again', () => app.log.length > 0)
    assert.deepEqual(app.log, [`nc://vault-opened ${local.vault}`])
    for (let i = 0; i < 2; i++) {
      const now = (await app.client.recentVaults()) as RecentVault[]
      assert.deepEqual(
        Object.fromEntries(now.map((r) => [r.root, r.exists])),
        { [nas.vault]: false, [usb.vault]: false, [local.vault]: true }
      )
    }
    const state = JSON.parse(readFileSync(app.prefs, 'utf8')) as { recents: string[] }
    assert.deepEqual(state.recents, recents, 'no answer is not "gone"')
  })
})

/* The watcher looks at the root by itself. That holds one of Node's own threads,
 * and an orderly exit waits for those, too. */
test('the app quits although a dead disk was asked something nobody waits for', async () => {
  const nas = newDisk('nas')
  const app = await App.start()
  await app.client.openVault(nas.vault)
  assert.deepEqual(app.log, [`nc://vault-opened ${nas.vault}`], 'nobody watches the folder')
  nas.die()
  await nas.holds('a Node thread')
  await app.client.confirmClose(true, null)
  assert.deepEqual(app.quits, [true])
  nas.revive()
})

test('the close waits no longer than before for a core that a dead disk holds', async () => {
  const nas = newDisk('nas')
  const app = await App.start()
  await app.client.openVault(nas.vault)
  nas.die()
  app.client.readNote('Top.md', true).catch(() => {})
  await nas.holds('the core')
  const from = performance.now()
  await app.client.confirmClose(true, null)
  const ms = performance.now() - from
  assert.ok(ms > LAST_FLUSH_MS - 100 && ms < LAST_FLUSH_MS + 1_000, `${ms} ms`)
  assert.deepEqual(app.quits, [true])
  nas.revive()
})

/* ── asking a disk ────────────────────────────────────────────────────────── */

test('a disk that does not answer is asked once, and again when it is back', async () => {
  const dead = Array.from({ length: 6 }, () => newDisk('dead'))
  const local = newDisk('local')
  for (const disk of dead) disk.die()
  const probe = (): Promise<string[]> =>
    Promise.all([...dead, local].map((disk) => probeDir(disk.vault, 300)))
  const none = dead.map(() => 'unknown')
  assert.deepEqual(await probe(), [...none, 'dir'])

  const from = performance.now()
  assert.deepEqual(await probe(), [...none, 'dir'])
  assert.ok(performance.now() - from < 250, 'it has had its time already')
  for (const { vault } of dead) assert.equal(asked.filter((path) => path === vault).length, 1)

  /* Node's own four threads are free. */
  assert.ok((await stat(local.vault)).isDirectory())

  for (const disk of dead) disk.revive()
  await until('they are back', async () => (await probe()).every((is) => is === 'dir'))
})

test('two who ask about one path at the same time get the same answer', async () => {
  const { vault } = newDisk('local')
  assert.deepEqual(await Promise.all([probeDir(vault, 300), probeDir(vault, 300)]), ['dir', 'dir'])
  assert.equal(asked.filter((path) => path === vault).length, 1)
})

test('gone is what is certainly not a folder', async () => {
  const { vault } = newDisk('local')
  assert.equal(await probeDir(join(vault, 'nope'), 300), 'gone')
  assert.equal(await probeDir(join(vault, 'Top.md'), 300), 'gone')
  assert.equal(await probeDir(join(vault, 'Top.md/x'), 300), 'gone')
  assert.equal(await probeDir('/x\0y', 300), 'unknown')
  if (process.getuid?.() === 0) return
  mkdirSync(join(vault, 'locked/in'), { recursive: true })
  chmodSync(join(vault, 'locked'), 0)
  assert.equal(await probeDir(join(vault, 'locked/in'), 300), 'unknown')
  chmodSync(join(vault, 'locked'), 0o755)
})

test('a path that nobody could ask about is not taken for missing', async () => {
  const { vault } = newDisk('local')
  unaskable.add(vault)
  assert.equal(await probeDir(vault, 300), 'dir')
})

test('without the shell a folder is still found, and no disk is called dead', async () => {
  const { vault } = newDisk('local')
  const { diskAnswers, probeDir } = (await import(`../src/disk-probe.ts?${++copies}.ts`)) as DiskProbe
  const dead = newDisk('dead')
  dead.die()
  const asking = diskAnswers(dead.vault, 5_000)
  const shell = shells.at(-1) ?? assert.fail()
  shell.kill('SIGKILL')
  assert.equal(await asking, true)
  assert.equal(await probeDir(vault, 300), 'dir')
  assert.equal(await diskAnswers(vault, 300), true)
  dead.revive()
  assert.equal(shells.at(-1), shell, 'another one may no longer be started')
})

test('a disk is not blamed for a shell that starts slowly', async (t) => {
  const { vault } = newDisk('local')
  t.after(() => {
    beforeShell = ''
  })
  const answer = async (before: string): Promise<[string, number]> => {
    beforeShell = before
    const from = performance.now()
    const probe = (await import(`../src/disk-probe.ts?${++copies}.ts`)) as DiskProbe
    return [await probe.probeDir(vault, 300), performance.now() - from]
  }
  assert.equal((await answer('sleep 0.7;'))[0], 'dir')

  const [found, ms] = await answer('exec sleep 60;')
  shells.at(-1)?.kill('SIGKILL')
  assert.equal(found, 'unknown')
  assert.ok(ms > 1_900 && ms < 4_000, `the start waits for this: ${ms} ms`)
})

test('any path can be asked about', async () => {
  const { vault } = newDisk('local')
  for (const name of ["it's", '$(touch pwned)', '`x` "y" \\', 'two\nlines', '日本 *', '-d']) {
    const folder = join(vault, name)
    assert.equal(await probeDir(folder, 1_000), 'gone', name)
    mkdirSync(folder)
    assert.equal(await probeDir(folder, 1_000), 'dir', name)
  }
})

test('a disk that says no is alive, too', async () => {
  const { vault } = newDisk('local')
  assert.equal(await diskAnswers(vault, 1_000), true)
  assert.equal(await diskAnswers(join(vault, 'nope'), 1_000), true)
  const dead = newDisk('dead')
  dead.die()
  assert.equal(await diskAnswers(dead.vault, 100), false)
})

test('an answer that comes while this thread is busy is not late', async () => {
  const { vault } = newDisk('local')
  const nobody = new Int32Array(new SharedArrayBuffer(4))
  /* Which of the two Node looks at first, the clock or the answer, varies. */
  for (let i = 0; i < 6; i++) {
    const answer = diskAnswers(vault, 50)
    Atomics.wait(nobody, 0, 0, 100)
    assert.equal(await answer, true)
  }
})
