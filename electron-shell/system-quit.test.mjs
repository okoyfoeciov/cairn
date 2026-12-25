/**
 * electron-shell/system-quit.test.mjs -- the system ends the app: SIGTERM, and a
 * shutdown that logind announces.  Each of them has to take §1.6's handshake,
 * every time, or the words since the last autosave are gone.
 *
 * In most tests the announcement is made up: SIGUSR2 raises powerMonitor's `shutdown` event in
 * the main process, with a `preventDefault` that only says that it was called.
 * Nothing here shuts anything down.
 *
 * Run: node --test electron-shell/system-quit.test.mjs
 */

import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

const NOTE = 'Note.md'
const DISK = 'first line\n'
const LINUX = SKIP || (process.platform !== 'linux' && 'only Linux announces a shutdown to the app in this way')

const own = mkdtempSync(join(tmpdir(), 'cairn-quit-'))
after(() => rmSync(own, { recursive: true, force: true }))

/** Loaded into the main process before the app's own code. */
const ANNOUNCE = join(own, 'announce.cjs')
writeFileSync(ANNOUNCE, `
const { powerMonitor } = require('electron')
process.on('SIGUSR2', () => {
  const heard = powerMonitor.emit('shutdown', { preventDefault: () => console.error('TEST the shutdown was held back') })
  if (!heard) console.error('TEST nobody listens')
})
`)

const PAGE_GONE = join(own, 'page-gone.cjs')
writeFileSync(PAGE_GONE, `
const { webContents } = require('electron')
process.on('SIGUSR2', () => {
  for (const wc of webContents.getAllWebContents()) wc.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 })
})
`)

/** A program that owns the clipboard and never hands its text over. */
const SILENT_CLIPBOARD = join(own, 'silent-clipboard.cjs')
writeFileSync(SILENT_CLIPBOARD, `
const { clipboard } = require('electron')
clipboard.readText = () => { console.error('TEST the clipboard was asked'); return new Promise(() => {}) }
`)

async function until(what, fn, ms = 8000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    last = await fn()
    if (last === true) return
    await sleep(30)
  }
  assert.fail(`${what}; last saw ${JSON.stringify(last)}`)
}

const start = (o = {}) => launch({ files: { [NOTE]: DISK }, note: NOTE, ...o })
const typing = (text) => `V().dispatch({ changes: { from: V().state.doc.length, insert: ${JSON.stringify(text)} }, userEvent: 'input.type' })`
const type = (app, text) => app.evaluate(`(${typing(text)}, 1)`)
const disk = (app) => readFileSync(join(app.vault, NOTE), 'utf8')
const click = (app, selector) => app.evaluate(`(document.querySelector(${JSON.stringify(selector)}).click(), 1)`)
const asked = (app) => app.evaluate(`!!document.querySelector('.nc-modal [data-id="keep"]')`)
/** What the app holds back, by logind's own list: [['shutdown', 'delay'], ...]. */
function held(pid) {
  const { data } = JSON.parse(execFileSync('busctl', ['--system', '--json=short', 'call', ...LOGIND, 'ListInhibitors'], { encoding: 'utf8' }))
  return data[0].filter((lock) => lock[5] === pid).map(([what, , , mode]) => [what, mode])
}
const LOGIND = ['org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager']
const NO_LOGIND = (() => {
  if (LINUX) return LINUX
  try { held(0) } catch { return 'no logind to ask' }
  return false
})()
/** How the app ended: its exit code, or the signal that killed it. */
const ending = (app, ms = 8000) => Promise.race([app.ended, sleep(ms).then(() => 'still open')])

/** My words and another program's: the page cannot save by itself any more. */
async function conflict(app) {
  await type(app, 'mine\n')
  writeFileSync(join(app.vault, NOTE), 'theirs\n')
  const later = new Date(Date.now() + 5000)
  utimesSync(join(app.vault, NOTE), later, later)
  await until('the conflict bar is up', () => app.evaluate(`/Keep mine/.test(document.body.innerText)`))
}

/** The page does nothing else for `ms`: no key, no answer to a close. */
const busy = (ms) => `const end = performance.now() + ${ms}; while (performance.now() < end)`
const hang = (app, ms) => app.evaluate(`(setTimeout(() => { ${busy(ms)}; }, 0), 1)`)

