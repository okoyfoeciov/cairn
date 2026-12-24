import assert from 'node:assert/strict'
import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import {
  classifyHead,
  isSecretHead,
  readSecretVerdict,
  secretVerdict,
} from '../src/secret-head.ts'

const dir = mkdtempSync(join(tmpdir(), 'cairn-secret-head-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const BOM = '\ufeff'
const secret = (text: string): boolean => isSecretHead(Buffer.from(text))

/** `---`, the marker, `filler` keys, the closer, a body line; `eol` between. */
function frontmatter(filler: number, eol: string): string {
  const keys = Array.from({ length: filler }, (_, i) => `k${i}: v`)
  return ['---', 'cairn-type: secrets', ...keys, '---', 'body', ''].join(eol)
}

/** With its mark, in both byte orders. */
function utf16(text: string): Buffer[] {
  const little = Buffer.from(`${BOM}${text}`, 'utf16le')
  return [little, Buffer.from(little).swap16()]
}

function onDisk(name: string, bytes: string | Uint8Array): boolean | undefined {
  const path = join(dir, name)
  writeFileSync(path, bytes)
  const fd = openSync(path, 'r')
  try {
    return readSecretVerdict(fd)
  } finally {
    closeSync(fd)
  }
}

test('the marker is recognised and nothing else is', () => {
  assert.ok(secret('---\ncairn-type: secrets\n---\n'))
  assert.ok(secret('---\ntitle: Creds\ncairn-type: secrets\n---\nbody'))
  assert.ok(secret('---\ncairn-type: secrets\ntitle: Creds\n---\nbody'))
  assert.ok(secret('---\r\ncairn-type: secrets\r\n---\r\n'))

  /* A note taken for a secret by mistake would vanish from search. */
  for (const [why, text] of [
    ['empty', ''],
    ['only an opener', '---\n'],
    ['no frontmatter', 'no frontmatter at all\ncairn-type: secrets\n'],
    ['opener with trailing space', '--- \ncairn-type: secrets\n---\n'],
    ['four dashes is a break', '----\ncairn-type: secrets\n----\n'],
    ['indented opener', ' ---\ncairn-type: secrets\n---\n'],
    ['no closer at all', '---\ncairn-type: secrets\n'],
    ['marker after the closer', '---\ntitle: x\n---\ncairn-type: secrets\n'],
    ['indented marker is nested YAML', '---\n  cairn-type: secrets\n---\n'],
    ['trailing space on the marker', '---\ncairn-type: secrets \n---\n'],
    ['near-miss value', '---\ncairn-type: secret\n---\n'],
    ['near-miss key', '---\ncairn-type: secrets-extra\n---\n'],
    ['a comment is not the marker', '---\n# cairn-type: secrets\n---\n'],
  ] as const) {
    assert.equal(secret(text), false, why)
  }
})

test('a note that another app saved as UTF-16 is recognised as well', () => {
  for (const [text, want] of [
    ['---\r\ncairn-type: secrets\r\n---\r\n- a\r\n', true],
    [frontmatter(62, '\r\n'), true],
    ['---\r\ntitle: x\r\n---\r\n', false],
    ['one\r\n', false],
    ['', false],
    [`---${'x'.repeat(9_000)}`, false],
  ] as const) {
    for (const bytes of utf16(text)) {
      assert.equal(isSecretHead(bytes), want, text)
      assert.equal(onDisk('wide.md', bytes), want, text)
    }
  }
})

test('the verdict sees the text the viewer sees', () => {
  assert.ok(secret(`${BOM}---\ncairn-type: secrets\n---\n`), 'BOM + LF')
  assert.ok(secret(`${BOM}---\r\ncairn-type: secrets\r\n---\r\n`), 'BOM + CRLF')
  assert.ok(secret('---\rcairn-type: secrets\r---\r'), 'CR only')
  assert.ok(secret('---\ncairn-type: secrets\r---\n'), 'one stray CR')
  /* `\r\r\n` is one break once its CRLF is an LF, so 62 keys still put the
   * closer at the 64th line walked. */
  assert.ok(secret(frontmatter(62, '\r\r\n')), 'CR before CRLF')

  assert.equal(secret(`${BOM}${BOM}---\ncairn-type: secrets\n---\n`), false, 'one BOM only')
  assert.equal(secret(`\n${BOM}---\ncairn-type: secrets\n---\n`), false, 'BOM not at the start')
  assert.equal(secret(`---\n${BOM}cairn-type: secrets\n---\n`), false, 'BOM on the marker')
  assert.equal(secret('---\ncairn-type:\rsecrets\n---\n'), false, 'CR inside the marker')
})

test('the walk is 64 lines after the opener and no more', () => {
  for (const eol of ['\n', '\r\n', '\r', '\r\r\n']) {
    assert.equal(secret(frontmatter(62, eol)), true, `closer is line 64 (${JSON.stringify(eol)})`)
    assert.equal(secret(frontmatter(63, eol)), false, `closer is line 65 (${JSON.stringify(eol)})`)
  }
})

test('frontmatter longer than the first read is still a secret', () => {
  const keys = Array.from({ length: 40 }, (_, i) => `k${i}: ${'x'.repeat(120)}\n`).join('')
  const long = `---\n${keys}cairn-type: secrets\n---\n\n\`\`\`secret\n# A\npw\n\`\`\`\n`
  assert.ok(long.length > 4096)
  assert.equal(onDisk('long.md', long), true)
  assert.equal(secret(long), true)
  assert.equal(onDisk('bom.md', `${BOM}---\ncairn-type: secrets\n---\n`), true)
  assert.equal(onDisk('cr.md', '---\rcairn-type: secrets\r---\r'), true)

  assert.equal(onDisk('plain.md', 'no frontmatter\n'.repeat(70_000)), false)
  assert.equal(onDisk('unclosed.md', frontmatter(63, '\n')), false)
  const huge = Buffer.alloc(9 * 1024 * 1024, 'x')
  huge.write('---\n')
  assert.equal(onDisk('huge.md', huge), false, 'undecided at the cap')
})

function verdictCases(): Buffer[] {
  const keys = Array.from({ length: 40 }, (_, i) => `k${i}: ${'y'.repeat(150)}\r\n`).join('')
  return [
    '---\ncairn-type: secrets\n---\n',
    `${BOM}---\r\ncairn-type: secrets\r\n---\r\n`,
    '---\rcairn-type: secrets\r---\r',
    '---\ncairn-type: secrets\n---x\n---\n',
    '---\ncairn-type: secrets\n---x\n',
    `${BOM}${BOM}---\ncairn-type: secrets\n---\n`,
    frontmatter(62, '\r\r\n'),
    frontmatter(63, '\r\r\n'),
    frontmatter(62, '\r'),
    `---\n${keys}cairn-type: secrets\r\r\n---\r`,
  ].flatMap((s) => [Buffer.from(s), ...utf16(s)])
}

test('a partial head never decides wrongly', () => {
  for (const bytes of verdictCases()) {
    const whole = classifyHead(bytes, true)
    assert.notEqual(whole, undefined)
    for (let k = 0; k <= bytes.length; k++) {
      const verdict = classifyHead(bytes.subarray(0, k), false)
      if (verdict !== undefined) assert.equal(verdict, whole, `${bytes} cut at ${k}`)
    }
  }
})

test('the verdict does not depend on how the bytes arrive', () => {
  for (const [i, bytes] of verdictCases().entries()) {
    const whole = isSecretHead(bytes)
    let at = 0
    const oneByOne = secretVerdict((into) => bytes.copy(into, 0, at, ++at))
    assert.equal(oneByOne, whole)
    assert.equal(onDisk(`case-${i}.md`, bytes), whole)
  }
})

test('what the verdict was read from is wiped, also when the reading fails', () => {
  const bytes = Buffer.from(`---\ncairn-type: secrets\n${`a: ${'x'.repeat(200)}\r\n`.repeat(40)}---\n`)
  for (const fails of [false, true]) {
    const used = new Set<ArrayBufferLike>()
    let at = 0
    const read = (into: Uint8Array): number => {
      used.add(into.buffer)
      if (fails && at > 5000) throw new Error('EIO')
      const got = bytes.copy(into, 0, at, at + 1000)
      at += got
      return got
    }
    if (fails) assert.throws(() => secretVerdict(read), /EIO/)
    else assert.equal(secretVerdict(read), true)
    assert.ok(used.size > 1)
    for (const memory of used) assert.ok(new Uint8Array(memory).every((byte) => byte === 0))
  }
})

test('the file is read from its start and its position stays', () => {
  const path = join(dir, 'position.md')
  writeFileSync(path, '---\ncairn-type: secrets\n---\n')
  const fd = openSync(path, 'r')
  const one = Buffer.alloc(1)
  readSync(fd, one, 0, 1, null)
  assert.equal(readSecretVerdict(fd), true)
  readSync(fd, one, 0, 1, null)
  assert.equal(one.toString(), '-', 'the second byte, not the end')
  closeSync(fd)
})

test('a file that cannot be read has no verdict', () => {
  const fd = openSync(dir, 'r')
  assert.equal(readSecretVerdict(fd), undefined)
  closeSync(fd)
})
