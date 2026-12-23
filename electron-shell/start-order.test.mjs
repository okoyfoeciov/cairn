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
 * NO REAL SECRET IS USED.
 */

import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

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
