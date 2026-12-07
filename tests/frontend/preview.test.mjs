/**
 * tests/frontend/preview.test.mjs — CONTRACT E112's preview surface and its
 * transport.
 *
 * Driven through the real `mountPreview` on `_minidom.mjs`, with a fake
 * `readFile` that answers from in-memory files exactly as command 30 does
 * (`size` from the stat, `bytes` the first `min(size, maxBytes)`).  The media
 * elements the minidom does not have (pause/load/decode) are added here as
 * recorders, so release is asserted as calls, never as engine behaviour.
 * What the ENGINE does with the result (the PDF viewer, a decoded frame) is
 * the shell probe's question, not this file's.
 */

import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { mock } from 'node:test'
import * as esbuild from 'esbuild'
import { installGlobals, AElement, ADocument } from './_minidom.mjs'
import { zip } from './_epub-fixture.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

/** @type {any} */ let P
/** @type {any} */ let IPC

async function bundle(entry, name) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-preview-'))
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch {} })
  const out = join(dir, name + '.mjs')
  await esbuild.build({
    stdin: { contents: 'export * from ' + JSON.stringify(join(ROOT, 'src', entry)) + '\n', resolveDir: ROOT, sourcefile: name + '-entry.ts', loader: 'ts' },
    outfile: out, bundle: true, format: 'esm', platform: 'neutral',
    mainFields: ['module', 'main'], conditions: ['import', 'default'],
    target: 'es2021', absWorkingDir: ROOT, logLevel: 'silent',
  })
  return import(pathToFileURL(out).href)
}

/** Every createObjectURL/revokeObjectURL, and the Blob each URL was made of. */
const urls = { made: [], revoked: [], blobs: new Map() }
/** Every pause/removeAttribute('src')/load on a media element, in order. */
const mediaLog = []
/** What an image's decode() does; a test swaps it. */
let decodeImpl = () => Promise.resolve()

before(async () => {
  P = await bundle('preview.ts', 'preview')
  IPC = await bundle('ipc.ts', 'ipc')

  installGlobals()
  AElement.prototype.removeAttribute ??= function removeAttribute(k) { this.attrs.delete(k) }
  AElement.prototype.replaceWith ??= function replaceWith(node) {
    const p = this.parentNode
    if (!p) return
    const at = p.childNodes.indexOf(this)
    node.remove()
    node.parentNode = p
    p.childNodes[at] = node
    this.parentNode = null
  }
  AElement.prototype.pause = function pause() { mediaLog.push(['pause', this.tagName]) }
  AElement.prototype.load = function load() { mediaLog.push(['load', this.tagName, this.getAttribute('src')]) }
  AElement.prototype.decode = function decode() { return decodeImpl(this) }
  const realRemove = AElement.prototype.removeAttribute
  AElement.prototype.removeAttribute = function removeAttribute(k) {
    if (k === 'src' && (this.tagName === 'VIDEO' || this.tagName === 'AUDIO')) mediaLog.push(['unsrc', this.tagName])
    realRemove.call(this, k)
  }
  globalThis.document = new ADocument()
  let n = 0
  globalThis.URL.createObjectURL = (blob) => {
    const u = 'blob:fixture/' + (n += 1)
    urls.made.push(u)
    urls.blobs.set(u, blob)
    return u
  }
  globalThis.URL.revokeObjectURL = (u) => { urls.revoked.push(u) }
})

const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const bytes = (...xs) => new Uint8Array(xs.flat())
const ascii = (s) => [...Buffer.from(s, 'latin1')]
const utf8 = (s) => new Uint8Array(Buffer.from(s, 'utf8'))

/** Command 30 over an in-memory vault: `files[path]` is a Uint8Array or
 *  `{ size }` for a file too big to hold. */
function transport(files, log = []) {
  return {
    log,
    async readFile(path, maxBytes) {
      log.push([path, maxBytes])
      const f = files[path]
      if (f === undefined) throw { kind: 'notFound', path }
      if (f instanceof Uint8Array) return { size: f.length, mtimeMs: 1, bytes: f.subarray(0, Math.min(f.length, maxBytes)) }
      return { size: f.size, mtimeMs: 1, bytes: new Uint8Array(0) }
    },
  }
}

function mount(files, over = {}) {
  const doc = globalThis.document
  const pane = doc.createElement('main')
  pane.className = 'editor'
  const ed = doc.createElement('div'); ed.setAttribute('id', 'ed')
  pane.append(ed)
  const errors = []
  const t = over.transport ?? transport(files)
  const view = P.mountPreview(pane, { transport: t, onError: (err, ctx) => errors.push([ctx, err]) })
  const root = pane.querySelector('[id="preview"]')
  const scroller = pane.querySelector('.pv-scroller')
  assert.ok(root && scroller)
  return { pane, view, root, scroller, errors, reads: t.log }
}

