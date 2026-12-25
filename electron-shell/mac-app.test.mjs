/**
 * electron-shell/mac-app.test.mjs -- a day with the signed Cairn.app on a Mac:
 * the real Trash, the Finder's tags, other programs, and Cmd+Q.
 *
 * It drives the bundle that tools/sign-macos.sh signed, in a window that is
 * really on the screen, because the owner runs exactly that.
 *
 * ONLY release.yml SETS `CAIRN_REAL_TRASH`: nothing on macOS can point the Trash
 * away from the account's own, and Cmd+Q goes to the front of the real desktop.
 * With it set nothing here skips, because a skipped test looks like a pass.
 *
 * Run: CAIRN_REAL_TRASH=1 node --test electron-shell/mac-app.test.mjs
 */

import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { launch, sleep } from './cdp-drive.mjs'
import { emptied, held, PLAIN_FILES, PLAIN_PLACES } from './plain-fields.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const APP = join(ROOT, 'out', `darwin-${process.arch}`, 'macos', 'Cairn.app')
const BIN = join(APP, 'Contents', 'MacOS', 'Cairn')
const TRASH = join(homedir(), '.Trash')
const SKIP = process.platform !== 'darwin'
  ? 'Cairn.app runs on macOS only'
  : process.env.CAIRN_REAL_TRASH !== '1' && 'it uses the real Trash of this account (CAIRN_REAL_TRASH=1 to run it)'

/** In every name that goes to the Trash, so that no other file there is meant. */
const MARK = `cairn-test-${process.pid}-${Date.now().toString(36)}`

const run = (cmd, args, options) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 30_000, ...options })
const start = ({ env, ...o }) => launch({ bin: BIN, ...o, env: { CAIRN_HEADLESS: undefined, ...env } })

async function until(what, ask, ms = 10_000) {
  const from = performance.now()
  let last
  do {
    last = await ask()
    if (last === true) return Math.round(performance.now() - from)
    await sleep(50)
  } while (performance.now() - from < ms)
  assert.fail(`${what}; last saw ${JSON.stringify(last)?.slice(0, 500)}`)
}

/** Every file below `dir` with its text. A link is told, not followed. */
function filesIn(dir, prefix = '') {
  const seen = {}
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix + e.name
    if (e.isDirectory()) Object.assign(seen, filesIn(dir, rel + '/'))
    else seen[rel] = e.isSymbolicLink() ? 'a link' : readFileSync(join(dir, rel), 'utf8')
  }
  return seen
}

/* ── the page, with the hands of a user ───────────────────────────────────── */

async function click(app, [x, y], button = 'left') {
  await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 })
  await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 })
}

