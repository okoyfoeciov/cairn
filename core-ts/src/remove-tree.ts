/* Deleting a whole folder for good.
 *
 * Written out because `fs.rmSync` is a different implementation in each Node
 * line, and one of them reports a refusal with its errno's sign flipped, so the
 * error shown to the user would depend on the runtime.
 *
 * Buffers, because a folder may hold a file whose name is not valid UTF-8, and
 * it has to go too. */

import { readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { errnoName } from './error.ts'

/** Stops at the first thing that cannot be deleted. A symlink is deleted, never
 *  followed. */
export function removeTree(dir: string | Buffer): void {
  const here = Buffer.from(dir)
  for (const entry of readdirSync(here, { withFileTypes: true, encoding: 'buffer' })) {
    const path = joinBytes(here, entry.name)
    ignoreGone(() => (entry.isDirectory() ? removeTree(path) : unlinkSync(path)))
  }
  ignoreGone(() => rmdirSync(here))
}

export function joinBytes(dir: Buffer, name: Buffer): Buffer {
  return Buffer.concat([dir, Buffer.from('/'), name])
}

/** Something else deleted it first, which is what was wanted. */
function ignoreGone(run: () => void): void {
  try {
    run()
  } catch (e) {
    if (errnoName(e) !== 'ENOENT') throw e
  }
}
