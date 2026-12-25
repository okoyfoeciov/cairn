/* Electron's `fs` shows a `.asar` file as a folder, in every thread that does not
 * turn that off. So this runs in Electron's own Node, and opens no window. */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

/* These tests also run in Electron's Node, where even making the file would fail. */
;(process as { noAsar?: boolean }).noAsar = true

const CLIENT = new URL('../src/client.ts', import.meta.url).href

/** `undefined` where Electron is not installed.  The package says so by a missing
 *  file, and answers a `require` with a download of the whole program. */
function electron(): string | undefined {
  if (!existsSync(new URL('../../node_modules/electron/path.txt', import.meta.url))) return undefined
  try {
    const path = createRequire(import.meta.url)('electron') as unknown
    return typeof path === 'string' && existsSync(path) ? path : undefined
  } catch {
    return undefined
  }
}

/** An archive that holds nothing. */
function emptyArchive(): Buffer {
  const header = Buffer.from('{"files":{}}')
  const numbers = Buffer.alloc(16)
  ;[4, header.length + 8, header.length + 4, header.length].forEach((n, i) => numbers.writeUInt32LE(n, i * 4))
  return Buffer.concat([numbers, header])
}

const SCRIPT = `
  import { statSync } from 'node:fs'
  import * as client from ${JSON.stringify(CLIENT)}
  const root = process.argv[2]
  const found = []
  client.start((event, m) => {
    if (event === 'search:1' && m.kind === 'batch') found.push(...m.groups.map((g) => g.rel))
  }, () => {}, null)
  const { nNotes, nDirs } = await client.openVault(root)
  const archive = Buffer.from(await client.readFile('Backup.asar', 1_000))
  const note = Buffer.from(await client.readNote('Old.asar/note.md', false)).includes('needle')
  await client.searchStart('needle', 1, 'search:1')
  for (let i = 0; i < 500 && found.length < 2; i++) await new Promise((r) => setTimeout(r, 10))
  const isFolderHere = statSync(root + '/Backup.asar').isDirectory()
  console.log(JSON.stringify({ isFolderHere, nNotes, nDirs, archive: archive.length - 24, note, found: found.sort() }))
  await client.confirmClose(true, null)
  process.exit(0)`

test('an .asar file in the vault is a file, and a folder of that name is a folder', (t) => {
  const program = electron()
  if (program === undefined) return t.skip('Electron is not installed here')
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), 'cairn-asar-'))), 'vault')
  t.after(() => rmSync(join(root, '..'), { recursive: true, force: true }))
  mkdirSync(join(root, 'Old.asar'), { recursive: true })
  writeFileSync(join(root, 'Old.asar/note.md'), 'needle\n')
  writeFileSync(join(root, 'Plain.md'), 'needle\n')
  writeFileSync(join(root, 'Backup.asar'), emptyArchive())
  const script = join(root, '../script.mjs')
  writeFileSync(script, SCRIPT)
  const { stdout, stderr } = spawnSync(program, [script, root], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.ok(stdout.startsWith('{'), stderr)
  assert.deepEqual(JSON.parse(stdout), {
    isFolderHere: true,
    nNotes: 2,
    nDirs: 1,
    archive: emptyArchive().length,
    note: true,
    found: ['Old.asar/note.md', 'Plain.md'],
  })
})
