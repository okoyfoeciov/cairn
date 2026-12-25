/**
 * electron-shell/crashed-window.test.mjs -- the window of a page that has crashed
 * stays dark.  On Linux the window is made without a background of the system's
 * (`transparent` in app-main.mjs), so without one of its own the desktop would be
 * seen through it.
 */

import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BIN, launch, sleep } from './cdp-drive.mjs'
import { hiddenDesktop, NO_DESKTOP } from './hidden-desktop.mjs'

const SKIP = !existsSync(BIN) || !existsSync(join(dirname(fileURLToPath(import.meta.url)), 'app', 'index.html'))
  ? 'electron is not installed, or electron-shell/app is not built'
  : NO_DESKTOP

/** The app, but its page crashes at a signal and does not come back: what is seen
 *  until then stays. */
const MAIN = `import { app } from 'electron'
app.on('web-contents-created', (_e, wc) => {
  wc.reload = () => {}
  process.on('SIGUSR2', () => wc.forcefullyCrashRenderer())
})
await import(${JSON.stringify(new URL('app-main.mjs', import.meta.url).href)})
`

const DARK = '#182028'

/** How often each colour is on a grid over the screen, the top bar left out. */
function colours({ width, height, data }) {
  const n = data.length / width / height, seen = {}
  for (let y = 60; y < height - 20; y += 20) {
    for (let x = 20; x < width; x += 20) {
      const at = (y * width + x) * n
      const c = '#' + [...data.subarray(at, at + 3)].map((b) => b.toString(16).padStart(2, '0')).join('')
      seen[c] = (seen[c] ?? 0) + 1
    }
  }
  return seen
}

test('the desktop is not seen through the window of a crashed page', { skip: SKIP, timeout: 90_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'cairn-crashed-'))
  writeFileSync(join(work, 'main.mjs'), MAIN)
  const desktop = await hiddenDesktop()
  let app
  try {
    const bare = colours(await desktop.picture())
    assert.equal(bare[DARK], undefined, 'fixture: the desktop has the colour of the window')
    app = await launch({ files: { 'Note.md': 'a note\n' }, note: 'Note.md', main: join(work, 'main.mjs'), env: { ...desktop.env, CAIRN_HEADLESS: '' } })
    await sleep(1000)
    assert.ok(Object.keys(colours(await desktop.picture())).length > 1, 'fixture: the page is not on the screen')
    process.kill(app.pid, 'SIGUSR2')
    for (let i = 0; i < 100 && !/render-process-gone/.test(app.stderr()); i++) await sleep(50)
    assert.match(app.stderr(), /render-process-gone/, 'fixture: the page did not crash')
    await sleep(500)
    const { [DARK]: dark = 0, ...others } = colours(await desktop.picture())
    assert.ok(dark > 1000, `only ${dark} points have the colour of the window`)
    assert.equal(Object.keys(others).length, 0, `other colours are seen: ${Object.keys(others).slice(0, 8).join(' ')}`)
  } finally {
    await app?.close()
    await desktop.close()
    rmSync(work, { recursive: true, force: true })
  }
})
