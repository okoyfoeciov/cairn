// `node --test tests/frontend/*.test.mjs`.
//
// `src/conflict-copy.ts`: the copy that *Keep mine* makes of the other version, for
// a note and for the journal, and what a refused save says.

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { importBundle, ROOT } from './_bundle.mjs'

/** @type {any} */ let C
before(async () => { C = await importBundle("export * from './src/conflict-copy.ts'") })

/** The core on the points that matter here: a time per version, 255 bytes a name. */
function disk(files) {
  const all = new Map(Object.entries(files).map(([path, f], i) => [path, { flags: 0, mtimeMs: 1000 + i, ...f }]))
  const calls = []
  return {
    all, calls,
    async readNote(path) {
      const f = all.get(path)
      if (!f) throw { kind: 'notFound', path }
      if (f.refuse) throw f.refuse
      return { text: f.text, mtimeMs: f.mtimeMs, flags: f.flags }
    },
    async createNote(parent, name) {
      if (Buffer.byteLength(name + '.md') > 255) throw { kind: 'invalidName', name, reason: 'a name cannot be longer than 255 bytes' }
      const path = (parent ? parent + '/' : '') + name + '.md'
      if (all.has(path)) throw { kind: 'alreadyExists', path }
      all.set(path, { text: '', flags: 0, mtimeMs: 5000 })
      return { path }
    },
    async writeNote(path, text, flags, base, create) {
      calls.push({ path, base, create })
      if (!all.has(path)) throw { kind: 'notFound', path }
      all.set(path, { text, flags, mtimeMs: 5001 })
      return { mtimeMs: 5001 }
    },
  }
}
const copies = (d) => [...d.all.keys()].filter((p) => p.includes('.conflict-'))

test('the other version is copied beside the note, and its time comes back', async () => {
  const d = disk({ 'sub/a.b.md': { text: 'theirs\n', flags: 2, mtimeMs: 1234 } })
  assert.equal(await C.keepOtherVersion(d, 'sub/a.b.md'), 1234)
  const [copy, ...more] = copies(d)
  assert.deepEqual(more, [])
  assert.match(copy, /^sub\/a\.b\.conflict-\d{10}\.md$/)
  assert.deepEqual([d.all.get(copy).text, d.all.get(copy).flags], ['theirs\n', 2])
  // Into a file that was made a moment ago, and never a new one.
  assert.deepEqual(d.calls, [{ path: copy, base: null, create: false }])
})

test('two copies in one second have two names', async () => {
  const d = disk({ 'a.md': { text: 'theirs\n' } })
  for (let i = 0; i < 3; i++) await C.keepOtherVersion(d, 'a.md')
  const names = copies(d).map((p) => p.replace(/\d{10}/, 'N'))
  assert.equal(new Set(copies(d)).size, 3)
  assert.ok(names.includes('a.conflict-N-1.md') || new Set(copies(d).map((p) => p.match(/\d{10}/)[0])).size > 1, names.join())
})

test('a long name is cut at a whole character, and the copy still says what it is', async () => {
  for (const ch of ['x', 'ế', '😀']) {
    const stem = ch.repeat(Math.floor(252 / Buffer.byteLength(ch)))
    const d = disk({ [stem + '.md']: { text: 'theirs\n', mtimeMs: 7 } })
    assert.equal(await C.keepOtherVersion(d, stem + '.md'), 7)
    const [copy] = copies(d)
    assert.ok(Buffer.byteLength(copy) <= 255 && Buffer.byteLength(copy) > 250 - Buffer.byteLength(ch), copy)
    assert.match(copy, new RegExp('^' + ch + '+\\.conflict-\\d{10}\\.md$', 'u'))
  }
})

test('a file that is gone and one that is empty need no copy', async () => {
  const d = disk({ 'empty.md': { text: '', mtimeMs: 42 } })
  assert.equal(await C.keepOtherVersion(d, 'gone.md'), null)
  assert.equal(await C.keepOtherVersion(d, 'empty.md'), 42)
  assert.deepEqual(copies(d), [])
})

test('no copy is an error, never a silence', async () => {
  const cases = {
    'not UTF-8': (d) => { d.all.get('a.md').refuse = { kind: 'notUtf8', path: 'a.md' } },
    'over 8 MB': (d) => { d.all.get('a.md').refuse = { kind: 'tooLarge', path: 'a.md', bytes: 9e6, limit: 8388608 } },
    'the folder takes no file': (d) => { d.createNote = async () => { throw { kind: 'io', path: '', code: 13, message: 'Permission denied' } } },
    'the disk is full': (d) => { d.writeNote = async () => { throw { kind: 'io', path: '', code: 28, message: 'No space left on device' } } },
    'every name is taken': (d) => { d.createNote = async () => { throw { kind: 'alreadyExists', path: '' } } },
  }
  for (const [what, breakIt] of Object.entries(cases)) {
    const d = disk({ 'a.md': { text: 'theirs\n' } })
    breakIt(d)
    await assert.rejects(C.keepOtherVersion(d, 'a.md'), (e) => typeof e.kind === 'string', what)
  }
})

test('the reason for a refused save', () => {
  const MB = 1024 * 1024
  assert.equal(C.saveProblem({ kind: 'io', path: 'a.md', code: 28, message: 'No space left on device (os error 28)' }),
    'No space left on device (os error 28)')
  assert.equal(C.saveProblem({ kind: 'tooLarge', path: 'a.md', bytes: 10.9 * MB, limit: 8 * MB }),
    'It is 10.9 MB, and a note can be 8 MB at most.')
  assert.equal(C.saveProblem({ kind: 'tooLarge', path: 'a.md', bytes: 8 * MB + 1, limit: 8 * MB }),
    'It is 8.1 MB, and a note can be 8 MB at most.')
  assert.equal(C.saveProblem({ kind: 'notADirectory', path: 'a.md' }), 'That is not a folder.')
})

test('the module knows nothing of the commands', () => {
  const src = readFileSync(join(ROOT, 'src/conflict-copy.ts'), 'utf8')
  assert.doesNotMatch(src, /from '\.\/ipc'/)
})
