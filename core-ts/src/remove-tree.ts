/* Deleting for good: a file, a link, or a folder with everything in it.
 *
 * Another program can put a link where a folder was a moment ago, and the files
 * behind that link are not the ones that were to go. So a folder is held open
 * and emptied through its handle.
 *
 * Buffers, because a folder may hold a file whose name is not valid UTF-8, and
 * it has to go too. */

import {
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs'

import { closeQuietly, errnoName } from './error.ts'
import { sameFile } from './stat.ts'

const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants

/** An open folder, and the path that leads to it. */
interface Folder {
  fd: number
  path: Buffer
}

/** Stops at the first thing that cannot be deleted. A link is deleted, never
 *  followed. */
export function removeTree(path: string | Buffer): void {
  if (!lstatSync(path).isDirectory()) return unlinkSync(path)
  emptyFolder(Buffer.from(path), undefined)
  rmdirSync(path)
}

/** One handle stays open per level. A path has room for 2,047 levels, and Node
 *  raises the limit on open files as far as the system lets it. */
function emptyFolder(path: Buffer, parent: Folder | undefined): void {
  const fd = openSync(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
  try {
    /* If the parent was replaced just before the open, this is not our folder. */
    if (parent !== undefined) requireInPlace(parent)
    const folder = { fd, path: pathThrough(fd) ?? path }
    for (const entry of readdirSync(folder.path, { withFileTypes: true, encoding: 'buffer' })) {
      const child = joinBytes(folder.path, entry.name)
      try {
        if (entry.isDirectory()) emptyFolder(child, folder)
        requireInPlace(folder)
        if (entry.isDirectory()) rmdirSync(child)
        else unlinkSync(child)
      } catch (e) {
        /* Gone already is what was wanted. */
        if (errnoName(e) !== 'ENOENT') throw e
      }
    }
  } finally {
    closeQuietly(fd)
  }
}

/** A path that goes through the handle, so that it always leads to the folder
 *  that was opened. It is also short, however deep the tree is. macOS has none. */
function pathThrough(fd: number): Buffer | undefined {
  return process.platform === 'linux' ? Buffer.from(`/proc/self/fd/${fd}`) : undefined
}

/** For macOS, where another folder can be at the path by now. A swap between
 *  this check and the one delete that follows it is missed. */
function requireInPlace({ fd, path }: Folder): void {
  if (process.platform === 'linux') return
  const now = lstatSync(path, { bigint: true })
  const opened = fstatSync(fd, { bigint: true })
  if (!sameFile(now, opened)) {
    throw new Error('the folder was replaced while it was being deleted')
  }
}

export function joinBytes(dir: Buffer, name: Buffer): Buffer {
  return Buffer.concat([dir, Buffer.from('/'), name])
}