/** The middle of the element that shows exactly `text`. */
async function find(app, selector, text) {
  let at = null
  await until(`no ${selector} shows ${text}`, async () => {
    at = await app.evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((e) => e.getClientRects().length > 0 && e.textContent.trim() === ${JSON.stringify(text)})
      const r = el?.getBoundingClientRect()
      return r ? [r.x + r.width / 2, r.y + r.height / 2] : null
    })()`)
    return at !== null
  })
  return at
}

const row = (app, name) => find(app, '.tree-scroller .tr:not([hidden])', name)
const rows = (app) => app.evaluate(`[...document.querySelectorAll('.tree-scroller .tr:not([hidden])')].map((e) => e.textContent.trim())`)
const shown = (app) => app.evaluate('V().state.doc.toString()')
const tab = (app) => app.evaluate(`document.querySelector('.tab-strip .tab:not([data-tab="memoir"]) .tab-label').textContent`)
const bar = (app) => app.evaluate(`document.querySelector('.note-bar-line')?.textContent ?? ''`)
const type = (app, text) => app.send('Input.insertText', { text })
const caretToEnd = (app) => app.evaluate('(V().focus(), V().dispatch({ selection: { anchor: V().state.doc.length } }), 1)')

async function openNote(app, name, text) {
  await click(app, await row(app, name))
  await until(`${name} does not open`, async () => {
    const seen = [await tab(app), await shown(app)]
    return (seen[0] === name && seen[1] === text) || seen
  })
}

/** Right click, Delete, and yes. */
async function deleteRow(app, name) {
  await click(app, await row(app, name), 'right')
  await click(app, await find(app, '.ctx-item', 'Delete'))
  await click(app, await find(app, '.nc-modal-btn', 'Delete'))
}

async function openJournal(app, text) {
  await click(app, await find(app, '.tab-strip [data-tab="memoir"]', 'Memoir'))
  await until('the journal does not open', async () => {
    const seen = await app.evaluate(`(() => {
      const e = document.getElementById('mm-editor')
      return e && !document.getElementById('memoir').hidden && !e.readOnly ? e.value : null
    })()`)
    return seen === text || seen
  })
}
const journal = (app) => app.evaluate(`document.getElementById('mm-editor').value`)

/* ── another program ──────────────────────────────────────────────────────── */

const OTHER_PROGRAM = {
  'writes into the file': 'printf %s "$2" > "$1"',
  // As Syncthing does it: a hidden file beside it, then the rename.
  'renames a new file over it': 'cd "$(dirname "$1")" && printf %s "$2" > .syncthing.new.tmp && mv -f .syncthing.new.tmp "$1"',
}
const otherProgram = (how, abs, text) => run('/bin/sh', ['-c', OTHER_PROGRAM[how], 'sh', abs, text])

/* ── the desktop ──────────────────────────────────────────────────────────── */

const osascript = (...lines) => run('/usr/bin/osascript', lines.flatMap((l) => ['-e', l]))
/** The Finder's own command, by its menu: no script can ask for it by name. */
const putBack = (file) => osascript(
  'tell application "Finder"',
  'activate',
  'close every window',
  'open trash',
  'delay 1',
  `select (first item of trash whose name is "${file}")`,
  'delay 0.5',
  'end tell',
  'tell application "System Events" to tell process "Finder" to click menu item "Put Back" of menu 1 of menu bar item "File" of menu bar 1'
)
const processOf = (app) => `(first process whose unix id is ${app.pid})`

describe('Cairn.app on this Mac', { skip: SKIP, timeout: 600_000 }, () => {
  before(() => {
    assert.ok(existsSync(BIN), `no ${BIN}: run npm run package:mac and tools/sign-macos.sh`)
    run('codesign', ['--verify', '--strict', '--deep', APP])
    readdirSync(TRASH) // a system that keeps the Trash from this program says so here
  })
  after(() => {
    for (const name of readdirSync(TRASH)) {
      if (name.includes(MARK)) rmSync(join(TRASH, name), { recursive: true, force: true })
    }
  })

  test('a deleted note lies in the Trash with the same bytes, and opens again when it is moved back', async () => {
    const name = `Note ${MARK}`
    const text = 'Ein Café — “quoted”\r\n\r\nthe last line has no end'
    const app = await start({ files: { 'Open.md': 'open\n', [name + '.md']: text }, note: 'Open.md' })
    const abs = join(app.vault, name + '.md')
    const inTrash = join(TRASH, name + '.md')
    const onScreen = text.replaceAll('\r\n', '\n')
    try {
      const was = readFileSync(abs)
      await openNote(app, name, onScreen)
      await deleteRow(app, name)
      await until('the note is still in the vault', () => !existsSync(abs))
      await until('its row is still there', async () => !(await rows(app)).includes(name))
      assert.ok(existsSync(inTrash), 'it is not in the Trash')
      assert.ok(readFileSync(inTrash).equals(was), 'its bytes are others now')
      assert.deepEqual(filesIn(app.vault), { 'Open.md': 'open\n' })

      run('/bin/mv', [inTrash, abs])
      await openNote(app, name, onScreen)
      assert.ok(readFileSync(abs).equals(was), 'opening it changed its bytes')
    } finally { await app.close() }
  })

  test('the Finder puts a deleted note back, and it opens again', async () => {
    const name = `Back ${MARK}`
    const app = await start({ files: { 'Open.md': 'open\n', [name + '.md']: 'once more\n' }, note: 'Open.md' })
    const abs = join(app.vault, name + '.md')
    try {
      await deleteRow(app, name)
      await until('the note is still in the vault', () => !existsSync(abs))
      // A new window of the Finder may not know yet that it shows the Trash, and
      // then its menu has no Put Back.
      let why = null
      for (let i = 0; i < 6; i++) {
        try {
          putBack(name + '.md')
          why = null
          break
        } catch (e) { why = e }
        await sleep(1000)
      }
      assert.equal(why, null, why?.stderr)
      await until('the note is not back in its folder', () => existsSync(abs))
      assert.equal(existsSync(join(TRASH, name + '.md')), false)
      osascript('tell application "Finder" to close every window') // it may cover the app
      await openNote(app, name, 'once more\n')
    } finally { await app.close() }
  })

  describe('a save keeps what is attached to the note', () => {
    const TAGS = 'com.apple.metadata:_kMDItemUserTags'
    const INFO = 'com.apple.FinderInfo'
    /** The Finder's own form: a name, a line break, and the number of the colour. */
    const tags = () => run('plutil', ['-convert', 'binary1', '-o', '-', '-'], {
      encoding: 'latin1', // one character for each byte
      input: Buffer.from('<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><array><string>Red\n6</string><string>Büro\n0</string></array></plist>'),
    })
    // The colour of the label is in the low bits of the tenth byte.
    const info = '0'.repeat(18) + '0c' + '0'.repeat(44)

    const attribute = (abs, name) => run('xattr', ['-px', name, abs]).replace(/\s/g, '').toLowerCase()
    const accessList = (abs) => run('/bin/ls', ['-le', abs]).split('\n').slice(1).filter(Boolean)
    const attached = (abs) => ({ tags: attribute(abs, TAGS), info: attribute(abs, INFO), list: accessList(abs) })

    const NONE = () => {}
    const OWN = (abs) => {
      run('/bin/chmod', ['+a', 'group:staff allow read,write', abs])
      run('/bin/chmod', ['+a', 'user:nobody deny read', abs])
    }
    const FROM_ITS_FOLDER = (abs) => {
      const text = readFileSync(abs)
      rmSync(abs)
      run('/bin/chmod', ['+a', 'group:staff allow read,write,file_inherit,directory_inherit', dirname(abs)])
      writeFileSync(abs, text)
    }
    const cases = [
      ['its tags and its FinderInfo', NONE, 0],
      ['and the access list that it has from its folder', FROM_ITS_FOLDER, 1],
      ['and an access list of its own', OWN, 2, 'the app loses it: KNOWN-ISSUES X-18'],
    ]
    for (const [what, attach, entries, todo] of cases) {
      test(what, { todo }, async (t) => {
        const app = await start({ files: { 'Open.md': 'open\n', 'Folder/Tagged.md': 'first\n' }, note: 'Open.md', env: { CAIRN_PIXELTEST_EXPANDED: 'Folder' } })
        const abs = join(app.vault, 'Folder/Tagged.md')
        try {
          attach(abs)
          const wanted = Buffer.from(tags(), 'latin1').toString('hex')
          run('xattr', ['-wx', TAGS, wanted, abs])
          run('xattr', ['-wx', INFO, info, abs])
          const was = attached(abs)
          t.diagnostic(JSON.stringify(was.list))
          assert.equal(was.tags, wanted)
          assert.equal(was.info, info)
          assert.equal(was.list.length, entries, 'precondition: the access list')

          await openNote(app, 'Tagged', 'first\n')
          let text = 'first\n'
          for (const word of ['one ', 'two ']) {
            const { ino } = lstatSync(abs)
            await caretToEnd(app)
            await type(app, word)
            text += word
            await until('the word is not on the disk', () => readFileSync(abs, 'utf8') === text)
            assert.notEqual(lstatSync(abs).ino, ino, 'precondition: a save puts a new file in the place of the old one')
            assert.deepEqual(attached(abs), was)
          }
          assert.equal(await bar(app), '')
        } finally { await app.close() }
      })
    }
  })

  describe('another program changes what is open', () => {
    const files = { 'Open.md': 'old note\n', 'Memoir.md': 'old day\n' }

    test('text that is saved is replaced by the new one', async (t) => {
      const app = await start({ files, note: 'Open.md' })
      try {
        for (const how of Object.keys(OTHER_PROGRAM)) {
          const text = `a program ${how}\n`
          otherProgram(how, join(app.vault, 'Open.md'), text)
          t.diagnostic(`note, ${how}: ${await until('the note is not the new one', async () => {
            const seen = await shown(app)
            return seen === text || seen
          })} ms`)
          assert.equal(await bar(app), '')
        }
        await openJournal(app, files['Memoir.md'])
        for (const how of Object.keys(OTHER_PROGRAM)) {
          const text = `a program ${how}\n`
          otherProgram(how, join(app.vault, 'Memoir.md'), text)
          t.diagnostic(`journal, ${how}: ${await until('the journal is not the new one', async () => {
            const seen = await journal(app)
            return seen === text || seen
          })} ms`)
          assert.equal(await bar(app), '')
        }
      } finally { await app.close() }
    })

    for (const how of Object.keys(OTHER_PROGRAM)) {
      test(`text that is not saved yet stays, and so does the other one, when it ${how}`, async () => {
        const app = await start({ files, note: 'Open.md' })
        const note = join(app.vault, 'Open.md')
        const memoir = join(app.vault, 'Memoir.md')
        try {
          await openJournal(app, 'old day\n')
          await app.evaluate(`(() => { const e = document.getElementById('mm-editor'); e.focus(); e.setSelectionRange(e.value.length, e.value.length); return 1 })()`)
          await type(app, 'my day')
          assert.equal(readFileSync(memoir, 'utf8'), 'old day\n', 'precondition: autosave has not run yet')
          otherProgram(how, memoir, 'their day\n')
          await until('no bar over the journal', async () => (await bar(app)) === 'The journal changed on disk.')
          await sleep(2000) // longer than an autosave waits
          assert.equal(await journal(app), 'old day\nmy day')
          assert.equal(readFileSync(memoir, 'utf8'), 'their day\n')
          await click(app, await find(app, '.note-keep', 'Keep mine'))
          await until('Keep mine does not save', () => readFileSync(memoir, 'utf8') === 'old day\nmy day')

          await click(app, await find(app, '.tab-strip .tab:not([data-tab="memoir"])', 'Open'))
          await until('the note does not come back', () => app.evaluate(`document.getElementById('memoir').hidden`))
          await caretToEnd(app)
          await type(app, 'my note')
          assert.equal(readFileSync(note, 'utf8'), 'old note\n', 'precondition: autosave has not run yet')
          otherProgram(how, note, 'their note\n')
          await until('no bar over the note', async () => (await bar(app)) === 'This note changed on disk.')
          await sleep(2000)
          assert.equal(await shown(app), 'old note\nmy note')
          assert.equal(readFileSync(note, 'utf8'), 'their note\n')
        } finally { await app.close() }
      })
    }
  })

  test('a deleted folder goes alone, to the Trash and for good', async () => {
    const F = `Folder ${MARK}`
    const mine = { 'One.md': 'one\n', 'Sub/Two.md': 'two\n', 'Sub/Picture.png': 'not a picture\n' }
    const inside = (folder) => Object.fromEntries(Object.entries(mine).map(([k, v]) => [`${folder}/${k}`, v]))
    const neighbours = { [`${F}.md`]: 'a note of the same name\n', [`${F}b/One.md`]: 'b\n', 'Open.md': 'open\n', 'Zebra/One.md': 'z\n' }
    const app = await start({ files: { ...inside(F), ...inside(F + ' 2'), ...neighbours }, note: 'Open.md' })
    try {
      // The row of a folder and the row of the note beside it show the same name.
      const at = await app.evaluate(`(() => {
        const r = [...document.querySelectorAll('.tree-scroller .tr:not([hidden])')]
          .find((e) => e.textContent.trim() === ${JSON.stringify(F)} && e.getAttribute('aria-expanded') !== null)?.getBoundingClientRect()
        return r ? [r.x + r.width / 2, r.y + r.height / 2] : null
      })()`)
      assert.notEqual(at, null, 'the folder has no row')
      await click(app, at, 'right')
      await click(app, await find(app, '.ctx-item', 'Delete'))
      assert.equal(await app.evaluate(`document.querySelector('.nc-modal-title').textContent`), 'Delete folder')
      await click(app, await find(app, '.nc-modal-btn', 'Delete'))
      await until('the folder is still in the vault', () => !existsSync(join(app.vault, F)))
      assert.deepEqual(filesIn(app.vault), { ...inside(F + ' 2'), ...neighbours })
      assert.deepEqual(filesIn(join(TRASH, F)), mine)

      // A link goes, and never what it leads to.
      symlinkSync(join(app.vault, 'Zebra'), join(app.vault, F + ' 2', 'Sub', 'link'))
      mkdirSync(join(app.vault, F + ' 2', 'Empty'))
      const answer = await app.evaluate(`window.cairn.invoke('delete_entry', ${JSON.stringify({ path: F + ' 2', permanent: true })})`)
      assert.equal(answer.ok, true, JSON.stringify(answer))
      assert.equal(existsSync(join(app.vault, F + ' 2')), false)
      assert.deepEqual(filesIn(app.vault), neighbours)
      assert.deepEqual(readdirSync(TRASH).filter((n) => n.includes(MARK) && n.startsWith('Folder')), [F])
    } finally { await app.close() }
  })

  test('macOS changes no letter in a field for a secret or a name', async (t) => {
    const app = await start({ files: { ...PLAIN_FILES, 'Memoir.md': 'old day\n', 'Quick.md': 'quick\n' }, note: 'Creds.md' })
    /** The shortcut "omw" that every Mac has, then two spaces, at the speed of a hand.
     *  One key at a time, and after another word: only then every Mac replaces it. */
    const keys = () => osascript(
      'tell application "System Events"',
      `set frontmost of ${processOf(app)} to true`,
      'delay 0.3',
      ...[...'to omw a  b'].flatMap((k) => [`keystroke "${k}"`, 'delay 0.3']),
      'end tell'
    )
    const TYPED = 'to omw a  b'
    try {
      // First where nothing holds macOS back: a Mac that changes no text proves nothing.
      await openJournal(app, 'old day\n')
      const journalField = `document.getElementById('mm-editor')`
      assert.equal(await app.evaluate(emptied(journalField)), true)
      keys()
      await sleep(500)
      const changed = await app.evaluate(held(journalField))
      t.diagnostic(`the journal got ${JSON.stringify(changed)}`)
      assert.match(changed, /way!/, 'precondition: this Mac replaces "omw"')
      assert.equal(run('/usr/bin/defaults', ['read', '-g', 'NSAutomaticPeriodSubstitutionEnabled']).trim(), '1', 'precondition: this Mac makes a full stop of two spaces')
      assert.match(changed, /a  b$/, 'the journal')
      // Without a pause between the keys macOS puts its full stop over another letter.
      await click(app, await row(app, 'Quick'))
      await until('Quick does not open', async () => (await tab(app)) === 'Quick')
      await sleep(300)
      for (let i = 0; i < 4; i++) {
        await app.evaluate(`(V().focus(), V().dispatch({ changes: { from: 0, to: V().state.doc.length, insert: '' } }), 1)`)
        osascript('tell application "System Events"', `set frontmost of ${processOf(app)} to true`, 'delay 0.3', 'keystroke "one two  three"', 'delay 0.9', 'end tell')
        assert.equal(await shown(app), 'one two  three')
      }

      const wrong = []
      let fields = 0
      for (const [note, open, names] of PLAIN_PLACES) {
        await click(app, await row(app, note))
        await until(`${note} does not open`, async () => (await tab(app)) === note)
        for (const [name, field] of Object.entries(names)) {
          // Looked at for each field: a form can close when it loses the keys.
          const shows = (what) => app.evaluate(`(() => { try { return ${what}.checkVisibility() } catch { return false } })()`)
          await until(`${name} in ${note} does not open`, async () => {
            if (await app.evaluate(`(() => { try { return ${emptied(field)} } catch { return false } })()`)) return true
            // Again when nothing came of it: a note that is just being opened draws its
            // title anew, and a click that is under way then is lost.
            if (open && !(await shows(field)) && await shows(open)) {
              await click(app, await app.evaluate(`(() => { const r = ${open}.getBoundingClientRect(); return [r.x + Math.min(20, r.width / 2), r.y + r.height / 2] })()`))
              await sleep(500)
            }
            return false
          })
          keys()
          await sleep(300)
          const seen = await app.evaluate(held(field))
          if (seen !== TYPED) wrong.push([note, open, name, seen])
          fields += 1
        }
      }
      assert.deepEqual(wrong, [])
      assert.equal(fields, 18)
    } finally { await app.close() }
  })

  describe('a word that is typed just before the end is on the disk, and the next start shows its note', () => {
    const WAYS = {
      'Cmd+Q': (app) => {
        // One script types and quits, so no autosave comes between.
        osascript(
          'tell application "System Events"',
          `set frontmost of ${processOf(app)} to true`,
          'delay 0.5',
          'keystroke "lastword"',
          'keystroke "q" using command down',
          'end tell'
        )
      },
      SIGTERM: async (app) => {
        await type(app, 'lastword')
        process.kill(app.pid, 'SIGTERM')
      },
    }
    for (const [how, quit] of Object.entries(WAYS)) {
      test(how, async () => {
        const app = await start({ files: { 'First.md': 'first\n', 'Second.md': 'second\n' }, note: 'First.md' })
        let next = null
        try {
          await openNote(app, 'Second', 'second\n')
          await caretToEnd(app)
          await quit(app)
          await until('the app is still open', () => app.child.exitCode !== null || app.child.signalCode !== null, 15_000)
          assert.equal(app.child.exitCode, 0, app.stderr())
          assert.deepEqual(filesIn(app.vault), { 'First.md': 'first\n', 'Second.md': 'second\nlastword' })

          // As the Dock starts it: nothing says which vault or which note.
          next = await start({ files: {}, env: { CAIRN_STATE_DIR: app.stateDir, CAIRN_VAULT: undefined, CAIRN_PIXELTEST_NOTE: undefined } })
          assert.deepEqual([await tab(next), await shown(next)], ['Second', 'second\nlastword'])
        } finally {
          await next?.close()
          await app.close()
        }
      })
    }
  })
})
