/* Questions to disks that may never answer. A call to a dead network disk holds
 * its thread for as long as the disk is dead, and Node has four such threads for
 * the whole process. So another process asks, and one dead disk costs nobody else
 * anything.
 *
 * Only the main process asks. Starting a program closes the new process's copies
 * of our open files, and the starter waits for that. A file on a dead disk can
 * hold it there. So one shell is started before any vault is open, and that shell
 * starts a process for each question. */

import { spawn } from 'node:child_process'
import type { ChildProcessByStdio } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import type { Socket } from 'node:net'

import { errnoName } from './error.ts'

/* ── the shell ────────────────────────────────────────────────────────────── */

/** On a busy computer a program can take longer to start than a disk may take to
 *  answer, and that says nothing about the disk. */
const SHELL_START_MS = 2_000

type Shell = ChildProcessByStdio<Socket, Socket, null>
let shell: Shell | undefined
let startedAt = 0
/** When the shell took its first line. */
let ready: Promise<number> = Promise.resolve(0)
/** What each process will say yes or no to, by the number in its answer. */
const waiting = new Map<number, (yes: boolean) => void>()
const FIRST_LINE = 0
let lastNumber = FIRST_LINE

/** Comes before anything on a disk is opened. */
export function startAsking(): void {
  shell ??= startShell()
}

function startShell(): Shell {
  startedAt = performance.now()
  const child = spawn('/bin/sh', { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] }) as Shell
  /* It ends with this process, when its input does, and must not keep it alive. */
  for (const part of [child, child.stdin, child.stdout]) part.unref()
  let rest = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    const lines = (rest + text).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) {
      const [number, status] = line.split(' ')
      settle(Number(number), status === '0')
    }
  })
  const lost = (): void => {
    for (const number of waiting.keys()) settle(number, false)
  }
  child.on('error', lost)
  child.on('exit', lost)
  child.stdin.on('error', lost)
  ready = new Promise((resolve) => waiting.set(FIRST_LINE, () => resolve(performance.now())))
  child.stdin.write(`echo "${FIRST_LINE} 0"\n`)
  return child
}

function settle(number: number, yes: boolean): void {
  waiting.get(number)?.(yes)
  waiting.delete(number)
}

/** Whether the command says yes. No is also the answer when it cannot run. */
function run(command: string): Promise<boolean> {
  startAsking()
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const number = ++lastNumber
  waiting.set(number, resolve)
  /* The inner process is not a child of the shell, which collects none. */
  const line = `( { ${command} >/dev/null 2>&1; echo "${number} $?"; } & )\n`
  if (shell?.stdin.writable) shell.stdin.write(line)
  else settle(number, false)
  return promise
}

const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`

/* ── the questions ────────────────────────────────────────────────────────── */

interface Question {
  asked: number
  answer: Promise<boolean>
}

/** Those without an answer yet, so nothing is asked twice of a dead disk. */
const questions = new Map<string, Question>()

/** `undefined` when there is no answer within `ms`. That counts from when it was
 *  asked, so a disk that was silent last time is not waited for again, but not from
 *  before the shell could hear it. */
async function ask(ms: number, command: string): Promise<boolean | undefined> {
  const { asked, answer } = questions.get(command) ?? put(command)
  const readyAt = await until(Math.max(startedAt + SHELL_START_MS, asked + ms), ready)
  return readyAt === undefined ? undefined : until(Math.max(readyAt, asked) + ms, answer)
}

const until = <T>(end: number, work: Promise<T>): Promise<T | undefined> =>
  within(Math.max(end - performance.now(), 0), work)

function put(command: string): Question {
  const answer = run(command).finally(() => questions.delete(command))
  const question = { asked: performance.now(), answer }
  questions.set(command, question)
  return question
}

/** Asks for the free space: unlike a file's metadata, nothing on this side of a
 *  network remembers that. */
export async function diskAnswers(path: string, ms: number): Promise<boolean> {
  return (await ask(ms, `/bin/df ${quoted(path)}`)) !== undefined
}

export type DirProbe =
  | 'dir'
  /** Certainly not there, or not a folder. */
  | 'gone'
  /** No answer in time, or an error that says nothing about the folder. */
  | 'unknown'

export async function probeDir(path: string, ms: number): Promise<DirProbe> {
  /* The shell would leave the NUL out and look at another path. */
  if (path.includes('\0')) return 'unknown'
  const folder = await ask(ms, `test -d ${quoted(path)}`)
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
