/**
 * electron-shell/have-inotify.mjs -- "can the apps of this suite watch a folder?"
 *
 * Linux gives a user 128 inotify instances for everything that runs, and an app
 * takes three.  Without one the app hears of no outside change, and a suite about
 * outside changes fails on code that is right.
 */

import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'

const TRY = `
const { parentPort, workerData } = require('node:worker_threads')
try {
  require('node:fs').watch(workerData)
  parentPort.postMessage(true)
} catch (e) { parentPort.postMessage(e.code !== 'EMFILE') }
`

/** The skip reason, or `false` when `need` instances are free.  It takes them all
 *  for a moment (one thread has one instance): no number in /proc tells how many
 *  are left. */
export async function noInotify(need) {
  if (process.platform !== 'linux') return false
  const workers = Array.from({ length: need }, () => new Worker(TRY, { eval: true, workerData: tmpdir() }))
  const got = await Promise.all(workers.map((w) => new Promise((ok) => {
    w.once('message', ok)
    w.once('error', () => ok(true)) // not about inotify: the suite itself shall say what is wrong
  })))
  await Promise.all(workers.map((w) => w.terminate()))
  return got.every(Boolean) ? false : 'no inotify instances left'
}
