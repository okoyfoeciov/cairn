// `node --test tests/frontend/*.test.mjs`.
//
// The journal page's own saving (`src/memoir.ts`).  It has its own buffer, its
// own timer and its own crash text, and none of the note editor's tests see it.
// The page runs for real on `_minidom.mjs`; the disk checks the time a save is
// based on, as the core does.

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'
import { installGlobals, AElement, ADocument } from './_minidom.mjs'

/** @type {any} */ let MO
/** Longer than the page's pause before a save. */
const PAUSE = 1_000
/** `FLAG_CRLF`: any value but 0 shows that it is passed on. */
const FLAGS = 2
const EIO = { kind: 'io', message: 'EIO: i/o error' }

/** The one dialog of this page: a test answers it by `page.answer`. */
const askTest = {
  name: 'modal',
  setup(build) {
    build.onResolve({ filter: /^\.\/modal$/ }, () => ({ path: 'modal', namespace: 'test' }))
    build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const openModal = (spec) => globalThis.__ask(spec)' }))
  },
}

before(async () => {
  MO = await importBundle("export * from './src/memoir.ts'", { plugins: [askTest] })
  installGlobals()
  AElement.prototype.appendChild ??= function (...kids) { return this.append(...kids) }
  const doc = new ADocument()
  doc.addEventListener = () => {}
  doc.hidden = false
  globalThis.document = doc
  globalThis.window = { setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a) }
})

const beats = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

/** The page on a disk with `text`, or with no journal at all (`null`). */
async function journal(t, text = 'day one\n') {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  t.mock.method(performance, 'now', () => Date.now() - 900_000)
  const disk = { text, mtimeMs: 1000, flags: FLAGS }
  const log = { writes: [], creates: 0, reads: 0, errors: [], drafts: [], dirty: [], firsts: 0, states: [], asked: [] }
  const page = {
    disk, log,
    /** The copies beside the journal: name -> text. */
    copies: new Map(),
    /** A test may put a promise here: the next read or write waits for it, or
     *  every write of the journal. */
    gate: null, writeGate: null, refuse: null, readFails: null, noCopies: null, createFails: null, answer: 'cancel',
    /** Runs once Memoir.md was made. */
    created: () => {},
    /** The states that the page told since the last call. */
    told: () => log.states.splice(0),
    /** Another program writes the journal. */
    outside(body) { disk.text = body; disk.mtimeMs += 100 },
    async tick(ms) { t.mock.timers.tick(ms); await beats() },
    /** Time goes by in small steps, so that a timer set on the way fires too. */
    async wait(ms) { for (; ms > 0; ms -= 100) await page.tick(Math.min(ms, 100)) },
    async type(more) { page.editor.value += more; page.editor.dispatch('input', {}); await beats() },
  }
  const wait = async () => { const g = page.gate; page.gate = null; if (g) await g }
  const pane = globalThis.document.createElement('div')
  globalThis.__ask = async (spec) => { log.asked.push(spec.title); return page.answer }
  page.view = MO.mountMemoir(pane, {
    path: 'Memoir.md',
    transport: {
      async readNote() {
        log.reads++
        if (page.readFails) throw page.readFails
        if (disk.text === null) throw { kind: 'notFound' }
        const got = { text: disk.text, mtimeMs: disk.mtimeMs, flags: disk.flags }
        await wait()
        return got
      },
      async writeNote(path, body, flags, base, create) {
        if (page.copies.has(path)) { page.copies.set(path, body); return { mtimeMs: 1 } }
        log.writes.push({ path, body, flags, base, create })
        await wait()
        await page.writeGate
        if (page.refuse) throw page.refuse
        if (disk.text === null) throw { kind: 'notFound', path }
        if (base !== null && base !== disk.mtimeMs) throw { kind: 'conflict' }
        disk.text = body
        disk.mtimeMs += 7
        return { mtimeMs: disk.mtimeMs }
      },
      async createNote(parent, name) {
        if (name !== 'Memoir') {
          if (page.noCopies) throw page.noCopies
          if (page.copies.has(name + '.md')) throw { kind: 'alreadyExists' }
          page.copies.set(name + '.md', '')
          return { path: name + '.md' }
        }
        if (page.createFails) throw page.createFails
        log.creates++
        if (disk.text !== null) throw { kind: 'alreadyExists' }
        disk.text = ''
        disk.mtimeMs += 100
        page.created()
        return { path: 'Memoir.md' }
      },
    },
    onDirtyChanged: (d) => log.dirty.push(d),
    onFirstCreate: () => { log.firsts++ },
    onError: (e, where) => log.errors.push([where, e?.kind]),
    onDraft: (d) => log.drafts.push(d),
    onSaveState: (state, err) => log.states.push(err ? [state, err.kind] : [state]),
  })
  page.editor = pane.descendants().find((e) => e.tagName === 'TEXTAREA')
  page.view.show()
  await beats()
  return page
}

