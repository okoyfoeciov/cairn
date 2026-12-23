/**
 * Where the sheets give `::selection` and `::highlight()` a colour.
 *
 * Both are inherited.  A rule on the root reaches every element for nothing; a
 * rule that names no root makes Chromium work the colour out again for every
 * element it styles, which was a third of the price of styling a page.
 *
 * Read from the sheet the build inlines, so a new file cannot slip past.
 */

import { strict as assert } from 'node:assert'
import { test } from 'node:test'

const { bundleCss } = await import('../../electron-shell/build-app.mjs')
// Without the fonts inside it, which are megabytes of letters to search.
const css = (await bundleCss()).replace(/url\([^)]*\)/g, '')

test('the selection and the book marks are coloured once, on the root', () => {
  const found = [...css.matchAll(/([^{}]+)\{/g)]
    .flatMap((m) => m[1].split(','))
    .filter((s) => /::(selection|highlight\()/.test(s))
    .map((s) => s.trim())
    .sort()
  assert.deepEqual(found, [
    // The dot of a list item stays free of the selection's box.
    '.nc-bullet::selection',
    ':root::highlight(cairn-explain-hover)',
    ':root::highlight(cairn-explain-mark)',
    ':root::selection',
  ])
})
