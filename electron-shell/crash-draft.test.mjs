/**
 * electron-shell/crash-draft.test.mjs -- §0.64 E117: a renderer that dies does
 * not take unsaved text with it.
 *
 * Each case types through the real editor, kills the renderer for real
 * (`Page.crash`), and reads what the reloaded page shows and what reaches the
 * disk.  Text is never read back from a draft directly: the page and the vault
 * are the only two places the user has.
 *
 * Run: node --test electron-shell/crash-draft.test.mjs
 */

import { strict as assert } from 'node:assert'
import { existsSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { launch, SKIP as NO_APP, sleep } from './cdp-drive.mjs'
import { noInotify } from './have-inotify.mjs'

// Three apps at a time, three instances each.
const SKIP = NO_APP || await noInotify(9)

const NOTE = 'Note.md'
const DISK = 'first line\n'

/** Kill the renderer and wait for the reloaded page to hold a mounted editor. */
async function crash(app, { again = true } = {}) {
  if (again) {
    await app.evaluate('(window.__before = true, 1)')
    app.send('Page.crash').catch(() => {}) // the dead page never answers
  }
  for (const end = Date.now() + 15_000; Date.now() < end;) {
    await sleep(100)
    const up = await Promise.race([
      app.evaluate(`window.__before !== true && document.readyState === 'complete' && !!document.querySelector('.cm-content')`).catch(() => false),
      sleep(1500).then(() => false),
    ])
    if (up) return
  }
  throw new Error('the page never came back after the crash\n' + app.stderr())
}

async function until(what, fn, ms = 8000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    last = await fn()
    if (last === true) return
    await sleep(60)
  }
  assert.fail(`${what}; last saw ${JSON.stringify(last)}`)
}

const shown = (app) => app.evaluate('V().state.doc.toString()').catch((e) => 'ERR ' + e.message)
const type = (app, text) => app.evaluate(`(V().dispatch({ changes: { from: V().state.doc.length, insert: ${JSON.stringify(text)} }, userEvent: 'input.type' }), 1)`)
const disk = (app, rel = NOTE) => readFileSync(join(app.vault, rel), 'utf8')