describe('a close that the page does not answer', { concurrency: 2 }, () => {
  test('a page that is only slow gets the time to save what is typed', { skip: SKIP }, async () => {
    const app = await start()
    try {
      await type(app, 'last words\n')
      await sleep(100)
      await hang(app, 4000)
      await sleep(100)
      assert.equal(disk(app), DISK, 'precondition: autosave has not run yet')
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app, 12_000), 0)
      assert.equal(disk(app), DISK + 'last words\n')
    } finally { await app.close() }
  })

  // The copy of a large note comes seconds late on a slow computer; here none comes at all.
  test('nor are words lost of which the app has no copy yet', { skip: SKIP }, async () => {
    const app = await start()
    try {
      app.evaluate(`(() => { ${typing('last words\n')}; ${busy(4000)}; return 1 })()`).catch(() => {})
      await sleep(400)
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app, 12_000), 0)
      assert.equal(disk(app), DISK + 'last words\n')
    } finally { await app.close() }
  })

  test('nor keys that a busy page has not looked at yet', { skip: SKIP }, async () => {
    const app = await start()
    try {
      await hang(app, 4000)
      await sleep(200)
      for (const c of 'KEYS') {
        const key = { key: c, code: 'Key' + c, windowsVirtualKeyCode: c.charCodeAt(0), nativeVirtualKeyCode: c.charCodeAt(0) }
        for (const type of ['rawKeyDown', 'char', 'keyUp']) app.send('Input.dispatchKeyEvent', { type, ...key, ...(type === 'char' ? { text: c } : {}) }).catch(() => {})
      }
      await sleep(200)
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app, 12_000), 0)
      assert.match(disk(app), /KEYS/)
    } finally { await app.close() }
  })

  test('with nothing typed the app does not wait for it', { skip: SKIP }, async () => {
    const app = await start()
    try {
      await hang(app, 9000)
      await sleep(100)
      const t = performance.now()
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app), 0)
      const ms = performance.now() - t
      assert.ok(ms > 1500 && ms < 5000, `it ended after ${Math.round(ms)} ms`)
    } finally { await app.close() }
  })

  // `clean-exit` cannot be made to order: it depends on which of the app's processes
  // the system stops first.  So the page only hangs, and the news of its end is made up.
  test('nor for a page that the system has stopped, whatever was typed', { skip: SKIP }, async () => {
    const app = await start({ args: ['-r', PAGE_GONE] })
    try {
      await type(app, 'last words\n')
      await sleep(250)
      await hang(app, 20_000)
      await sleep(100)
      process.kill(app.pid, 'SIGUSR2')
      await until('the page counts as ended', async () => /render-process-gone reason=clean-exit/.test(app.stderr()))
      const t = performance.now()
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app), 0)
      const ms = performance.now() - t
      assert.ok(ms > 1500 && ms < 5000, `it ended after ${Math.round(ms)} ms`)
    } finally { await app.close() }
  })
})

