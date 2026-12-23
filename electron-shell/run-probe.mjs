/**
 * electron-shell/run-probe.mjs -- one launch of the app for a suite that reads a
 * test probe (harness/): it starts the app offscreen on a vault of its own and
 * gives back what the probe printed.
 *
 * Two rules protect the person running the suite, and stand here so that no suite
 * can forget them: the launch never sees their vault or their state.json, and only
 * the process started here is ever killed.
 */

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { BIN } from './cdp-drive.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = [BIN, join(HERE, 'app-main.mjs')]

/** How long to wait for the end of the output once the app itself is gone: a
 *  helper that outlives it holds the pipe open. */
const PIPE_GRACE_MS = 2_000

/**
 * Resolves with the object the probe printed as `TAG {json}`.  Rejects, with
 * everything the app printed, when there is no such line.
 *
 *   env            the probe's variable and what else this run needs; a state folder
 *                  of its own when the suite has to put a state.json in it
 *   tag            the word the probe's line starts with
 *   files          the vault, as { 'Notes/a.md': text }
 *   args           more command-line arguments
 *   timeoutMs      when to give up on a run that hangs
 *   ownGroup       start a process group, so that no helper outlives the run
 *   beforeCleanup  (vault, result) => {}, for what a suite reads off the disk
 *   command        what to run instead of the app, for this file's own test
 */
export async function runProbe({
  env, tag, files, args = [], timeoutMs = 90_000, ownGroup = false, beforeCleanup, command = APP,
}) {
  const work = mkdtempSync(join(tmpdir(), 'cairn-probe-'))
  try {
    const vault = join(work, 'vault')
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(vault, rel)), { recursive: true })
      writeFileSync(join(vault, rel), text)
    }
    const { out, err, end } = await outputOf([...command, ...args], timeoutMs, {
      cwd: dirname(HERE),
      env: {
        ...process.env,
        CAIRN_ELECTRON_GEOM: '1200x800',
        ...env,
        CAIRN_HEADLESS: '1',
        CAIRN_VAULT: vault,
        CAIRN_STATE_DIR: env.CAIRN_STATE_DIR || join(work, 'state'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: ownGroup,
    })
    // Whole lines only: a run that was cut short can end in the middle of one.
    const line = out.split('\n').slice(0, -1).find((l) => l.startsWith(tag + ' '))
    if (!line) throw new Error(`no ${tag} line; the app ${end}\nstdout:\n${out}\nstderr:\n${err}`)
    const result = JSON.parse(line.slice(tag.length + 1))
    beforeCleanup?.(vault, result)
    return result
  } finally {
    try { rmSync(work, { recursive: true, force: true }) } catch {}
  }
}

/** Both streams of one run, and how it ended.  Rejects only when it never started. */
function outputOf([bin, ...args], timeoutMs, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, options)
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d })

    let end = 'exited'
    let grace = null
    const kill = () => {
      try {
        if (options.detached) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch { /* already gone */ }
    }
    const done = () => {
      clearTimeout(limit)
      clearTimeout(grace)
      // Or a helper that still holds them would keep this process alive as well.
      child.stdout.destroy()
      child.stderr.destroy()
      resolve({ out, err, end })
    }
    const doneSoon = () => { grace ??= setTimeout(() => { kill(); done() }, PIPE_GRACE_MS) }
    const limit = setTimeout(() => {
      end = `was stopped after ${timeoutMs / 1000}s`
      kill()
      doneSoon()
    }, timeoutMs)

    child.on('error', (e) => {
      clearTimeout(limit)
      clearTimeout(grace)
      reject(new Error('the app did not start: ' + e.message))
    })
    // `close` and not `exit`: only then is the last output in.
    child.on('close', done)
    child.on('exit', doneSoon)
  })
}
