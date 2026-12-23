/**
 * electron-shell/trash-refused.test.mjs -- when the system's REAL trash refuses,
 * the note stays, whole, and the page is told.
 *
 * The core's own tests use a trash that is a function of the test.  Here it is
 * the one of the app: `shell.trashItem` on macOS, the core's own on Linux.  It
 * refuses because the note is in a folder that nothing can be taken out of.
 *
 * ONLY THE REFUSAL IS TESTED, because on macOS nothing can point the trash away
 * from the user's own.  On Linux `XDG_DATA_HOME` does.
 *
 * Run: node --test electron-shell/trash-refused.test.mjs
 */

import assert from 'node:assert/strict'
import { accessSync, chmodSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { SKIP, launch } from './cdp-drive.mjs'

const NOTE = 'Locked/Cairn test note.md'
const TEXT = 'not in the trash\n'

const isRoot = process.getuid?.() === 0 && 'root may take a note out of any folder'

test('a delete that the real trash refuses keeps the note, byte for byte', { skip: SKIP || isRoot }, async () => {
  const data = mkdtempSync(join(tmpdir(), 'cairn-trash-data-'))
  const app = await launch({ files: { 'Open.md': 'open\n', [NOTE]: TEXT }, note: 'Open.md', env: { XDG_DATA_HOME: data } })
  const abs = join(app.vault, NOTE)
  const folder = dirname(abs)
  try {
    chmodSync(folder, 0o555)
    // Before the delete, because on macOS a note that is not refused goes to the user's trash.
    assert.throws(() => accessSync(folder, constants.W_OK), 'the folder lets its notes go')
    const before = statSync(abs, { bigint: true })

    const answer = await app.evaluate(
      `window.cairn.invoke('delete_entry', ${JSON.stringify({ path: NOTE, permanent: false })})`)

    assert.equal(answer.ok, false, JSON.stringify(answer))
    assert.equal(answer.error.kind, 'trashUnavailable')
    assert.equal(answer.error.path, NOTE)
    assert.notEqual(answer.error.message, '', 'the page has no reason to show')

    const after = statSync(abs, { bigint: true })
    assert.equal(readFileSync(abs, 'utf8'), TEXT)
    assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs], 'it is another file now')
    assert.equal(existsSync(join(data, 'Trash', 'files', 'Cairn test note.md')), false, 'a copy is in the trash too')
  } finally {
    chmodSync(folder, 0o755) // or the temp folder cannot be deleted
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
})
