/* What a save, an import and a move to another disk need to be sure of: that a
 * copy is whole, that a file did not change meanwhile, and that a folder is
 * really on the disk. */

import {
  closeSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { join } from 'node:path'

import { orIo, quietly } from './error.ts'
import { sameFile } from './stat.ts'

const CHUNK = 1024 * 1024

/** An open file. An error names it by its path, so that a person can tell which of
 *  two disks is full. */
interface OpenFile {
  fd: number
  path: string | Buffer
}

/** Copies one file into another, new one, with its permissions. `before` is what
 *  the handle said when it was opened.
 *
 *  Throws when the file changed meanwhile: a download that is still running must
 *  not lose its second half. */
export function copyWhole(from: OpenFile & { before: BigIntStats }, to: OpenFile): void {
  const { before } = from
  const size = Number(before.size)
  const chunk = Buffer.allocUnsafe(CHUNK)
  let copied = 0
  /* Beyond `size` it is clear that the file grew, and one that grows as fast as
   * it is read has no end. */
  while (copied <= size) {
    const got = orIo(from.path, () => readSync(from.fd, chunk, 0, CHUNK, null))
    if (got === 0) break
    orIo(to.path, () => writeAll(to.fd, chunk.subarray(0, got)))
    copied += got
  }
  orIo(from.path, () => {
    if (copied !== size || !isUnchanged(before, fstatSync(from.fd, { bigint: true }))) {
      throw new Error('it changed while it was being copied')
    }
  })
  orIo(to.path, () => {
    fchmodSync(to.fd, Number(before.mode) & 0o7777)
    fsyncSync(to.fd)
  })
}

/** `writeFileSync` tries for ever when a disk takes no bytes and gives no error. */
export function writeAll(fd: number, bytes: Uint8Array): void {
  for (let sent = 0; sent < bytes.length; ) {
    const taken = writeSync(fd, bytes, sent, bytes.length - sent)
    if (taken === 0) throw new Error('the disk took no more bytes')
    sent += taken
  }
}

/** Gives the file to the group `gid`, and says which rights it may have then. When
 *  that is not allowed, the group it has instead keeps only what everybody has. */
export function forGroup(fd: number, gid: number, mode: number): number {
  if (fstatSync(fd).gid === gid) return mode
  try {
    fchownSync(fd, -1, gid)
    return mode
  } catch {
    return withoutGroup(mode)
  }
}

/** A right that is lost can be given back, a note that was read cannot. */
export function withoutGroup(mode: number): number {
  const everybody = (mode & 0o007) << 3
  return mode & (~0o070 | everybody)
}

/** Whether a path or a handle still shows exactly the file it did. A replaced one
 *  has another inode, an edited one another time or size. Not ctime: macOS
 *  changes it when only an attribute does. */
export function isUnchanged(before: BigIntStats, now: BigIntStats): boolean {
  return sameFile(before, now) && before.mtimeNs === now.mtimeNs && before.size === now.size
}

interface Folder {
  /** So that a new name in it survives a power cut. Only Linux needs it. */
  sync: () => void
  /** Deletes a temporary file, also when the folder has another path by now: it
   *  can hold a whole credentials note. */
  drop: (name: string) => void
}

/** Holds the folder open for as long as `use` runs. macOS cannot reach a file
 *  through such a handle, and has none here. */
export function inFolder<R>(dir: string | Buffer, use: (folder: Folder) => R): R {
  let fd: number | undefined
  if (process.platform === 'linux') {
    try {
      fd = openSync(dir, 'r')
    } catch {
      /* A folder that one may write to but not list: only the two promises above
       * cannot be kept. */
    }
  }
  try {
    return use({
      sync: () => {
        if (fd !== undefined) fsyncSync(fd)
      },
      drop: (name) => {
        if (fd !== undefined) quietly(() => unlinkSync(`/proc/self/fd/${fd}/${name}`))
        /* The folder can also have been replaced before the file was made. */
        quietly(() => unlinkSync(join(dir.toString(), name)))
      },
    })
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export const syncFolder = (dir: string | Buffer): void => inFolder(dir, (folder) => folder.sync())
