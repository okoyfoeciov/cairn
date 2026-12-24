import assert from 'node:assert/strict'
import fs, { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { errnoName } from '../src/error.ts'
import { makeFolders } from '../src/make-folder.ts'
import { patchBuiltin } from './patch-builtin.ts'

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-make-folder-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const modeOf = (path: string): number => statSync(path).mode & 0o777
const code = (want: string) => (e: unknown) => errnoName(e) === want

test('every missing folder is made with the mode, and one that is there keeps its own', (t) => {
  const dir = tempDir(t)
  mkdirSync(join(dir, 'a'))
  chmodSync(join(dir, 'a'), 0o755)
  makeFolders(join(dir, 'a/b/c'), 0o700)
  assert.deepEqual(['a', 'a/b', 'a/b/c'].map((p) => modeOf(join(dir, p))), [0o755, 0o700, 0o700])
  makeFolders(join(dir, 'a/b/c'), 0o700)

  symlinkSync(join(dir, 'a'), join(dir, 'link'))
  makeFolders(join(dir, 'link'))
  makeFolders(join(dir, 'link/new'))
  assert.ok(statSync(join(dir, 'a/new')).isDirectory())
})

test('a file in the way is an error', (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'file'), '')
  assert.throws(() => makeFolders(join(dir, 'file')), code('EEXIST'))
  assert.throws(() => makeFolders(join(dir, 'file/below')), code('ENOTDIR'))
})

test('a disk that always answers "no such file" gets an error, not an endless loop', (t) => {
  const dir = tempDir(t)
  let asked = 0
  patchBuiltin(t, fs, {
    mkdirSync: (() => {
      asked += 1
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT', errno: -2 })
    }) as typeof fs.mkdirSync,
  })
  assert.throws(() => makeFolders(join(dir, 'a/b/c')), code('ENOENT'))
  assert.equal(asked, 5, 'three folders up to one that is there, and one more try')
})
