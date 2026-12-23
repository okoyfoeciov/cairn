import assert from 'node:assert/strict'
import { test } from 'node:test'

import { asRecord, Float, fromPage, parseRecord, printJson } from '../src/state-json.ts'
import type { Json } from '../src/state-json.ts'

const parse = (text: string | Buffer, fields = ['a', 'b']): Map<string, Json> =>
  parseRecord(Buffer.from(text), fields)

/** `a`, after a trip through the reader. */
const read = (value: string): Json | undefined => parse(`{"a":${value}}`).get('a')

const refused = (text: string | Buffer): void => {
  assert.throws(() => parse(text), JSON.stringify(text.toString()).slice(0, 200))
}

test('values', () => {
  assert.equal(read('null'), null)
  assert.equal(read('true'), true)
  assert.equal(read('false'), false)
  assert.equal(read('"x"'), 'x')
  assert.deepEqual(read('[1,[],{"b":"c"}]'), [1, [], new Map([['b', 'c']])])
  assert.deepEqual(parse(' \n\t\r{ "a" : 1 , "b" : [ ] } '), new Map<string, Json>([['a', 1], ['b', []]]))
})

test('an integer and a float are different', () => {
  assert.equal(read('2'), 2)
  assert.equal(read('-7'), -7)
  for (const text of ['2.0', '2e0', '20E-1', '0.2e+1']) assert.deepEqual(read(text), new Float(2))
  assert.deepEqual(read('-0'), new Float(-0), 'an integer has no minus zero')
})

test('strings', () => {
  assert.equal(read('"\\"\\\\\\/\\b\\f\\n\\r\\t\\u00e9\\u0000"'), '"\\/\b\f\n\r\té\0')
  assert.equal(read('"\\ud83d\\ude00 😀 é \u2028"'), '😀 😀 é \u2028')
  assert.equal(read(`"${'x'.repeat(1_000_000)}"`), 'x'.repeat(1_000_000))
})

test('anything that is not exactly one well-formed record is refused', () => {
  const texts = [
    ...['', ' ', 'null', '1', '"a"', '{', '[', '{"a"}', '{"a":}', '{"a":1', '{"a":1,}', '{a:1}'],
    ...['{"a":1}x', '{"a":1}{}', '{,}', '{"a" 1}', '[1,]', '[,1]', '[1,2,3]', '{"a":[1 2]}'],
    ...['01', '1.', '.5', '+1', '-', '1e', '1e+', 'NaN', 'Infinity', '1e999', '-1e999'].map(
      (n) => `{"a":${n}}`
    ),
    ...['nul', 'nullx', 'True', "'x'", '"x', '"\t"', '"\\x"', '"\\u12"', '"\\u12G4"'].map(
      (v) => `{"a":${v}}`
    ),
    ...['"\\ud83d"', '"\\ude00"', '"\\ud83d\\ud83d"', '"\\ud83dx"'].map((v) => `{"a":${v}}`),
    '\v{"a":1}',
    '{"a":1,"a":1}',
  ]
  texts.forEach(refused)
  refused(Buffer.from('{"a":"\xff"}', 'latin1'))
  refused(Buffer.from('{"\xff":1}', 'latin1'))
  refused(Buffer.from('{"a":"\xed\xa0\x80"}', 'latin1'))
})

test('an unknown field only has to be well-formed', () => {
  const deep = `${'['.repeat(50_000)}${']'.repeat(50_000)}`
  const odd = ['1e999', '"\\ud83d"', deep, '{"x":{"y":[1,{"z":[]}]},"x":2}', '[{},[],{"a":[]}]']
  for (const v of odd) {
    assert.deepEqual(parse(`{"new":${v},"a":1,"new":0}`), new Map([['a', 1]]), v.slice(0, 40))
  }
  const bytes = Buffer.from('{"new":"\xff","a":1}', 'latin1')
  assert.deepEqual(parse(bytes), new Map([['a', 1]]))
  for (const v of ['[', '[1,]', '[1 2]', '[}', '{"x"}', '{"x":}', '{"x":1,}', '{1:1}', '01', '"\t"']) {
    refused(`{"new":${v},"a":1}`)
  }
})

test('nesting is limited, so a hostile file cannot exhaust the stack', () => {
  const nested = (n: number): string => `{"a":${'['.repeat(n)}${']'.repeat(n)}}`
  assert.ok(parse(nested(126)))
  refused(nested(127))
  refused(nested(100_000))
})

test('a list is a record in field order', () => {
  assert.deepEqual(parse('[1,"x"]'), new Map<string, Json>([['a', 1], ['b', 'x']]))
  assert.deepEqual(parse('[]'), new Map())
  assert.deepEqual(asRecord([1], ['a', 'b']), new Map([['a', 1]]))
  assert.equal(asRecord([1, 2, 3], ['a', 'b']), undefined)
  for (const v of [undefined, null, 1, 'x', true]) assert.equal(asRecord(v, ['a']), undefined)
})

test('a value from the page', () => {
  assert.deepEqual(
    fromPage({ a: 1, b: 1.5, c: undefined, d: [null, 'x\ud83d', true], '\ud83d': 1 }),
    new Map<string, Json>([
      ['a', 1],
      ['b', new Float(1.5)],
      ['d', [null, 'x\ufffd', true]],
    ])
  )
  assert.ok(Object.is(fromPage(-0), 0))
  for (const bad of [NaN, Infinity, undefined, () => 1, Symbol('x'), 1n, [undefined], { a: NaN }]) {
    assert.throws(() => fromPage(bad), TypeError)
  }
})

test('floats are printed the way the file has always held them', () => {
  const cases: [number, string][] = [
    [0, '0.0'],
    [-0, '-0.0'],
    [412, '412.0'],
    [-1.5, '-1.5'],
    [0.1, '0.1'],
    [0.00001, '0.00001'],
    [0.0000012, '1.2e-6'],
    [1e-6, '1e-6'],
    [5e-324, '5e-324'],
    [1e15, '1000000000000000.0'],
    [9007199254740993, '9007199254740992.0'],
    [1e16, '1e+16'],
    [123456789012345680, '1.2345678901234568e+17'],
    [1.7976931348623157e308, '1.7976931348623157e+308'],
  ]
  for (const [n, text] of cases) assert.equal(printJson(new Float(n)), text)
})

test('the layout', () => {
  const value = new Map<string, Json>([
    ['empty', []],
    ['none', new Map()],
    ['list', [1, 'a"\u007f\u0001', null]],
    ['10', new Map<string, Json>([['9', false]])],
  ])
  assert.equal(
    printJson(value),
    `{
  "empty": [],
  "none": {},
  "list": [
    1,
    "a\\"\u007f\\u0001",
    null
  ],
  "10": {
    "9": false
  }
}`
  )
})
