/**
 * tools/keep-package.mjs -- a new package must not take the place of the last
 * one: every build has the same version, so the file is the only way back.
 */

import { existsSync, renameSync, statSync } from 'node:fs'

/** Moves `deb` out of the way, to a name with the time of its build.  Gives that
 *  name back, or null when there was nothing to keep. */
export function keepPackage(deb) {
  if (!existsSync(deb)) return null
  const t = statSync(deb).mtime
  const two = (n) => String(n).padStart(2, '0')
  const day = `${t.getFullYear()}${two(t.getMonth() + 1)}${two(t.getDate())}`
  const time = `${two(t.getHours())}${two(t.getMinutes())}${two(t.getSeconds())}`
  const name = (n) => deb.replace(/\.deb$/, `.${day}-${time}${n === 0 ? '' : `-${n}`}.deb`)
  let n = 0
  while (existsSync(name(n))) n += 1
  renameSync(deb, name(n))
  return name(n)
}
