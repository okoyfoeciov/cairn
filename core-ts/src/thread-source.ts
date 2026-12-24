/* What a thread runs. In the app the text of its bundle is read once, at the start,
 * and every later thread is started from that text: a package that is installed
 * meanwhile takes the files away, or puts others there that speak otherwise. */

import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { WorkerOptions } from 'node:worker_threads'

/** The text, or the address of a file. The TypeScript source, which only the tests
 *  run, needs the second: it imports its neighbours. */
export type ThreadSource = { code: string } | { url: string }

/** The bundle or source called `name` beside the file `from`. Throws when the
 *  bundle cannot be read. */
export function threadSource(name: string, from: string): ThreadSource {
  if (from.endsWith('.ts')) return { url: new URL(`./${name}.ts`, from).href }
  return { code: readFileSync(new URL(`./${name}.mjs`, from), 'utf8') }
}

export function startThread(source: ThreadSource, options: WorkerOptions): Worker {
  if ('url' in source) return new Worker(new URL(source.url), options)
  /* Not as a `data:` address: each line of a stack would hold the whole program. */
  const execArgv = ['--input-type=module']
  return new Worker(source.code, { ...options, eval: true, execArgv })
}
