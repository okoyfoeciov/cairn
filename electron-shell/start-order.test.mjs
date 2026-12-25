/**
 * electron-shell/start-order.test.mjs -- the last note opens before the core has
 * looked for the credentials notes, and until it has, none of them is treated as
 * an ordinary note.
 *
 * The answer to command 25 is held back in the main process for as long as the
 * test wants, which is what a disk that is slow after a reboot does.  The page
 * may then not know which ROWS are credentials notes, and nothing else may depend
 * on that: the viewer reads the note's own text, and the search its own bytes.
 *
 * "Never on screen" needs every frame and not the last one, so a second preload
 * looks at the page's rendered text from its first frame on.
 *
 * And the note is there to be written in while the core is still busy with every
 * other one, so the last test makes each of them slow to open, as a network disk
 * does, types a line and closes the window.
 *
 * The window itself comes with that note in it, and not a moment before with an
 * empty pane; but it does not wait for a note that is slow, and neither a second
 * start nor a page that keeps crashing leaves it small, empty or out of sight.
 *
 * NO REAL SECRET IS USED.
 */

import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { BIN, launch, SKIP, sleep } from './cdp-drive.mjs'

const MOD_SHIFT = (process.platform === 'darwin' ? 4 : 2) | 8
const PASSWORD = 'pw-of-the-river-bank'
const CREDS = `---\ncairn-type: secrets\n---\n\n\`\`\`secret\n# The bank\n${PASSWORD}\n\`\`\`\n`

const main = (hold) => `import { existsSync, writeFileSync } from 'node:fs'
import { app, ipcMain, session } from 'electron'
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, answer) => handle(channel, async (e, command, args) => {
  if (command === 'secret_notes') {
    writeFileSync(${JSON.stringify(hold.asked)}, '')
    while (!existsSync(${JSON.stringify(hold.open)})) await new Promise((r) => setTimeout(r, 20))
  }
  return answer(e, command, args)
})
app.whenReady().then(() => session.defaultSession.registerPreloadScript({ type: 'frame', filePath: ${JSON.stringify(hold.watch)} }))
await import(${JSON.stringify(new URL('app-main.mjs', import.meta.url).href)})
`

/** Runs in the preload's own world, which sees the same document. */
const WATCH = `
let frames = 0, shown = 0
const look = () => {
  frames += 1
  if (document.body && document.body.innerText.includes(${JSON.stringify(PASSWORD)})) shown += 1
  document.documentElement.dataset.watched = frames + ' ' + shown
  requestAnimationFrame(look)
}
requestAnimationFrame(look)
`

