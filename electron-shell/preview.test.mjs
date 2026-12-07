/**
 * electron-shell/preview.test.mjs — §0.59 E112, attachment rows and the
 * preview, end to end in the real app.
 *
 * WHY AN ENGINE.  `tests/frontend/{tree,preview,main-flows}` drive each half in
 * minidom with fakes.  None of them can see: the addon admitting a file the
 * walk used to drop, the blob's `0x80` kind reaching a painted row, the tag's
 * CSS upper case and its `:empty` box, the row ink the cascade actually
 * resolves, an `<img>` decoding real PNG bytes, a media element reaching
 * HAVE_METADATA, Chromium's PDF viewer mounting in a blob frame, the rendered
 * scroller count (§5.12.4's Z6 rule), the trash, and `state.json` written by
 * the real addon and read back by the next launch.
 *
 * HOW.  The app is launched hermetically (a temp vault of one file per preview
 * kind, its own `CAIRN_STATE_DIR`, `CAIRN_HEADLESS=1`) and driven over the
 * DevTools protocol, like `explain.test.mjs`: `Input.dispatch*Event` is
 * TRUSTED input.  `XDG_DATA_HOME` points into the work dir, so the one delete
 * here goes to a trash this suite owns (the trash crate resolves the home
 * trash from it, and the vault is on the same mount) and never to the user's.
 * `CAIRN_AI_BASE` is a dead loopback port: nothing here may reach ai-service.
 *
 * The tests run IN ORDER against one app, each from the state the previous
 * one left; the last relaunches on the same state directory.
 */

import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { NO_DISPLAY } from './have-display.mjs'
import { zip } from '../tests/frontend/_epub-fixture.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const BIN = process.platform === 'darwin'
  ? join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
  : join(ROOT, 'node_modules', 'electron', 'dist', 'electron')
const SKIP = !existsSync(BIN)
  ? `electron not installed at ${BIN} -- run npm install`
  : !existsSync(join(HERE, 'cairn.node'))
    ? 'no cairn.node -- run node electron-shell/build-native.mjs'
    : !existsSync(join(HERE, 'app', 'index.html'))
      ? 'electron-shell/app not built -- run node electron-shell/build-app.mjs'
      : NO_DISPLAY
/* The trash crate takes the home trash from XDG_DATA_HOME on Linux only; on
 * macOS a delete lands in the user's own ~/.Trash, which a test must not fill. */
const NO_OWN_TRASH = process.platform === 'linux'
  ? false
  : 'only Linux lets this suite point the trash at its own directory (XDG_DATA_HOME)'
const NO_FFMPEG = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
  ? false
  : 'ffmpeg is not on PATH -- the WebM clip cannot be generated'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* The preview's four banner lines (src/preview.ts), spelled out here so a
 * changed wording is a failure, not a silent follow. */
const MSG_BINARY = 'The file is not displayed because it is either binary or uses an unsupported text encoding.'
const MSG_UNSUPPORTED = 'The file is not displayed because its format is not supported.'
const MSG_TOO_LARGE = 'The file is not displayed because it is too large to preview.'
const MSG_EMPTY = 'The file is empty.'

/* Row inks (tokens.css): an attachment's `--text-attachment` #8c8c8c, a
 * note's `--text-muted` #a5b1c2, the tag's `--text-faint` #626d7e. */
const INK_ATTACHMENT = 'rgb(140, 140, 140)'
const INK_NOTE = 'rgb(165, 177, 194)'
const INK_TAG = 'rgb(98, 109, 126)'
const INK_TAG_ACTIVE = INK_NOTE

/* ── fixtures ──────────────────────────────────────────────────────────── */

/** A real RGB PNG: IHDR, one zlib IDAT, IEND, every chunk CRC'd. */
function png(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set([x * 4 & 255, y * 5 & 255, 160], y * (w * 3 + 1) + 1 + x * 3)
  }
  const chunk = (type, data) => {
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    td.copy(out, 4)
    out.writeUInt32BE(crc32(td), 8 + data.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ])
}

