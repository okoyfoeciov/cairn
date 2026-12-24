/**
 * electron-shell/asar.test.mjs -- Electron's own `fs` shows an .asar archive as a
 * folder.  In a vault it is a file like any other: with that `fs` the vault does
 * not even open.
 *
 * Run: node --test electron-shell/asar.test.mjs
 */

import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { launch, SKIP } from './cdp-drive.mjs'

/** A real archive with one file in it. */
function archive(name, text) {
  const json = Buffer.from(JSON.stringify({ files: { [name]: { size: text.length, offset: '0' } } }))
  const pad = Buffer.alloc((4 - (json.length % 4)) % 4)
  const head = Buffer.alloc(16)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(json.length + pad.length + 8, 4)
  head.writeUInt32LE(json.length + pad.length + 4, 8)
  head.writeUInt32LE(json.length, 12)
  return Buffer.concat([head, json, pad, Buffer.from(text)])
}

test('an .asar in the vault is read, renamed, moved and deleted whole', { skip: SKIP }, async () => {
  const data = mkdtempSync(join(tmpdir(), 'cairn-asar-'))
  const whole = archive('inside.md', 'a note inside the archive\n')
  const app = await launch({
    files: { 'Note.md': 'start\n', 'sub/x.md': 'x\n', 'real.asar': whole }, note: 'Note.md', env: { XDG_DATA_HOME: data },
  })
  const call = (name, args) => app.evaluate(`window.cairn.invoke(${JSON.stringify(name)}, ${JSON.stringify(args)}).then((r) => r.ok ? { ok: true, bytes: r.value?.byteLength } : { ok: false, kind: r.error.kind })`)
  const bytes = (rel) => readFileSync(join(app.vault, rel))
  try {
    assert.equal(await app.evaluate(`document.body.innerText.includes('inside')`), false, 'it is shown as a folder')
    // 24 bytes of the frame, then the file.
    assert.deepEqual(await call('read_file', { path: 'real.asar', max_bytes: 1e6 }), { ok: true, bytes: 24 + whole.length })
    assert.equal((await call('read_note', { path: 'real.asar/inside.md' })).ok, false, 'there is a note inside it')
    assert.equal((await call('rename_entry', { path: 'real.asar', new_name: 'other.asar' })).ok, true)
    assert.equal(existsSync(join(app.vault, 'real.asar')), false)
    assert.equal((await call('move_entry', { path: 'other.asar', dest_parent: 'sub' })).ok, true)
    assert.ok(bytes('sub/other.asar').equals(whole), 'the move changed it')
    if (process.platform !== 'linux') return // elsewhere the trash is the user's own
    assert.equal((await call('delete_entry', { path: 'sub/other.asar', permanent: false })).ok, true)
    assert.equal(existsSync(join(app.vault, 'sub/other.asar')), false)
    assert.ok(readFileSync(join(data, 'Trash', 'files', 'other.asar')).equals(whole), 'it is not whole in the trash')
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
})
