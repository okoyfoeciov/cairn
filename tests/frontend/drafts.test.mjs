// Spec: CONTRACT.md §0.64 E117 — the unsaved text the main process holds for a
// page that dies.  `electron-shell/crash-draft.test.mjs` is the real-engine half.

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeTime } from './_clock.mjs'
import { askAfterCrashLoop, createCrashLoop, createDraftStore, createUnsaved } from '../../electron-shell/drafts.mjs'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const draft = (over = {}) => ({
  path: 'a.md', text: 'mine', baseMtimeMs: 100, flags: 0, state: 'live', root: '/v', ...over,
})

/* ── the store ─────────────────────────────────────────────────────────── */

test('the newest text per kind is held, and null lets it go', () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft() })
  s.put({ kind: 'note', draft: draft({ text: 'mine too' }) })
  s.put({ kind: 'memoir', draft: draft({ path: 'Memoir.md', text: 'day' }) })
  assert.deepEqual(s.all().map((d) => [d.kind, d.text]), [['note', 'mine too'], ['memoir', 'day']])
  s.put({ kind: 'note', draft: null })
  assert.deepEqual(s.all().map((d) => d.kind), ['memoir'])
})

test('handing the drafts over does not drop them: a second crash still has them', () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft() })
  s.all()
  assert.equal(s.all().length, 1)
})

test('a malformed payload is refused and does not disturb what is held', () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft() })
  const bad = [
    null, undefined, 7, {}, { kind: 'other', draft: draft() }, { kind: 'note' }, { kind: 'note', draft: 'x' },
    { kind: 'note', draft: draft({ path: '' }) }, { kind: 'note', draft: draft({ text: 1 }) },
    { kind: 'note', draft: draft({ baseMtimeMs: undefined }) }, { kind: 'note', draft: draft({ state: 'x' }) },
    { kind: 'note', draft: draft({ root: 3 }) }, { kind: 'note', draft: draft({ flags: '0' }) },
  ]
  for (const b of bad) assert.equal(s.put(b), false, JSON.stringify(b))
  assert.deepEqual(s.all(), [{ kind: 'note', ...draft() }])
})

/** A write the test can land or refuse when it likes. */
function slowWrite(s, args) {
  let ok, no
  const done = s.track(args, () => new Promise((r, j) => { ok = r; no = j }))
  return { land: (mtimeMs) => { ok({ mtimeMs }); return done }, refuse: (e) => { no(e); return done } }
}

test('a save that lands drops the older copy it carried: old text never replaces new', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft({ text: 'a' }) })
  await slowWrite(s, { path: 'a.md', baseMtimeMs: 100 }).land(200)
  assert.deepEqual(s.all(), [])
})

test('text sent after the save started is newer than it, and takes its base', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft({ text: 'a' }) })
  const w = slowWrite(s, { path: 'a.md', baseMtimeMs: 100 })
  s.put({ kind: 'note', draft: draft({ text: 'abc' }) })
  await w.land(200)
  assert.deepEqual([s.all()[0].text, s.all()[0].baseMtimeMs], ['abc', 200])
  // And once more before the page learns of the receipt.
  s.put({ kind: 'note', draft: draft({ text: 'abcd' }) })
  assert.deepEqual([s.all()[0].text, s.all()[0].baseMtimeMs], ['abcd', 200])
})

test('Keep mine overwrites with no base: later text still takes the new one and leaves the conflict', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft({ state: 'conflict' }) })
  const w = slowWrite(s, { path: 'a.md', baseMtimeMs: null })
  s.put({ kind: 'note', draft: draft({ text: 'more', state: 'conflict' }) })
  await w.land(200)
  assert.deepEqual([s.all()[0].baseMtimeMs, s.all()[0].state], [200, 'live'])
})

test('a refused save changes nothing that is held, and still reaches the caller', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft() })
  await assert.rejects(slowWrite(s, { path: 'a.md', baseMtimeMs: 100 }).refuse(new Error('conflict')), /conflict/)
  assert.deepEqual(s.all(), [{ kind: 'note', ...draft() }])
})

test('a write to another note, or a base the write did not replace, moves nothing', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft() })
  await slowWrite(s, { path: 'b.md', baseMtimeMs: 100 }).land(200)
  assert.equal(s.all()[0].baseMtimeMs, 100)
  await slowWrite(s, { path: 'a.md', baseMtimeMs: 100 }).land(200)
  // The file moved again since: this base is from neither side of that write.
  s.put({ kind: 'note', draft: draft({ baseMtimeMs: 150, state: 'conflict' }) })
  assert.deepEqual([s.all()[0].baseMtimeMs, s.all()[0].state], [150, 'conflict'])
})