function later() {
  let open
  const p = new Promise((r) => { open = r })
  return { p, open }
}

test('typing in the journal is saved by itself, again and again, each time on the last save', async (t) => {
  const j = await journal(t)
  await j.type('one ')
  assert.deepEqual(j.log.dirty, [true])
  assert.equal(j.log.writes.length, 0, 'it waits for a pause')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'day one\none ')
  assert.deepEqual(j.log.dirty, [true, false])
  await j.type('two ')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'day one\none two ')
  assert.deepEqual(j.log.writes.map(({ path, flags, base, create }) => [path, flags, base, create]),
    [['Memoir.md', FLAGS, 1000, false], ['Memoir.md', FLAGS, 1007, false]])
  assert.deepEqual(j.log.errors, [])
  await j.tick(10 * PAUSE)
  assert.equal(j.log.writes.length, 2, 'and nothing is written when there is nothing new')
})

test('text typed during a save is saved after it', async (t) => {
  const j = await journal(t)
  const slow = later()
  await j.type('one ')
  j.gate = slow.p
  await j.tick(PAUSE)
  await j.type('two ')
  await j.tick(PAUSE)
  assert.equal(j.log.writes.length, 1, 'never two saves at a time')
  assert.equal(j.view.isDirty(), true)
  slow.open()
  await beats()
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'day one\none two ')
  assert.equal(j.view.isDirty(), false)
})

// A quit, a vault switch and a reload act on this answer.
test('flush never says "saved" while there is text that is not', async (t) => {
  for (const refuse of [null, { kind: 'io' }]) {
    const j = await journal(t)
    const slow = later()
    await j.type('one ')
    j.gate = slow.p
    /** What the caller is told, and what is true at that moment. */
    const then = (said) => () => ({ said, unsaved: j.view.isDirty(), disk: j.disk.text })
    const flushed = j.view.flush().then(then('saved'), then('not saved'))
    await beats()
    await j.type('two ')
    j.refuse = refuse
    slow.open()
    await beats()
    for (let i = 0; i < 20; i++) await j.tick(50)
    const { said, unsaved, disk } = await flushed
    if (said === 'saved') assert.deepEqual([unsaved, disk], [false, 'day one\none two '])
    else assert.equal(unsaved, true)
    if (refuse) assert.deepEqual([said, disk], ['not saved', 'day one\n'])
    t.mock.timers.reset()
  }
})

test('flush waits for a save that is already on its way', async (t) => {
  const j = await journal(t)
  const slow = later()
  await j.type('one ')
  j.gate = slow.p
  await j.tick(PAUSE)
  assert.deepEqual([j.log.writes.length, j.view.isDirty()], [1, false])
  let done = false
  const flushed = j.view.flush().then(() => { done = true })
  await j.tick(200)
  assert.equal(done, false, 'the save can still be refused')
  slow.open()
  await beats()
  await j.tick(200)
  await flushed
  assert.equal(j.disk.text, 'day one\none ')
})

test('a refused save keeps the text, says so, and the next one can still save it', async (t) => {
  const j = await journal(t)
  await j.type('one ')
  j.refuse = { kind: 'io' }
  await j.tick(PAUSE)
  assert.equal(j.editor.value, 'day one\none ')
  assert.equal(j.view.isDirty(), true)
  assert.deepEqual(j.log.errors, [['flush-memoir', 'io']])
  j.refuse = null
  j.editor.dispatch('blur', {})
  await j.tick(1)
  assert.equal(j.disk.text, 'day one\none ')
})

test('the crash text follows the journal: the text and its base, then null when it is on the disk', async (t) => {
  const j = await journal(t)
  const draft = (text, baseMtimeMs) => ({ path: 'Memoir.md', text, baseMtimeMs, flags: FLAGS, state: 'live' })
  await j.type('one ')
  await j.tick(300)
  assert.deepEqual(j.log.drafts, [draft('day one\none ', 1000)])
  await j.tick(PAUSE)
  assert.deepEqual(j.log.drafts.at(-1), null)
  /* Typed during a save: it goes on top of what that save wrote. */
  const slow = later()
  await j.type('two ')
  j.gate = slow.p
  await j.tick(PAUSE)
  await j.type('three ')
  slow.open()
  await beats()
  await j.tick(300)
  assert.deepEqual(j.log.drafts.filter(Boolean).at(-1), draft('day one\none two three ', 1014))
  await j.tick(PAUSE)
  assert.equal(j.log.drafts.at(-1), null)
  /* A save that is refused: the text is only here. */
  await j.type('four ')
  j.refuse = { kind: 'io' }
  await j.tick(PAUSE)
  await j.tick(300)
  assert.deepEqual(j.log.drafts.at(-1), draft('day one\none two three four ', 1021))
})

