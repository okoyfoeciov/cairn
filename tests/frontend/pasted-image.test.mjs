/**
 * `pastedImage` (src/livepreview.ts) finds the end of a pasted picture, which
 * can be megabytes away, with `indexOf`.  It must take exactly the texts this
 * pattern takes, which says the rule in one line and reads letter by letter.
 */

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { importBundle } from './_bundle.mjs'

const RULE = /^!\[([^\]\n]*)\]\((data:image\/[^)\n]+)\)/
const { pastedImage } = await importBundle(`export { pastedImage } from './src/livepreview.ts'`)

const wanted = (text) => {
  const m = RULE.exec(text)
  return m && { alt: m[1], url: m[2], length: m[0].length }
}
const same = (text, before = '') => assert.deepEqual(pastedImage(before + text, before.length), wanted(text), JSON.stringify(before + text))

test('the shapes a picture can and cannot have', () => {
  const ok = '![pasted image](data:image/png;base64,AAAA)'
  assert.deepEqual(pastedImage(ok), { alt: 'pasted image', url: 'data:image/png;base64,AAAA', length: ok.length })
  for (const text of [
    ok, ok + ')', ok + '\n', ok + ok, '![](data:image/x)', '![](data:image/)', '![](data:image/))', '![](data:image/',
    '![a\nb](data:image/x)', '![a](data:image/x\ny)', '![a](data:image/x\n)', '![a](data:image/\n)', '![a] (data:image/x)',
    '![a]b](data:image/x)', '![a[b](data:image/x)', '![a](DATA:image/x)', '![a](data:text/x)', '![a](x)', '[a](data:image/x)',
    '![', '!', '', '![a](data:image/x', '![a](data:image/ü😀)', '![\r](data:image/\r)', '![\u2028](data:image/\u2028)',
  ]) {
    same(text)
    same(text, 'before ')
    same(text, '![x](')
  }
})

test('200,000 texts put together from the pieces of one', () => {
  const pieces = ['!', '[', ']', '(', ')', '![', '](', 'data:image/', '](data:image/', '\n', 'a', ' ', 'data:', 'image/', '😀']
  let seed = 11, taken = 0
  const next = (n) => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 16) % n }
  for (let i = 0; i < 200_000; i++) {
    // Half of them begin like a picture, or hardly any would be one.
    let text = i % 2 ? '![' : ''
    for (let k = next(8); k >= 0; k--) text += pieces[next(pieces.length)]
    same(text, i % 3 ? '' : pieces[next(pieces.length)])
    if (wanted(text)) taken++
  }
  assert.ok(taken > 1000, `only ${taken} of them were pictures`)
})
