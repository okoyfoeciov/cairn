/* The names of our own temporary files, and what to do with one that a crash
 * left behind (CONTRACT §7.1 rule 2 step 3, §7.3 cases 1 and 10).
 *
 *   .<name>.tmp-<pid>-<n>   a file being written. A copy, so it is deleted.
 *   .<name>.rn-<pid>-<n>    a note or folder in the middle of a case-only
 *                           rename. THE ONLY COPY, so it is put in place.
 *
 * Both are hidden (the walk and Obsidian ignore a leading dot) and sit in the
 * destination's folder, so the final rename stays on one filesystem. */

import { readdirSync, renameSync, unlinkSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { uptime } from 'node:os'
import { basename, join } from 'node:path'
import { threadId } from 'node:worker_threads'

import { errnoName } from './error.ts'
import { lstatIfAny, lstatOrUndefined, mtimeMs } from './stat.ts'

/** The longest file name, in bytes, on ext4, tmpfs, APFS and HFS+. */
const NAME_MAX = 255
const MAX_PID = 0x7fff_ffff
const MAX_U32 = 0xffff_ffff

/** How long a file of a LIVE process is left alone: another window may be in
 *  the middle of writing it. */
const LIVE_PID_GRACE_MS = 3_600_000

/** The time of the start is only known to within a few seconds. */
const START_MARGIN_MS = 60_000

const TEMP_NAME = /^\.[^]*\.tmp-([0-9]+)-[0-9]+$/
const RENAME_NAME = /^\.([^]+)\.rn-([0-9]+)-[0-9]+$/

let counter = 0

/** A second worker in this process starts again at 0, so its thread id is part
 *  of the number: two workers must never pick the same name. */
function suffix(infix: 'tmp' | 'rn'): string {
  const n = counter++ * 100 + (threadId % 100)
  return `.${infix}-${process.pid}-${n}`
}

/** For every file that is written and then renamed into place. `name` is only a
 *  label and is cut to fit: a note whose name is near the 255-byte limit must
 *  still be saveable. */
export function tempPath(dir: string, name: string): string {
  const tail = suffix('tmp')
  return join(dir, `.${cutUtf8(name, NAME_MAX - 1 - tail.length)}${tail}`)
}

/** For a case-only rename. `name` is never cut: recovery reads the destination
 *  back out of it. */
export function renameTmpPath(dir: string, name: string): string {
  return join(dir, `.${name}${suffix('rn')}`)
}

/** At most `max` bytes of UTF-8, ending on a whole character. */
function cutUtf8(s: string, max: number): string {
  const bytes = Buffer.from(s)
  if (bytes.length <= max) return s
  let cut = max
  while (cut > 0 && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut -= 1
  return bytes.toString('utf8', 0, cut)
}

function parsePid(digits: string | undefined): number | undefined {
  const pid = Number(digits)
  return pid <= MAX_U32 ? pid : undefined
}

/** `undefined` unless `name` is exactly our form, so a file a user called
 *  `.hidden.tmp-notes` is never deleted. */
export function parseTempPid(name: string): number | undefined {
  const m = TEMP_NAME.exec(name)
  return m === null ? undefined : parsePid(m[1])
}

export function parseRenameTmp(name: string): { pid: number; dest: string } | undefined {
  const m = RENAME_NAME.exec(name)
  const dest = m?.[1]
  const pid = parsePid(m?.[2])
  if (dest === undefined || pid === undefined || dest.includes('/')) return undefined
  return { pid, dest }
}

/** Pid 0 is never live, and never asked about: `kill(0, …)` means our whole
 *  process group. */
export function pidIsLive(pid: number): boolean {
  if (pid <= 0 || pid > MAX_PID) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    /* It exists and belongs to somebody else. */
    return errnoName(e) === 'EPERM'
  }
}

/** A dead process's file goes at once, not after an hour: in a synced folder it
 *  would first be copied to every other device. So does one from before the
 *  computer was started: its number may belong to another program by now. */
export function shouldSweep(
  abs: string,
  nowMs: number = Date.now(),
  startedMs: number = nowMs - uptime() * 1_000
): boolean {
  const name = basename(abs)
  if (parseRenameTmp(name) !== undefined) return false
  const pid = parseTempPid(name)
  if (pid === undefined) return false
  if (!pidIsLive(pid)) return true
  const st = lstatOrUndefined(abs)
  if (st === undefined) return false
  return nowMs - mtimeMs(st) >= LIVE_PID_GRACE_MS || startedMs - mtimeMs(st) > START_MARGIN_MS
}

/** Delete one leftover if the rule allows it. `true` when it is gone. */
export function sweepTemp(abs: string): boolean {
  if (!shouldSweep(abs)) return false
  try {
    unlinkSync(abs)
    return true
  } catch {
    return false
  }
}

/** Our own files that could not be deleted when they were done with. The sweep
 *  leaves them alone for an hour, because this process is live. */
const leftBehind = new Set<string>()
/** On a disk that refuses everything, each save leaves another one. */
const MAX_LEFT_BEHIND = 100

/** Deletes a temporary file, which can hold a whole credentials note. `paths` are
 *  ways to the same file, and the last one is tried again later. */
export function dropTemp(...paths: string[]): void {
  const isGone = paths.map(unlinked).every(Boolean)
  const abs = paths.at(-1)
  if (!isGone && abs !== undefined && leftBehind.size < MAX_LEFT_BEHIND) leftBehind.add(abs)
}

/** Only in the vault that is in use: another one may be on a disk that does not
 *  answer. */
export function dropLeftBehind(root: string): void {
  for (const abs of leftBehind) {
    if (abs.startsWith(`${root}/`) && unlinked(abs)) leftBehind.delete(abs)
  }
}

function unlinked(path: string): boolean {
  try {
    unlinkSync(path)
    return true
  } catch (e) {
    return errnoName(e) === 'ENOENT' || errnoName(e) === 'ENOTDIR'
  }
}

/** Finish every case-only rename a crash interrupted, and say how many. Runs
 *  before the walk, which hides dot-names: an unfinished folder rename would
 *  take every note in the folder out of the tree. */
export function recoverRenameTmps(root: string): number {
  let recovered = 0
  const queue = [root]
  for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
    for (const entry of listDir(dir)) {
      if (entry.isSymbolicLink()) continue
      const abs = join(dir, entry.name)
      const dest = parseRenameTmp(entry.name)?.dest
      if (dest !== undefined && putInPlace(abs, join(dir, dest))) {
        recovered += 1
        /* An intermediate inside the folder is recovered too. */
        if (entry.isDirectory()) queue.push(join(dir, dest))
      } else if (entry.isDirectory()) {
        queue.push(abs)
      }
    }
  }
  return recovered
}

/** Never over something that took the name since. `lstat`, because a rename
 *  silently replaces a dangling symlink or an empty folder. */
function putInPlace(tmp: string, dst: string): boolean {
  try {
    if (lstatIfAny(dst) !== undefined) return false
    renameSync(tmp, dst)
    return true
  } catch {
    return false
  }
}

function listDir(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}
