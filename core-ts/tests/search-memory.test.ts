/* What is left of a credentials note in the memory of a process that has searched
 * it: nothing. The search threads read every note, because only its text tells
 * what it is, and they live on. */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'cairn-memory-'))
after(() => rmSync(dir, { recursive: true, force: true }))

/** How often each of `words` is in the memory of a process, as bytes or as the
 *  UTF-16 of a string. */
function countInMemory(pid: number, words: Record<string, string>): Record<string, number> {
  const wanted = Object.entries(words).map(
    ([name, word]) => [name, [Buffer.from(word), Buffer.from(word, 'utf16le')]] as const
  )
  const found = Object.fromEntries(wanted.map(([name]) => [name, 0]))
  const chunk = Buffer.allocUnsafe(4 * 1024 * 1024)
  /* A word on the border of two chunks is looked for in the second one. */
  const overlap = 128
  const mem = openSync(`/proc/${pid}/mem`, 'r')
  for (const line of readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n')) {
    const area = /^([0-9a-f]+)-([0-9a-f]+) rw/.exec(line)
    if (area === null) continue
    const end = parseInt(area[2] as string, 16)
    for (let at = parseInt(area[1] as string, 16); at < end; at += chunk.length - overlap) {
      let n = 0
      try {
        n = readSync(mem, chunk, 0, Math.min(chunk.length, end - at), at)
      } catch {
        break
      }
      const bytes = chunk.subarray(0, n)
      for (const [name, forms] of wanted) {
        for (const form of forms) {
          for (let i = bytes.indexOf(form); i >= 0; i = bytes.indexOf(form, i + 1)) {
            found[name] = (found[name] as number) + 1
          }
        }
      }
    }
  }
  closeSync(mem)
  return found
}

/* Every way in which a credentials note is read or copied. The shorter ones come
 * later, because each writes over a part of the one before. */
const line = (key: string): string => `key: ${key}\n`
const MARK = '---\ncairn-type: secrets\n'
const NOTES: Record<string, (key: string) => string> = {
  'CRLF and a byte order mark': (key) =>
    `\ufeff${MARK}---\n${line(key).repeat(50)}`.replaceAll('\n', '\r\n'),
  'a long frontmatter': (key) => `${MARK}${`a: ${key.repeat(20)}\r\n`.repeat(20)}---\nend\n`,
  'larger than the read buffer': (key) => `${MARK}---\n${line(key).repeat(20_000)}`,
  short: (key) => `${MARK}---\n${line(key).repeat(50)}`,
}

test('a search and an opened result leave no text of a credentials note in memory', {
  skip: process.platform !== 'linux' && 'only Linux shows the memory of another process',
}, async () => {
  const keys: Record<string, string> = { control: `KEY-${randomBytes(12).toString('hex')}` }
  writeFileSync(join(dir, 'control.md'), `needle ${keys.control}\n`)
  for (const [name, text] of Object.entries(NOTES)) {
    const key = `KEY-${randomBytes(12).toString('hex')}`
    keys[name] = key
    writeFileSync(join(dir, `${name}.md`), text(key))
  }
  const rels = Object.keys(keys).map((name) => `${name}.md`)
  /* The keys are not in it, or it would have them in memory by itself. */
  const script = join(dir, 'search.mjs')
  writeFileSync(script, `
    import { Search } from ${JSON.stringify(new URL('../src/search.ts', import.meta.url).href)}
    const files = ${JSON.stringify(rels)}.map((rel) => ({ rel, mtimeMs: 0 }))
    const e = new Search()
    const done = await new Promise((resolve) => {
      void e.start({ root: ${JSON.stringify(dir)}, files, epoch: 1 }, 'needle', 1, (m) => {
        if (m.kind === 'complete') resolve(m)
      })
    })
    for (const { rel } of files) await e.expand(${JSON.stringify(dir)} + '/' + rel, 'needle')
    console.log(JSON.stringify([done.totalFiles, done.skipped]))
    setInterval(() => {}, 1000)
  `)
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
  after(() => child.kill('SIGKILL'))
  const { promise, resolve } = Promise.withResolvers<string>()
  child.stdout.once('data', (d) => resolve(String(d)))
  child.once('exit', (code) => resolve(`it ended with ${code}`))
  assert.equal(await promise, '[1,4]\n')

  const { control, ...left } = countInMemory(child.pid as number, keys)
  child.kill('SIGKILL')
  assert.ok((control as number) > 0, 'the line of an ordinary note was not found, so this proves nothing')
  assert.deepEqual(left, Object.fromEntries(Object.keys(NOTES).map((name) => [name, 0])))
})
