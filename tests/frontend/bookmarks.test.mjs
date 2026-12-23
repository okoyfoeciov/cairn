// `node --test tests/frontend/*.test.mjs`.
//
// `src/bookmarks.ts` on the real `src/state.ts`: the book positions follow a
// rename and go with a delete, a folder's as well as a book's, and what is saved
// is always the whole map.

import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { importBundle } from './_bundle.mjs'

const M = await importBundle(`
  export * from './src/bookmarks.ts'
  export { configurePersist, flushUi } from './src/state.ts'`)

const at = (chapter) => ({ chapter, offset: 0, progress: 0, href: '' })
const saves = []
M.configurePersist((patch) => { saves.push(patch); return Promise.resolve() })

/** What the change before this one sent to be saved, or `null` for nothing. */
async function saved() {
  await M.flushUi()
  return saves.splice(0).at(-1)?.bookmarks ?? null
}

const START = {
  'Shelf/a.epub': at(1),
  'Shelf/deep/b.epub': at(2),
  'Shelfish/c.epub': at(3),
  'Shelf.epub': at(4),
}

beforeEach(async () => {
  M.loadBookmarks(START)
  assert.equal(await saved(), null, 'loading a vault\'s positions wrote them back')
})

test('a folder rename moves every position under it and no sibling with the same prefix', async () => {
  M.rekeyBookmarks('Shelf', 'Books/Old')
  assert.deepEqual(await saved(), {
    'Books/Old/a.epub': at(1),
    'Books/Old/deep/b.epub': at(2),
    'Shelfish/c.epub': at(3),
    'Shelf.epub': at(4),
  })
  assert.deepEqual(M.bookmarkOf('Books/Old/deep/b.epub'), at(2))
  assert.equal(M.bookmarkOf('Shelf/deep/b.epub'), null)
})

test('a book rename moves its own position; a rename that touches no book saves nothing', async () => {
  M.rekeyBookmarks('Shelf/a.epub', 'Shelf/z.epub')
  assert.deepEqual(Object.keys(await saved()).sort(), ['Shelf.epub', 'Shelf/deep/b.epub', 'Shelf/z.epub', 'Shelfish/c.epub'])
  M.rekeyBookmarks('Notes', 'Diary')
  M.rekeyBookmarks('Shelf', 'Shelf')
  assert.equal(await saved(), null)
})

test('deleting a folder forgets every position under it and nothing else', async () => {
  M.forgetBookmarks('Shelf')
  assert.deepEqual(await saved(), { 'Shelfish/c.epub': at(3), 'Shelf.epub': at(4) })
  assert.equal(M.bookmarkOf('Shelf/a.epub'), null)
  M.forgetBookmarks('Notes')
  assert.equal(await saved(), null)
})

test('a new position joins the map, and the next vault starts from its own', async () => {
  M.rememberBookmark('new.epub', at(9))
  assert.deepEqual(await saved(), { ...START, 'new.epub': at(9) })
  M.loadBookmarks({ 'other.epub': at(5) })
  assert.equal(M.bookmarkOf('new.epub'), null)
  assert.deepEqual(M.bookmarkOf('other.epub'), at(5))
  assert.deepEqual(Object.keys(START).length, 4, 'the map that came from the core was changed')
})