test('crash text is put back on its own base, and is saved by itself', async (t) => {
  const j = await journal(t)
  const d = { path: 'Memoir.md', text: 'day one\nlost and found\n', baseMtimeMs: 1000, flags: 3, state: 'live' }
  assert.equal(j.view.restoreDraft({ ...d, baseMtimeMs: null }), false, 'text without a base would overwrite')
  assert.equal(j.view.restoreDraft({ ...d, path: 'Other.md' }), false)
  assert.equal(j.view.restoreDraft(d), true)
  assert.equal(j.editor.value, d.text)
  assert.equal(j.editor.readOnly, false)
  assert.equal(j.view.isDirty(), true)
  await j.tick(300)
  assert.equal(j.log.drafts.at(-1)?.text, d.text, 'a second crash would lose it')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, d.text)
  assert.equal(j.log.writes.at(-1).flags, 3)

  await j.type('newer ')
  assert.equal(j.view.restoreDraft(d), false, 'it would replace what is being typed')
  assert.match(j.editor.value, /newer $/)
})

test('crash text over a journal that changed since is a conflict, and overwrites nothing', async (t) => {
  const j = await journal(t, 'from the other machine\n')
  assert.equal(j.view.restoreDraft({ path: 'Memoir.md', text: 'mine\n', baseMtimeMs: 900, flags: FLAGS, state: 'live' }), true)
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'from the other machine\n')
  assert.deepEqual(j.log.errors, [['flush-memoir', 'conflict']])
  assert.equal(j.editor.value, 'mine\n')
  assert.equal(j.view.isDirty(), true)
})

test('crash text put back before the journal is read is not replaced by that read', async (t) => {
  const j = await journal(t)
  j.view.reset()
  const slow = later()
  j.gate = slow.p
  j.view.show()
  await beats()
  assert.equal(j.view.restoreDraft({ path: 'Memoir.md', text: 'mine\n', baseMtimeMs: 1000, flags: FLAGS, state: 'live' }), true)
  slow.open()
  await beats()
  assert.equal(j.editor.value, 'mine\n')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'mine\n')
})

test('what is typed while an outside edit is read stays, and does not overwrite that edit', async (t) => {
  const j = await journal(t)
  const slow = later()
  j.disk.text = 'outside\n'
  j.disk.mtimeMs += 100
  j.gate = slow.p
  j.view.externalChange()
  await beats()
  await j.type('mine ')
  slow.open()
  await beats()
  assert.equal(j.editor.value, 'day one\nmine ')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'outside\n')
  assert.deepEqual(j.log.errors, [['flush-memoir', 'conflict']])
})

test('an outside edit that is read during a save does not replace the text of that save', async (t) => {
  const j = await journal(t)
  const [read, write] = [later(), later()]
  j.gate = read.p
  j.view.externalChange()
  await beats()
  await j.type('mine ')
  j.gate = write.p
  await j.tick(PAUSE)
  assert.equal(j.log.writes.length, 1, 'fixture: the save runs')
  read.open()
  await beats()
  assert.equal(j.editor.value, 'day one\nmine ')
  write.open()
  await beats()
  await j.type('more ')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'day one\nmine more ')
})

test('after an outside edit the next save goes on top of it, with its line endings', async (t) => {
  const j = await journal(t)
  Object.assign(j.disk, { text: 'outside\n', mtimeMs: 5000, flags: 0 })
  j.view.externalChange()
  await beats()
  assert.equal(j.editor.value, 'outside\n')
  await j.type('mine ')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'outside\nmine ')
  assert.deepEqual([j.log.writes[0].base, j.log.writes[0].flags], [5000, 0])
})

test('a vault without a journal gets one, and it can be written in', async (t) => {
  const j = await journal(t, null)
  assert.deepEqual([j.log.creates, j.log.firsts, j.editor.readOnly], [1, 1, false])
  await j.type('first ')
  await j.tick(PAUSE)
  assert.equal(j.disk.text, 'first ')
})

test('a journal that cannot be read is not made anew, and takes no text', async (t) => {
  const j = await journal(t)
  j.view.reset()
  j.readFails = { kind: 'io' }
  j.view.show()
  await beats()
  assert.equal(j.log.creates, 0)
  assert.deepEqual(j.log.errors, [['open-memoir', 'io']])
  assert.equal(j.editor.readOnly, true)
  j.readFails = null
  j.view.show()
  await beats()
  assert.equal(j.editor.value, 'day one\n', 'the next visit tries again')
  assert.equal(j.editor.readOnly, false)
})

