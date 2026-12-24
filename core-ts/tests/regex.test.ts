import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compileQuery } from '../src/query.ts'
import { Matcher } from '../src/regex-match.ts'
import { PatternError } from '../src/regex.ts'

const ranges = (pattern: string, text: string): [number, number][] =>
  new Matcher(compileQuery({ kind: 'regex', pattern }).any, () => false).ranges(text, 8)

const found = (pattern: string, text: string): string[] =>
  ranges(pattern, text).map(([a, b]) => text.slice(a, b))

function refusal(pattern: string): string {
  try {
    compileQuery({ kind: 'regex', pattern })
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
  ['(by (?i:todo)) [A-Z]', 'by TODO Ann, by todo bob', ['by TODO A']],
  ['x(?-i:y)|l[[:upper:]]', 'XY Xy lA la', ['Xy', 'lA', 'la']],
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
  ['(a*)*', 'aab', ['aa', '']],
  ['(a|ab)(c|bcd)?', 'abcd', ['abcd']],
  ['(\\w+?)(\\d*)$', 'ab12', ['ab12']],
  /* a lazy one stays lazy inside another repetition */
  ['a(.*?)*b', 'a1b2b', ['a1b']],
  ['"(.*?)*"', '"a" b "c"', ['"a"', '"c"']],
  ['\\((.*?,?)*\\)', '(a, b) and (c)', ['(a, b)', '(c)']],
  ['a((.*?)*?)+b', 'a1b2b', ['a1b']],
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
  ['\\p{wspace}+', 'a \t', [' \t']],
  /* case folding */
  ['(?i)k', 'kK\u212a', ['k', 'K', '\u212a']],
  ['(?i)ß', 'ßẞs', ['ß', 'ẞ']],
  ['(?i)σ', 'σςΣ', ['σ', 'ς', 'Σ']],
  ['(?i)i', 'iIıİ', ['i', 'I']],
  ['(?i)ǆ', 'ǅǄǆ', ['ǅ', 'Ǆ', 'ǆ']],
  ['(?i)[^k]+', 'aK\u212ab', ['a', 'b']],
  ['(?i)\\p{Lu}+', 'aB1', ['aB']],
  ['(?i)\\p{ASCII}+', 'aſé\u212a', ['aſ', '\u212a']],
  ['(?i)\\P{ASCII}+', 'aſé\u212a', ['é']],
  ['(?i)[^\\p{gc=ascii}]+', 'aſé\u212a', ['é']],
  ['\\p{ASCII}+', 'aſ', ['a']],
]

test('the syntax means what it means in ripgrep', () => {
  for (const [pattern, text, want] of TABLE) {
    assert.deepEqual(found(pattern, text), want, `/${pattern}/ in ${JSON.stringify(text)}`)
  }
})

test('without `u` a character is still one, not its bytes', () => {
  /* Unlike ripgrep: there `é` is two of whatever `.` and `\\W` match. */
  assert.deepEqual(found('(?-u)a.b', 'aéb'), ['aéb'])
  assert.deepEqual(found('(?-u)a\\Wb', 'aéb'), ['aéb'])
  assert.deepEqual(found('(?-u)^\\S\\S$', 'é'), [])
})

test('what the syntax does not have is an error, with its message', () => {
  const syntax = [
    '[', 'a(', 'a)', '(?=a)', '(?!a)', '(?<=a)b', '(?<!a)b', '(a)\\1', '\\0', '\\Z', '\\G', '\\K',
    '\\h', '\\R', '\\X', '\\e', '\\cA', '\\é', '\\', '*', '+a', '?', 'a|*', '(?i)*', '(?)', '(?i',
    '(?z)a', '(?ii)a', '(?i-i)a', '(?i-)a', '(?P=n)', '(?P<1>a)', '(?<n>a)(?<n>b)', '(?<>a)', 'a{',
    'a{}', 'a{,3}', 'a{2,1}', 'a{x}', 'a{4294967296}', '[z-a]', '[a-\\d]', '[\\b]', '[]', '[[:foo:]',
    '\\p{Foo}', '\\p{Zzzz}', '\\p{^L}', '\\p{sc=Foo}', '\\p{gc=Greek}', '\\p{Cs}', '\\p{', '\\x{d800}', '\\x{110000}',
    '\\x{}', '\\xZZ', '\\u12', '\\b{foo}', '\\b{start', '(?-u)\\pL', '(?-u)[é]', '(?x)a # c',
  ]
  for (const pattern of syntax) assert.equal(refusal(pattern), 'regex parse error:', pattern)
})

test('a line feed cannot be asked for', () => {
  const message = 'the literal "\\n" is not allowed in a regex'
  for (const pattern of ['a\\nb', '\n', '[\\n]', 'a|\\n', '\\s|\\n', '(\\n|a)', '\\n+', '\\x0a', '(?-u)\\n']) {
    assert.equal(refusal(pattern), message, pattern)
  }
  /* A syntax error counts first. */
  assert.equal(refusal('a\\nb['), 'regex parse error:')
  /* A class that has other characters too only loses it. */
  for (const pattern of ['[\\n\\x{10ffff}]', '\\s', '[^a]', '\\n{0}a']) {
    assert.equal(refusal(pattern), 'accepted', pattern)
  }
  /* So does a choice of single characters, which is a class written out. */
  assert.deepEqual(found('\\r|\\n', 'a\r'), ['\r'])
  assert.deepEqual(found('1|\\n', '1\n1'), ['1', '1'])
})

test('no match contains a line feed or crosses one', () => {
  const text = 'ab\n\ncd'
  for (const pattern of ['[^x]+', '\\W+', '\\s+', '(?s).+', '\\PL+', '[^\\w]+', '[[:^alpha:]]+', '(?-u)[^x]+']) {
    for (const hit of found(pattern, text)) assert.doesNotMatch(hit, /\n/, pattern)
  }
  assert.deepEqual(found('(?s).+', text), ['ab', 'cd'])
})

test('the ends of a line are the only ends', () => {
  const at = (pattern: string, text: string): number[] => ranges(pattern, text).map(([a]) => a)
  const text = 'a😀b'
  for (const start of ['^', '\\A', '(?m)^']) assert.deepEqual(at(start, text), [0], start)
  for (const end of ['$', '\\z', '(?m)$']) assert.deepEqual(at(end, text), [4], end)
  /* An assertion alone never matches between the halves of a pair. */
  assert.deepEqual(at('\\B', 'a😀'), [3])
  assert.deepEqual(at('\\b{start-half}', 'a😀'), [0, 3])
})

test('a round of a repetition that takes nothing ends it, where it stands', () => {
  assert.deepEqual(ranges('(|a)+', 'aaa'), [[0, 0], [1, 1], [2, 2], [3, 3]])
  assert.deepEqual(ranges('(b?|a)+', 'aba'), [[0, 0], [1, 3]])
  assert.deepEqual(ranges('(a?)*?b', 'aab'), [[0, 3]])
  assert.deepEqual(ranges('(\\b){3}a', 'a a'), [[0, 1], [2, 3]])
})

test('a pattern is accepted or refused at once, whatever it is', () => {
  const tooBig = 'compiled regex exceeds size limit of 1048576'
  const words = Array.from({ length: 1000 }, (_, i) => `\\bword${i}\\b`)
  const cases: [string, string][] = [
    ['(a*|b*){40}c', 'accepted'],
    ['^(\\s*|-*|\\**){17}\\b', 'accepted'],
    ['\\w{8}-\\w{4}-\\w{4}-\\w{4}-\\w{12}', 'accepted'],
    [words.join('|'), 'accepted'],
    ['\\w{30000}', 'accepted'],
    ['(((){1000}){1000}){1000}', 'accepted'],
    ['a'.repeat(30_000), 'accepted'],
    ['a'.repeat(65_536), tooBig],
    ['a'.repeat(1_000_000), tooBig],
    ['a{200000}', tooBig],
    ['(((a?){1000}){1000}){1000}', tooBig],
    ['\\w'.repeat(20_000), tooBig],
    [`[a${'~~\\w'.repeat(20)}]`, tooBig],
    [`[a${'~~\\w'.repeat(20_000)}]`, tooBig],
    [`[${Array.from({ length: 2136 }, (_, i) => String.fromCodePoint(0x4e00 + 2 * i)).join('')}]`, 'accepted'],
    [`[${'\\p{L}\\p{N}\\P{Lu}[^\\p{Ll}]'.repeat(20)}]`, 'accepted'],
    [`[${'\\p{L}\\p{N}\\P{Lu}[^\\p{Ll}]'.repeat(150)}]`, tooBig],
  ]
  const msFor = (pattern: string, want: string): number => {
    const t0 = performance.now()
    assert.equal(refusal(pattern), want, pattern.slice(0, 40))
    return performance.now() - t0
  }
  for (const [pattern, want] of cases) {
    /* Far over what it takes, because a shared computer can be slow for a while. What
     * this looks for, work that grows with the square of the length, takes seconds. */
    let ms = msFor(pattern, want)
    for (let i = 0; i < 2 && ms >= 500; i++) ms = Math.min(ms, msFor(pattern, want))
    assert.ok(ms < 500, `${pattern.slice(0, 40)}: ${ms} ms`)
  }
})

test('nesting is limited, and never overflows the stack', () => {
  assert.equal(refusal('('.repeat(100) + ')'.repeat(100)), 'accepted')
  const deep = ['('.repeat(60_000), '['.repeat(60_000), '(?:'.repeat(300) + ')'.repeat(300)]
  for (const pattern of deep) assert.equal(refusal(pattern), 'regex parse error:')
})
