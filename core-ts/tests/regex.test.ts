import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildMatchers, findRanges, parseQuery } from '../src/query.ts'
import { PatternError, compilePattern, escapeLiteral } from '../src/regex.ts'

const matcher = (pattern: string): RegExp => buildMatchers(parseQuery(`/${pattern}/`)).any

function found(pattern: string, text: string): string[] {
  return findRanges(matcher(pattern), text, 8).map(([a, b]) => text.slice(a, b))
}

function refusal(pattern: string): string {
  try {
    matcher(pattern)
  } catch (e) {
    assert.ok(e instanceof PatternError, `${pattern}: ${e}`)
    return e.message
  }
  return 'accepted'
}

/** Pattern, text, and what is found. These are ripgrep's own answers. */
const TABLE: readonly (readonly [string, string, readonly string[]])[] = [
  /* flags */
  ['(?i)abc', 'ABC abc', ['ABC', 'abc']],
  ['A(?i)B', 'AB Ab aB', ['AB', 'Ab']],
  ['A(?i:B)C', 'ABC AbC Abc', ['ABC', 'AbC']],
  ['(?i)A(?-i)B', 'AB aB Ab', ['AB', 'aB']],
  ['(A(?i)B)C', 'ABC AbC ABc', ['ABC', 'AbC']],
  ['(?x) a \\ b # c\n', 'a b ab', ['a b']],
  ['(?x)[a b]+', 'a ab', ['a', 'ab']],
  ['(?U)a+', 'aaa', ['a', 'a', 'a']],
  ['(?U)a+?', 'aaa', ['aaa']],
  ['(?mR)^b$', 'b\r', ['b']],
  ['(?s-i:A.)', 'ab AB', ['AB']],
  /* smart case looks at the literals */
  ['abc', 'ABC abc', ['ABC', 'abc']],
  ['aBc', 'ABC aBc', ['aBc']],
  ['\\Sbc', 'ABC abc', ['ABC', 'abc']],
  ['\\pLbc', 'ABC abc', ['ABC', 'abc']],
  ['[a-c]+', 'ABC abc', ['ABC', 'abc']],
  ['[A-C]+', 'ABC abc', ['ABC']],
  ['\\x41b', 'AB ab Ab', ['Ab']],
  ['\\p{Lu}', 'A a', ['A']],
  ['\\p{Lu}b', 'AB ab', ['AB', 'ab']],
  /* Unicode classes */
  ['\\d+', '12 ٣٤ x', ['12', '٣٤']],
  ['\\w+', 'é_日 ٣-e\u0301', ['é_日', '٣', 'e\u0301']],
  ['\\W+', 'é — 日', [' — ']],
  ['\\s+', 'a\u00a0\u2003b\ufeffc', ['\u00a0\u2003']],
  ['\\S+', 'a\u00a0b\ufeffc', ['a', 'b\ufeffc']],
  ['\\bé', 'é aé', ['é']],
  ['\\Bé', 'é aé', ['é']],
  ['.', '😀é', ['😀', 'é']],
  ['[^a]', 'a😀', ['😀']],
  /* ASCII with (?-u) */
  ['(?-u)\\w+', 'é_a 1', ['_a', '1']],
  ['(?-u)\\d+', '12 ٣', ['12']],
  ['(?-u)\\bb', 'éb b', ['b', 'b']],
  ['(?i-u)[k]+', 'kK\u212a', ['kK']],
  ['(?-u:\\w)é', 'aé éé', ['aé']],
  /* anchors */
  ['\\Aa', 'a a', ['a']],
  ['a\\z', 'a a', ['a']],
  ['^a|a$', 'a a a', ['a', 'a']],
  ['\\<a', 'a ba a', ['a', 'a']],
  ['a\\>', 'a ab a', ['a', 'a']],
  ['\\b{start}a', 'a ba', ['a']],
  ['a\\b{end}', 'a ab', ['a']],
  ['\\b{start-half}a', 'a ba', ['a']],
  ['a\\b{end-half}', 'a ab', ['a']],
  /* escapes */
  ['\\x{e9}\\u{e9}\\u00e9\\U000000e9\\xe9', 'ééééé', ['ééééé']],
  ['\\x{1F600}', 'a😀', ['😀']],
  ['\\t\\x2e', 'a\t.', ['\t.']],
  ['\\.\\-\\/\\#\\ \\&\\~\\"', '.-/# &~"', ['.-/# &~"']],
  ['a{ 1 , 2 }', 'aaa', ['aa', 'a']],
  [']a}', 'x]a}', [']a}']],
  /* groups */
  ['(?P<n>a)(?<m_1.x[0]>b)', 'ab', ['ab']],
  ['a)(b', 'ab', ['ab']],
  ['(a|b|)c', 'ac bc c', ['ac', 'bc', 'c']],
  ['a**', 'aa', ['aa']],
  ['(?:a|ab)(?:c|bcd)', 'abcd', ['abcd']],
  ['(?:a?)*b', 'aab', ['aab']],
  /* classes */
  ['[]a]+', 'a]b', ['a]']],
  ['[^]a]+', 'a]b', ['b']],
  ['[a-]+', 'a-b', ['a-']],
  ['[a-c-e]+', 'abc-de', ['abc-', 'e']],
  ['[\\w&&[^\\d]]+', 'ab12', ['ab']],
  ['[a-z--[aeiou]]+', 'hello', ['h', 'll']],
  ['[a-m~~h-z]+', 'aghmnz', ['ag', 'nz']],
  ['[[:alpha:]\\d]+', 'ab1é', ['ab1']],
  ['[[:^alpha:]]+', 'ab1é', ['1é']],
  ['[:alpha:]+', 'a:lx', ['a:l']],
  ['[a[^b-z]]+', 'ab1Z', ['a', '1']],
  ['[\\[\\]\\-\\\\]+', 'a[]-\\', ['[]-\\']],
  ['[a&b]+', 'a&b', ['a&b']],
  ['[é-ü]+', 'aéöz', ['éö']],
  ['[^\\s\\S]|a', 'a', ['a']],
  /* properties */
  ['\\pL+', 'aé1', ['aé']],
  ['\\PL+', 'aé1', ['1']],
  ['\\p{greek}+', 'aβγ', ['βγ']],
  ['\\p{Script=Greek}+', 'aβγ', ['βγ']],
  ['\\p{scx:grek}+', 'aβγ', ['βγ']],
  ['\\p{gc!=L}+', 'a12', ['12']],
  ['\\p{is_upper case}+', 'aBCd', ['BC']],
  ['\\p{any}', 'a', ['a']],
  ['\\p{sc}', '$c', ['$']],
  ['\\p{Han}+', 'a日本', ['日本']],
  /* case folding */
  ['(?i)k', 'kK\u212a', ['k', 'K', '\u212a']],
  ['(?i)ß', 'ßẞs', ['ß', 'ẞ']],
  ['(?i)σ', 'σςΣ', ['σ', 'ς', 'Σ']],
  ['(?i)i', 'iIıİ', ['i', 'I']],
  ['(?i)ǆ', 'ǅǄǆ', ['ǅ', 'Ǆ', 'ǆ']],
  ['(?i)[^k]+', 'aK\u212ab', ['a', 'b']],
  ['(?i)\\p{Lu}+', 'aB1', ['aB']],
]