test('nothing of the last vault is saved or sent after a switch', async (t) => {
  const j = await journal(t)
  await j.type('old ')
  await j.tick(300)
  j.view.reset()
  assert.equal(j.log.drafts.at(-1), null, 'the crash text of a vault that was let go')
  const before = j.log.writes.length
  await j.tick(5 * PAUSE)
  assert.equal(j.log.writes.length, before)
  assert.deepEqual([j.editor.value, j.editor.readOnly, j.view.isDirty(), j.view.visible()], ['', true, false, false])
})

/* ═══ Typing without a pause (§7.2) ═══════════════════════════════════════ */

test('typing without a pause is saved at the latest 5 s after the first unsaved key', async (t) => {
  const j = await journal(t)
  const at = []
  let seen = 0
  for (let ms = 0; ms < 15_000; ms += 300) {
    await j.type('x')
    await j.tick(300)
    if (j.log.writes.length > seen) { seen = j.log.writes.length; at.push(ms + 300) }
  }
  assert.deepEqual(at, [5_100, 10_200], 'the limit counts again from the first key after each save')
  assert.deepEqual(j.log.errors, [])
  await j.tick(PAUSE)
  assert.equal(j.disk.text, j.editor.value)
})

test('a clock that is set back does not put the save off', async (t) => {
  const j = await journal(t)
  let mono = 0
  t.mock.method(performance, 'now', () => mono)
  t.mock.method(Date, 'now', () => 1_000_000 - 100 * mono)
  for (; mono < 6_000; mono += 300) { await j.type('x'); await j.tick(300) }
  assert.equal(j.log.writes.length, 1)
})

/* ═══ After a refused save ════════════════════════════════════════════════ */

test('a save that failed is said at once and tried again every 5 s, on the same base', async (t) => {
  const j = await journal(t)
  await j.type('one ')
  j.refuse = EIO
  await j.wait(PAUSE)
  assert.deepEqual(j.told(), [['failed', 'io']])
  assert.equal(j.editor.readOnly, false)
  await j.wait(20_000)
  assert.equal(j.log.writes.length, 5, 'no key, and still four more tries')
  assert.deepEqual(j.told(), [], 'the same state is not told again')
  assert.ok(j.log.writes.every((w) => w.base === 1000 && w.create === false))
  j.refuse = { ...EIO, message: 'ENOSPC: no space left on device' }
  await j.wait(5_000)
  assert.deepEqual(j.told(), [['failed', 'io']], 'another reason is news')
  j.refuse = null
  await j.wait(5_000)
  assert.equal(j.disk.text, 'day one\none ')
  assert.deepEqual(j.told(), [['ok']])
  const n = j.log.writes.length
  await j.wait(20_000)
  assert.equal(j.log.writes.length, n, 'and then nothing more')
})

test('an entry that is too long is tried again after the next key, a lost vault not by itself', async (t) => {
  for (const kind of ['tooLarge', 'vaultLost']) {
    const j = await journal(t)
    await j.type('one ')
    j.refuse = { kind, bytes: 9_000_000 }
    await j.wait(PAUSE)
    assert.deepEqual(j.told(), [['failed', kind]])
    await j.wait(20_000)
    assert.equal(j.log.writes.length, 1, kind)
    j.refuse = null
    if (kind === 'tooLarge') { await j.type('two '); await j.wait(PAUSE) } else await j.view.retry()
    assert.equal(j.disk.text, j.editor.value)
    assert.deepEqual(j.told(), [['ok']])
    t.mock.timers.reset()
  }
})

test('after a conflict nothing is written by itself, and typing goes on', async (t) => {
  const j = await journal(t)
  await j.type('one ')
  j.outside('theirs\n')
  await j.wait(PAUSE)
  assert.deepEqual(j.told(), [['conflict', 'conflict']])
  await j.type('two ')
  j.editor.dispatch('blur', {})
  await j.wait(30_000)
  assert.equal(j.log.writes.length, 1)
  assert.deepEqual([j.editor.value, j.editor.readOnly, j.disk.text], ['day one\none two ', false, 'theirs\n'])
  assert.equal(await j.view.flush().then(() => 'saved', (e) => e.kind), 'conflict', 'a quit must hear of it')
  await j.wait(PAUSE)
  assert.equal(j.log.drafts.at(-1).text, 'day one\none two ', 'the crash text goes on')
})