/** A one-page PDF with a correct xref table. */
function pdf() {
  const stream = 'BT /F1 24 Tf 30 100 Td (Cairn preview) Tj ET'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const at = []
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const a of at) out += String(a).padStart(10, '0') + ' 00000 n \n'
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** 1.2 s of a 440 Hz tone, 8 kHz 16-bit mono WAV. */
function wav(seconds = 1.2, rate = 8000) {
  const n = Math.round(seconds * rate)
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8)
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(800 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2)
  return b
}

const NOTES_TXT = 'NOTES-MARKER line one\nline two <b>not html</b>\n'
const README_TXT = 'README-MARKER plain text, no extension\n'
const HUGE = 300 * 1024 * 1024
const LONG = 1536 * 1024

/** Every file the vault starts with: name -> bytes (null = made below). */
function fixtureFiles() {
  return {
    'a.md': '# A note\n\nalpha body\n',
    'b.md': 'bravo body\n',
    'photo.png': png(64, 48),
    // A PNG signature over garbage: the decoder refuses it.
    'broken.png': Buffer.concat([png(4, 4).subarray(0, 8), Buffer.from('this is not a picture at all.....')]),
    'tone.wav': wav(),
    'doc.pdf': pdf(),
    'pack.zip': Buffer.from(zip([
      { name: 'hello.txt', data: 'hello world\n' },
      { name: 'sub/data.bin', data: Buffer.alloc(300, 7) },
    ])),
    'notes.txt': NOTES_TXT,
    'long.txt': Buffer.alloc(LONG, 'abcdefghij\n'),
    'data.bin': Buffer.alloc(64, 0),
    README: README_TXT,
    'empty.txt': '',
  }
}

/* ── the page helper ───────────────────────────────────────────────────── */

const PAGE_HELPER = String.raw`
window.__PV__ = (() => {
  const q = (s) => document.querySelector(s)
  /** The label is the row's own text node; the tag is its span. */
  const label = (r) => [...r.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('')
  function rows() {
    const out = {}
    for (const r of document.querySelectorAll('.tr')) {
      if (r.hidden || r.getClientRects().length === 0) continue
      const tag = r.querySelector(':scope > .tr-tag')
      const tcs = tag ? getComputedStyle(tag) : null
      out[label(r)] = {
        cls: r.className,
        color: getComputedStyle(r).color,
        tag: tag ? tag.textContent : null,
        tagDrawn: tag ? tag.innerText : null,
        tagShown: tcs ? tcs.display !== 'none' && tag.getClientRects().length > 0 : false,
        tagColor: tcs ? tcs.color : null,
      }
    }
    return out
  }
  function rowAt(name) {
    const r = [...document.querySelectorAll('.tr')].find((e) => !e.hidden && label(e) === name)
    if (!r) return null
    r.scrollIntoView({ block: 'nearest' })
    const b = r.getBoundingClientRect()
    return { x: b.left + Math.min(40, b.width / 2), y: (b.top + b.bottom) / 2 }
  }
  /** §5.12.4's Z6 rule: computed overflow AND a rendered box. */
  function scrollers() {
    const out = []
    for (const e of document.querySelectorAll('*')) {
      const s = getComputedStyle(e)
      if (!/^(auto|scroll|overlay)$/.test(s.overflowX) && !/^(auto|scroll|overlay)$/.test(s.overflowY)) continue
      if (e.getClientRects().length === 0) continue
      out.push(String(e.className).trim().split(/\s+/)[0] || e.tagName)
    }
    return out.sort()
  }
  function surface() {
    const pv = q('#preview')
    const ed = q('#ed')
    const tab = q('.tab')
    const msg = q('#preview .pv-message')
    return {
      preview: !!pv && !pv.hidden,
      takeover: q('.editor').classList.contains('is-preview'),
      editorShown: !!ed && getComputedStyle(ed).display !== 'none',
      editorText: (q('#ed .cm-content') || {}).textContent ?? null,
      memoir: q('.editor').classList.contains('is-memoir'),
      tab: tab && !tab.hidden ? { label: q('.tab-label').textContent, title: tab.title, active: tab.classList.contains('is-active') } : null,
      message: msg ? [q('#preview .pv-message-text').textContent, q('#preview .pv-message-detail').textContent] : null,
      buttons: pv ? pv.querySelectorAll('button, [role="button"]').length : 0,
      kids: pv ? [...pv.querySelectorAll('.pv-scroller > *')].map((e) => e.tagName.toLowerCase() + '.' + e.className) : [],
    }
  }
  return { rows, rowAt, scrollers, surface }
})()
`

