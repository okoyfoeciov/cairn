/* Making a folder together with the ones above it. Node's own `recursive` goes on for
 * ever on a disk that answers "no such file" to everything, and every later save would
 * wait for that. */

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { errnoName } from './error.ts'
import { isFolder } from './stat.ts'

/** `mode` is for each folder that is made; one that is there keeps its own. */
export function makeFolders(path: string, mode = 0o777): void {
  const missing: string[] = []
  for (let at = path; !madeOrThere(at, mode); at = dirname(at)) {
    missing.push(at)
  }
  /* Each step is tried once more, and then an error is an error. */
  for (const at of missing.reverse()) {
    try {
      mkdirSync(at, mode)
    } catch (e) {
      if (!isFolder(at)) throw e
    }
  }
}

/** `false` when the folder above is missing as well. */
function madeOrThere(path: string, mode: number): boolean {
  try {
    mkdirSync(path, mode)
    return true
  } catch (e) {
    if (isFolder(path)) return true
    if (errnoName(e) !== 'ENOENT' || dirname(path) === path) throw e
    return false
  }
}
