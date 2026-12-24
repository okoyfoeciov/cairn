/**
 * tests/frontend/draft-store.test.mjs -- electron-shell/drafts.mjs: which base
 * time the held text has.  The base decides whether the text can overwrite the
 * file after a crash, so a wrong one is a silent loss.  drafts.test.mjs has the
 * rest of the store.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDraftStore } from '../../electron-shell/drafts.mjs'

const draft = (path, text, baseMtimeMs) => ({ path, text, baseMtimeMs, flags: 0, state: 'live', root: '/v' })
const save = (s, path, from, to) => s.track({ path, baseMtimeMs: from }, async () => ({ mtimeMs: to }))
const bases = (s) => Object.fromEntries(s.all().map((d) => [d.kind, d.baseMtimeMs]))

test('text typed on an old reading keeps its old base, so it meets the conflict check', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft('a.md', 'one SAVED', 100) })
  await save(s, 'a.md', 100, 200)
  s.put({ kind: 'note', draft: null }) // the page has heard of the save
  // It then shows what it had read before: this text does not contain the save.
  s.put({ kind: 'note', draft: draft('a.md', 'one LATER', 100) })
  assert.deepEqual(bases(s), { note: 100 })
})

test('a page that has not heard of the save yet still gets the new base', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft('a.md', 'one SAVED', 100) })
  await save(s, 'a.md', 100, 200)
  s.put({ kind: 'note', draft: draft('a.md', 'one SAVED more', 100) })
  assert.deepEqual(bases(s), { note: 200 })
})

test('the note and the journal do not take the new base from each other', async () => {
  const both = async (safe) => {
    const s = createDraftStore()
    s.put({ kind: 'note', draft: draft('a.md', 'note', 100) })
    s.put({ kind: 'memoir', draft: draft('Memoir.md', 'day', 500) })
    await save(s, 'a.md', 100, 200)
    await save(s, 'Memoir.md', 500, 600)
    s.put({ kind: safe, draft: null })
    s.put({ kind: 'note', draft: draft('a.md', 'note +', 100) })
    s.put({ kind: 'memoir', draft: draft('Memoir.md', 'day +', 500) })
    return bases(s)
  }
  assert.deepEqual(await both('memoir'), { note: 200, memoir: 500 })
  assert.deepEqual(await both('note'), { note: 100, memoir: 600 })
})

test('"saved" for one note is also "saved" for the note before it', async () => {
  const s = createDraftStore()
  s.put({ kind: 'note', draft: draft('a.md', 'one', 100) })
  await save(s, 'a.md', 100, 200)
  s.put({ kind: 'note', draft: draft('b.md', 'two', 300) })
  await save(s, 'b.md', 300, 400)
  s.put({ kind: 'note', draft: null })
  s.put({ kind: 'note', draft: draft('a.md', 'one on an old reading', 100) })
  assert.deepEqual(bases(s), { note: 100 })
})