test('a vault that is let go is not written to by a retry', async (t) => {
  const j = await journal(t)
  await j.type('one ')
  j.refuse = EIO
  await j.wait(PAUSE)
  j.told()
  j.view.reset()
  assert.deepEqual(j.told(), [['ok']])
  j.refuse = null
  await j.wait(20_000)
  assert.equal(j.log.writes.length, 1)
  assert.equal(j.disk.text, 'day one\n')
})

test('a reading that failed is tried again after 1 s, then every 5 s, while the journal is in front', async (t) => {
  const j = await journal(t)
  j.outside('theirs\n')
  j.readFails = EIO
  j.view.externalChange()
  await beats()
  const start = j.log.reads
  await j.wait(900)
  assert.equal(j.log.reads, start)
  await j.wait(200)
  assert.equal(j.log.reads, start + 1)
  await j.wait(10_000)
  assert.equal(j.log.reads, start + 3)
  assert.deepEqual(j.log.errors, [['reload-memoir', 'io']])
  j.view.hide()
  await j.wait(20_000)
  assert.ok(j.log.reads <= start + 4, 'behind a note it would take the place of the open note in the core')
  j.view.show()
  await beats()
  j.readFails = null
  await j.wait(1_100)
  assert.equal(j.editor.value, 'theirs\n')
  await j.type('mine ')
  await j.wait(PAUSE)
  assert.equal(j.disk.text, 'theirs\nmine ')
  const end = j.log.reads
  await j.wait(20_000)
  assert.equal(j.log.reads, end)
})

/* ═══ Another version on the disk (§7.3 case 7) ═══════════════════════════ */

/** An entry that another program made a conflict. */
async function conflict(t) {
  const j = await journal(t)
  await j.type('mine ')
  j.outside('theirs\n')
  await j.wait(PAUSE)
  assert.deepEqual(j.told(), [['conflict', 'conflict']], 'fixture')
  j.log.writes.length = 0
  return j
}

test('Keep mine: the other version goes beside the journal, then the entry is saved on top of it', async (t) => {
  const j = await conflict(t)
  const theirs = j.disk.mtimeMs
  await j.view.keepMine()
  assert.deepEqual([...j.copies], [['Memoir.conflict-1001.md', 'theirs\n']])
  assert.equal(j.disk.text, 'day one\nmine ')
  assert.deepEqual(j.log.writes.map((w) => [w.base, w.create]), [[theirs, false]])
  assert.deepEqual(j.told(), [['ok']])
  await j.type('more ')
  await j.wait(PAUSE)
  assert.equal(j.disk.text, 'day one\nmine more ', 'and it saves itself again')
})

test('Keep mine over a version that is newer than the copy is refused, and the bar is back', async (t) => {
  const j = await conflict(t)
  const slow = later()
  j.gate = slow.p
  const kept = j.view.keepMine()
  await beats()
  j.outside('theirs again\n')
  slow.open()
  await kept
  assert.equal(j.disk.text, 'theirs again\n')
  assert.deepEqual(j.told(), [['conflict', 'conflict']])
  await j.view.keepMine()
  assert.deepEqual([...j.copies.values()], ['theirs\n', 'theirs again\n'])
  assert.equal(j.disk.text, 'day one\nmine ')
})

test('Keep mine without a copy asks first; only a yes overwrites', async (t) => {
  const j = await conflict(t)
  j.noCopies = EIO
  await j.view.keepMine()
  assert.deepEqual(j.log.asked, ['The other version could not be kept.'])
  assert.deepEqual([j.log.writes.length, j.disk.text, j.view.isDirty()], [0, 'theirs\n', true])
  assert.deepEqual(j.told(), [['conflict', 'conflict']])
  j.answer = 'overwrite'
  await j.view.keepMine()
  assert.deepEqual(j.log.writes.map((w) => [w.base, w.create]), [[null, false]])
  assert.equal(j.disk.text, 'day one\nmine ')
  assert.deepEqual(j.told(), [['ok']])
})

test('typed during Keep mine: it is saved after it', async (t) => {
  const j = await conflict(t)
  const slow = later()
  j.gate = slow.p
  const kept = j.view.keepMine()
  await beats()
  const write = later()
  j.gate = write.p
  slow.open()
  await beats()
  await j.type('late ')
  write.open()
  await kept
  assert.equal(j.disk.text, 'day one\nmine ')
  await j.wait(PAUSE)
  assert.equal(j.disk.text, 'day one\nmine late ')
})

test('Reload from disk: the version there, and the unsaved words are gone', async (t) => {
  const j = await conflict(t)
  await j.view.reloadFromDisk()
  assert.deepEqual([j.editor.value, j.view.isDirty()], ['theirs\n', false])
  assert.deepEqual(j.told(), [['ok']])
  assert.equal(j.log.drafts.at(-1), null)
  await j.type('on top ')
  await j.wait(PAUSE)
  assert.equal(j.disk.text, 'theirs\non top ')
})

