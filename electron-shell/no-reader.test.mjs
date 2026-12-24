/**
 * electron-shell/no-reader.test.mjs -- whoever started the app read its messages
 * through a pipe and has ended.  The next line of the log then has no reader, and
 * without a listener that is an uncaught error of the main process.
 *
 * Run: node --test electron-shell/no-reader.test.mjs
 */

import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { launch, SKIP, sleep } from './cdp-drive.mjs'

test('the app goes on when nobody reads its messages any more', { skip: SKIP }, async () => {
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-other-')))
  // The core clears a crash's leftover away and says so: that is the line.
  const leftover = join(other, '.Bee.md.tmp-999999999-100')
  writeFileSync(join(other, 'Bee.md'), 'bee\n')
  writeFileSync(leftover, 'half a note')
  const app = await launch({ files: { 'Note.md': 'first\n' }, note: 'Note.md', state: { v: 1, recents: [other], vaults: {} } })
  try {
    app.child.stdout.destroy()
    app.child.stderr.destroy()
    const opened = await app.evaluate(`window.cairn.invoke('open_vault', { path: ${JSON.stringify(other)} }).then((r) => r.ok)`).catch((e) => e.message)
    for (let i = 0; i < 50 && existsSync(leftover); i++) await sleep(50)
    await sleep(500)
    assert.equal(existsSync(leftover), false, 'precondition: the core had something to say')
    assert.deepEqual([app.child.exitCode, app.child.signalCode], [null, null], 'the app has ended')
    assert.equal(opened, true)
    assert.equal(await app.evaluate(`window.cairn.invoke('current_vault').then((r) => r.value.state)`), 'open')
  } finally {
    await app.close()
    rmSync(other, { recursive: true, force: true })
  }
})