test('the syntax means what it means in ripgrep', () => {
  for (const [pattern, text, want] of TABLE) {
    assert.deepEqual(found(pattern, text), want, `/${pattern}/ in ${JSON.stringify(text)}`)
  }
})

test('what the syntax does not have is an error, with its message', () => {
  const syntax = [
    '[', 'a(', 'a)', '(?=a)', '(?!a)', '(?<=a)b', '(?<!a)b', '(a)\\1', '\\0', '\\Z', '\\G', '\\K',
    '\\h', '\\R', '\\X', '\\e', '\\cA', '\\é', '\\', '*', '+a', '?', 'a|*', '(?i)*', '(?)', '(?i',
    '(?z)a', '(?ii)a', '(?i-i)a', '(?i-)a', '(?P=n)', '(?P<1>a)', '(?<n>a)(?<n>b)', '(?<>a)', 'a{',
    'a{}', 'a{,3}', 'a{2,1}', 'a{x}', 'a{4294967296}', '[z-a]', '[a-\\d]', '[\\b]', '[]', '[[:foo:]',
    '\\p{Foo}', '\\p{^L}', '\\p{sc=Foo}', '\\p{gc=Greek}', '\\p{Cs}', '\\p{', '\\x{d800}', '\\x{110000}',
    '\\x{}', '\\xZZ', '\\u12', '\\b{foo}', '\\b{start', '(?-u)\\pL', '(?-u)[é]', '(?x)a # c',
  ]
  for (const pattern of syntax) assert.equal(refusal(pattern), 'regex parse error:', pattern)
})

