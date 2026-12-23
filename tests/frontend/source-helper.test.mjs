// The cases `_source.mjs` must get right, because a wrong cut makes the source
// checks built on it pass while they look at the wrong text.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { declLine, functionSource, stripCssComments } from './_source.mjs'

const lift = (src, name = 'f') => functionSource(src, name, 'some-file.ts')

test('functionSource — a brace in a string, a template or a comment does not end the function', () => {
  for (const inner of ["'}'", '"}"', '`}`', '`a ${b} }`', "'\\'}'", '0 // }\n', '0 /* } */', '0 /*/ } */']) {
    const fn = `function f(a) {\n  if (a) { x = ${inner} }\n  return 1\n}`
    assert.equal(lift(`before()\n${fn}\nfunction g() { }\n`), fn, `cut wrongly around ${inner}`)
  }
})

test('functionSource — an async function keeps its keyword, and a neighbour stays out', () => {
  const src = 'async function f() { await 1 }\nfunction g() { return 2 }\n'
  assert.equal(lift(src), 'async function f() { await 1 }')
  assert.equal(lift(src, 'g'), 'function g() { return 2 }')
})

test('a missing name throws and names the file, so a rename cannot leave an empty string', () => {
  assert.throws(() => lift('function other() {}'), /some-file\.ts no longer defines f\(\)/)
  assert.throws(() => declLine('let X = 1', 'const', 'X', 'some-file.ts'), /some-file\.ts no longer declares const X/)
  assert.throws(() => lift('function f() { if (a) {'), /unbalanced braces in f\(\) in some-file\.ts/)
  assert.throws(() => lift('function f() { /* open'), /unbalanced braces/)
})

test('declLine — one top-level line of the kind asked for', () => {
  const src = '  const X = 0\nconst X = [1, 2] // note\nlet Y = 3\n'
  assert.equal(declLine(src, 'const', 'X', 'a'), 'const X = [1, 2] // note')
  assert.equal(declLine(src, 'let', 'Y', 'a'), 'let Y = 3')
})

test('stripCssComments — a comment becomes a space, never nothing', () => {
  assert.equal(stripCssComments('a/* x\n{ */b /**/{ }'), 'a b  { }')
})