test('a reload waits for a save under way, but not for ever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = createDraftStore()
  let went = false
  const w = slowWrite(s, { path: 'a.md', baseMtimeMs: 100 })
  const waiting = s.settled(2000).then(() => { went = true })
  await Promise.resolve()
  assert.equal(went, false)
  t.mock.timers.tick(2000)
  await waiting
  await w.land(200)
  await s.settled(2000) // nothing under way: no timer has to fire
})

/* ── what a close waits for besides the copies (§1.6) ───────────────────── */

test('a close waits for text that the page has only announced', () => {
  const u = createUnsaved()
  assert.equal(u.any(), false)
  u.put({ kind: 'note', unsaved: true })
  u.put({ kind: 'memoir', unsaved: true })
  u.put({ kind: 'note', unsaved: false })
  assert.equal(u.any(), true, 'the journal is not saved yet')
  u.put({ kind: 'memoir', unsaved: false })
  assert.equal(u.any(), false)
  for (const odd of [null, undefined, {}, { kind: 'epub', unsaved: true }, { kind: 'note', unsaved: 'yes' }]) u.put(odd)
  assert.equal(u.any(), false)
  u.put({ kind: 'note', unsaved: true })
  u.pageGone()
  assert.equal(u.any(), false, 'the page that announced it is dead')
})

test('a key counts until the page says something, if it is one that types', () => {
  let at = 0
  const u = createUnsaved(() => at)
  const waitsAfter = (key, more = {}) => {
    at++; u.heard()
    at++; u.key({ type: 'keyDown', key, control: false, meta: false, alt: false, ...more })
    return u.any()
  }
  for (const key of ['a', 'Q', 'é', ' ', 'Enter', 'Tab', 'Backspace', 'Delete', 'Process']) assert.equal(waitsAfter(key), true, key)
  assert.deepEqual([waitsAfter('v', { control: true }), waitsAfter('V', { meta: true }), waitsAfter('x', { control: true })], [true, true, true])
  // The keys that close the app, or only move about in it: they must not make a close slow.
  assert.deepEqual([waitsAfter('q', { control: true }), waitsAfter('w', { meta: true }), waitsAfter('F4', { alt: true })], [false, false, false])
  for (const key of ['Alt', 'Control', 'Shift', 'Escape', 'ArrowDown', 'PageUp', 'F2']) assert.equal(waitsAfter(key), false, key)
  assert.equal(waitsAfter('a', { type: 'keyUp' }), false)
  waitsAfter('a')
  at++; u.heard()
  assert.equal(u.any(), false)
})

/* ── the crash loop ────────────────────────────────────────────────────── */

test('three crashes inside a minute stop the reloads; three spread out do not', () => {
  const l = createCrashLoop()
  assert.deepEqual([l.crashed(0), l.crashed(10_000), l.crashed(20_000)], [false, false, true])
  l.reset()
  assert.deepEqual([l.crashed(30_000), l.crashed(80_000), l.crashed(120_000)], [false, false, false])
})

/** Answers the crash dialog, one answer per time it is shown. */
async function askWith(drafts, answers, copyResult = async () => {}) {
  const boxes = []
  const copied = []
  const pick = await askAfterCrashLoop({
    held: () => drafts,
    ask: async (o) => { boxes.push(o); return { response: o.buttons.indexOf(answers.shift()) } },
    copy: (t) => { copied.push(t); return copyResult() },
  })
  return { pick, boxes, copied }
}

test('the crash dialog can hand over the unsaved text before quitting', async () => {
  const { pick, boxes, copied } = await askWith([draft({ text: 'one' }), draft({ text: 'two' })], ['Copy unsaved text', 'Quit'])
  assert.equal(pick, 'quit')
  assert.deepEqual(copied, ['one\n\ntwo'])
  assert.equal(boxes.length, 2, 'copying does not answer the question')
  assert.match(boxes[1].detail, /[Pp]aste it/, 'the copy dies with the app on some desktops, so it says to paste first')
  assert.equal(boxes[0].buttons[boxes[0].cancelId], 'Try again', 'Escape never discards')
})

test('a copy that fails or never ends is not called copied, and the dialog comes back', async (t) => {
  for (const [how, copyResult] of [
    ['fails', async () => { throw new Error('no clipboard') }],
    ['throws', () => { throw new Error('no clipboard') }],
    ['never ends', () => { setImmediate(() => t.mock.timers.tick(2000)); return new Promise(() => {}) }],
  ]) {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { pick, boxes } = await askWith([draft({ text: 'one' })], ['Copy unsaved text', 'Quit'], copyResult)
    t.mock.timers.reset()
    assert.equal(pick, 'quit', how)
    assert.equal(boxes.length, 2, how)
    assert.equal(boxes[1].detail, boxes[0].detail, `${how}: the text is only here, so it must still say so`)
  }
})

