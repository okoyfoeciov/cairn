// electron-shell/run-probe.mjs, with small node scripts in place of the app.  What
// it must never do is hang, lose the output of a run that failed, or leave a
// folder or a process behind.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { runProbe } from '../../electron-shell/run-probe.mjs'

/** Long enough for a script to have started and printed on a busy machine. */
const LIMIT = 2_000

// A temp folder of this file's own, so that a folder left behind shows.
const outerTmp = process.env.TMPDIR
let tmp
before(() => { tmp = process.env.TMPDIR = mkdtempSync(join(tmpdir(), 'cairn-run-probe-')) })
after(() => {
  if (outerTmp === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = outerTmp
  const left = readdirSync(tmp)
  rmSync(tmp, { recursive: true, force: true })
  assert.deepEqual(left, [], 'a run left its folder behind')
})

const run = (script, options = {}) => runProbe({
  tag: 'TAG', env: {}, files: { 'a.md': 'a\n' }, command: [process.execPath, '-e', script, '--'], ...options,
})
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const gone = async (pid) => {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20))
  return !alive(pid)
}
/** A child that lives on after the script and holds its two streams. */
const HELPER = `const helper = require('node:child_process').spawn(process.execPath,
  ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' }); helper.unref();`

describe('runProbe', { concurrency: true }, () => {
  test('it gives back the tagged line, and the app ran on a vault and a state folder of its own', async () => {
    let disk
    const got = await run(`
      const { CAIRN_VAULT: vault, CAIRN_STATE_DIR: state, CAIRN_HEADLESS, CAIRN_ELECTRON_GEOM, CAIRN_X_PROBE } = process.env
      require('node:fs').writeFileSync(vault + '/Notes/new.md', 'written')
      console.log('noise\\nTAGGED {"not":"this"}')
      console.log('TAG ' + JSON.stringify({ vault, state, CAIRN_HEADLESS, CAIRN_ELECTRON_GEOM, CAIRN_X_PROBE,
        args: process.argv.slice(1), text: 'é✕'.repeat(100000) }))
    `, {
      env: { CAIRN_X_PROBE: '1', CAIRN_HEADLESS: '', CAIRN_VAULT: '/the/users/vault', CAIRN_STATE_DIR: '' },
      files: { 'root.md': 'r\n', 'Notes/deep/a.md': 'a\n' },
      args: ['--one-more'],
      beforeCleanup(vault, result) {
        disk = [readFileSync(join(vault, 'Notes', 'new.md'), 'utf8'), readFileSync(join(vault, 'Notes', 'deep', 'a.md'), 'utf8')]
        result.seen = true
      },
    })
    assert.ok(got.vault.startsWith(tmp) && got.state.startsWith(tmp), 'the run was not given folders of its own')
    assert.notEqual(got.vault, got.state)
    assert.equal(got.CAIRN_HEADLESS, '1', 'a suite could open a visible window')
    assert.equal(got.CAIRN_ELECTRON_GEOM, '1200x800')
    assert.equal(got.CAIRN_X_PROBE, '1')
    assert.deepEqual(got.args, ['--one-more'])
    assert.equal(got.text, 'é✕'.repeat(100000), 'a long line did not arrive whole')
    assert.deepEqual(disk, ['written', 'a\n'])
    assert.equal(got.seen, true)
    assert.equal(existsSync(got.vault), false)
  })

  test('a suite can bring its own state folder', async () => {
    const got = await run(`console.log('TAG ' + JSON.stringify(process.env.CAIRN_STATE_DIR))`,
      { env: { CAIRN_STATE_DIR: '/the/suites/own' } })
    assert.equal(got, '/the/suites/own')
  })

  test('a run without the line fails with everything it printed', async () => {
    await assert.rejects(run(`console.log('OTHER {"a":1}'); console.error('the reason')`),
      /^Error: no TAG line; the app exited\nstdout:\nOTHER \{"a":1\}\n\nstderr:\nthe reason\n$/)
    await assert.rejects(run(''), /^Error: no TAG line; the app exited\nstdout:\n\nstderr:\n$/)
  })

  test('a line that was cut short is no answer', async () => {
    await assert.rejects(run(`process.stdout.write('TAG {"a":1}')`), /no TAG line/)
  })

  test('output that arrives after the exit still counts', async () => {
    const late = `setTimeout(() => console.log('TAG {"late":true}'), 300)`
    const got = await run(`require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(late)}],
      { stdio: 'inherit' }).unref()`)
    assert.deepEqual(got, { late: true })
  })

  test('a run that hangs is stopped, and its output is not lost', async () => {
    let said = ''
    await assert.rejects(run(`console.log('PID ' + process.pid); setInterval(() => {}, 1000)`, { timeoutMs: LIMIT }), (e) => {
      said = e.message
      return /^no TAG line; the app was stopped after 2s\n/.test(said)
    })
    assert.ok(await gone(Number(/PID (\d+)/.exec(said)[1])), 'the hanging app is still running')
  })

  test('a probe that reported and then hangs has reported', async () => {
    const got = await run(`console.log('TAG {"pid":' + process.pid + '}'); setInterval(() => {}, 1000)`, { timeoutMs: LIMIT })
    assert.ok(await gone(got.pid))
  })

  test('a helper that outlives the app and holds its output does not hang the run', async () => {
    const t0 = Date.now()
    const got = await run(`${HELPER} console.log('TAG {"helper":' + helper.pid + '}')`)
    process.kill(got.helper, 'SIGKILL')
    assert.ok(Date.now() - t0 < 30_000, 'it waited for the helper')
  })

  for (const [how, then] of [['ends', ''], ['hangs', 'setInterval(() => {}, 1000)']]) {
    test(`with a group of its own, an app that ${how} takes its helpers along`, async () => {
      const got = await run(`${HELPER} console.log('TAG {"helper":' + helper.pid + '}'); ${then}`,
        { timeoutMs: LIMIT, ownGroup: true })
      assert.ok(await gone(got.helper), 'the helper is still running')
    })
  }

  test('an app that cannot be started says so', async () => {
    await assert.rejects(run('', { command: [join(tmp, 'no-such-app')] }), /^Error: the app did not start: spawn .*ENOENT/)
  })

  test('what beforeCleanup throws reaches the suite, and the folder still goes', async () => {
    await assert.rejects(run(`console.log('TAG {}')`, { beforeCleanup() { throw new Error('no such file') } }), /no such file/)
  })
})