test('a credentials note is never an ordinary one while the core still looks for the marks', { skip: SKIP, timeout: 90_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'cairn-start-order-'))
  const hold = { asked: join(work, 'asked'), open: join(work, 'open'), watch: join(work, 'watch.cjs') }
  writeFileSync(hold.watch, WATCH)
  writeFileSync(join(work, 'main.mjs'), main(hold))
  let app
  try {
    // Opening at all is the first claim: `launch` waits for the note.
    app = await launch({
      files: { 'Creds.md': CREDS, 'Plain.md': `Down the river, ${PASSWORD.length}.\n` },
      note: 'Creds.md', main: join(work, 'main.mjs'),
    })
    const until = async (what, expr) => {
      for (let i = 0; i < 100; i++) {
        if (await app.evaluate(expr)) return
        await sleep(50)
      }
      throw new Error('never: ' + what)
    }
    const marked = () => app.evaluate(`[...document.querySelectorAll('.tr.is-secret')].filter((r) => !r.hidden).map((r) => r.textContent)`)

    await until('the viewer', `!!document.querySelector('.nc-secrets:not([hidden]) .nc-secrets-row')`)
    assert.ok(existsSync(hold.asked), 'fixture: the marks were never asked for')
    assert.deepEqual(await marked(), [], 'fixture: the answer was not held back')
    assert.equal(await app.evaluate(`document.querySelector('#ed').getBoundingClientRect().height`), 0, 'the editor is up beside the viewer')

    for (const type of ['rawKeyDown', 'keyUp']) {
      await app.send('Input.dispatchKeyEvent', { type, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: MOD_SHIFT })
    }
    await until('the search field', `!!document.querySelector('.search-panel:not([hidden]) input')`)
    await app.send('Input.insertText', { text: 'river' })
    await until('a result', `document.querySelectorAll('.sr-file--group').length > 0`)
    await sleep(300)
    assert.deepEqual(await app.evaluate(`[...document.querySelectorAll('.sr-file--group')].map((e) => e.dataset.rel)`), ['Plain.md'],
      'the search looked into the credentials note')

    const [frames, shown] = (await app.evaluate('document.documentElement.dataset.watched')).split(' ').map(Number)
    assert.ok(frames > 20, `fixture: only ${frames} frames were looked at`)
    assert.equal(shown, 0, 'the password was on screen')

    // The answer comes at last, and so do the ones after it.
    writeFileSync(hold.open, '')
    await app.evaluate(`(document.querySelector('.search-panel:not([hidden]) .sr-back').click(), 1)`)
    await until('the mark', `[...document.querySelectorAll('.tr.is-secret')].some((r) => !r.hidden && r.textContent === 'Creds')`)
    writeFileSync(join(app.vault, 'Later.md'), CREDS)
    await until('the mark of a note written by another program', `document.querySelectorAll('.tr.is-secret:not([hidden])').length === 2`)
    renameSync(join(app.vault, 'Later.md'), join(app.vault, 'Renamed.md'))
    await until('the mark of a renamed note', `[...document.querySelectorAll('.tr.is-secret')].some((r) => !r.hidden && r.textContent === 'Renamed')`)
    assert.deepEqual(await marked(), ['Creds', 'Renamed'])
  } finally {
    await app?.close()
    rmSync(work, { recursive: true, force: true })
  }
})

/** In front of the program of the core's thread: a wait of 8 ms before each opening
 *  of a note. */
const SLOW = `{
  const fs = process.getBuiltinModule('node:fs')
  const { openSync } = fs
  const wait = new Int32Array(new SharedArrayBuffer(4))
  fs.openSync = (path, ...rest) => {
    if (String(path).endsWith('.md')) Atomics.wait(wait, 0, 0, 8)
    return openSync(path, ...rest)
  }
  process.getBuiltinModule('node:module').syncBuiltinESMExports()
}
`
const slowMain = `import { createRequire, syncBuiltinESMExports } from 'node:module'
const threads = createRequire(import.meta.url)('node:worker_threads')
threads.Worker = class extends threads.Worker {
  constructor(program, options) { super(options.name === 'cairn-core' ? ${JSON.stringify(SLOW)} + program : program, options) }
}
syncBuiltinESMExports()
await import(${JSON.stringify(new URL('app-main.mjs', import.meta.url).href)})
`

test('a line typed while the core still looks for the marks is on disk when the window is closed', { skip: SKIP, timeout: 90_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'cairn-start-order-'))
  writeFileSync(join(work, 'main.mjs'), slowMain)
  // 20 s of looking, and the close gives up on a save after 15.
  const files = Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [`n${i}.md`, 'plain\n']))
  let app
  try {
    app = await launch({ files: { ...files, 'Zz creds.md': CREDS, 'Diary.md': 'diary\n' }, note: 'Diary.md', main: join(work, 'main.mjs') })
    await app.evaluate(`(V().dispatch({ selection: { anchor: 5 } }), 1)`)
    await app.send('Input.insertText', { text: ' of today' })
    assert.equal(await app.evaluate(`document.querySelectorAll('.tr.is-secret').length`), 0, 'fixture: the marks are there already')
    await app.evaluate(`(document.querySelector('.win-close').click(), 1)`)
    const isRunning = () => { try { return process.kill(app.pid, 0) } catch { return false } }
    const from = Date.now()
    while (isRunning() && Date.now() - from < 40_000) await sleep(50)
    assert.equal(readFileSync(join(app.vault, 'Diary.md'), 'utf8'), 'diary of today\n', app.stderr().split('\n').filter((l) => /cairn:/.test(l)).join('\n'))
    assert.ok(Date.now() - from < 5_000, `the window took ${Date.now() - from} ms to close`)
  } finally {
    await app?.close()
    rmSync(work, { recursive: true, force: true })
  }
})