describe('the system ends the app', { concurrency: 2 }, () => {
  test('a name still being typed in the sidebar is taken', { skip: SKIP }, async () => {
    const app = await start({ files: { [NOTE]: DISK, 'One.md': 'one\n' } })
    try {
      const row = await app.evaluate(`(() => { const r = [...document.querySelectorAll('.tr')].find((x) => x.textContent.trim() === 'One').getBoundingClientRect(); return [r.left + 60, r.top + r.height / 2] })()`)
      await app.click(...row)
      await sleep(300)
      await app.key('F2', 113)
      await until('the field is open', () => app.evaluate(`document.activeElement.classList.contains('inline-edit-input')`))
      await app.send('Input.insertText', { text: 'New name' })
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app), 0)
      assert.deepEqual(readdirSync(app.vault).filter((f) => f.endsWith('.md')).sort(), ['New name.md', NOTE])
    } finally { await app.close() }
  })

  // An empty file under that name would be an ordinary note, which shows a credential
  // typed into it and is searched.
  for (const how of ['SIGTERM', 'the X']) {
    test(`the name of a new secret file is taken with its template: ${how}`, { skip: SKIP }, async () => {
      const app = await start({ files: { [NOTE]: DISK, 'Dir/One.md': 'one\n' } })
      const centre = (find) => app.evaluate(`(() => { const r = ${find}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
      try {
        const [x, y] = await centre(`[...document.querySelectorAll('.tr')].find((r) => r.textContent.trim() === 'Dir')`)
        for (const type of ['mousePressed', 'mouseReleased']) await app.send('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 })
        const item = `[...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.trim() === 'New secret file')`
        await until('the menu is open', () => app.evaluate(`!!${item}`))
        await app.click(...await centre(item))
        await until('the field is open', () => app.evaluate(`document.activeElement.classList.contains('inline-edit-input')`))
        await app.send('Input.insertText', { text: 'Bank' })
        if (how === 'SIGTERM') process.kill(app.pid, 'SIGTERM')
        else app.click(...await centre(`document.querySelector('.win-close')`)).catch(() => {})
        assert.equal(await ending(app), 0)
        const made = join(app.vault, 'Dir', 'Bank.md')
        assert.match(readFileSync(made, 'utf8'), /^---\ncairn-type: secrets\n---\n/)
        assert.equal(statSync(made).mode & 0o777, 0o600)
        assert.deepEqual(readdirSync(join(app.vault, 'Dir')).sort(), ['Bank.md', 'One.md'])
      } finally { await app.close() }
    })
  }

  test('SIGTERM saves, also the second one after "Keep editing"', { skip: SKIP }, async () => {
    const app = await start()
    try {
      await conflict(app)
      process.kill(app.pid, 'SIGTERM')
      await until('the app asks before it quits', () => asked(app))
      await click(app, '.nc-modal [data-id="keep"]')
      await click(app, '.note-keep')
      await until('my text is saved', async () => disk(app) === DISK + 'mine\n' || disk(app))
      await type(app, 'last words\n')
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app), 0)
      assert.equal(disk(app), DISK + 'mine\nlast words\n')
    } finally { await app.close() }
  })

  test('SIGTERM during a close changes nothing: one clean end, and the text is saved', { skip: SKIP }, async () => {
    const app = await start()
    try {
      await type(app, 'last words\n')
      // The close lasts as long as the page is busy, so every signal falls into it.
      // One that comes later finds the text saved and may end what is left of the app.
      await sleep(100)
      await hang(app, 500)
      await sleep(50)
      assert.equal(disk(app), DISK, 'precondition: autosave has not run yet')
      for (let i = 0; i < 4; i++) {
        process.kill(app.pid, 'SIGTERM')
        await sleep(8)
      }
      assert.equal(disk(app), DISK, 'precondition: the close was under way')
      assert.equal(await ending(app), 0)
      assert.equal(disk(app), DISK + 'last words\n')
    } finally { await app.close() }
  })

  // The engine's own end waits for that read (measured), and the app that stays keeps
  // the lock: Cairn could not be started again, and what it holds in memory stays too.
  test('a clipboard that never answers does not keep the app from ending', { skip: SKIP }, async () => {
    const app = await start({ args: ['-r', SILENT_CLIPBOARD] })
    try {
      assert.deepEqual(await app.evaluate(`window.cairn.invoke('read_text')`), { ok: true, value: '' })
      assert.match(app.stderr(), /TEST the clipboard was asked/)
      await type(app, 'last words\n')
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app), 'SIGKILL')
      assert.equal(disk(app), DISK + 'last words\n')
    } finally { await app.close() }
  })

  // Without the lock the announcement comes, but logind does not wait for the save.
  test('logind is asked to wait for the app at a shutdown', { skip: NO_LOGIND }, async () => {
    const app = await start()
    try {
      await until('the app holds the lock', async () => held(app.pid).some(([what, mode]) => what === 'shutdown' && mode === 'delay') || held(app.pid))
    } finally { await app.close() }
    assert.deepEqual(held(app.pid), [], 'it goes with the app')
  })

  test('a shutdown waits until the text is saved', { skip: LINUX }, async () => {
    const app = await start({ args: ['-r', ANNOUNCE] })
    try {
      await type(app, 'last words\n')
      assert.equal(disk(app), DISK, 'precondition: autosave has not run yet')
      process.kill(app.pid, 'SIGUSR2')
      assert.equal(await ending(app), 0, app.stderr())
      assert.match(app.stderr(), /TEST the shutdown was held back/)
      assert.equal(disk(app), DISK + 'last words\n')
    } finally { await app.close() }
  })

  test('a shutdown asks when the text cannot be saved, and the next one still works', { skip: LINUX }, async () => {
    const app = await start({ args: ['-r', ANNOUNCE] })
    try {
      await conflict(app)
      process.kill(app.pid, 'SIGUSR2')
      await until('the app asks before it quits', () => asked(app))
      await click(app, '.nc-modal [data-id="keep"]')
      await click(app, '.note-keep')
      await until('my text is saved', async () => disk(app) === DISK + 'mine\n' || disk(app))
      await type(app, 'last words\n')
      process.kill(app.pid, 'SIGUSR2')
      assert.equal(await ending(app), 0)
      assert.equal(disk(app), DISK + 'mine\nlast words\n')
    } finally { await app.close() }
  })

  test('without a system bus the app runs and quits as always', { skip: LINUX }, async () => {
    const app = await start({ env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${join(own, 'no-bus')}` } })
    try {
      await type(app, 'last words\n')
      process.kill(app.pid, 'SIGTERM')
      assert.equal(await ending(app), 0)
      assert.equal(disk(app), DISK + 'last words\n')
      assert.doesNotMatch(app.stderr(), /Uncaught|UnhandledPromise|JavaScript error/)
    } finally { await app.close() }
  })
})