/* ── the app over the DevTools protocol ───────────────────────────────── */

async function launch({ vault, state, xdg, note, ready }) {
  const env = { ...process.env }
  // Hermetic: nothing the caller's shell exports reaches the app.
  for (const k of Object.keys(env)) if (k.startsWith('CAIRN_')) delete env[k]
  Object.assign(env, {
    CAIRN_HEADLESS: '1',
    CAIRN_VAULT: vault,
    CAIRN_STATE_DIR: state,
    CAIRN_ELECTRON_GEOM: '1200x800',
    // A dead loopback port: no request from this suite can reach ai-service.
    CAIRN_AI_BASE: 'http://127.0.0.1:9',
    XDG_DATA_HOME: xdg,
  })
  // A relaunch passes no note, so the restore under test is state.json's own.
  if (note) env.CAIRN_PIXELTEST_NOTE = note
  const child = spawn(BIN, ['--remote-debugging-port=0', join(HERE, 'app-main.mjs')], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let err = ''
  child.stdout.on('data', () => {})
  child.stderr.on('data', (d) => { err += d })
  const exited = new Promise((r) => child.once('exit', r))
  let ws = null
  const exceptions = []
  const close = async () => {
    try { ws && ws.close() } catch {}
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }
  try {
    const port = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no DevTools port within 30s\n' + err)), 30_000)
      const scan = () => {
        const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(err)
        if (m) { clearTimeout(t); resolve(Number(m[1])) }
      }
      child.stderr.on('data', scan)
      child.once('exit', () => { clearTimeout(t); reject(new Error('app exited before DevTools came up\n' + err)) })
      scan()
    })
    const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())
    let target = null
    for (let i = 0; i < 200 && !target; i++) {
      target = (await targets()).find((t) => t.type === 'page' && /index\.html/.test(t.url)) ?? null
      if (!target) await sleep(100)
    }
    if (!target) throw new Error('no page target\n' + err)
    ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let id = 0
    const pending = new Map()
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.method === 'Runtime.exceptionThrown') exceptions.push(JSON.stringify(m.params.exceptionDetails).slice(0, 500))
      const p = m.id && pending.get(m.id)
      if (p) { pending.delete(m.id); p(m) }
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id
      const t = setTimeout(() => { pending.delete(n); reject(new Error(method + ' timed out')) }, 20_000)
      pending.set(n, (m) => {
        clearTimeout(t)
        if (m.error) reject(new Error(method + ': ' + JSON.stringify(m.error)))
        else resolve(m.result)
      })
      ws.send(JSON.stringify({ id: n, method, params }))
    })
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', {
        expression: `(async () => (${expr}))()`, awaitPromise: true, returnByValue: true,
      })
      if (r.exceptionDetails) throw new Error('evaluate: ' + JSON.stringify(r.exceptionDetails).slice(0, 600))
      return r.result.value
    }
    const P = (call) => ev('window.__PV__.' + call)
    const frames = () => ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))')
    const until = async (what, expr, ms = 10_000) => {
      const t0 = Date.now()
      let last
      for (;;) {
        last = await ev(expr)
        if (last) return last
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what} (${expr})`)
        await sleep(40)
      }
    }
    const mouse = (type, p, extra = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...extra })
    const click = async (p) => {
      await mouse('mouseMoved', p)
      await mouse('mousePressed', p, { button: 'left', buttons: 1, clickCount: 1 })
      await mouse('mouseReleased', p, { button: 'left', buttons: 0, clickCount: 1 })
      await frames()
    }
    const key = async (k, code, vk, modifiers = 0) => {
      const base = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
      await frames()
    }
    const type = async (text) => { await send('Input.insertText', { text }); await frames() }

    await send('Runtime.enable')
    // An offscreen window is never focused; the keyboard paths need a focused page.
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await until('the app to come up', ready, 20_000)
    const r = await send('Runtime.evaluate', { expression: PAGE_HELPER })
    if (r.exceptionDetails) throw new Error('page helper: ' + JSON.stringify(r.exceptionDetails).slice(0, 600))
    await frames()
    return { send, ev, P, frames, until, mouse, click, key, type, targets, close, exceptions, stderr: () => err }
  } catch (e) {
    await close()
    throw e
  }
}

/* ── the session ───────────────────────────────────────────────────────── */

const work = SKIP ? null : mkdtempSync(join(tmpdir(), 'cairn-preview-'))
const vault = work && join(work, 'vault')
const state = work && join(work, 'state')
const xdg = work && join(work, 'xdg-data')
const sha = (b) => createHash('sha256').update(b).digest('hex')
const original = new Map()
let app = null
let app2 = null

after(async () => {
  for (const a of [app, app2]) { try { await a?.close() } catch {} }
  if (work) { try { rmSync(work, { recursive: true, force: true }) } catch {} }
})

const NOTE_READY = `(document.querySelector('#ed .cm-content')?.textContent ?? '').includes('alpha body')`

let ready = false
async function setup() {
  if (ready) return
  ready = true
  mkdirSync(vault, { recursive: true })
  mkdirSync(state, { recursive: true })
  mkdirSync(xdg, { recursive: true })
  for (const [name, data] of Object.entries(fixtureFiles())) writeFileSync(join(vault, name), data)
  // Over the 256 MiB cap, and sparse: it costs no disk.
  writeFileSync(join(vault, 'huge.mp4'), '')
  truncateSync(join(vault, 'huge.mp4'), HUGE)
  if (!NO_FFMPEG) {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10',
      '-t', '1.5', '-c:v', 'libvpx', '-b:v', '200k', join(vault, 'clip.webm')], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error('ffmpeg could not make the WebM clip: ' + r.stderr)
  }
  for (const name of readdirSync(vault)) {
    if (name !== 'huge.mp4') original.set(name, sha(readFileSync(join(vault, name))))
  }
  app = await launch({ vault, state, xdg, note: 'a.md', ready: NOTE_READY })
}

/** Click the row labelled `name` and wait for `expr` to hold. */
async function openRow(a, name, expr, what = name) {
  const p = await a.until(`the ${name} row`, `window.__PV__.rowAt(${JSON.stringify(name)})`)
  await a.click(p)
  return a.until(what, expr, 15_000)
}

const lastNote = () => {
  try {
    const s = JSON.parse(readFileSync(join(state, 'state.json'), 'utf8'))
    const v = Object.values(s.vaults ?? {})
    return v.length === 1 ? (v[0].last_note ?? null) : `(${v.length} vaults)`
  } catch { return undefined }
}
async function lastNoteBecomes(want, ms = 6000) {
  const t0 = Date.now()
  while (lastNote() !== want && Date.now() - t0 < ms) await sleep(100)
  return lastNote()
}

/** The editor never holds a non-note: hidden, and its document empty. */
function assertTakeover(s, what) {
  assert.deepEqual({ preview: s.preview, takeover: s.takeover, editorShown: s.editorShown, editorText: s.editorText, memoir: s.memoir },
    { preview: true, takeover: true, editorShown: false, editorText: '', memoir: false }, `${what}: the preview does not own the pane`)
}

describe('E112 attachments and the preview, real engine', { skip: SKIP }, () => {
  test('every file is a tree row; an attachment shows its stem and an upper-case tag', async (t) => {
    await setup()
    const dpr = await app.ev('window.devicePixelRatio')
    t.diagnostic(`dpr ${dpr}`)
    const rows = await app.P('rows()')
    const want = {
      a: null, b: null, photo: 'png', broken: 'png', tone: 'wav', doc: 'pdf', pack: 'zip', notes: 'txt',
      long: 'txt', data: 'bin', README: '', empty: 'txt', huge: 'mp4',
    }
    if (!NO_FFMPEG) want.clip = 'webm'
    for (const [label, tag] of Object.entries(want)) {
      const r = rows[label]
      assert.ok(r, `no tree row labelled ${JSON.stringify(label)}; rows: ${JSON.stringify(Object.keys(rows))}`)
      if (tag === null) {
        assert.deepEqual([r.cls.includes('is-attachment'), r.tag, r.tagShown], [false, '', false], `${label}: a note row grew a tag`)
      } else {
        assert.deepEqual(
          [r.cls.includes('is-attachment'), r.tag, r.tagDrawn, r.tagShown],
          [true, tag, tag.toUpperCase(), tag !== ''],
          `${label}: the attachment row's tag`)
      }
    }
    // Full names never reach a label: the extension is the tag's.
    assert.deepEqual(Object.keys(rows).filter((l) => /\.(md|png|txt|zip|pdf|wav|webm|bin|mp4)$/.test(l)), [])
    assert.equal(Object.keys(rows).length, Object.keys(want).length, 'an extra row: ' + JSON.stringify(Object.keys(rows)))
  })

  test('ink: an attachment row is rgb(140, 140, 140), a note row is unchanged, the tag keeps Obsidian\'s ink', async () => {
    await setup()
    // Park the pointer over the editor so no row is hovered.
    await app.mouse('mouseMoved', { x: 900, y: 500 })
    await app.frames()
    const rows = await app.P('rows()')
    assert.deepEqual({
      photo: rows.photo.color, readme: rows.README.color, b: rows.b.color, photoTag: rows.photo.tagColor,
    }, {
      photo: INK_ATTACHMENT, readme: INK_ATTACHMENT, b: INK_NOTE, photoTag: INK_TAG,
    }, 'row inks')
  })

  test('an image opens in the preview: decoded, the editor hidden and empty, two scrollers', async () => {
    await setup()
    const nat = await openRow(app, 'photo', `(() => { const i = document.querySelector('#preview img.pv-image'); return i && i.complete && i.naturalWidth > 0 ? [i.naturalWidth, i.naturalHeight, i.src.slice(0, 5)] : null })()`)
    assert.deepEqual(nat, [64, 48, 'blob:'])
    const s = await app.P('surface()')
    assertTakeover(s, 'photo.png')
    assert.deepEqual(s.tab, { label: 'photo', title: 'photo.png', active: true }, 'the note tab names the file by its stem')
    assert.deepEqual(await app.P('scrollers()'), ['pv-scroller', 'tree-scroller'], 'preview mode is two rendered scrollers')
    // The active attachment row keeps its own ink; its tag takes the active ink.
    await app.mouse('mouseMoved', { x: 900, y: 500 })
    await app.frames()
    const r = (await app.P('rows()')).photo
    assert.deepEqual([r.cls.split(' ').includes('a'), r.color, r.tagColor], [true, INK_ATTACHMENT, INK_TAG_ACTIVE])
    assert.equal(await lastNoteBecomes('photo.png'), 'photo.png', 'lastNote follows the preview')
  })

  test('text: a .txt and an extensionless file show as text, never markup; a long one says what it shows', async () => {
    await setup()
    const txt = await openRow(app, 'notes', `document.querySelector('#preview pre.pv-text')?.textContent ?? null`)
    assert.equal(txt, NOTES_TXT)
    assert.equal(await app.ev(`document.querySelectorAll('#preview pre.pv-text b').length`), 0, 'the text became markup')
    let s = await app.P('surface()')
    assertTakeover(s, 'notes.txt')
    assert.deepEqual(await app.P('scrollers()'), ['pv-scroller', 'tree-scroller'])

    const readme = await openRow(app, 'README', `(() => { const p = document.querySelector('#preview pre.pv-text'); return p && p.textContent.startsWith('README') ? p.textContent : null })()`)
    assert.equal(readme, README_TXT)
    s = await app.P('surface()')
    assertTakeover(s, 'README')
    assert.deepEqual(s.tab, { label: 'README', title: 'README', active: true })

    const long = await openRow(app, 'long', `(() => { const n = document.querySelector('#preview .pv-note'); const p = document.querySelector('#preview pre.pv-text'); return n && p ? [n.textContent, p.textContent.length] : null })()`)
    assert.deepEqual(long, ['Showing the first 1.00 MB of 1.50 MB.', 1024 * 1024])
  })

  test('banners: binary, empty, too large and unsupported, each over "name · size", with no button', async () => {
    await setup()
    const cases = [
      ['data', MSG_BINARY, 'data.bin · 64 B'],
      ['empty', MSG_EMPTY, 'empty.txt · 0 B'],
      ['huge', MSG_TOO_LARGE, 'huge.mp4 · 300.00 MB'],
      ['broken', MSG_UNSUPPORTED, `broken.png · ${statSync(join(vault, 'broken.png')).size} B`],
    ]
    for (const [row, text, detail] of cases) {
      const got = await openRow(app, row, `(() => { const d = document.querySelector('#preview .pv-message-detail'); return d && d.textContent === ${JSON.stringify(detail)} ? document.querySelector('#preview .pv-message-text').textContent : null })()`, `the ${row} banner`)
      assert.equal(got, text, `${row}: the banner's message`)
      const s = await app.P('surface()')
      assertTakeover(s, row)
      assert.equal(s.buttons, 0, `${row}: a banner carries no control (§9 E4)`)
    }
  })

  test('a ZIP is listed from its central directory', async () => {
    await setup()
    const list = await openRow(app, 'pack', `(() => { const h = document.querySelector('#preview .pv-zip-head'); if (!h) return null;
      return { head: h.textContent, rows: [...document.querySelectorAll('#preview .pv-zip-row')].map((r) => [r.querySelector('.pv-zip-name').textContent, r.querySelector('.pv-zip-size').textContent]) } })()`)
    assert.deepEqual(list, { head: '2 entries · 312 B', rows: [['hello.txt', '12 B'], ['sub/data.bin', '300 B']] })
    assertTakeover(await app.P('surface()'), 'pack.zip')
    assert.deepEqual(await app.P('scrollers()'), ['pv-scroller', 'tree-scroller'])
  })

  test('audio reaches its metadata in an <audio> with no download', async () => {
    await setup()
    const a = await openRow(app, 'tone', `(() => { const m = document.querySelector('#preview audio.pv-media'); return m && m.readyState >= 1 ? { d: Math.round(m.duration * 10) / 10, list: m.getAttribute('controlslist'), controls: m.controls } : null })()`)
    assert.deepEqual(a, { d: 1.2, list: 'nodownload', controls: true })
    assertTakeover(await app.P('surface()'), 'tone.wav')
  })

  test('video reaches its metadata in a <video> with a picture', { skip: NO_FFMPEG }, async () => {
    await setup()
    const v = await openRow(app, 'clip', `(() => { const m = document.querySelector('#preview video.pv-media'); return m && m.readyState >= 1 ? [m.videoWidth, m.videoHeight, m.getAttribute('controlslist')] : null })()`)
    assert.deepEqual(v, [160, 120, 'nodownload'])
    assertTakeover(await app.P('surface()'), 'clip.webm')
    assert.deepEqual(await app.P('scrollers()'), ['pv-scroller', 'tree-scroller'])
  })

  test('a PDF mounts Chromium\'s viewer in a blob frame; one rendered scroller', async (t) => {
    await setup()
    const isViewer = (x) => x.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')
    assert.deepEqual((await app.targets()).filter(isViewer), [], 'fixture: a viewer is up before any PDF opened')
    const src = await openRow(app, 'doc', `document.querySelector('#preview iframe.pv-frame')?.getAttribute('src') ?? null`)
    assert.match(src, /^blob:.*#toolbar=0$/)
    assertTakeover(await app.P('surface()'), 'doc.pdf')
    // The viewer is the extension's frame, out of this page's process: it is
    // a DevTools target of its own, not a node of this document.
    const t0 = Date.now()
    let viewer = null
    while (!viewer && Date.now() - t0 < 15_000) {
      viewer = (await app.targets()).find(isViewer) ?? null
      if (!viewer) await sleep(100)
    }
    t.diagnostic('targets: ' + JSON.stringify((await app.targets()).map((x) => [x.type, x.url.slice(0, 70)])))
    assert.ok(viewer, 'the PDF viewer never mounted')
    assert.deepEqual(await app.P('scrollers()'), ['tree-scroller'], 'a PDF scrolls inside its own frame: one rendered scroller')
  })

  test('Memoir hides the preview and stops its media; the note tab reads the file again', async () => {
    await setup()
    const row = NO_FFMPEG ? 'tone' : 'clip'
    const sel = NO_FFMPEG ? 'audio.pv-media' : 'video.pv-media'
    await openRow(app, row, `(() => { const m = document.querySelector('#preview ${sel}'); return !!m && m.readyState >= 1 })()`)
    const playing = await app.ev(`(async () => { const m = document.querySelector('#preview ${sel}'); m.muted = true; m.loop = true; window.__media = m;
      await m.play(); await new Promise((r) => setTimeout(r, 300)); return !m.paused && m.currentTime > 0 })()`)
    assert.equal(playing, true, 'fixture: the media never played')
    const memoirTab = await app.ev(`(() => { const b = document.querySelector('[data-tab="memoir"]').getBoundingClientRect(); return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 } })()`)
    await app.click(memoirTab)
    await app.until('the Memoir page', `document.querySelector('.editor').classList.contains('is-memoir')`)
    const m = await app.ev(`(() => { const m = window.__media; return { paused: m.paused, connected: m.isConnected, src: m.getAttribute('src'), network: m.networkState } })()`)
    assert.deepEqual(m, { paused: true, connected: false, src: null, network: 0 }, 'the media kept playing or held its source behind the journal')
    const s = await app.P('surface()')
    assert.deepEqual([s.preview, s.takeover, s.memoir], [false, false, true])
    assert.equal((await app.P('scrollers()')).includes('pv-scroller'), false, 'a hidden preview still renders a scroller')

    const noteTab = await app.ev(`(() => { const b = document.querySelector('.tab').getBoundingClientRect(); return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 } })()`)
    await app.click(noteTab)
    const back = await app.until('the media again', `(() => { const m = document.querySelector('#preview ${sel}'); return m && m.readyState >= 1 && m !== window.__media ? m.paused : null })()`, 15_000)
    assert.equal(back, true, 'the reopened media autoplayed')
    assertTakeover(await app.P('surface()'), row)
  })

  test('read_note refuses an attachment, and write_note does not write one', async () => {
    await setup()
    const r = await app.ev(`window.cairn.invoke('read_note', { path: 'photo.png' })`)
    assert.deepEqual([r.ok, r.error?.kind], [false, 'invalidPath'], 'read_note: ' + JSON.stringify(r))
    // ipc.ts's writeNote shape, straight over the bridge.
    const w = await app.ev(`window.cairn.invoke('write_note', { path: 'README', text: new TextEncoder().encode('overwritten'), flags: 0, baseMtimeMs: null, create: false })`)
    assert.deepEqual([w.ok, w.error?.kind], [false, 'invalidPath'], 'write_note: ' + JSON.stringify(w))
    assert.equal(sha(readFileSync(join(vault, 'photo.png'))), original.get('photo.png'))
    assert.equal(readFileSync(join(vault, 'README'), 'utf8'), README_TXT)
  })

  test('rename edits the stem, keeps the extension, and the preview follows', async () => {
    await setup()
    await openRow(app, 'photo', `!!document.querySelector('#preview img.pv-image')`)
    assert.equal(await app.ev(`document.activeElement?.classList.contains('tree-scroller') ?? false`), true, 'the click did not focus the tree')
    await app.key('F2', 'F2', 113)
    const field = await app.until('the rename field', `document.querySelector('.inline-edit-input')?.value ?? null`)
    assert.equal(field, 'photo', 'the rename field holds the stem')
    await app.key('a', 'KeyA', 65, 2)
    await app.type('renamed')
    await app.key('Enter', 'Enter', 13)
    const t0 = Date.now()
    while (!existsSync(join(vault, 'renamed.png')) && Date.now() - t0 < 5000) await sleep(50)
    assert.deepEqual([existsSync(join(vault, 'renamed.png')), existsSync(join(vault, 'photo.png'))], [true, false], 'renamed on disk')
    assert.equal(sha(readFileSync(join(vault, 'renamed.png'))), original.get('photo.png'), 'a rename changed the bytes')
    const s = await app.until('the tab to follow', `(() => { const s = window.__PV__.surface(); return s.tab && s.tab.title === 'renamed.png' ? s : null })()`)
    assert.deepEqual(s.tab, { label: 'renamed', title: 'renamed.png', active: true })
    assertTakeover(s, 'renamed.png')
    assert.equal(await app.ev(`document.querySelector('#preview img.pv-image')?.naturalWidth ?? 0`), 64, 'the picture went away on rename')
    const row = (await app.P('rows()')).renamed
    assert.deepEqual([row?.tag, row?.cls.split(' ').includes('a')], ['png', true], 'the renamed row: tag and active')
    assert.equal(await lastNoteBecomes('renamed.png'), 'renamed.png')
  })

  test('delete closes the preview, clears the tab and lastNote, and the file goes to the trash', { skip: NO_OWN_TRASH }, async () => {
    await setup()
    await openRow(app, 'notes', `document.querySelector('#preview pre.pv-text')?.textContent === ${JSON.stringify(NOTES_TXT)}`)
    assert.equal(await lastNoteBecomes('notes.txt'), 'notes.txt')
    await app.key('Delete', 'Delete', 46)
    const btn = await app.until('the confirm', `(() => { const b = document.querySelector('.nc-modal-btn[data-id="delete"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, title: document.querySelector('.nc-modal-title').textContent } })()`)
    assert.equal(btn.title, 'Delete file')
    await app.click(btn)
    const t0 = Date.now()
    while (existsSync(join(vault, 'notes.txt')) && Date.now() - t0 < 5000) await sleep(50)
    assert.equal(existsSync(join(vault, 'notes.txt')), false, 'not deleted')
    assert.equal(readFileSync(join(xdg, 'Trash', 'files', 'notes.txt'), 'utf8'), NOTES_TXT, 'not in this suite\'s trash')
    const s = await app.until('the preview to close', `(() => { const s = window.__PV__.surface(); return !s.preview && !s.takeover ? s : null })()`)
    assert.deepEqual([s.preview, s.takeover, s.tab, s.kids], [false, false, null, []])
    assert.equal(await lastNoteBecomes(null), null, 'lastNote still names the deleted file')
    assert.equal((await app.P('rows()')).notes, undefined, 'the row outlived its file')
  })

  test('the preview wrote nothing into the vault', async () => {
    await setup()
    const now = new Map(readdirSync(vault).filter((n) => n !== 'huge.mp4').map((n) => [n, sha(readFileSync(join(vault, n)))]))
    const want = new Map(original)
    want.set('renamed.png', want.get('photo.png'))
    want.delete('photo.png')
    if (!NO_OWN_TRASH) want.delete('notes.txt')
    // Selecting the Memoir tab creates the journal (lazily, by design).
    now.delete('Memoir.md')
    assert.deepEqual(Object.fromEntries(now), Object.fromEntries(want))
    assert.equal(statSync(join(vault, 'huge.mp4')).size, HUGE)
    assert.deepEqual(app.exceptions, [], 'the page threw')
  })

  test('a relaunch restores the open preview from lastNote', async () => {
    await setup()
    await openRow(app, 'pack', `!!document.querySelector('#preview .pv-zip-head')`)
    assert.equal(await lastNoteBecomes('pack.zip'), 'pack.zip')
    await app.close()
    app = null
    app2 = await launch({ vault, state, xdg, note: null, ready: `!!document.querySelector('#preview .pv-zip-head')` })
    const s = await app2.P('surface()')
    assertTakeover(s, 'pack.zip after a relaunch')
    assert.deepEqual(s.tab, { label: 'pack', title: 'pack.zip', active: true })
    assert.equal(await app2.ev(`document.querySelector('#preview .pv-zip-head').textContent`), '2 entries · 312 B')
    const row = (await app2.P('rows()')).pack
    assert.equal(row?.cls.split(' ').includes('a'), true, 'the restored file\'s row is not active')
    assert.deepEqual(app2.exceptions, [], 'the page threw')
  })
})