/** Tells when the window is shown, and answers the first question for a note late. */
const watchedMain = (file, watch, late) => `import { appendFileSync } from 'node:fs'
import { app, ipcMain, session } from 'electron'
const handle = ipcMain.handle.bind(ipcMain)
let first = true
ipcMain.handle = (channel, answer) => handle(channel, async (e, command, args) => {
  if (command === 'read_note' && first) {
    first = false
    await new Promise((r) => setTimeout(r, ${late}))
  }
  return answer(e, command, args)
})
app.on('browser-window-created', (e, w) => {
  for (const name of ['show', 'showInactive', 'focus']) {
    const real = w[name].bind(w)
    w[name] = () => { appendFileSync(${JSON.stringify(file)}, name + ' ' + Date.now() + '\\n'); real() }
  }
})
app.whenReady().then(() => session.defaultSession.registerPreloadScript({ type: 'frame', filePath: ${JSON.stringify(watch)} }))
await import(${JSON.stringify(new URL('app-main.mjs', import.meta.url).href)})
`
/** The times of the page's first frame and of the first one with the note. */
const WATCH_NOTE = `
const look = () => {
  const d = document.documentElement.dataset
  d.first ??= String(Date.now())
  if (document.querySelector('.cm-content')?.textContent.includes('Down the river')) d.noted = String(Date.now())
  else requestAnimationFrame(look)
}
requestAnimationFrame(look)
`
async function startWatched(late) {
  const work = mkdtempSync(join(tmpdir(), 'cairn-start-order-'))
  const file = join(work, 'calls')
  writeFileSync(join(work, 'watch.cjs'), WATCH_NOTE)
  writeFileSync(join(work, 'main.mjs'), watchedMain(file, join(work, 'watch.cjs'), late))
  let app
  try {
    // A real window: an offscreen one is never shown.
    app = await launch({ files: { 'Plain.md': 'Down the river.\n' }, note: 'Plain.md', main: join(work, 'main.mjs'), env: { CAIRN_HEADLESS: undefined } })
    await sleep(300)
    const [first, noted] = await app.evaluate(`[document.documentElement.dataset.first, document.documentElement.dataset.noted].map(Number)`)
    const calls = readFileSync(file, 'utf8').trim().split('\n').map((l) => l.split(' ')).map(([name, at]) => [name, Number(at) - first])
    return { noted: noted - first, calls, shown: calls.find(([name]) => name !== 'focus')[1] }
  } finally {
    await app?.close()
    rmSync(work, { recursive: true, force: true })
  }
}

/** app-main.mjs's NOTE_WAIT_MS, less what the clocks of two processes differ. */
const LIMIT = 75

test('the window is shown with the note in it, not before with an empty pane', { skip: SKIP, timeout: 90_000 }, async (t) => {
  // On a busy computer the limit comes first, and such a start tests nothing.
  let inTime = 0
  for (let i = 0; i < 12 && inTime < 3; i++) {
    const { noted, shown, calls } = await startWatched(0)
    t.diagnostic(`after the first frame: the note ${noted} ms, the window ${shown} ms`)
    assert.ok(shown >= noted - 1 || shown >= LIMIT, `the window came ${noted - shown} ms before the note: ${JSON.stringify(calls)}`)
    if (shown >= noted - 1) inTime += 1
  }
  assert.ok(inTime > 0, 'the note was never there within the limit, so nothing was tested')
})

test('the window does not wait for a slow note, and the note does not raise it again', { skip: SKIP, timeout: 90_000 }, async (t) => {
  const { noted, shown, calls } = await startWatched(1500)
  t.diagnostic(`after the first frame: the note ${noted} ms, the window ${shown} ms`)
  assert.ok(noted > 1400, 'fixture: the note was not late')
  assert.ok(shown < 700, `the window waited ${shown} ms`)
  assert.deepEqual(calls.filter(([, at]) => at > 1000), [], 'the user may have turned to another window since')
})