const shown = (m) => m.scroller.children[0] ?? null
const bannerText = (m) => m.scroller.querySelector('.pv-message-text')?.textContent ?? null
const bannerDetail = (m) => m.scroller.querySelector('.pv-message-detail')?.textContent ?? null

/* ── the kind table ───────────────────────────────────────────────────────── */

test('kind: Obsidian\'s lists plus the measured additions, by lowercased extension', () => {
  const k = (name, head = new Uint8Array(0)) => P.previewKind(name, head)
  for (const e of ['bmp', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'ico']) assert.equal(k('a.' + e).kind, 'image', e)
  for (const e of ['mp3', 'wav', 'm4a', '3gp', 'flac', 'ogg', 'oga', 'opus', 'aac', 'weba']) assert.equal(k('a.' + e).kind, 'audio', e)
  for (const e of ['mp4', 'webm', 'ogv', 'mov', 'mkv', 'm4v']) assert.equal(k('a.' + e).kind, 'video', e)
  assert.equal(k('a.pdf').kind, 'pdf')
  assert.equal(k('a.zip').kind, 'archive')
  assert.equal(k('a.cbz').kind, 'archive')
  assert.deepEqual(k('dir/PHOTO.JPG'), { kind: 'image', mime: 'image/jpeg' })
  // Measured: an untyped SVG blob does not decode, so the type is load-bearing.
  assert.deepEqual(k('x.SVG'), { kind: 'image', mime: 'image/svg+xml' })
  for (const name of ['a.txt', 'LICENSE', 'a.tiff', 'a.heic', 'a.avi', 'a.tar.gz', '.hidden']) assert.equal(k(name).kind, 'text', name)
})

