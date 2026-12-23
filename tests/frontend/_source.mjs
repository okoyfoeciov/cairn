// A HELPER, NOT A TEST — no `.test.` segment, so the glob does not run it.
//
// Lifts one declaration out of a source file as text.  A source check that cuts
// by function keeps looking at the function it names; one that cuts at the text
// of a comment silently grows to the rest of the file when the comment is
// reworded.  Every lookup throws on a missing name, so a rename can never leave
// a check reading an empty string.  `file` is only for the message.

import assert from 'node:assert/strict'

/** The source from `at` to the brace that closes the first `{` after it, braces
 *  matched while skipping strings, template literals and comments.  A regex
 *  literal is not skipped, nor is a template nested in a template. */
export function braceBlock(src, at, what) {
  let i = src.indexOf('{', at)
  let depth = 0
  for (; i >= 0 && i < src.length; i += 1) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      i += 1
      while (i < src.length && src[i] !== c) { if (src[i] === '\\') i += 1; i += 1 }
      continue
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) break
      i = end + 1
      continue
    }
    if (c === '{') depth += 1
    else if (c === '}' && (depth -= 1) === 0) return src.slice(at, i + 1)
  }
  throw new Error(`unbalanced braces in ${what}`)
}

/** The source of `[async ]function <name>(…) {…}`.  The signature must hold no
 *  `{` of its own: the first one is taken for the body's. */
export function functionSource(src, name, file) {
  let at = src.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `${file} no longer defines ${name}()`)
  if (src.slice(at - 6, at) === 'async ') at -= 6
  return braceBlock(src, at, `${name}() in ${file}`)
}

/** One top-level `const|let <name> = …` line. */
export function declLine(src, kind, name, file) {
  const m = src.match(new RegExp(`^${kind} ${name} = .*$`, 'm'))
  assert.ok(m, `${file} no longer declares ${kind} ${name}`)
  return m[0]
}

/** A stylesheet without its comments.  Each becomes a space, so the two sides
 *  of a comment never join into one token. */
export const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ')