test('the note is laid out for the window that is seen, not for the small one before it', { skip: SKIP, timeout: 90_000 }, async (t) => {
  const line = (i) => `${' '.repeat(4 * (i % 3))}- line ${i} ${'some words that go on '.repeat(1 + (i * 7) % 12)}`
  const app = await launch({
    files: { 'List.md': Array.from({ length: 3000 }, (_, i) => line(i)).join('\n') + '\n' }, note: 'List.md',
    env: { CAIRN_HEADLESS: undefined, CAIRN_ELECTRON_GEOM: undefined },
  })
  try {
    await sleep(500)
    const tall = () => app.evaluate(`V().scrollDOM.scrollHeight`)
    const [wide, started] = [await app.evaluate('innerWidth'), await tall()]
    assert.ok(wide > 1000, 'fixture: the window was not maximized')
    // What it is when the note is opened in this window.
    await app.evaluate(`(V().setState(V().state), 1)`)
    await sleep(300)
    const opened = await tall()
    t.diagnostic(`the note is ${started} px high after the start, and ${opened} px when it is opened again`)
    assert.equal(started, opened)

    // Once the user has done something, a form in the note may hold what was typed.
    await app.evaluate(`(window.__first = V().contentDOM.firstElementChild, 1)`)
    const same = () => app.evaluate(`(dispatchEvent(new Event('resize')), V().contentDOM.firstElementChild === window.__first)`)
    await app.click(900, 400)
    assert.equal(await same(), true, 'the note was drawn anew under the hands of the user')
  } finally { await app.close() }
})

/** Starts the app and does `then` when its page has begun to load, before it can
 *  have drawn anything.  Tells how the window was when it was shown for the first
 *  time, when the page had its first frame, and when a message box asked something. */
const whileLoading = (file, then) => `import { appendFileSync } from 'node:fs'
import { app, dialog } from 'electron'
const tell = (what, w) => appendFileSync(${JSON.stringify(file)}, JSON.stringify([what, w.isVisible(), w.isMaximized()]) + '\\n')
dialog.showMessageBox = async (w) => { tell('asked', w); return { response: 0 } }
app.on('browser-window-created', (e, w) => {
  w.once('show', () => tell('shown', w))
  w.once('ready-to-show', () => tell('drawn', w))
  let loads = 0
  w.webContents.on('did-navigate', () => { loads += 1; ${then} })
})
await import(${JSON.stringify(new URL('app-main.mjs', import.meta.url).href)})
`
async function startAnd(then) {
  const work = mkdtempSync(join(tmpdir(), 'cairn-start-order-'))
  const file = join(work, 'told'), vault = join(work, 'vault')
  mkdirSync(vault)
  writeFileSync(join(vault, 'Plain.md'), 'Down the river.\n')
  writeFileSync(join(work, 'main.mjs'), whileLoading(file, then))
  // Not `launch`: it talks to the page, and this one crashes.
  const { CAIRN_HEADLESS, ...env } = process.env
  const app = spawn(BIN, [join(work, 'main.mjs')], {
    env: { ...env, CAIRN_VAULT: vault, CAIRN_PIXELTEST_NOTE: 'Plain.md', CAIRN_STATE_DIR: join(work, 'state') }, stdio: 'ignore',
  })
  const ended = new Promise((r) => app.once('exit', r))
  try {
    let told = []
    const has = (what) => told.some(([name]) => name === what)
    for (let i = 0; i < 400 && !(has('shown') && has('drawn')); i++) {
      await sleep(50)
      if (existsSync(file)) told = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    }
    return told
  } finally {
    app.kill('SIGKILL')
    await ended
    rmSync(work, { recursive: true, force: true })
  }
}

test('a second start before the window is up does not bring it small and empty', { skip: SKIP, timeout: 90_000 }, async () => {
  const told = await startAnd(`app.emit('second-instance')`)
  assert.deepEqual(told.filter(([what]) => what === 'shown'), [['shown', true, true]])
})

test('a page that crashes before its first frame, again and again, still brings the window to its question', { skip: SKIP, timeout: 90_000 }, async () => {
  // The first answer to the question is "Try again", and the fourth page lives.
  const told = await startAnd('if (loads <= 3) w.webContents.forcefullyCrashRenderer()')
  assert.deepEqual(told.map(([what, visible]) => [what, visible]), [['shown', true], ['asked', true], ['drawn', true]])
})