test('Reload from disk that cannot read, or that comes after new words, drops nothing', async (t) => {
  const j = await conflict(t)
  j.readFails = EIO
  await j.view.reloadFromDisk()
  assert.equal(j.editor.value, 'day one\nmine ')
  assert.deepEqual(j.told(), [['failed', 'io']])
  await j.wait(5_100)
  assert.deepEqual(j.told(), [['conflict', 'conflict']])
  j.readFails = null
  const slow = later()
  j.gate = slow.p
  const done = j.view.reloadFromDisk()
  await beats()
  await j.type('more ')
  slow.open()
  await done
  assert.equal(j.editor.value, 'day one\nmine more ')
  assert.deepEqual(j.told(), [['conflict', 'conflict']])
  assert.equal(j.disk.text, 'theirs\n')
})

test('Keep mine when the other version is gone by now: nothing is written, and that is said', async (t) => {
  const j = await conflict(t)
  j.disk.text = null
  await j.view.keepMine()
  assert.deepEqual(j.told(), [['conflict', 'conflict']])
  assert.equal(j.log.writes.length, 0)
  await j.wait(2_100)
  assert.deepEqual(j.told(), [['gone', 'notFound']])
  assert.equal(j.disk.text, null)
})

test('Keep mine whose save fails is tried again without a second question', async (t) => {
  const j = await conflict(t)
  j.refuse = EIO
  await j.view.keepMine()
  assert.deepEqual(j.told(), [['failed', 'io']])
  j.refuse = null
  await j.wait(5_100)
  assert.equal(j.disk.text, 'day one\nmine ')
  assert.deepEqual(j.told(), [['ok']])
  assert.equal(j.copies.size, 1)
})

test('words typed during a slow Keep mine are saved after it', async (t) => {
  const j = await conflict(t)
  const slow = later()
  j.writeGate = slow.p
  const done = j.view.keepMine()
  await beats()
  assert.equal(j.log.writes.length, 1)
  await j.type('more ')
  await j.wait(PAUSE)
  slow.open()
  await done
  await j.wait(PAUSE)
  assert.deepEqual([j.disk.text, j.view.isDirty()], ['day one\nmine more ', false])
})

test('two clicks are one, and a button of another state does nothing', async (t) => {
  const j = await conflict(t)
  await Promise.all([j.view.keepMine(), j.view.keepMine(), j.view.reloadFromDisk()])
  assert.equal(j.copies.size, 1)
  assert.equal(j.disk.text, 'day one\nmine ')
  j.told()
  await j.type('more ')
  j.refuse = EIO
  await j.wait(PAUSE)
  const [writes, creates] = [j.log.writes.length, j.log.creates]
  j.refuse = null
  await j.view.keepMine()
  await j.view.saveAgain()
  assert.deepEqual([j.log.writes.length, j.log.creates, j.copies.size], [writes, creates, 1])
  assert.deepEqual(j.told().map((s) => s[0]), ['failed', 'failed', 'failed'], 'and the bar is still true')
})

test('a vault switch during an answer to the bar writes nothing and changes nothing', async (t) => {
  for (const act of ['keepMine', 'reloadFromDisk']) {
    const j = await conflict(t)
    const slow = later()
    j.gate = slow.p
    const done = j.view[act]()
    await beats()
    j.view.reset()
    slow.open()
    await done
    await j.wait(10_000)
    assert.deepEqual([j.log.writes.length, j.disk.text, j.editor.value, j.view.isDirty()], [0, 'theirs\n', '', false], act)
    assert.deepEqual(j.told(), [['ok']], act)
    t.mock.timers.reset()
  }
})

/* ═══ Memoir.md is gone (§7.3 case 5) ═════════════════════════════════════ */

async function gone(t) {
  const j = await journal(t)
  await j.type('mine ')
  j.disk.text = null
  await j.wait(PAUSE + 2_000)
  assert.deepEqual(j.told(), [['gone', 'notFound']], 'fixture')
  return j
}

test('a journal that is away for a moment is saved when it is back, and nothing is said', async (t) => {
  const j = await journal(t)
  await j.type('mine ')
  j.disk.text = null
  await j.wait(PAUSE)
  assert.equal(j.log.writes.length, 1)
  j.disk.text = 'day one\n'
  await j.wait(1_100)
  assert.equal(j.disk.text, 'day one\nmine ')
  assert.deepEqual(j.told(), [])
})