test('a line feed cannot be asked for', () => {
  const message = 'the literal "\\n" is not allowed in a regex'
  for (const pattern of ['a\\nb', '\n', '[\\n]', 'a|\\n', '\\s|\\n', '(\\n|a)', '\\x0a', '(?-u)\\n']) {
    assert.equal(refusal(pattern), message, pattern)
  }
  /* A syntax error counts first. */
  assert.equal(refusal('a\\nb['), 'regex parse error:')
  /* A class that has other characters too only loses it. */
  for (const pattern of ['[\\n\\x{10ffff}]', '\\s', '[^a]', '\\n{0}a']) {
    assert.equal(refusal(pattern), 'accepted', pattern)
  }
})

test('no match contains a line feed or crosses one', () => {
  const text = 'ab\n\ncd'
  for (const pattern of ['[^x]+', '\\W+', '\\s+', '(?s).+', '\\PL+', '[^\\w]+', '[[:^alpha:]]+', '(?-u)[^x]+']) {
    for (const hit of found(pattern, text)) assert.doesNotMatch(hit, /\n/, pattern)
  }
  assert.deepEqual(found('(?s).+', text), ['ab', 'cd'])
})

test('the ends of a line are the only ends', () => {
  const at = (pattern: string, text: string): number[] =>
    findRanges(matcher(pattern), text, 8).map(([a]) => a)
  const text = 'a😀\n\nb'
  for (const start of ['^', '\\A', '(?m)^']) assert.deepEqual(at(start, text), [0, 4, 5], start)
  for (const end of ['$', '\\z', '(?m)$']) assert.deepEqual(at(end, text), [3, 4, 6], end)
  /* An assertion alone never matches between the halves of a pair. */
  assert.deepEqual(at('\\B', 'a😀'), [3])
  assert.deepEqual(at('\\b{start-half}', 'a😀'), [0, 3])
})

test('no pattern matches a lone surrogate, which stands for a broken byte', () => {
  const text = 'a\udcffb'
  for (const pattern of ['a.b', 'a(?s:.)b', 'a[^x]b', 'a\\Wb', 'a\\PLb', 'a[\\x{0}-\\x{10ffff}]b', '\\B']) {
    assert.deepEqual(found(pattern, text), [], pattern)
  }
})

test('a pattern that is too big is an error at once', () => {
  const message = 'compiled regex exceeds size limit of 1048576'
  const t0 = performance.now()
  for (const pattern of [
    'a{200000}',
    '(((a?){1000}){1000}){1000}',
    '(((){1000}){1000}){1000}',
    '\\w'.repeat(3000),
    `[a${'~~\\w'.repeat(20)}]`,
    'a'.repeat(100_000),
  ]) {
    assert.equal(refusal(pattern), message, pattern.slice(0, 30))
  }
  assert.ok(performance.now() - t0 < 2000)
  assert.equal(refusal('\\w{8}-\\w{4}-\\w{4}-\\w{4}-\\w{12}'), 'accepted')
  assert.equal(refusal(Array.from({ length: 1000 }, (_, i) => `word${i}`).join('|')), 'accepted')
})

test('nesting is limited, and never overflows the stack', () => {
  assert.equal(refusal('('.repeat(100) + ')'.repeat(100)), 'accepted')
  for (const deep of ['('.repeat(100_000), '['.repeat(100_000), '(?:'.repeat(300) + ')'.repeat(300)]) {
    assert.equal(refusal(deep), 'regex parse error:')
  }
})

test('a literal is matched as it is', () => {
  const text = 'a.b*c[d]{2}(e)|f^g$h\\i/j-k&&l~m#n é😀'
  assert.ok(new RegExp(`^${escapeLiteral(text)}$`, 'v').test(text))
  assert.ok(compilePattern('[.]', '').test('.'))
})
