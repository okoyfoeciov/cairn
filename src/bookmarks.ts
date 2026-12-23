/**
 * src/bookmarks.ts
 * Owner: 01.  Spec: CONTRACT.md §0.55 E108, §7.6.1.
 *
 * Where the user stopped in each book of the open vault, by vault path.  This
 * module owns the map; every change sends the WHOLE map, because that is the
 * wire value.
 */

import { isUnderPath, rebasePath } from './inline-edit'
import type { EpubBookmark } from './ipc'
import { patchUi } from './state'

let bookmarks: Record<string, EpubBookmark> = {}

function save(next: Record<string, EpubBookmark>): void {
  bookmarks = next
  patchUi({ bookmarks: next })
}

/** Start from another vault's positions, or from none.  Saves nothing. */
export function loadBookmarks(map: Record<string, EpubBookmark>): void {
  bookmarks = { ...map }
}

export function bookmarkOf(path: string): EpubBookmark | null {
  return bookmarks[path] ?? null
}

export function rememberBookmark(path: string, position: EpubBookmark): void {
  save({ ...bookmarks, [path]: position })
}

/** A rename or a move of a book, or of a folder: every position under it keeps
 *  its book. */
export function rekeyBookmarks(oldPath: string, newPath: string): void {
  if (oldPath === newPath) return
  let changed = false
  const next: Record<string, EpubBookmark> = {}
  for (const [key, value] of Object.entries(bookmarks)) {
    const moved = isUnderPath(key, oldPath)
    next[moved ? rebasePath(key, oldPath, newPath) : key] = value
    if (moved) changed = true
  }
  if (changed) save(next)
}

/** The book is gone, or the folder with every book in it. */
export function forgetBookmarks(path: string): void {
  const kept = Object.entries(bookmarks).filter(([key]) => !isUnderPath(key, path))
  if (kept.length < Object.keys(bookmarks).length) save(Object.fromEntries(kept))
}
