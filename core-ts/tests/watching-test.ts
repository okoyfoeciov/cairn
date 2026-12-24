/* `test` for the suites that watch folders for real.
 *
 * Every program of a user shares 128 inotify instances. When none is left the core
 * goes on without a watcher, as it should, and a test that waits for a change fails
 * for a reason that is not in the code. It then says so and counts as skipped. */

import { tmpdir } from 'node:os'
import { test as nodeTest } from 'node:test'
import type { TestContext, TestOptions } from 'node:test'
import { Worker } from 'node:worker_threads'

const NONE_LEFT = 'no inotify instances left'
/** A suite may put its own class in this place. */
const RealWorker = Worker

type Body = (t: TestContext) => unknown

export function test(name: string, ...rest: [Body] | [TestOptions, Body]): Promise<void> {
  const [options, body] = rest.length === 1 ? [{}, rest[0]] : rest
  return nodeTest(name, options, async (t) => {
    try {
      await body(t)
    } catch (e) {
      if (!(await noneLeft())) throw e
      t.skip(NONE_LEFT)
    }
  })
}

/** Asked in a thread of its own: this one keeps the instance that it has. */
async function noneLeft(): Promise<boolean> {
  if (process.platform !== 'linux') return false
  const asker = new RealWorker(
    `const { parentPort, workerData } = require('node:worker_threads')
     try {
       require('node:fs').watch(workerData).close()
       parentPort.postMessage('')
     } catch (e) {
       parentPort.postMessage(e.code)
     }`,
    { eval: true, workerData: tmpdir() }
  )
  const code = await new Promise<unknown>((resolve) => {
    asker.once('message', resolve)
    asker.once('error', resolve)
  })
  await asker.terminate()
  return code === 'EMFILE'
}
