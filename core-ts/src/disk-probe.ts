/* Questions to a disk that may never answer. A call to a dead network disk holds
 * its thread for as long as the disk is dead, and Node has four such threads for
 * the whole process. So another process asks, and one dead disk costs nobody else
 * anything. */

import { spawn } from 'node:child_process'
import { promises as fsp } from 'node:fs'

import { errnoName } from './error.ts'

interface Question {
  asked: number
  /** Whether the program said yes. No is also the answer when it cannot run. */
  answer: Promise<boolean>
}

/** Those without an answer yet, so nothing is asked twice of a dead disk. */
const questions = new Map<string, Question>()

/** `undefined` when there is no answer within `ms`. That counts from when it was
 *  asked, so a disk that was silent last time is not waited for again. */
function ask(ms: number, program: string, ...args: string[]): Promise<boolean | undefined> {
  const key = [program, ...args].join('\0')
  const { asked, answer } = questions.get(key) ?? put(key, program, args)
  return within(Math.max(asked + ms - performance.now(), 0), answer)
}

function put(key: string, program: string, args: string[]): Question {
  const answer = new Promise<boolean>((done) => {
    const helper = spawn(program, args, { stdio: 'ignore' })
    helper.once('exit', (code) => done(code === 0))
    helper.once('error', () => done(false))
    helper.unref()
  })
    .catch(() => false)
    .finally(() => questions.delete(key))
  const question = { asked: performance.now(), answer }
  questions.set(key, question)
  return question
}

/** Asks for the free space: unlike a file's metadata, nothing on this side of a
 *  network remembers that. */
export async function diskAnswers(path: string, ms: number): Promise<boolean> {
  return (await ask(ms, '/bin/df', path)) !== undefined
}

export type DirProbe =
  | 'dir'
  /** Certainly not there, or not a folder. */
  | 'gone'
  /** No answer in time, or an error that says nothing about the folder. */
  | 'unknown'

export async function probeDir(path: string, ms: number): Promise<DirProbe> {
  const folder = await ask(ms, '/bin/test', '-d', path)
  if (folder === undefined) return 'unknown'
  if (folder) return 'dir'
  /* The disk answers, so this process can ask it for the reason. */
  return (await within(ms, statDir(path))) ?? 'unknown'
}

async function statDir(path: string): Promise<DirProbe> {
  try {
    return (await fsp.stat(path)).isDirectory() ? 'dir' : 'gone'
  } catch (e) {
    const code = errnoName(e)
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'gone' : 'unknown'
  }
}

/** `undefined` when `work` takes longer than `ms`. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
  const { promise: late, resolve } = Promise.withResolvers<undefined>()
  /* What arrived while this thread was busy is read before it counts as late. */
  const timer = setTimeout(() => setImmediate(resolve, undefined), ms)
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}