test('with nothing unsaved the dialog offers no copy', async () => {
  const { pick, boxes } = await askWith([], ['Try again'])
  assert.equal(pick, 'retry')
  assert.deepEqual(boxes[0].buttons, ['Try again', 'Quit'])
})

test('app-main.mjs shows that dialog on its window, about the drafts it holds', () => {
  const src = readFileSync(join(ROOT, 'electron-shell', 'app-main.mjs'), 'utf8')
  assert.ok(src.includes(`askAfterCrashLoop({
      held: () => drafts.all(),
      ask: (options) => dialog.showMessageBox(win, options),
      copy: (text) => clipboard.writeText(text),
    })`))
})

test('drafts.mjs can neither print the text nor write it to disk', () => {
  // One of the notes is the credentials note (§7.2: no journal file either).
  const src = readFileSync(join(ROOT, 'electron-shell', 'drafts.mjs'), 'utf8')
  assert.doesNotMatch(src, /\bconsole\s*[.[]/)
  assert.doesNotMatch(src, /^\s*import\b|\bimport\s*\(|\brequire\s*\(|\bprocess\./m, 'it needs no module, so it can reach no file')
})

/* ── the page's sender ─────────────────────────────────────────────────── */

/** @type {any} */ let D
before(async () => {
  const esbuild = await import(pathToFileURL(join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js')).href)
  const dir = mkdtempSync(join(tmpdir(), 'cairn-draft-'))
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch {} })
  const out = join(dir, 'draft.mjs')
  await esbuild.build({ entryPoints: [join(ROOT, 'src', 'draft.ts')], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' })
  D = await import(pathToFileURL(out).href)
})

test('the first change goes out at once, a burst is spaced, and the last text always goes', (t) => {
  fakeTime(t)
  let text = ''
  const sent = []
  const s = D.createDraftSender({ snapshot: () => draft({ text }), send: (d) => sent.push(d && d.text) })
  text = 'a'; s.touch(); t.mock.timers.tick(0)
  assert.deepEqual(sent, ['a'])
  for (const c of ['ab', 'abc', 'abcd']) { text = c; s.touch(); t.mock.timers.tick(20) }
  assert.deepEqual(sent, ['a'], 'inside the gap nothing goes')
  t.mock.timers.tick(200)
  assert.deepEqual(sent, ['a', 'abcd'])
})

test('a copy that is slow to send is sent less often', (t) => {
  fakeTime(t)
  let n = 0
  const s = D.createDraftSender({ snapshot: () => draft(), send: () => { n++; t.mock.timers.setTime(Date.now() + 40) } })
  s.touch(); t.mock.timers.tick(0)
  s.touch(); t.mock.timers.tick(900)
  assert.equal(n, 1, '40 ms of work buys a second of quiet')
  t.mock.timers.tick(200)
  assert.equal(n, 2)
})

test('a clock that is set back holds no copy up', (t) => {
  fakeTime(t)
  let n = 0
  const s = D.createDraftSender({ snapshot: () => draft(), send: () => { n++ } })
  s.touch(); t.mock.timers.tick(0)
  const now = Date.now() - 60_000
  t.mock.method(Date, 'now', () => now)
  s.touch(); t.mock.timers.tick(250)
  assert.equal(n, 2)
})

test('a clear cancels a waiting send, and says nothing when nothing was sent', (t) => {
  fakeTime(t)
  const sent = []
  const s = D.createDraftSender({ snapshot: () => draft(), send: (d) => sent.push(d && d.text) })
  s.touch(); s.clear(); t.mock.timers.tick(1000)
  assert.deepEqual(sent, [])
  s.touch(); t.mock.timers.tick(200)
  s.touch(); s.clear(); t.mock.timers.tick(1000)
  assert.deepEqual(sent, ['mine', null])
})

test('the copy waits for a scroll to end', (t) => {
  fakeTime(t)
  let busy = true
  const sent = []
  const s = D.createDraftSender({ snapshot: () => draft(), send: (d) => sent.push(d), busy: () => busy })
  s.touch(); t.mock.timers.tick(500)
  assert.equal(sent.length, 0)
  busy = false; t.mock.timers.tick(120)
  assert.equal(sent.length, 1)
})