test('kind: an extension that maps to nothing is sniffed for PNG, JPEG, GIF, WEBP, PDF and ZIP', () => {
  const k = (name, head) => P.previewKind(name, bytes(head))
  assert.deepEqual(k('scan', [0x89, ...ascii('PNG\r\n\x1a\n'), 0, 0]), { kind: 'image', mime: 'image/png' })
  assert.deepEqual(k('photo.dat', [0xff, 0xd8, 0xff, 0xe0]), { kind: 'image', mime: 'image/jpeg' })
  assert.deepEqual(k('anim', ascii('GIF89a')), { kind: 'image', mime: 'image/gif' })
  assert.deepEqual(k('pic', [...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WEBPVP8 ')]), { kind: 'image', mime: 'image/webp' })
  assert.equal(k('paper', ascii('%PDF-1.7\n')).kind, 'pdf')
  assert.equal(k('bundle', [0x50, 0x4b, 0x03, 0x04, 0]).kind, 'archive')
  assert.equal(k('empty-zip', [0x50, 0x4b, 0x05, 0x06]).kind, 'archive')
  assert.equal(k('report.docx', [0x50, 0x4b, 0x03, 0x04]).kind, 'archive')
  // A WAV is RIFF too, and not a picture.
  assert.equal(k('sound', [...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WAVE')]).kind, 'text')
  // The extension wins over the bytes: a `.png` holding a PDF is an image the
  // decoder refuses, never a PDF.
  assert.equal(k('fake.png', ascii('%PDF-1.4')).kind, 'image')
  assert.equal(k('notes.txt', ascii('plain words')).kind, 'text')
})

/* ── the text sniff ──────────────────────────────────────────────────────── */

test('text: a BOM decides the encoding, and is not shown', () => {
  assert.equal(P.decodeTextHead(bytes([0xef, 0xbb, 0xbf], [...utf8('héllo')]), false), 'héllo')
  const le = Buffer.from('﻿hi €', 'utf16le')
  assert.equal(P.decodeTextHead(new Uint8Array(le), false), 'hi €')
  const be = Buffer.from(le).swap16()
  assert.equal(P.decodeTextHead(new Uint8Array(be), false), 'hi €')
  // UTF-16 is full of NULs: the BOM check must come first.
  assert.ok(le.includes(0))
})

test('text: a NUL in the first 8 KiB, or invalid UTF-8, is binary', () => {
  assert.equal(P.decodeTextHead(bytes(ascii('abc'), [0], ascii('def')), false), null)
  const late = new Uint8Array(9000).fill(0x61)
  late[8500] = 0
  assert.equal(typeof P.decodeTextHead(late, false), 'string', 'a NUL past the window is not the binary test')
  assert.equal(P.decodeTextHead(bytes(ascii('caf'), [0xe9]), false), null, 'Latin-1 is not UTF-8')
  assert.equal(P.decodeTextHead(bytes([0xc3, 0x28]), false), null)
  assert.equal(P.decodeTextHead(utf8('line one\nline two\n'), false), 'line one\nline two\n')
})

test('text: a multibyte character split at the head\'s end is trimmed only when the head is a prefix', () => {
  for (const ch of ['é', '€', '😀']) {
    const whole = utf8('ab' + ch)
    for (let cut = 1; cut < utf8(ch).length; cut++) {
      const head = whole.subarray(0, whole.length - cut)
      assert.equal(P.decodeTextHead(head, true), 'ab', `${ch} cut by ${cut}: a truncated head was called binary`)
      assert.equal(P.decodeTextHead(head, false), null, `${ch} cut by ${cut}: a whole file that ends mid-character is not UTF-8`)
    }
    assert.equal(P.decodeTextHead(whole, true), 'ab' + ch, 'a complete character was trimmed')
  }
  // A split surrogate pair in UTF-16 is dropped the same way.
  const le = new Uint8Array(Buffer.from('﻿a😀', 'utf16le'))
  assert.equal(P.decodeTextHead(le.subarray(0, le.length - 2), true), 'a')
})

/* ── the size formatter ──────────────────────────────────────────────────── */

test('size: Obsidian\'s formatter, transcribed', () => {
  const f = P.formatSize
  assert.equal(f(0), '0 B')
  assert.equal(f(-5), '0 B')
  assert.equal(f(1), '1 B')
  assert.equal(f(999), '999 B')
  assert.equal(f(1000), '1,000 B')
  assert.equal(f(1023), '1,023 B')
  assert.equal(f(1024), '1.00 KB')
  assert.equal(f(1536), '1.50 KB')
  assert.equal(f(1000 * 1024), '1,000.00 KB')
  assert.equal(f(1024 * 1024), '1.00 MB')
  assert.equal(f(Math.round(12.34 * 1024 * 1024)), '12.34 MB')
  assert.equal(f(1.5 * 1024 ** 3), '1.50 GB')
  assert.equal(f(1024 ** 5 * 2), '2.00 PB')
  // Past the last unit the whole part grows, and every thousand is grouped.
  assert.equal(f(1024 ** 5 * 1234567), '1,234,567.00 PB')
})

/* ── ZIP listing ─────────────────────────────────────────────────────────── */

const zipBytes = (entries, opt) => new Uint8Array(zip(entries, opt))

test('zip: entries in directory order with sizes, a lock on an encrypted one, and the total', () => {
  const l = P.listZip(zipBytes([
    { name: 'docs/', data: '', store: true },
    { name: 'docs/readme.txt', data: 'x'.repeat(1536) },
    { name: 'secret.txt', data: 'abc', store: true, flags: 0x0801 },
  ], { comment: 'PK\u0005\u0006 inside the comment is not the end record' }))
  assert.equal(l.count, 3)
  assert.equal(l.total, 1539)
  assert.deepEqual(l.rows.map((r) => [r.name, r.size, r.dir, r.encrypted]), [
    ['docs/', 0, true, false],
    ['docs/readme.txt', 1536, false, false],
    ['secret.txt', 3, false, true],
  ])
})

test('zip: a prefixed (self-extracting) archive lists; ZIP64 and garbage throw', () => {
  const z = zipBytes([{ name: 'a.txt', data: 'a', store: true }])
  const sfx = new Uint8Array(100 + z.length)
  sfx.set(z, 100)
  assert.deepEqual(P.listZip(sfx).rows.map((r) => r.name), ['a.txt'])

  const z64 = zipBytes([{ name: 'a.txt', data: 'a', store: true }])
  const end = z64.length - 22
  new DataView(z64.buffer).setUint16(end + 10, 0xffff, true)
  assert.throws(() => P.listZip(z64), /ZIP64/)
  const off64 = zipBytes([{ name: 'a.txt', data: 'a', store: true }])
  new DataView(off64.buffer).setUint32(off64.length - 22 + 16, 0xffffffff, true)
  assert.throws(() => P.listZip(off64), /ZIP64/)

  assert.throws(() => P.listZip(utf8('not a zip at all, just words and more words')))
  assert.throws(() => P.listZip(z.subarray(0, z.length - 30)))
})

test('zip: a name without the UTF-8 flag that is not UTF-8 reads as CP437', () => {
  const z = zipBytes([{ name: 'x', data: '', store: true, flags: 0 }])
  // Rewrite the one-byte name in the central directory to 0x82 ('é' in CP437).
  const dir = z.length - 22 - 47
  assert.equal(new DataView(z.buffer).getUint32(dir, true), 0x02014b50)
  z[dir + 46] = 0x82
  assert.equal(P.listZip(z).rows[0].name, 'é')
})

/* ── the surface ─────────────────────────────────────────────────────────── */

test('mount: hidden, no takeover class, nothing inside', () => {
  const m = mount({})
  assert.equal(m.view.visible(), false)
  assert.equal(m.root.hidden, true)
  assert.equal(m.pane.classList.contains('is-preview'), false)
  assert.equal(m.view.path(), null)
  assert.equal(m.scroller.children.length, 0)
  m.view.destroy()
  assert.equal(m.pane.querySelector('[id="preview"]'), null)
})

test('banners: the four messages, each with the file name and size', async () => {
  const files = {
    'e/empty.png': new Uint8Array(0),
    'b/blob.bin': bytes(ascii('MZ'), [0, 0, 1, 2]),
    'big/movie.mp4': { size: 300 * 1024 * 1024 },
    'z/bad.zip': utf8('this is not an archive'),
  }
  const m = mount(files)
  const cases = [
    ['e/empty.png', 'The file is empty.', 'empty.png · 0 B'],
    ['b/blob.bin', 'The file is not displayed because it is either binary or uses an unsupported text encoding.', 'blob.bin · 6 B'],
    ['big/movie.mp4', 'The file is not displayed because it is too large to preview.', 'movie.mp4 · 300.00 MB'],
    ['z/bad.zip', 'The file is not displayed because its format is not supported.', 'bad.zip · 22 B'],
  ]
  for (const [path, text, detail] of cases) {
    assert.equal(await m.view.open(path), true, path + ': a banner counts as opened')
    assert.equal(bannerText(m), text, path)
    assert.equal(bannerDetail(m), detail, path)
    assert.ok(m.scroller.classList.contains('pv-is-message'))
    assert.equal(m.view.visible(), true)
    assert.equal(m.pane.classList.contains('is-preview'), true)
  }
  // The too-large file was never read past its head.
  assert.deepEqual(m.reads.filter(([p]) => p === 'big/movie.mp4'), [['big/movie.mp4', P.HEAD_BYTES]])
  assert.equal(P.MSG_EMPTY, 'The file is empty.')
})

test('an image that will not decode becomes the unsupported banner, and its URL is revoked', async () => {
  const m = mount({ 'p/broken.png': utf8('not really a png') })
  decodeImpl = () => Promise.reject(new Error('EncodingError'))
  try {
    assert.equal(await m.view.open('p/broken.png'), true)
  } finally {
    decodeImpl = () => Promise.resolve()
  }
  assert.equal(bannerText(m), P.MSG_UNSUPPORTED)
  assert.ok(urls.revoked.includes(urls.made.at(-1)), 'the failed image left its blob URL alive')
})

test('text: shown through textContent in a <pre>, with a note when only the head is shown', async () => {
  const long = new Uint8Array(P.HEAD_BYTES + 5000).fill(0x61)
  const m = mount({ 'a/notes.txt': utf8('<b>not markup</b>\n'), 'a/huge.log': long })
  assert.equal(await m.view.open('a/notes.txt'), true)
  const pre = m.scroller.querySelector('.pv-text')
  assert.equal(pre.tagName, 'PRE')
  assert.equal(pre.textContent, '<b>not markup</b>\n')
  assert.equal(pre.children.length, 0, 'file text became DOM')
  assert.equal(m.scroller.querySelector('.pv-note'), null)

  assert.equal(await m.view.open('a/huge.log'), true)
  assert.equal(m.scroller.querySelector('.pv-note').textContent, 'Showing the first 1.00 MB of 1.00 MB.')
  assert.equal(m.scroller.querySelector('.pv-text').textContent.length, P.HEAD_BYTES)
  assert.deepEqual(m.reads.filter(([p]) => p === 'a/huge.log'), [['a/huge.log', P.HEAD_BYTES]], 'text read past its head')
})

test('the truncation note names both sizes through the formatter', async () => {
  const m = mount({ 'big.csv': { size: Math.round(12.34 * 1024 * 1024) } }, {
    transport: {
      log: [],
      async readFile(_p, max) {
        return { size: Math.round(12.34 * 1024 * 1024), mtimeMs: 0, bytes: new Uint8Array(max).fill(0x2c) }
      },
    },
  })
  await m.view.open('big.csv')
  assert.equal(m.scroller.querySelector('.pv-note').textContent, 'Showing the first 1.00 MB of 12.34 MB.')
})

test('zip: the listing caps at 1,000 rows and says how many more', async () => {
  const entries = []
  for (let i = 0; i < 1005; i++) entries.push({ name: 'f' + i + '.txt', data: '', store: true })
  entries[3].flags = 0x0801
  const m = mount({ 'a/many.zip': zipBytes(entries) })
  assert.equal(await m.view.open('a/many.zip'), true)
  assert.equal(m.scroller.querySelector('.pv-zip-head').textContent, '1005 entries · 0 B')
  assert.equal(m.scroller.querySelectorAll('.pv-zip-row').length, 1000)
  assert.equal(m.scroller.querySelector('.pv-zip-more').textContent, '… and 5 more')
  const locks = m.scroller.querySelectorAll('.pv-zip-lock')
  assert.equal(locks.length, 1)
  assert.equal(locks[0].dataset.icon, 'lock')
  assert.equal(locks[0].getAttribute('aria-label'), 'Encrypted')
  assert.equal(urls.blobs.size >= 0, true)
})

test('zip: one entry says "entry", and its size is formatted', async () => {
  const m = mount({ 'one.zip': zipBytes([{ name: 'a.bin', data: 'x'.repeat(2048), store: true }]) })
  await m.view.open('one.zip')
  assert.equal(m.scroller.querySelector('.pv-zip-head').textContent, '1 entry · 2.00 KB')
  assert.equal(m.scroller.querySelector('.pv-zip-size').textContent, '2.00 KB')
  assert.equal(m.scroller.querySelector('.pv-zip-name').textContent, 'a.bin')
})

test('pdf: a blob typed application/pdf in a frame without its toolbar, on an unpadded scroller', async () => {
  const m = mount({ 'doc/paper.pdf': utf8('%PDF-1.4\n%%EOF\n') })
  assert.equal(await m.view.open('doc/paper.pdf'), true)
  const frame = m.scroller.querySelector('.pv-frame')
  assert.equal(frame.tagName, 'IFRAME')
  const src = frame.getAttribute('src')
  assert.match(src, /^blob:fixture\/\d+#toolbar=0$/)
  assert.equal(urls.blobs.get(src.replace('#toolbar=0', '')).type, 'application/pdf')
  assert.ok(m.scroller.classList.contains('pv-is-pdf'))
})

test('image: an SVG is typed image/svg+xml; a file past the head is read whole once', async () => {
  const big = new Uint8Array(P.HEAD_BYTES + 10).fill(1)
  big.set([0x89, ...ascii('PNG\r\n\x1a\n')])
  const m = mount({ 'i/logo.svg': utf8('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'i/big.png': big })
  await m.view.open('i/logo.svg')
  const img = m.scroller.querySelector('.pv-image')
  assert.equal(img.tagName, 'IMG')
  assert.equal(img.getAttribute('alt'), '')
  assert.equal(urls.blobs.get(img.getAttribute('src')).type, 'image/svg+xml')
  assert.deepEqual(m.reads, [['i/logo.svg', P.HEAD_BYTES]], 'a small file was read twice')

  await m.view.open('i/big.png')
  assert.deepEqual(m.reads.slice(1), [['i/big.png', P.HEAD_BYTES], ['i/big.png', big.length]])
  const blob = urls.blobs.get(m.scroller.querySelector('.pv-image').getAttribute('src'))
  assert.equal(blob.size, big.length, 'the picture was built from the head alone')
  assert.equal(blob.type, 'image/png')
})

test('media: audio has controls and no download row; video starts at its first frame', async () => {
  const m = mount({ 'm/song.mp3': utf8('ID3'), 'm/clip.mp4': utf8('....ftypisom') })
  await m.view.open('m/song.mp3')
  const audio = m.scroller.querySelector('.pv-media')
  assert.equal(audio.tagName, 'AUDIO')
  assert.equal(audio.getAttribute('controls'), '')
  assert.equal(audio.getAttribute('controlslist'), 'nodownload')
  await m.view.open('m/clip.mp4')
  const video = m.scroller.querySelector('.pv-media')
  assert.equal(video.tagName, 'VIDEO')
  assert.equal(video.getAttribute('preload'), 'metadata')
  assert.match(video.getAttribute('src'), /^blob:fixture\/\d+#t=0\.001$/)
})

test('media: a video with no picture becomes an <audio> on the same URL; a playback error, the banner', async () => {
  const m = mount({ 'm/a.mov': utf8('....ftypqt  '), 'm/b.mkv': bytes([0x1a, 0x45, 0xdf, 0xa3]) })
  await m.view.open('m/a.mov')
  const video = m.scroller.querySelector('.pv-media')
  const src = video.getAttribute('src')
  video.videoWidth = 0
  video.videoHeight = 0
  mediaLog.length = 0
  video.dispatch('loadedmetadata', {})
  const audio = m.scroller.querySelector('.pv-media')
  assert.equal(audio.tagName, 'AUDIO')
  assert.equal(audio.getAttribute('src'), src.replace('#t=0.001', ''))
  assert.deepEqual(mediaLog, [['pause', 'VIDEO'], ['unsrc', 'VIDEO'], ['load', 'VIDEO', null]], 'the swapped-out video kept decoding')
  assert.equal(urls.revoked.includes(src.replace('#t=0.001', '')), false, 'the URL the audio plays was revoked')

  await m.view.open('m/b.mkv')
  const v2 = m.scroller.querySelector('.pv-media')
  v2.videoWidth = 160
  v2.videoHeight = 120
  v2.dispatch('loadedmetadata', {})
  assert.equal(m.scroller.querySelector('.pv-media'), v2, 'a video with a picture was swapped')
  v2.dispatch('error', {})
  assert.equal(bannerText(m), P.MSG_UNSUPPORTED)
  assert.equal(bannerDetail(m), 'b.mkv · 4 B')
})

/* ── release: media paused and unloaded, every URL revoked ─────────────── */

async function openVideo(m, path) {
  await m.view.open(path)
  const el = m.scroller.querySelector('.pv-media')
  return { el, url: el.getAttribute('src').replace('#t=0.001', '') }
}

test('release: close, replace and hide each pause the media, drop its src and revoke the URL', async () => {
  const files = { 'v/a.mp4': utf8('a'), 'v/b.webm': utf8('b'), 't/x.txt': utf8('x') }
  for (const step of ['close', 'replace', 'hide', 'reset', 'destroy']) {
    const m = mount(files)
    const { el, url } = await openVideo(m, 'v/a.mp4')
    mediaLog.length = 0
    if (step === 'close') m.view.close()
    else if (step === 'replace') await m.view.open('t/x.txt')
    else if (step === 'hide') m.view.hide()
    else if (step === 'reset') m.view.reset()
    else m.view.destroy()
    assert.deepEqual(mediaLog, [['pause', 'VIDEO'], ['unsrc', 'VIDEO'], ['load', 'VIDEO', null]], step + ': the video was not released')
    assert.ok(urls.revoked.includes(url), step + ': the blob URL outlived its file')
    assert.equal(el.parentNode, null, step + ': the element is still in the pane')
    if (step === 'replace') assert.equal(m.scroller.querySelector('.pv-text').textContent, 'x')
    else {
      assert.equal(m.view.visible(), false)
      assert.equal(m.pane.classList.contains('is-preview'), false)
    }
    // A late event from the released element must not resurrect anything.
    el.dispatch('error', {})
    assert.equal(bannerText(m), null, step + ': a released video put a banner up')
  }
})

test('release: replacing a picture or a PDF revokes its URL; nothing is created that is not revoked', async () => {
  const files = { 'i/a.png': utf8('p'), 'd/b.pdf': utf8('%PDF-'), 't/c.txt': utf8('c') }
  const m = mount(files)
  const before = urls.made.length
  await m.view.open('i/a.png')
  await m.view.open('d/b.pdf')
  await m.view.open('i/a.png')
  m.view.close()
  const made = urls.made.slice(before)
  assert.equal(made.length, 3)
  for (const u of made) assert.ok(urls.revoked.includes(u), u + ' leaked')
})

test('hide keeps the path, so the note tab can reopen it; close forgets it', async () => {
  const m = mount({ 'i/a.png': utf8('p') })
  await m.view.open('i/a.png')
  m.view.hide()
  assert.equal(m.view.path(), 'i/a.png')
  assert.equal(m.scroller.children.length, 0, 'hide kept the picture and its URL')
  m.view.show()
  assert.equal(m.view.visible(), false, 'show() put up a preview with nothing in it')
  // Reopening reads again: what hide released is gone.
  m.reads.length = 0
  assert.equal(await m.view.open('i/a.png'), true)
  assert.deepEqual(m.reads, [['i/a.png', P.HEAD_BYTES]])
  m.view.close()
  assert.equal(m.view.path(), null)
})

/* ── ordering ──────────────────────────────────────────────────────────── */

test('last click wins: an older read that ends later drops its result, and reads no further', async () => {
  const gates = {}
  const big = new Uint8Array(P.HEAD_BYTES + 1)
  const t = {
    log: [],
    readFile(path, max) {
      t.log.push([path, max])
      if (path === 'big.png') {
        const answer = { size: big.length, mtimeMs: 0, bytes: big.subarray(0, max) }
        // Only the head is held back; a second read would answer at once.
        if (max !== P.HEAD_BYTES) return Promise.resolve(answer)
        return new Promise((r) => { gates[path] = () => r(answer) })
      }
      return new Promise((r) => { gates[path] = () => r({ size: 1, mtimeMs: 0, bytes: utf8(path === 'a.txt' ? 'A' : 'B') }) })
    },
  }
  const m = mount({}, { transport: t })
  const first = m.view.open('a.txt')
  const picture = m.view.open('big.png')
  const second = m.view.open('b.txt')
  gates['b.txt']()
  assert.equal(await second, true)
  gates['a.txt']()
  gates['big.png']()
  assert.equal(await first, false, 'the stale open reported success')
  assert.equal(await picture, false)
  assert.equal(m.view.path(), 'b.txt')
  assert.equal(m.scroller.querySelector('.pv-text').textContent, 'B')
  assert.deepEqual(t.log.filter(([p]) => p === 'big.png'), [['big.png', P.HEAD_BYTES]],
    'a superseded open went on to read the whole file')
})

test('last click wins for a picture still decoding: its URL is revoked, not shown', async () => {
  let release
  decodeImpl = () => new Promise((r) => { release = r })
  const m = mount({ 'i/slow.png': utf8('p'), 't/fast.txt': utf8('fast') })
  try {
    const slow = m.view.open('i/slow.png')
    await settle()
    const url = urls.made.at(-1)
    decodeImpl = () => Promise.resolve()
    assert.equal(await m.view.open('t/fast.txt'), true)
    release()
    assert.equal(await slow, false)
    assert.ok(urls.revoked.includes(url), 'a superseded picture leaked its URL')
    assert.equal(m.scroller.querySelector('.pv-text').textContent, 'fast')
  } finally {
    decodeImpl = () => Promise.resolve()
  }
})

test('cancelOpen and hide drop an open in flight; the shown file stays', async () => {
  for (const how of ['cancelOpen', 'hide']) {
    let gate
    const t = {
      log: [],
      readFile(path) {
        if (path === 'old.txt') return Promise.resolve({ size: 3, mtimeMs: 0, bytes: utf8('old') })
        return new Promise((r) => { gate = () => r({ size: 3, mtimeMs: 0, bytes: utf8('new') }) })
      },
    }
    const m = mount({}, { transport: t })
    await m.view.open('old.txt')
    const pending = m.view.open('new.txt')
    m.view[how]()
    gate()
    assert.equal(await pending, false)
    if (how === 'cancelOpen') {
      assert.equal(m.view.path(), 'old.txt')
      assert.equal(m.scroller.querySelector('.pv-text').textContent, 'old')
    } else {
      assert.equal(m.view.visible(), false, 'a cancelled open put the preview back over what hid it')
    }
  }
})

test('the same path already shown is not read again; a lost one is', async () => {
  const m = mount({ 't/a.txt': utf8('a') })
  await m.view.open('t/a.txt')
  assert.equal(await m.view.open('t/a.txt'), true)
  assert.deepEqual(m.reads, [['t/a.txt', P.HEAD_BYTES]], 'the fast path read the file again')
  m.view.lost()
  await m.view.open('t/a.txt')
  assert.equal(m.reads.length, 2, 'a lost file was trusted without a read')
})

test('a failed read leaves what is showing and reports; a first failure shows nothing', async () => {
  const m = mount({ 't/a.txt': utf8('a') })
  assert.equal(await m.view.open('gone.png'), false)
  assert.equal(m.view.visible(), false)
  assert.equal(m.errors.length, 1)
  assert.equal(m.errors[0][0], 'read-file')
  await m.view.open('t/a.txt')
  assert.equal(await m.view.open('gone.png'), false)
  assert.equal(m.view.path(), 't/a.txt')
  assert.equal(m.scroller.querySelector('.pv-text').textContent, 'a')
})

test('adoptPath follows a rename, relabelling a banner', async () => {
  const m = mount({ 'b/x.bin': bytes([0, 1, 2]) })
  await m.view.open('b/x.bin')
  m.view.lost()
  m.view.adoptPath('c/y.bin')
  assert.equal(m.view.path(), 'c/y.bin')
  assert.equal(bannerDetail(m), 'y.bin · 3 B')
  // Adopted = found again: the fast path holds.
  const reads = m.reads.length
  await m.view.open('c/y.bin')
  assert.equal(m.reads.length, reads)
})

/* ── command 30's decoder (ipc.ts) ───────────────────────────────────────── */

function frame({ magic = 0x31465243, header = 24, size = 5, mtime = 1_700_000_000_123n, payload = utf8('hello') } = {}) {
  const buf = new ArrayBuffer(Math.max(header, 24) + payload.length)
  const v = new DataView(buf)
  v.setUint32(0, magic, true)
  v.setUint32(4, header, true)
  v.setBigUint64(8, BigInt(size), true)
  v.setBigInt64(16, mtime, true)
  new Uint8Array(buf, Math.max(header, 24)).set(payload)
  return buf
}

test('readFile: snake_case args, the frame decoded, the payload a view and not a copy', async () => {
  const sent = []
  const buf = frame({ size: 1_000_000 })
  globalThis.cairn = { invoke: async (cmd, args) => { sent.push([cmd, args]); return { ok: true, value: buf } } }
  try {
    const r = await IPC.readFile('a/b.png', 1048576)
    assert.deepEqual(sent, [['read_file', { path: 'a/b.png', max_bytes: 1048576 }]])
    assert.equal(r.size, 1_000_000)
    assert.equal(r.mtimeMs, 1_700_000_000_123)
    assert.equal(Buffer.from(r.bytes).toString(), 'hello')
    assert.equal(r.bytes.buffer, buf, 'the payload was copied')
    assert.equal(r.bytes.byteOffset, 24)
  } finally {
    delete globalThis.cairn
  }
})

test('readFile: maxBytes reaches the wire as an integer in [0, 256 MiB] (napi wraps a u32)', async () => {
  const MAX = 256 * 1024 * 1024
  const cases = [
    [2 ** 32 + 3, MAX], [MAX + 1, MAX], [Infinity, MAX], [2.9, 2], [-1, 0], [-Infinity, 0], [NaN, 0], [undefined, 0], [0, 0], [4096, 4096],
  ]
  for (const [given, want] of cases) {
    const sent = []
    globalThis.cairn = { invoke: async (cmd, args) => { sent.push(args.max_bytes); return { ok: true, value: frame() } } }
    try {
      await IPC.readFile('a.bin', given)
      assert.deepEqual(sent, [want], `maxBytes ${given}`)
    } finally {
      delete globalThis.cairn
    }
  }
})

test('readFile: a degraded transport, a bad magic or a bad header length is refused', async () => {
  const cases = [
    ['not a buffer', new Uint8Array(30), /did not return an ArrayBuffer/],
    ['short', new ArrayBuffer(10), /shorter than its header/],
    ['magic', frame({ magic: 0x31455243 }), /magic/],
    ['header < 24', frame({ header: 16 }), /header length/],
    ['header past the end', (() => { const b = frame(); new DataView(b).setUint32(4, 4096, true); return b })(), /header length/],
  ]
  for (const [label, value, re] of cases) {
    globalThis.cairn = { invoke: async () => ({ ok: true, value }) }
    try {
      await assert.rejects(() => IPC.readFile('x', 1), re, label)
    } finally {
      delete globalThis.cairn
    }
  }
  // A VaultError still crosses as the value it is.
  globalThis.cairn = { invoke: async () => ({ ok: false, error: { kind: 'notFound', path: 'x' } }) }
  try {
    await assert.rejects(() => IPC.readFile('x', 1), (e) => e.kind === 'notFound')
  } finally {
    delete globalThis.cairn
  }
})

test('readFile: a slow disk gets the long timeout, like read_epub', async () => {
  mock.timers.enable({ apis: ['setTimeout'], now: 0 })
  try {
    globalThis.cairn = { invoke: () => new Promise(() => {}) }
    let settled = 'pending'
    const p = IPC.readFile('big.mp4', 1).then(() => { settled = 'resolved' }, (e) => { settled = 'rejected:' + e.kind })
    await Promise.resolve()
    mock.timers.tick(31_000)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    assert.equal(settled, 'pending', 'read_file timed out at the 30 s default')
    mock.timers.tick(90_000)
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    assert.equal(settled, 'rejected:io')
    void p
  } finally {
    mock.timers.reset()
    delete globalThis.cairn
  }
})

/* ── source conformance ──────────────────────────────────────────────────── */

test('preview.ts assigns no innerHTML and does not import ipc.ts at runtime', () => {
  const src = read('src/preview.ts')
  assert.equal(/\.innerHTML\s*=|insertAdjacentHTML|outerHTML/.test(src), false)
  assert.equal(/^import\s+(?!type\b)[^\n]*from '\.\/ipc'/m.test(src), false, 'preview.ts imports ipc.ts at runtime (§6.4)')
  assert.match(src, /^import type \{ FileRead \} from '\.\/ipc'$/m)
})

test('preview.css: hidden means display:none, it hides #ed, declares no property and animates nothing', () => {
  const css = read('src/styles/preview.css').replace(/\/\*[\s\S]*?\*\//g, ' ')
  assert.match(css, /#preview\[hidden\]\s*\{\s*display:\s*none;\s*\}/)
  assert.match(css, /\.editor\.is-preview\s*>\s*#ed\s*\{\s*display:\s*none;\s*\}/)
  assert.equal(/(^|[;{]\s*)--[a-z0-9-]+\s*:/gim.test(css), false, 'preview.css declares a custom property')
  assert.equal(/(^|[;{\s])(transition|animation)(-[a-z-]+)?\s*:/m.test(css), false, 'preview.css animates')
  assert.equal(/url\(/.test(css), false, 'preview.css loads an image')
  assert.match(css, /\.pv-scroller\.pv-is-pdf\s*\{[^}]*overflow:\s*hidden/)
  assert.match(css, /\.pv-text\s*\{[^}]*font-family:\s*var\(--font-mono\)/)
})

test('CSS_ORDER ships preview.css after explain.css', async () => {
  const build = await import(pathToFileURL(join(ROOT, 'electron-shell', 'build-app.mjs')).href)
  const order = build.CSS_ORDER
  assert.equal(order.indexOf('preview.css'), order.indexOf('explain.css') + 1)
})