test('a journal that is gone is said after 2 s, stays editable, and is not made again by itself', async (t) => {
  const j = await gone(t)
  await j.type('more ')
  j.editor.dispatch('blur', {})
  await j.wait(30_000)
  assert.deepEqual([j.disk.text, j.log.creates, j.editor.readOnly], [null, 0, false])
  assert.ok(j.log.writes.length >= 7 && j.log.writes.every((w) => w.base === 1000 && !w.create), 'it looks again and again')
  assert.deepEqual(j.told(), [])
  assert.equal(await j.view.flush().then(() => 'saved', (e) => e.kind), 'notFound')
  assert.equal(j.view.unsaved(), true)
})

test('the journal that comes back: the old one is saved into, another one is a conflict', async (t) => {
  for (const same of [true, false]) {
    const j = await gone(t)
    if (same) j.disk.text = 'day one\n'
    else j.outside('restored\n')
    await j.wait(5_100)
    assert.equal(j.disk.text, same ? 'day one\nmine ' : 'restored\n')
    assert.deepEqual(j.told(), [same ? ['ok'] : ['conflict', 'conflict']])
    t.mock.timers.reset()
  }
})

test('Save it again makes Memoir.md, once, with the entry in it', async (t) => {
  const j = await gone(t)
  const firsts = j.log.firsts
  await j.view.saveAgain()
  assert.deepEqual([j.disk.text, j.log.creates, j.log.firsts - firsts], ['day one\nmine ', 1, 1])
  assert.notEqual(j.log.writes.at(-1).base, null, 'a version of another program may have come in between')
  assert.equal(j.log.writes.at(-1).flags, FLAGS)
  assert.deepEqual(j.told(), [['ok']])
})

test('Save it again on a journal that came back does not write over it', async (t) => {
  for (const when of ['before the click', 'before the page reads the new file', 'after it']) {
    const j = await gone(t)
    const slow = later()
    if (when === 'before the click') j.outside('restored\n')
    if (when === 'before the page reads the new file') j.created = () => j.outside('restored\n')
    if (when === 'after it') j.gate = slow.p
    const done = j.view.saveAgain()
    await beats()
    if (when === 'after it') j.outside('restored\n')
    slow.open()
    await done
    assert.equal(j.disk.text, 'restored\n', when)
    assert.deepEqual(j.told(), [['conflict', 'conflict']], when)
    assert.equal(j.editor.value, 'day one\nmine ', when)
    t.mock.timers.reset()
  }
})

test('Save it again that cannot make the file says why, and the entry stays', async (t) => {
  const j = await gone(t)
  j.createFails = EIO
  await j.view.saveAgain()
  assert.deepEqual(j.told(), [['failed', 'io']])
  assert.deepEqual([j.disk.text, j.editor.value, j.view.isDirty()], [null, 'day one\nmine ', true])
})

test('an absence in one vault does not count in the next', async (t) => {
  const j = await journal(t)
  await j.type('mine ')
  j.disk.text = null
  await j.wait(PAUSE)
  j.view.reset()
  j.disk.text = 'other vault\n'
  j.view.show()
  await j.wait(3_000)
  j.told()
  await j.type('yours ')
  j.disk.text = null
  await j.wait(PAUSE)
  assert.deepEqual(j.told(), [])
})

test('each absence of the file counts for itself', async (t) => {
  const j = await journal(t)
  for (const word of ['one ', 'two ']) {
    const before = j.disk.text
    await j.type(word)
    j.disk.text = null
    await j.wait(PAUSE + 500)
    j.disk.text = before
    await j.wait(3_000)
    assert.equal(j.disk.text, before + word)
  }
  // Another refusal in between: nobody knows any more how long it has been away.
  const before = j.disk.text
  await j.type('three ')
  j.disk.text = null
  await j.wait(PAUSE)
  j.refuse = EIO
  await j.wait(PAUSE + 500)
  j.disk.text = before
  j.refuse = { kind: 'notFound', path: 'Memoir.md' }
  j.told()
  await j.wait(4_500)
  j.refuse = null
  await j.wait(1_200)
  assert.deepEqual(j.told(), [['ok']])
})

test('Discard drops the entry and opens the journal as at the first visit', async (t) => {
  const j = await gone(t)
  j.view.discard()
  await beats()
  assert.deepEqual([j.editor.value, j.view.isDirty(), j.editor.readOnly, j.disk.text], ['', false, false, ''])
  assert.deepEqual(j.told(), [['ok']])
  assert.equal(j.log.drafts.at(-1), null)
  const n = j.log.writes.length
  await j.wait(20_000)
  assert.equal(j.log.writes.length, n, 'the dropped entry is not saved after all')
  await j.type('new ')
  await j.wait(PAUSE)
  assert.equal(j.disk.text, 'new ')
})

