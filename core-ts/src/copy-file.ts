/* What a save, an import and a move to another disk need to be sure of: that a
 * copy is whole, that a file did not change meanwhile, and that a folder is
 * really on the disk. */

import { closeSync, fchmodSync, fstatSync, fsyncSync, openSync, readSync, writeSync } from 'node:fs'
import type { BigIntStats } from 'node:fs'

const CHUNK = 1024 * 1024

/** Copies the open file `input` into the new file `output`, with its permissions.
 *  `before` is what the handle said when it was opened.
 *
 *  Throws when the file changed meanwhile: a download that is still running must
 *  not lose its second half. */
export function copyWhole(input: number, before: BigIntStats, output: number): void {
  const size = Number(before.size)
  const chunk = Buffer.allocUnsafe(CHUNK)
  let copied = 0
  /* Beyond `size` it is clear that the file grew, and one that grows as fast as
   * it is read has no end. */
  while (copied <= size) {
    const got = readSync(input, chunk, 0, CHUNK, null)
    if (got === 0) break
    for (let sent = 0; sent < got; ) sent += writeSync(output, chunk, sent, got - sent)
    copied += got
  }
  if (copied !== size || !isUnchanged(before, fstatSync(input, { bigint: true }))) {
    throw new Error('it changed while it was being copied')
  }
  fchmodSync(output, Number(before.mode) & 0o7777)
  fsyncSync(output)
}

/** Whether a path or a handle still shows exactly the file it did. A replaced one
 *  has another inode, an edited one another time or size. Not ctime: macOS
 *  changes it when only an attribute does. */
export function isUnchanged(before: BigIntStats, now: BigIntStats): boolean {
  return (
    before.dev === now.dev &&
    before.ino === now.ino &&
    before.mtimeNs === now.mtimeNs &&
    before.size === now.size
  )
}

/** So that a new name in this folder survives a power cut. Only Linux needs it. */
export function syncFolder(dir: string | Buffer): void {
  if (process.platform !== 'linux') return
  let fd: number
  try {
    fd = openSync(dir, 'r')
  } catch {
    /* A folder that one may write to but not list. The names are there; only
     * the promise about a power cut cannot be kept. */
    return
  }
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