describe('unsaved text survives a renderer crash', { concurrency: 3 }, () => {
  test('text typed before autosave runs comes back and is saved', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    try {
      await type(app, 'typed just now\n')
      await sleep(250)
      assert.equal(disk(app), DISK, 'precondition: autosave has not run yet')
      await crash(app)
      await until('the reloaded editor shows the typed text', async () => {
        const t = await shown(app)
        return t === DISK + 'typed just now\n' || t
      })
      await until('the recovered text is autosaved', async () => disk(app) === DISK + 'typed just now\n' || disk(app))
    } finally { await app.close() }
  })

  test('a conflicted note comes back conflicted, and neither side is overwritten', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    try {
      await type(app, 'mine\n')
      writeFileSync(join(app.vault, NOTE), 'theirs\n')
      const later = new Date(Date.now() + 5000)
      utimesSync(join(app.vault, NOTE), later, later)
      await until('the conflict bar is up', async () => app.evaluate(`/Keep mine/.test(document.body.innerText)`))
      await type(app, 'and more, with autosave stopped\n')
      await sleep(400)
      await crash(app)
      await until('the reloaded editor shows my text', async () => {
        const t = await shown(app)
        return t === DISK + 'mine\nand more, with autosave stopped\n' || t
      })
      await until('the conflict bar is back', async () => app.evaluate(`/Keep mine/.test(document.body.innerText)`))
      await sleep(1200)
      assert.equal(disk(app), 'theirs\n', 'the other version is still on disk')
    } finally { await app.close() }
  })

  test('a note deleted outside Cairn still holds its unsaved text', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK, 'Other.md': 'x\n' }, note: NOTE })
    try {
      await type(app, 'only copy\n')
      unlinkSync(join(app.vault, NOTE))
      await until('the detached bar is up', async () => app.evaluate(`/Save as/.test(document.body.innerText)`))
      await sleep(300)
      await crash(app)
      await until('the reloaded editor shows the only copy', async () => {
        const t = await shown(app)
        return t === DISK + 'only copy\n' || t
      })
      await until('Save as is offered again', async () => app.evaluate(`/Save as/.test(document.body.innerText)`))
      assert.equal(existsSync(join(app.vault, NOTE)), false, 'recovery does not resurrect the file')
    } finally { await app.close() }
  })

  test('unsaved journal text comes back and is saved', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK, 'Memoir.md': 'day one\n' }, note: NOTE })
    try {
      await app.evaluate(`([...document.querySelectorAll('.tab')].find((t) => /Memoir/.test(t.textContent)).click(), 1)`)
      await until('the journal is loaded', async () => app.evaluate(`document.querySelector('#memoir textarea')?.value === 'day one\\n'`))
      await app.evaluate(`(() => { const t = document.querySelector('#memoir textarea'); t.value += 'day two\\n'; t.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`)
      await sleep(250)
      assert.equal(disk(app, 'Memoir.md'), 'day one\n', 'precondition: the journal has not autosaved yet')
      await crash(app)
      await until('the recovered entry is saved', async () => disk(app, 'Memoir.md') === 'day one\nday two\n' || disk(app, 'Memoir.md'))
    } finally { await app.close() }
  })

  test('a note whose vault folder is gone comes back read-only, and saves once it returns', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    const away = app.vault + '-away'
    try {
      await type(app, 'typed before the folder went\n')
      renameSync(app.vault, away)
      await until('the vault-lost bar is up', async () => app.evaluate(`!!document.querySelector('.vault-lost')`))
      await sleep(300)
      await crash(app)
      await until('the reloaded editor shows the text', async () => {
        const t = await shown(app)
        return t === DISK + 'typed before the folder went\n' || t
      })
      await until('the vault-lost bar is back', async () => app.evaluate(`!!document.querySelector('.vault-lost')`))
      assert.equal(existsSync(app.vault), false, 'the missing folder is not recreated')
      renameSync(away, app.vault)
      await app.evaluate(`([...document.querySelectorAll('.vault-lost button')].find((b) => /open/i.test(b.textContent)).click(), 1)`)
      await until('the text is saved after the vault is opened again', async () =>
        disk(app) === DISK + 'typed before the folder went\n' || disk(app))
    } finally {
      if (existsSync(away) && !existsSync(app.vault)) renameSync(away, app.vault)
      await app.close()
    }
  })

  test('an older copy never replaces newer text that was saved as the page died', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    try {
      // The first change is sent at once; the second is still waiting its turn
      // when the save carrying it goes out.
      await app.evaluate(`(async () => {
        const add = (t) => V().dispatch({ changes: { from: V().state.doc.length, insert: t }, userEvent: 'input.type' })
        add('one '); await new Promise((r) => setTimeout(r, 40))
        add('two\\n'); window.dispatchEvent(new Event('blur'))
        return 1
      })()`)
      await crash(app)
      await until('the newer text is shown', async () => {
        const t = await shown(app)
        return t === DISK + 'one two\n' || t
      })
      await sleep(1500)
      assert.equal(disk(app), DISK + 'one two\n')
    } finally { await app.close() }
  })

  test('a note deleted while the page was dead is offered as Save as', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK, 'Other.md': 'x\n' }, note: NOTE })
    try {
      await type(app, 'only copy\n')
      await sleep(250)
      app.send('Page.crash').catch(() => {})
      await until('the page dies', async () => /render-process-gone/.test(app.stderr()))
      unlinkSync(join(app.vault, NOTE))
      await crash(app, { again: false })
      await until('the text is back', async () => {
        const t = await shown(app)
        return t === DISK + 'only copy\n' || t
      })
      await until('Save as is offered', async () => app.evaluate(`/Save as/.test(document.body.innerText)`))
      assert.equal(existsSync(join(app.vault, NOTE)), false)
    } finally { await app.close() }
  })

  test('a journal entry whose vault is gone is held until the vault returns', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK, 'Memoir.md': 'day one\n' }, note: NOTE })
    const away = app.vault + '-away'
    try {
      await app.evaluate(`([...document.querySelectorAll('.tab')].find((t) => /Memoir/.test(t.textContent)).click(), 1)`)
      await until('the journal is loaded', async () => app.evaluate(`document.querySelector('#memoir textarea')?.value === 'day one\\n'`))
      renameSync(app.vault, away)
      await app.evaluate(`(() => { const t = document.querySelector('#memoir textarea'); t.value += 'day two\\n'; t.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`)
      await until('the vault-lost bar is up', async () => app.evaluate(`!!document.querySelector('.vault-lost')`))
      await sleep(300)
      await crash(app)
      await until('the vault-lost bar is back', async () => app.evaluate(`!!document.querySelector('.vault-lost')`))
      renameSync(away, app.vault)
      await app.evaluate(`([...document.querySelectorAll('.vault-lost button')].find((b) => /open/i.test(b.textContent)).click(), 1)`)
      await until('the entry is saved', async () => disk(app, 'Memoir.md') === 'day one\nday two\n' || disk(app, 'Memoir.md'))
    } finally {
      if (existsSync(away) && !existsSync(app.vault)) renameSync(away, app.vault)
      await app.close()
    }
  })

  test('a quit that lands while the page is down does not discard the text', { skip: SKIP || (process.platform !== 'linux' && 'SIGTERM reaches app.quit() only here') }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    try {
      await type(app, 'mine\n')
      writeFileSync(join(app.vault, NOTE), 'theirs\n')
      const later = new Date(Date.now() + 5000)
      utimesSync(join(app.vault, NOTE), later, later)
      await until('the conflict bar is up', async () => app.evaluate(`/Keep mine/.test(document.body.innerText)`))
      await sleep(250)
      app.send('Page.crash').catch(() => {})
      await until('the page dies', async () => /render-process-gone/.test(app.stderr()))
      process.kill(app.pid, 'SIGTERM')
      await crash(app, { again: false })
      await until('my text is back', async () => {
        const t = await shown(app)
        return t === DISK + 'mine\n' || t
      })
      await sleep(2500) // past the close handshake's watchdog
      assert.equal(await shown(app), DISK + 'mine\n')
    } finally { await app.close() }
  })

  test('a secret note comes back as a secret note', { skip: SKIP }, async () => {
    const secret = '---\ncairn-type: secrets\n---\n\n# Mail\n\nuser: a\n'
    const app = await launch({ files: { [NOTE]: secret }, note: NOTE })
    try {
      await type(app, 'pass: fake-value\n')
      await sleep(300)
      await crash(app)
      await until('the reloaded buffer holds the new line', async () => {
        const t = await shown(app)
        return t === secret + 'pass: fake-value\n' || t
      })
      assert.equal(await app.evaluate(`!!document.querySelector('.is-secret')`), true, 'the secret view is up')
      await until('it is saved', async () => disk(app) === secret + 'pass: fake-value\n')
    } finally { await app.close() }
  })

  test('a page that keeps crashing is not reloaded forever', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    try {
      const stopped = () => /keeps crashing; not reloading/.test(app.stderr())
      const deaths = () => (app.stderr().match(/render-process-gone/g) ?? []).length
      // DevTools can deliver one `Page.crash` to the reloaded page as well, so
      // the deaths are counted, not the requests.
      for (let i = 0; i < 3 && !stopped(); i++) {
        const n = deaths()
        app.send('Page.crash').catch(() => {})
        await until('the page dies', async () => deaths() > n)
        await sleep(1200)
      }
      assert.equal(stopped(), true)
      assert.equal(deaths(), 3)
      await sleep(1500)
      assert.equal(deaths(), 3, 'nothing reloads it again')
    } finally { await app.close() }
  })

  test('a saved note recovers nothing: the disk version is what opens', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    try {
      await type(app, 'saved\n')
      await until('autosave ran', async () => disk(app) === DISK + 'saved\n')
      await sleep(200)
      await crash(app)
      await until('the note is back', async () => (await shown(app)) === DISK + 'saved\n')
      const before = statSync(join(app.vault, NOTE)).mtimeMs
      await sleep(1500)
      assert.equal(statSync(join(app.vault, NOTE)).mtimeMs, before, 'a clean note is not written again')
    } finally { await app.close() }
  })

  test('the unsaved text is held in memory only', { skip: SKIP }, async () => {
    const app = await launch({ files: { [NOTE]: DISK }, note: NOTE })
    try {
      await type(app, 'canary-7f3a\n')
      await sleep(300)
      const hits = []
      const scan = (dir) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, e.name)
          if (e.isDirectory()) scan(p)
          else if (e.isFile() && readFileSync(p).includes('canary-7f3a')) hits.push(p)
        }
      }
      scan(app.stateDir)
      scan(app.vault)
      assert.deepEqual(hits, [], 'no copy of the draft in the state directory or the vault')
    } finally { await app.close() }
  })
})