test('a clean page whose file goes away says nothing before there is text to lose', async (t) => {
  const j = await journal(t)
  j.disk.text = null
  j.view.externalChange()
  await j.wait(20_000)
  assert.deepEqual(j.told(), [])
  assert.equal(j.editor.value, 'day one\n')
  await j.type('mine ')
  await j.wait(PAUSE + 2_000)
  assert.deepEqual(j.told(), [['gone', 'notFound']])
})

/* ═══ A quit while somebody types (§1.6) ══════════════════════════════════ */

test('flush saves what was typed during its save, up to four times, and stops at a refusal', async (t) => {
  for (const [rounds, want] of [[3, 'saved'], [4, 'not saved']]) {
    const j = await journal(t)
    await j.type('0 ')
    let slow = later()
    j.gate = slow.p
    const flushed = j.view.flush().then(() => 'saved', () => 'not saved')
    for (let i = 1; i <= rounds; i++) {
      await beats()
      await j.type(i + ' ')
      const next = later()
      const open = slow.open
      if (i < rounds) { slow = next; j.gate = next.p }
      open()
    }
    assert.equal(await flushed, want)
    assert.equal(j.log.writes.length, 4)
    assert.equal(j.view.unsaved(), want === 'not saved')
    assert.deepEqual(j.log.errors, [], 'nothing was refused')
    t.mock.timers.reset()
  }
  const j = await journal(t)
  await j.type('0 ')
  j.refuse = EIO
  assert.equal(await j.view.flush().then(() => 'saved', (e) => e.kind), 'io')
  assert.equal(j.log.writes.length, 1)
})

/* ═══ The core hears of Memoir.md again ═══════════════════════════════════ */

test('reclaim reads a clean page at once, and an unsaved one after its next good save', async (t) => {
  const j = await journal(t)
  j.disk.text = 'theirs\n'
  j.disk.mtimeMs += 100
  j.view.reclaim()
  await beats()
  assert.equal(j.editor.value, 'theirs\n')
  await j.type('mine ')
  const reads = j.log.reads
  j.view.reclaim()
  await beats()
  assert.equal(j.log.reads, reads, 'nothing is read under unsaved text')
  await j.wait(PAUSE)
  assert.equal(j.disk.text, 'theirs\nmine ')
  assert.equal(j.log.reads, reads + 1)
  await j.type('more ')
  await j.wait(PAUSE)
  assert.equal(j.log.reads, reads + 1, 'once is enough')
})

test('a reading that was put off does not come after the journal was left', async (t) => {
  const j = await journal(t)
  await j.type('mine ')
  j.view.reclaim()
  const reads = j.log.reads
  await j.view.flush()
  j.view.hide()
  await j.wait(PAUSE)
  assert.equal(j.log.reads, reads, 'it would take the place of the note that is opened')
})

test('an outside change of a clean page leaves the caret and the selection with their words', async (t) => {
  const old = 'one two six\n'
  for (const [next, [from, to], want] of [
    ['one two six\nadded\n', [4, 7], 'two'],
    ['added\none two six\n', [4, 7], 'two'],
    ['one 5 two six\n', [5, 11], 'wo six'],
    ['one six\n', [8, 11], 'six'],
    ['one six\n', [5, 6], ''],
    ['', [4, 7], ''],
  ]) {
    const j = await journal(t, old)
    j.editor.setSelectionRange = (a, b) => { j.editor.selectionStart = a; j.editor.selectionEnd = b }
    j.editor.setSelectionRange(from, to)
    j.editor.scrollTop = 40
    j.outside(next)
    j.view.externalChange()
    await beats()
    assert.equal(j.editor.value, next)
    assert.equal(next.slice(j.editor.selectionStart, j.editor.selectionEnd), want, JSON.stringify(next))
    assert.equal(j.editor.scrollTop, 40)
    t.mock.timers.reset()
  }
})

test('reclaim while the journal is still being read for the first time reads once more', async (t) => {
  const j = await journal(t)
  j.view.reset()
  const slow = later()
  j.gate = slow.p
  j.view.show()
  await beats()
  const reads = j.log.reads
  j.view.reclaim()
  j.outside('theirs\n')
  slow.open()
  await beats()
  assert.deepEqual([j.log.reads, j.editor.value], [reads + 1, 'theirs\n'])
})

test('a save that was due when the conflict came is not tried', async (t) => {
  const j = await journal(t)
  await j.type('mine ')
  j.outside('theirs\n')
  const slow = later()
  j.gate = slow.p
  const flushed = j.view.flush().catch(() => {})
  await beats()
  await j.type('more ')
  slow.open()
  await flushed
  assert.deepEqual(j.told(), [['conflict', 'conflict']])
  await j.wait(10_000)
  assert.equal(j.log.writes.length, 1)
})
