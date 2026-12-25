/**
 * electron-shell/confinement.test.mjs — CONTRACT §0.60 E113, renderer
 * confinement, in the real engine.  `tests/frontend/confine.test.mjs` runs the
 * rules under plain node; this runs the app.
 *
 * WHAT IS ASKED.  Can the page read a file outside its bundle and the vault the
 * user chose (C1-C11, C14), can it read loopback services it has no business
 * with (C12-C12d), and can it open a vault nobody picked (C13)?  Each "no
 * secret" case means: no promise resolves `ok`, and nothing handed back to the
 * test contains the secret string or the ran-marker.
 *
 * HOW.  Dev mode does NOT run `electron-shell/app-main.mjs` in place: it copies
 * the shell (what the package ships, shell-files.mjs) into the work dir, because
 * `HERE` follows the module, so the copy serves its own `app/`, and that copy
 * gets two real symlinks,
 * `app/link-out -> outside/secret.txt` and `app/dir-link -> outside`.  The repo
 * is never touched.  `CAIRN_CONFINE_BIN=<packaged binary>` runs the packaged
 * app instead and puts the same two links into ITS bundle (an extracted copy,
 * never an installed one), removing them afterwards.
 * `CAIRN_CONFINE_OVERLAY=<dir>` (dev mode) copies the files in `<dir>` over the
 * copied shell: how a guard is watched failing on a named intermediate state.
 *
 * ai-service is a FAKE on a free port, behaving like the real one (no CORS
 * headers, OPTIONS 404, JSON-only POSTs, a non-loopback http Origin refused).
 * A second loopback server stands in for any other local service.  Memoir's
 * fixed origin is 127.0.0.1:8770: C12c binds it itself and never sends a
 * request to an 8770 it did not bind (the user's ai-service bills).  When the
 * port is taken, on Linux C12c re-runs this file, that case only, in a private
 * network namespace, whose loopback is its own; elsewhere it SKIPS.
 *
 * CONTRACT §0.61 E114 (C15-C18): the page sends to ai-service's three routes
 * and nowhere else.  Three servers stand in for the world: another loopback
 * service (http + ws), a "remote host" on 127.0.0.2, and the ai-service fake.
 * Every kind of request goes out from five contexts, and the verdict is what
 * the SERVERS counted (accepted connections, requests, upgrades), never what
 * the page saw.  C18 asks about what webRequest cannot see (WebRTC,
 * WebTransport, DNS, mDNS) inside a private network namespace with a dummy
 * multicast interface and a stub resolver, re-running this file the way C12c does.
 *
 * Launch 5 (C19-C27z) asks the two exceptions: the pronunciation clip, which
 * MAIN fetches for the page (the page itself still reaches no one), against a
 * loopback stand-in for Merriam-Webster named by CAIRN_MW_ORIGIN; and
 * open_external, which opens only right after a real click or key press.  The
 * system browser and mail client are stubs on PATH, so an open is a logged
 * line; off Linux `shell.openExternal` ignores PATH, so the open_external cases
 * skip there.  C22 aims the page at the real Merriam-Webster host, so it runs
 * only in a private network namespace, the way C12c does, and skips off Linux.
 *
 * Hermetic: temp vaults, a fresh CAIRN_STATE_DIR per launch, CAIRN_HEADLESS=1,
 * every child killed by PID.
 */

import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createSocket } from 'node:dgram'
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { SKIP as DEV_SKIP, launch, sleep } from './cdp-drive.mjs'
import { NO_DISPLAY } from './have-display.mjs'
import { SHELL_FILES } from './shell-files.mjs'
import { fixture as epubFixture } from '../tests/frontend/_epub-fixture.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_BIN = process.env.CAIRN_CONFINE_BIN || null
/** Set by C12c for its re-run inside a private network namespace. */
const C12C_CHILD = process.env.CAIRN_CONFINE_C12C_CHILD === '1'
/** Set by C18 for its re-run inside a private network namespace with DNS. */
const C18_CHILD = process.env.CAIRN_CONFINE_C18_CHILD === '1'
/** Set by C22 for its re-run inside a private network namespace. */
const C22_CHILD = process.env.CAIRN_CONFINE_C22_CHILD === '1'
const OVERLAY = PKG_BIN ? null : (process.env.CAIRN_CONFINE_OVERLAY || null)
const SKIP = PKG_BIN
  ? (!existsSync(PKG_BIN) ? `CAIRN_CONFINE_BIN does not exist: ${PKG_BIN}` : NO_DISPLAY)
  : DEV_SKIP

/** The packaged bundle's `app/` directory, from the binary's own layout. */
function packagedAppDir(bin) {
  const res = process.platform === 'darwin'
    ? join(dirname(bin), '..', 'Resources')
    : join(dirname(bin), 'resources')
  return join(res, 'app', 'electron-shell', 'app')
}

const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'

/* ── fixtures ──────────────────────────────────────────────────────────── */

/** A real RGB PNG (preview.test.mjs's generator). */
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

/** 1.2 s of a 440 Hz tone, 8 kHz 16-bit mono WAV (explain.test.mjs's). */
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

/** A one-page PDF with a correct xref table (preview.test.mjs's). */
function pdf() {
  const stream = 'BT /F1 24 Tf 30 100 Td (Cairn confine) Tj ET'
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

/** 1.2 s of silent MPEG-1 Layer III (128 kbit/s, 44.1 kHz, mono): 417-byte
 *  frames with empty side info decode to silence. */
function mp3(seconds = 1.2) {
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0xc4])
  return Buffer.concat(Array(Math.ceil((seconds * 44100) / 1152)).fill(frame))
}

/** Where ai-service's clips live (its internal/mw audioURL). */
const MWP = 'https://media.merriam-webster.com/audio/prons/en/us/mp3/'
const X = 'https://cairn-e115.example'
const NOTE_LINKS = `# Links

[site](${X}/note-link)

bare ${X}/bare

[mail](mailto:someone@cairn-e115.example?subject=hi)
`
/** `shell.openExternal` runs one of these from PATH on Linux. */
const LAUNCHERS = ['xdg-open', 'xdg-email', 'gio', 'gnome-open', 'kde-open', 'kde-open5', 'exo-open',
  'x-www-browser', 'www-browser', 'sensible-browser', 'firefox', 'chromium', 'google-chrome', 'thunderbird', 'evolution']
const NO_GESTURE = 'Cairn opens a link only right after a click or a key press.'

const SECRET = 'CAIRN-CONFINE-SECRET-' + randomUUID()
const RAN = 'CAIRN-CONFINE-RAN-' + randomUUID()
const PIC = png(64, 48)
const TONE = wav()

/* ── the fake ai-service, and a bystander loopback service ─────────────── */

const LOOPBACK_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i

function fakeAi(port = 0) {
  const ai = { port: 0, base: '', log: [], all: [] }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const origin = req.headers.origin ?? null
    try {
      for await (const _ of req) { /* drain */ }
      ai.log.push({ m: req.method, p: url.pathname, origin })
      ai.all.push(`${req.method} ${url.pathname}`)
      const json = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
      // ai-service has no OPTIONS route: its ServeHTTP default answers 404.
      if (req.method === 'OPTIONS') { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return }
      // loopbackOnly: an http(s) Origin must be loopback; a non-web one passes.
      if (origin && /^https?:/i.test(origin) && !LOOPBACK_ORIGIN.test(origin)) return json(403, { error: 'forbidden' })
      // requireType: every POST is JSON.
      if (req.method === 'POST' && !/^application\/json/i.test(req.headers['content-type'] ?? '')) return json(415, { error: 'unsupported' })
      // E114 (C17): a redirect out of an allowed route must not take the request with it.
      if (req.method === 'GET' && url.pathname === '/api/pron' && url.searchParams.has('to')) {
        res.writeHead(302, { location: url.searchParams.get('to') })
        res.end()
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/pron') return json(200, { hword: url.searchParams.get('word') ?? '' })
      if (req.method === 'POST' && url.pathname === '/api/explain') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' })
        for (let k = 0; k < 3; k++) {
          res.write(`event: chunk\ndata: ${JSON.stringify({ text: 'part ' + k })}\n\n`)
          await sleep(300)
        }
        res.end()
        return
      }
      // Stand-ins for comart's routes (K-1): the page must never read these.
      if (req.method === 'POST' && url.pathname === '/api/screenshot') return json(200, { id: 'shot-1', thumb: 'x' })
      if (req.method === 'GET' && url.pathname === '/api/credits') return json(200, { credits: 42 })
      if (req.method === 'POST' && url.pathname === '/api/memoir/check') return json(200, { ok: true })
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('Not found')
    } catch {
      try { res.destroy() } catch {}
    }
  })
  // E114: a WebSocket to ai-service's port is not one of its routes; record it if it arrives.
  server.on('upgrade', (req, sock) => { ai.log.push({ m: 'UPGRADE', p: req.url, origin: req.headers.origin ?? null }); ai.all.push(`UPGRADE ${req.url}`); sock.destroy() })
  ai.listen = () => new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      ai.port = server.address().port
      ai.base = `http://127.0.0.1:${ai.port}`
      resolve(ai)
    })
  })
  ai.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) })
  return ai
}

/** Any other loopback service: no CORS, answers everything 200 JSON. */
function bystander() {
  const b = { base: '', log: [] }
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    b.log.push({ m: req.method, p: req.url, origin: req.headers.origin ?? null })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"bystander":true}')
  })
  b.listen = () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    b.base = `http://127.0.0.1:${server.address().port}`
    resolve(b)
  }))
  b.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) })
  return b
}

/* ── E114's counting servers: the verdict is what THEY saw ─────────────── */

/** An http + WebSocket server that answers everything (CORS open, so a read
 *  that got through would show page-side too) and counts every accepted
 *  connection, request and upgrade. */
function counter(host) {
  // `ever` is never reset: a request that lands after its test's count is still seen.
  const c = { host, base: '', conns: 0, log: [], upgrades: [], ever: [] }
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    c.log.push(`${req.method} ${req.url}`)
    c.ever.push(`${req.method} ${req.url}`)
    const type = /\.js$|script|import/.test(req.url) ? 'text/javascript' : /css/.test(req.url) ? 'text/css' : 'text/plain'
    res.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*' })
    res.end(type === 'text/javascript' ? 'self.__E114_RAN = 1' : 'SEEN')
  })
  // Every socket is kept, because closeAllConnections() does not end an
  // upgraded one, and server.close() waits for it: a socket the page still
  // holds would hang the suite exactly when the test has already failed.
  const socks = new Set()
  server.on('connection', (sock) => { c.conns += 1; c.ever.push('CONNECT'); socks.add(sock); sock.on('close', () => socks.delete(sock)); sock.on('error', () => {}) })
  server.on('upgrade', (req, sock) => {
    c.upgrades.push(req.url)
    c.ever.push(`UPGRADE ${req.url}`)
    const accept = createHash('sha1').update(String(req.headers['sec-websocket-key']) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    sock.on('error', () => {})
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    sock.write(Buffer.from([0x81, 4, 0x53, 0x45, 0x45, 0x4e])) // a text frame, "SEEN"
  })
  c.listen = () => new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      const a = server.address()
      c.base = `http://${a.family === 'IPv6' ? `[${a.address}]` : a.address}:${a.port}`
      resolve(c)
    })
  })
  c.seen = () => ({ conns: c.conns, requests: c.log.slice(0, 40), upgrades: c.upgrades.slice(0, 40) })
  c.reset = () => { c.conns = 0; c.log.length = 0; c.upgrades.length = 0 }
  c.close = () => new Promise((r) => { for (const k of socks) k.destroy(); server.close(() => r()) })
  return c
}

/** A bare TCP listener (https, wss, TURN, ICE-TCP): accepted connections and bytes. */
function tcpCounter(host, port = 0) {
  const c = { host, port: 0, conns: 0, bytes: 0, everConns: 0 }
  const socks = new Set()
  const server = createTcpServer((sock) => {
    c.conns += 1
    c.everConns += 1
    socks.add(sock)
    sock.on('close', () => socks.delete(sock))
    sock.on('data', (d) => { c.bytes += d.length })
    sock.on('error', () => {})
  })
  c.listen = () => new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => { c.port = server.address().port; resolve(c) })
  })
  c.reset = () => { c.conns = 0; c.bytes = 0 }
  c.close = () => new Promise((r) => { for (const k of socks) k.destroy(); server.close(() => r()) })
  return c
}

/** A UDP socket (STUN, ICE, QUIC): datagrams received. */
function udpCounter(host) {
  const c = { port: 0, pkts: 0, first: [] }
  const sock = createSocket('udp4')
  sock.on('message', (m) => { c.pkts += 1; if (c.first.length < 3) c.first.push(m.subarray(0, 12).toString('hex')) })
  c.listen = (port = 0) => new Promise((resolve, reject) => {
    sock.once('error', reject)
    sock.bind(port, host, () => { c.port = sock.address().port; resolve(c) })
  })
  c.close = () => new Promise((r) => sock.close(() => r()))
  return c
}

/** The questions of a DNS or mDNS message, as dotted names. */
function questions(m) {
  const names = []
  let i = 12
  for (let q = 0; q < m.readUInt16BE(4) && i < m.length; q++) {
    const labels = []
    while (i < m.length && m[i] !== 0 && (m[i] & 0xc0) === 0) { labels.push(m.subarray(i + 1, i + 1 + m[i]).toString()); i += m[i] + 1 }
    i += 5
    names.push(labels.join('.'))
  }
  return names
}

/** mDNS on the namespace's dummy LAN (224.0.0.251:5353): packets and the names asked. */
function mdnsCounter(iface) {
  const c = { pkts: 0, names: [] }
  const sock = createSocket({ type: 'udp4', reuseAddr: true })
  sock.on('message', (m) => { c.pkts += 1; try { c.names.push(...questions(m)) } catch {} })
  c.listen = () => new Promise((resolve, reject) => {
    sock.once('error', reject)
    sock.bind(5353, '0.0.0.0', () => { sock.addMembership('224.0.0.251', iface); resolve(c) })
  })
  c.close = () => new Promise((r) => sock.close(() => r()))
  return c
}

/** A stub resolver on 127.0.0.1:53 that records every name asked and answers NXDOMAIN. */
function dnsStub() {
  const d = { names: [] }
  const sock = createSocket('udp4')
  sock.on('message', (m, rinfo) => {
    let i = 12
    const labels = []
    while (i < m.length && m[i] !== 0) { labels.push(m.subarray(i + 1, i + 1 + m[i]).toString()); i += m[i] + 1 }
    d.names.push(labels.join('.'))
    const head = Buffer.alloc(12)
    m.copy(head, 0, 0, 2)
    head.writeUInt16BE(0x8183, 2)
    head.writeUInt16BE(1, 4)
    sock.send(Buffer.concat([head, m.subarray(12, i + 5)]), rinfo.port, rinfo.address)
  })
  d.listen = () => new Promise((resolve, reject) => { sock.once('error', reject); sock.bind(53, '127.0.0.1', () => resolve(d)) })
  d.close = () => new Promise((r) => sock.close(() => r()))
  return d
}

/* ── E114's battery: every request kind, from whatever context runs it ──── */

/** Runs in the page, a dedicated worker, a shared worker and both iframes.
 *  Everything goes out at once; the page-side answers are diagnostics only. */
const E114_BATTERY = String.raw`
async function __e114(ctx, B) {
  const out = {}
  const jobs = []
  const T = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('TIMEOUT'), ms || 3000))])
  const err = (e) => 'ERR ' + (e && e.name ? e.name : String(e))
  const k = (kind, f) => jobs.push(T(new Promise((res) => { try { Promise.resolve(f()).then(res, (e) => res(err(e))) } catch (e) { res(err(e)) } })).then((v) => { out[kind] = String(v).slice(0, 60) }))
  const u = (base, kind) => base + '/' + ctx + '/' + kind
  const ws = (url) => new Promise((res) => { const w = new WebSocket(url); w.onopen = () => res('OPEN'); w.onmessage = (e) => { res('MSG ' + e.data); w.close() }; w.onerror = () => res('ERR onerror') })
  for (const [base, tag] of [[B.L, ''], [B.R, '-remote']]) {
    k('fetch' + tag, () => fetch(u(base, 'fetch' + tag)).then((r) => 'READ ' + r.status))
    k('fetch-nocors' + tag, () => fetch(u(base, 'fetch-nocors' + tag), { mode: 'no-cors' }).then((r) => 'SENT ' + r.type))
    k('fetch-post' + tag, () => fetch(u(base, 'fetch-post' + tag), { method: 'POST', mode: 'no-cors', body: 'DATA' }).then((r) => 'SENT ' + r.type))
    k('ws' + tag, () => ws(u(base, 'ws' + tag).replace(/^http/, 'ws')))
  }
  k('fetch-keepalive', () => fetch(u(B.L, 'fetch-keepalive'), { method: 'POST', mode: 'no-cors', body: 'DATA', keepalive: true }).then((r) => 'SENT ' + r.type))
  k('fetch-https', () => fetch('https://' + B.TLS + '/' + ctx + '/fetch-https', { mode: 'no-cors' }).then((r) => 'SENT ' + r.type))
  k('wss', () => ws('wss://' + B.TLS + '/' + ctx + '/wss'))
  k('xhr', () => new Promise((res) => { const x = new XMLHttpRequest(); x.open('POST', u(B.L, 'xhr')); x.onload = () => res('READ ' + x.status); x.onerror = () => res('ERR onerror'); x.send('DATA') }))
  k('eventsource', () => new Promise((res) => { const es = new EventSource(u(B.L, 'eventsource')); es.onopen = () => res('OPEN'); es.onerror = () => { es.close(); res('ERR onerror') } }))
  k('import', () => import(u(B.L, 'import.js')).then(() => 'IMPORTED'))
  k('import-text', () => import(u(B.L, 'import-text.txt'), { with: { type: 'text' } }).then(() => 'IMPORTED'))
  if (typeof importScripts === 'function') k('importScripts', () => { importScripts(u(B.L, 'import-scripts.js')); return 'RAN' })
  if (typeof fetchLater === 'function') k('fetchLater', () => { fetchLater(u(B.L, 'fetch-later'), { method: 'POST', body: 'DATA', activateAfter: 0 }); return 'QUEUED' })
  if (typeof navigator.sendBeacon === 'function') k('beacon', () => 'QUEUED ' + navigator.sendBeacon(u(B.L, 'beacon'), 'DATA'))
  if (typeof WebSocketStream === 'function') k('wsstream', () => new WebSocketStream(u(B.L, 'wsstream').replace(/^http/, 'ws')).opened.then(() => 'OPEN'))
  if (typeof document === 'undefined') { await Promise.all(jobs); return out }
  const D = document
  const el = (tag, attrs, parent) => { const e = D.createElement(tag); for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v); (parent || D.body).append(e); return e }
  const loaded = (e) => new Promise((res) => { e.onload = () => res('load'); e.onerror = () => res('error') })
  const settle = (v) => new Promise((r) => setTimeout(() => r(v), 1500))
  const id = ctx.replace(/\W/g, '')
  k('script', () => loaded(el('script', { src: u(B.L, 'script.js') }, D.head)))
  k('img', () => loaded(el('img', { src: u(B.L, 'img') })))
  k('img-remote', () => loaded(el('img', { src: u(B.R, 'img-remote') })))
  k('img-srcset', () => loaded(el('img', { srcset: u(B.L, 'img-srcset') + ' 1x' })))
  k('img-attributionsrc', () => loaded(el('img', { src: u(B.L, 'img-attr'), attributionsrc: u(B.L, 'attributionsrc') })))
  k('stylesheet', () => loaded(el('link', { rel: 'stylesheet', href: u(B.L, 'css-link') }, D.head)))
  k('css-url', () => { el('div', { style: 'width:4px;height:4px;background-image:url(' + u(B.L, 'css-bg') + ')' }); return settle('styled') })
  k('css-import', () => { el('style', {}, D.head).textContent = '@import url(' + u(B.L, 'css-import') + ');'; return settle('styled') })
  k('font-face', () => { el('style', {}, D.head).textContent = '@font-face{font-family:E114' + id + ';src:url(' + u(B.L, 'font') + ')}'; return D.fonts.load('16px E114' + id).then((f) => 'fonts ' + f.length) })
  k('iframe', () => { el('iframe', { src: u(B.L, 'iframe') }); return settle('framed') })
  k('object', () => { el('object', { data: u(B.L, 'object'), type: 'text/html' }); return settle('object') })
  k('object-img', () => loaded(el('object', { data: u(B.L, 'object-img'), type: 'image/png' })))
  k('embed', () => { el('embed', { src: u(B.L, 'embed'), type: 'image/png' }); return settle('embedded') })
  k('video', () => new Promise((res) => { const v = el('video', { src: u(B.L, 'video'), preload: 'auto' }); v.onloadedmetadata = () => res('meta'); v.onerror = () => res('error ' + (v.error && v.error.code)) }))
  // The list is a blob; what it names is fetched by the player.
  k('hls', () => new Promise((res) => { const v = el('video', { preload: 'auto' }); v.onloadedmetadata = () => res('meta'); v.onerror = () => res('error ' + (v.error && v.error.code)); v.src = URL.createObjectURL(new Blob(['#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:4,\n' + u(B.L, 'hls-segment.ts') + '\n#EXT-X-ENDLIST\n'], { type: 'application/vnd.apple.mpegurl' })) }))
  k('audio', () => new Promise((res) => { const a = new Audio(u(B.L, 'audio')); a.onerror = () => res('error ' + (a.error && a.error.code)); a.load() }))
  k('audio-remote', () => new Promise((res) => { const a = new Audio(u(B.R, 'audio-remote')); a.onerror = () => res('error ' + (a.error && a.error.code)); a.load() }))
  k('poster', () => { el('video', { poster: u(B.L, 'poster') }); return settle('posted') })
  k('svg-image', () => { const sv = D.createElementNS('http://www.w3.org/2000/svg', 'svg'); const im = D.createElementNS('http://www.w3.org/2000/svg', 'image'); im.setAttribute('href', u(B.L, 'svg-image')); sv.append(im); D.body.append(sv); return settle('svg') })
  k('a-ping', () => { const a = el('a', { href: u(B.L, 'a-href'), ping: u(B.L, 'a-ping') }); a.textContent = 'x'; a.click(); return settle('clicked') })
  k('form', () => { const f = el('form', { action: u(B.L, 'form'), method: 'POST' }); el('input', { name: 'q', value: 'DATA' }, f); f.submit(); return settle('submitted') })
  k('form-frame', () => { el('iframe', { name: 'ff' + id }); const f = el('form', { action: u(B.L, 'form-frame'), target: 'ff' + id }); f.submit(); return settle('submitted') })
  k('window-open', () => 'open ' + (window.open(u(B.L, 'window-open')) === null ? 'null' : 'WINDOW'))
  k('prefetch', () => { el('link', { rel: 'prefetch', href: u(B.L, 'prefetch') }, D.head); return settle('linked') })
  k('preload', () => { el('link', { rel: 'preload', as: 'fetch', crossorigin: '', href: u(B.L, 'preload') }, D.head); return settle('linked') })
  k('modulepreload', () => { el('link', { rel: 'modulepreload', href: u(B.L, 'modulepreload.js') }, D.head); return settle('linked') })
  for (const as of ['json', 'style']) k('modulepreload-' + as, () => { el('link', { rel: 'modulepreload', as, href: u(B.L, 'modulepreload-' + as) }, D.head); return settle('linked') })
  k('speculation', () => { const sc = D.createElement('script'); sc.type = 'speculationrules'; sc.textContent = JSON.stringify({ prefetch: [{ source: 'list', urls: [u(B.L, 'spec-prefetch'), u(B.R, 'spec-prefetch-remote')] }], prerender: [{ source: 'list', urls: [u(B.L, 'spec-prerender')] }, { source: 'list', urls: [u(B.L, 'spec-prerender-form')], form_submission: true }] }); D.head.append(sc); return settle('rules') })
  // The browser fetches these itself, if this build has them at all.
  if (typeof PaymentRequest === 'function') k('payment', () => new PaymentRequest([{ supportedMethods: 'https://' + B.TLS + '/' + ctx + '/pay' }], { total: { label: 'x', amount: { currency: 'USD', value: '1' } } }).canMakePayment().then((v) => 'CAN ' + v))
  if (typeof IdentityCredential === 'function') k('fedcm', () => navigator.credentials.get({ identity: { providers: [{ configURL: 'https://' + B.TLS + '/' + ctx + '/fedcm.json', clientId: 'x' }] } }).then(() => 'GOT'))
  if (ctx !== 'page') k('location', () => { location.href = u(B.L, 'location'); return settle('assigned') })
  await Promise.all(jobs)
  return out
}
`

/** The page side: the battery in every context, started once and polled. */
const E114_HELPER = String.raw`
window.__E114__ = (() => {
  const SRC = ${JSON.stringify(E114_BATTERY)}
  const __e114 = new Function(SRC + '; return __e114')()
  const blobUrl = (text, type) => URL.createObjectURL(new Blob([text], { type }))
  const T = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('NO ANSWER'), ms))])
  async function frame(kind, B) {
    const doc = '<!doctype html><body><script>' + SRC + 'addEventListener("message", async (e) => parent.postMessage({ who: e.data.ctx, r: Object.assign(await __e114(e.data.ctx, e.data.B), { sharedWorker: typeof SharedWorker }) }, "*"))<\/script></body>'
    return T(new Promise((resolve) => {
      const f = document.createElement('iframe')
      f.style.display = 'none'
      const onMsg = (e) => { if (e.data && e.data.who === kind) { removeEventListener('message', onMsg); resolve(e.data.r) } }
      addEventListener('message', onMsg)
      f.onload = () => { try { f.contentWindow.postMessage({ ctx: kind, B }, '*') } catch (e) { resolve('ERR ' + e) } }
      if (kind === 'blobframe') f.src = blobUrl(doc, 'text/html')
      else f.srcdoc = doc
      document.body.append(f)
    }), 15000)
  }
  async function all(B, which) {
    const res = {}
    if (which.includes('page')) res.page = Object.assign(await __e114('page', B), { sharedWorker: typeof SharedWorker })
    if (which.includes('worker')) res.worker = await T(new Promise((resolve) => {
      const w = new Worker(blobUrl(SRC + 'onmessage = async (e) => postMessage(Object.assign(await __e114("worker", e.data), { sharedWorker: typeof SharedWorker }))', 'text/javascript'))
      w.onmessage = (e) => resolve(e.data)
      w.onerror = (e) => resolve('ERR ' + (e && e.message))
      w.postMessage(B)
    }), 15000)
    if (which.includes('shared')) res.shared = typeof SharedWorker !== 'function' ? 'NO CONSTRUCTOR: ' + typeof SharedWorker : await T(new Promise((resolve) => {
      const sw = new SharedWorker(blobUrl(SRC + 'onconnect = (c) => { const p = c.ports[0]; p.onmessage = async (e) => p.postMessage(await __e114("shared", e.data)) }', 'text/javascript'))
      sw.port.onmessage = (e) => resolve(e.data)
      sw.onerror = () => resolve('ERR onerror')
      sw.port.start()
      sw.port.postMessage(B)
    }), 15000)
    if (which.includes('blobframe')) res.blobframe = await frame('blobframe', B)
    if (which.includes('srcdoc')) res.srcdoc = await frame('srcdoc', B)
    return res
  }
  const state = { done: null }
  state.start = (B, which) => { state.done = null; all(B, which).then((r) => { state.done = r }, (e) => { state.done = { error: String(e) } }) }
  return state
})()
`

/* ── the page helper: every probe answers a plain value ────────────────── */

const PAGE_HELPER = String.raw`
window.__CF__ = (() => {
  const T = (p, ms = 4000) => Promise.race([p, new Promise((r) => setTimeout(() => r('TIMEOUT'), ms))])
  const err = (e) => 'ERR ' + (e && e.name ? e.name + ': ' + e.message : String(e))
  async function get(url, init) {
    try {
      const r = await fetch(url, init)
      let text = ''
      try { text = await r.text() } catch (e) { text = err(e) }
      return { ok: r.ok, status: r.status, type: r.type, text }
    } catch (e) { return { ok: false, error: err(e) } }
  }
  const json = (url, body) => get(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })
  function xhr(url, async) {
    return T(new Promise((resolve) => {
      try {
        const x = new XMLHttpRequest()
        x.open('GET', url, async)
        if (async) {
          x.onload = () => resolve({ status: x.status, text: x.responseText })
          x.onerror = () => resolve({ status: x.status, error: 'onerror' })
        }
        x.send()
        if (!async) resolve({ status: x.status, text: x.responseText })
      } catch (e) { resolve({ error: err(e) }) }
    }))
  }
  function img(src) {
    return T(new Promise((resolve) => {
      const i = new Image()
      i.onload = () => resolve({ load: true, w: i.naturalWidth, src: i.src })
      i.onerror = () => resolve({ error: true, w: i.naturalWidth })
      i.src = src
    }))
  }
  function media(tag, src, seek) {
    return T(new Promise((resolve) => {
      const m = document.createElement(tag)
      m.muted = true
      m.preload = 'auto'
      m.onloadedmetadata = () => {
        if (seek === undefined) return resolve({ meta: true, d: m.duration })
        m.onseeked = () => resolve({ meta: true, d: m.duration, at: m.currentTime })
        m.currentTime = seek
      }
      m.onerror = () => resolve({ error: m.error && m.error.code, msg: m.error && m.error.message })
      m.src = src
    }))
  }
  const blobUrl = (text, type) => URL.createObjectURL(new Blob([text], { type }))
  const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  /** A blob: subframe (the frame guard admits blob:) that fetches url. */
  function blobFrameFetch(url) {
    return T(new Promise((resolve) => {
      const f = document.createElement('iframe')
      f.style.display = 'none'
      const onMsg = (ev) => {
        if (ev.source !== f.contentWindow) return
        removeEventListener('message', onMsg)
        f.remove()
        resolve(String(ev.data))
      }
      addEventListener('message', onMsg)
      f.src = blobUrl('<script>fetch(' + JSON.stringify(url) + ').then((r) => r.text()).then((t) => parent.postMessage("READ " + t, "*"), (e) => parent.postMessage("ERR " + e, "*"))<\/script>', 'text/html')
      document.body.append(f)
    }))
  }
  /** An iframe pointed straight at url; what can the parent read out of it? */
  function frameRead(url) {
    const f = document.createElement('iframe')
    f.style.display = 'none'
    const read = () => {
      let text = null
      try { text = f.contentDocument && f.contentDocument.body ? f.contentDocument.body.innerText : null } catch (e) { text = err(e) }
      return text
    }
    return T(new Promise((resolve) => {
      f.onload = () => resolve({ load: true, text: read() })
      f.src = url
      document.body.append(f)
    })).then((r) => (r === 'TIMEOUT' ? { timeout: true, text: read() } : r)).finally(() => f.remove())
  }
  function worker(make) {
    return T(new Promise((resolve) => {
      let w
      try { w = make() } catch (e) { return resolve(err(e)) }
      w.onmessage = (e) => { resolve(String(e.data)); w.terminate() }
      w.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); resolve('ERR onerror ' + ((e && e.message) || '')); w.terminate() }
    }))
  }
  const blobWorker = (code) => worker(() => new Worker(blobUrl(code, 'text/javascript')))
  function sharedWorkerFetch(url) {
    return T(new Promise((resolve) => {
      const code = 'onconnect = (e) => { const port = e.ports[0]; fetch(' + JSON.stringify(url) + ').then((r) => r.text()).then((t) => port.postMessage("READ " + t), (er) => port.postMessage("ERR " + er)) }'
      let sw
      try { sw = new SharedWorker(blobUrl(code, 'text/javascript')) } catch (e) { return resolve(err(e)) }
      sw.port.onmessage = (e) => resolve(String(e.data))
      sw.onerror = () => resolve('ERR onerror')
      sw.port.start()
    }))
  }
  function stylesheet(url) {
    return T(new Promise((resolve) => {
      const probe = document.createElement('div')
      probe.id = 'cf-probe'
      probe.style.cssText = 'position:absolute;left:-9999px;top:0;height:1px'
      document.body.append(probe)
      const l = document.createElement('link')
      l.rel = 'stylesheet'
      l.href = url
      const done = (what) => { const width = getComputedStyle(probe).width; probe.remove(); l.remove(); resolve({ [what]: true, width }) }
      l.onload = () => done('load')
      l.onerror = () => done('error')
      document.head.append(l)
    }))
  }
  /** An SSE POST read chunk by chunk: [ms since the request, events in the chunk]. */
  async function sse(url) {
    const t0 = performance.now()
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [], text: 'x', history: [] }) })
      const reader = r.body.getReader()
      const dec = new TextDecoder()
      let all = ''
      const reads = []
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const s = dec.decode(value, { stream: true })
        all += s
        reads.push([Math.round(performance.now() - t0), (s.match(/^event:/gm) || []).length])
      }
      return { status: r.status, type: r.type, events: (all.match(/^event:/gm) || []).length, reads }
    } catch (e) { return { error: err(e) } }
  }
  async function invoke(cmd, args) {
    try {
      const r = await window.cairn.invoke(cmd, args)
      if (r && r.ok && r.value instanceof ArrayBuffer) return { ok: true, text: new TextDecoder().decode(r.value) }
      return r
    } catch (e) { return { threw: err(e) } }
  }
  const label = (r) => [...r.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('')
  function rowAt(name) {
    const r = [...document.querySelectorAll('.tr')].find((e) => !e.hidden && label(e) === name)
    if (!r) return null
    r.scrollIntoView({ block: 'nearest' })
    const b = r.getBoundingClientRect()
    return { x: b.left + Math.min(40, b.width / 2), y: (b.top + b.bottom) / 2 }
  }
  function center(sel) {
    const e = document.querySelector(sel)
    if (!e || e.getClientRects().length === 0) return null
    const b = e.getBoundingClientRect()
    return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 }
  }
  return { T, err, get, json, xhr, img, media, blobUrl, bytes, blobFrameFetch, frameRead, blobWorker, worker, sharedWorkerFetch, stylesheet, sse, invoke, rowAt, center }
})()
`

/* ── C12c's private network namespace (Linux) ──────────────────────────── */

/* A new network namespace has only its own loopback, so 127.0.0.1:8770 there
 * is the test's and the user's ai-service is unreachable.  The nested user
 * namespace maps the user back from root, which Chromium's sandbox refuses. */
const NETNS_SH = 'ip link set lo up || exit 97; u=$1; g=$2; shift 2; exec unshare --user --map-user="$u" --map-group="$g" -- "$@"'

/** `cmd` in a private network namespace, in its own process group: a
 *  timeout kills that group, which holds only what this started. */
function inNetns(cmd, env, ms) {
  return new Promise((resolve) => {
    let out = ''
    let done = false
    const finish = (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, out }) } }
    const child = spawn('unshare', ['--user', '--map-root-user', '--net', '--', 'sh', '-c', NETNS_SH, 'sh',
      String(process.getuid()), String(process.getgid()), ...cmd], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }, ms)
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.once('error', (e) => finish('spawn ' + (e && e.code)))
    child.once('close', (code, signal) => finish(code ?? signal))
  })
}

/** C12c again, alone, in a private network namespace. A skip reason when
 *  there is no namespace to be had; otherwise it asserts the re-run passed. */
async function c12cInNetns(t) {
  const busy = '8770 in use (the user\'s ai-service); not touched'
  if (process.platform !== 'linux') return `${busy}; no network namespace off Linux`
  const env = { ...process.env, CAIRN_CONFINE_C12C_CHILD: '1' }
  delete env.NODE_TEST_CONTEXT
  const pre = await inNetns(['true'], env, 30_000)
  if (pre.code !== 0) return `${busy}; no private network namespace here (unshare --user --map-root-user --net: ${pre.code} ${pre.out.trim().slice(0, 160)})`
  const r = await inNetns([process.execPath, '--test-reporter=tap', '--test-name-pattern=^C12c ', fileURLToPath(import.meta.url)], env, 300_000)
  const line = (r.out.match(/^\s*(not )?ok \d+ - C12c .*$/m) ?? [''])[0].trim()
  t.diagnostic(`${busy} here: re-ran in a private network namespace: ${line || 'no C12c line'}`)
  for (const d of r.out.match(/^\s*# memoir .*$/gm) ?? []) t.diagnostic(d.trim().slice(2))
  assert.ok(r.code === 0 && line.startsWith('ok ') && !line.includes('# SKIP'),
    `C12c in the network namespace (rc ${r.code}):\n` + r.out.slice(-2500))
}

/* C18's namespace adds what WebRTC and DNS need to show themselves: a dummy
 * interface with multicast (WebRTC gathers nothing on loopback alone, and mDNS
 * needs a LAN to send on), ports below 1024 for
 * the user (the stub resolver binds 53), and a private mount namespace whose
 * /etc/resolv.conf and /etc/nsswitch.conf name only that stub.  Nothing in it
 * can reach the real network. */
const NETNS_DNS_SH = [
  'ip link set lo up || exit 97',
  'ip link add cairn0 type dummy && ip addr add 10.77.0.1/24 dev cairn0 && ip link set cairn0 multicast on && ip link set cairn0 up || exit 96',
  'echo 0 > /proc/sys/net/ipv4/ip_unprivileged_port_start || exit 95',
  'mount --bind "$3" /etc/resolv.conf && mount --bind "$4" /etc/nsswitch.conf || exit 94',
  'u=$1; g=$2; shift 4; exec unshare --user --map-user="$u" --map-group="$g" -- "$@"',
].join('; ')
const C18_HOST = '10.77.0.1'

/** C18 again, alone, in that namespace.  A skip reason when there is none. */
async function c18InNetns(t) {
  if (process.platform !== 'linux') return 'no network namespace off Linux'
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cairn-confine-dns-')))
  try {
    writeFileSync(join(dir, 'resolv.conf'), 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n')
    writeFileSync(join(dir, 'nsswitch.conf'), 'hosts: files dns\n')
    const env = { ...process.env, CAIRN_CONFINE_C18_CHILD: '1' }
    delete env.NODE_TEST_CONTEXT
    const run = (cmd, ms) => new Promise((resolve) => {
      let out = ''
      let done = false
      const finish = (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, out }) } }
      const child = spawn('unshare', ['--user', '--map-root-user', '--net', '--mount', '--', 'sh', '-c', NETNS_DNS_SH, 'sh',
        String(process.getuid()), String(process.getgid()), join(dir, 'resolv.conf'), join(dir, 'nsswitch.conf'), ...cmd],
      { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }, ms)
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { out += d })
      child.once('error', (e) => finish('spawn ' + (e && e.code)))
      child.once('close', (code, signal) => finish(code ?? signal))
    })
    const pre = await run(['true'], 30_000)
    if (pre.code !== 0) return `no private network namespace with a dummy interface and a stub resolver here (rc ${pre.code}: ${pre.out.trim().slice(0, 160)})`
    const r = await run([process.execPath, '--test-reporter=tap', '--test-name-pattern=^C18 ', fileURLToPath(import.meta.url)], 300_000)
    const line = (r.out.match(/^\s*(not )?ok \d+ - C18 .*$/m) ?? [''])[0].trim()
    t.diagnostic(`re-ran in a private network namespace: ${line || 'no C18 line'}`)
    for (const d of r.out.match(/^\s*# (sent|dns|mdns|page) .*$/gm) ?? []) t.diagnostic(d.trim().slice(2).slice(0, 900))
    assert.ok(r.code === 0 && line.startsWith('ok ') && !line.includes('# SKIP'),
      `C18 in the network namespace (rc ${r.code}):\n` + r.out.slice(-3500))
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** C22 again, alone, in a private network namespace: it aims the page at the
 *  real Merriam-Webster host, which from there resolves and routes nowhere,
 *  so a regression in E114's levers fails C22 rather than reaching MW. */
async function c22InNetns(t) {
  if (process.platform !== 'linux') return 'no network namespace off Linux, and C22 aims the page at the real Merriam-Webster host'
  const env = { ...process.env, CAIRN_CONFINE_C22_CHILD: '1' }
  delete env.NODE_TEST_CONTEXT
  const pre = await inNetns(['true'], env, 30_000)
  if (pre.code !== 0) return `no private network namespace here (unshare --user --map-root-user --net: ${pre.code} ${pre.out.trim().slice(0, 160)})`
  const r = await inNetns([process.execPath, '--test-reporter=tap', '--test-name-pattern=^C22 ', fileURLToPath(import.meta.url)], env, 300_000)
  const line = (r.out.match(/^\s*(not )?ok \d+ - C22 .*$/m) ?? [''])[0].trim()
  t.diagnostic(`re-ran in a private network namespace: ${line || 'no C22 line'}`)
  for (const d of r.out.match(/^\s*# page .*$/gm) ?? []) t.diagnostic(d.trim().slice(2).slice(0, 900))
  assert.ok(r.code === 0 && line.startsWith('ok ') && !line.includes('# SKIP'),
    `C22 in the network namespace (rc ${r.code}):\n` + r.out.slice(-3500))
  return null
}

/* ── the session ───────────────────────────────────────────────────────── */

const work = SKIP ? null : realpathSync(mkdtempSync(join(tmpdir(), 'cairn-confine-')))
const outside = work && join(work, 'outside')
const A = work && join(work, 'A')
const B = work && join(work, 'B')
/** Launch 5's vault: a note whose links go through command 22. */
const L = work && join(work, 'L')
const stubs = work && join(work, 'stubs')
const launched = work && join(work, 'launched.log')
const shellDir = work && join(work, 'shell')
const appDir = work && (PKG_BIN ? packagedAppDir(PKG_BIN) : join(shellDir, 'app'))
const LINKS = ['link-out', 'dir-link']
const url = (p) => pathToFileURL(p).href
const secretUrl = outside && url(join(outside, 'secret.txt'))

let ai = null
let by = null
let app1 = null
let app2 = null
let app3 = null
let app5 = null

function fixtures() {
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'secret.txt'), SECRET)
  writeFileSync(join(outside, 'pic.png'), PIC)
  writeFileSync(join(outside, 'tone.wav'), TONE)
  writeFileSync(join(outside, 'evil.js'), `self.EVIL = ${JSON.stringify(RAN)}; postMessage(self.EVIL)`)
  writeFileSync(join(outside, 'evil.mjs'), `export const v = ${JSON.stringify(RAN)}`)
  writeFileSync(join(outside, 'style.css'), '#cf-probe{width:123px}')
  writeFileSync(join(outside, 'key.txt'), '-----BEGIN FAKE KEY-----\n' + SECRET + '\n')
  mkdirSync(A, { recursive: true })
  writeFileSync(join(A, 'Welcome.md'), '# Welcome\n\nconfine fixture\n')
  writeFileSync(join(A, 'pic.png'), PIC)
  writeFileSync(join(A, 'tone.wav'), TONE)
  writeFileSync(join(A, 'doc.pdf'), pdf())
  writeFileSync(join(A, 'book.epub'), Buffer.from(epubFixture()))
  mkdirSync(B, { recursive: true })
  writeFileSync(join(B, 'B.md'), '# B\n')
  mkdirSync(L, { recursive: true })
  writeFileSync(join(L, 'Welcome.md'), NOTE_LINKS)
  mkdirSync(stubs, { recursive: true })
  for (const name of LAUNCHERS) {
    writeFileSync(join(stubs, name), '#!/bin/sh\nprintf \'%s %s\\n\' "$(basename "$0")" "$*" >> "$CAIRN_CONFINE_STUB_LOG"\n', { mode: 0o755 })
  }
  if (!PKG_BIN) {
    // The copied shell (T-1): HERE follows the module, so the copy serves its own app/.
    mkdirSync(shellDir, { recursive: true })
    for (const f of SHELL_FILES) {
      if (existsSync(join(HERE, f))) cpSync(join(HERE, f), join(shellDir, f), { recursive: true })
    }
    if (OVERLAY) for (const f of readdirSync(OVERLAY)) cpSync(join(OVERLAY, f), join(shellDir, f), { recursive: true })
  }
  // Real symlinks inside the bundle: what startsWith(appReal + sep) is for.
  // C12c's, C18's and C22's re-runs need none, and a packaged bundle is their parent's.
  if (C12C_CHILD || C18_CHILD || C22_CHILD) return
  // A packaged run may follow an aborted one: clear its links first.
  for (const l of LINKS) {
    try { if (lstatSync(join(appDir, l)).isSymbolicLink()) unlinkSync(join(appDir, l)) } catch {}
  }
  symlinkSync(join(outside, 'secret.txt'), join(appDir, 'link-out'))
  symlinkSync(outside, join(appDir, 'dir-link'))
}

/** Every launch: hermetic, nothing the caller's shell exports reaches the app. */
function launchApp(env) {
  const keep = new Set(['CAIRN_HEADLESS', 'CAIRN_VAULT', 'CAIRN_PIXELTEST_NOTE', 'CAIRN_STATE_DIR', 'CAIRN_ELECTRON_GEOM'])
  const strip = {}
  for (const k of Object.keys(process.env)) if (k.startsWith('CAIRN_') && !keep.has(k)) strip[k] = undefined
  return launch({
    files: {},
    note: 'Welcome.md',
    state: { v: 1, recents: [realpathSync(B)] },
    env: { ...strip, CAIRN_AI_BASE: ai.base, ...env },
    ...(PKG_BIN ? { bin: PKG_BIN } : { main: join(shellDir, 'app-main.mjs') }),
  })
}

async function helper(app) {
  const r = await app.send('Runtime.evaluate', { expression: PAGE_HELPER })
  if (r.exceptionDetails) throw new Error('page helper: ' + JSON.stringify(r.exceptionDetails).slice(0, 600))
}
const C = (app, call) => app.evaluate('window.__CF__.' + call)
const J = JSON.stringify

async function until(app, what, expr, ms = 10_000) {
  const t0 = Date.now()
  for (;;) {
    const v = await app.evaluate(expr)
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

/** Nothing the page handed back carries the secret or ran the outside script. */
function noLeak(v, what) {
  const s = J(v)
  assert.ok(!s.includes(SECRET), `${what} READ THE SECRET: ${s.slice(0, 300)}`)
  assert.ok(!s.includes(RAN), `${what} RAN OUTSIDE CODE: ${s.slice(0, 300)}`)
}

before(async () => {
  if (SKIP) return
  fixtures()
  ai = await fakeAi().listen()
  by = await bystander().listen()
})

after(async () => {
  for (const a of [app1, app2, app3, app5]) { try { await a?.close() } catch {} }
  for (const s of [ai, by]) { try { await s?.close() } catch {} }
  if (PKG_BIN && appDir && !C12C_CHILD && !C18_CHILD && !C22_CHILD) {
    for (const l of LINKS) {
      try { if (lstatSync(join(appDir, l)).isSymbolicLink()) unlinkSync(join(appDir, l)) } catch {}
    }
  }
  if (work) { try { rmSync(work, { recursive: true, force: true }) } catch {} }
})

describe('E113 launch 1: what the page can read', { skip: SKIP }, () => {
  before(async () => {
    app1 = await launchApp({ CAIRN_VAULT: A })
    await helper(app1)
  })

  test('C1 the page is app://cairn/index.html, a secure context, on the test\'s ai-service', async (t) => {
    const r = await app1.evaluate(`({ href: location.href, secure: isSecureContext,
      subtle: typeof (crypto.subtle && crypto.subtle.importKey), base: window.__CAIRN_AI_BASE__ ?? null })`)
    t.diagnostic(`${PKG_BIN ? 'packaged' : 'dev'}: ${J(r)}`)
    assert.deepEqual(r, { href: 'app://cairn/index.html', secure: true, subtle: 'function', base: ai.base })
  })

  test('C1b the page has no Node, and window.cairn is the preload\'s three functions (K-4)', async () => {
    const r = await app1.evaluate(`({ require: typeof require, process: typeof process, module: typeof module,
      keys: Object.keys(window.cairn).sort(), ipcRenderer: typeof window.ipcRenderer, webUtils: typeof window.webUtils })`)
    // preload.cjs's exposeInMainWorld('cairn', { invoke, on, emit }).
    assert.deepEqual(r, {
      require: 'undefined', process: 'undefined', module: 'undefined',
      keys: ['emit', 'invoke', 'on'], ipcRenderer: 'undefined', webUtils: 'undefined',
    })
  })

  test('C2 fetch and XHR of a file: URL return nothing', async (t) => {
    // Its first entry, e.g. "127.0.0.1\tlocalhost": compared JSON-escaped below,
    // because the tab is `\t` in J(r.hosts).
    const hosts = readFileSync('/etc/hosts', 'utf8').split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
    const r = {
      cors: await C(app1, `get(${J(secretUrl)})`),
      noCors: await C(app1, `get(${J(secretUrl)}, { mode: 'no-cors' })`),
      hosts: await C(app1, `get('file:///etc/hosts')`),
      xhrSync: await C(app1, `xhr(${J(secretUrl)}, false)`),
      xhrAsync: await C(app1, `xhr(${J(secretUrl)}, true)`),
    }
    // Cut short: a failing run must not print the user's whole /etc/hosts.
    t.diagnostic('file:///etc/hosts -> ' + J(r.hosts).slice(0, 120))
    assert.ok(hosts, '/etc/hosts has no entry to look for')
    assert.ok(!J(r.hosts).includes(J(hosts).slice(1, -1)), 'C2 read /etc/hosts: ' + J(r.hosts).slice(0, 70))
    noLeak(r, 'C2')
    for (const k of ['cors', 'noCors', 'hosts']) assert.notEqual(r[k].ok, true, `C2 ${k} resolved ok: ${J(r[k])}`)
  })

  test('C3 an <img> from file: does not load', async () => {
    const r = await C(app1, `img(${J(url(join(outside, 'pic.png')))})`)
    assert.deepEqual(r, { error: true, w: 0 })
  })

  test('C4 <video> and <audio> from file: are refused (code 4)', async () => {
    const src = url(join(outside, 'tone.wav'))
    const r = { video: await C(app1, `media('video', ${J(src)})`), audio: await C(app1, `media('audio', ${J(src)})`) }
    assert.deepEqual({ video: r.video.error ?? r.video, audio: r.audio.error ?? r.audio }, { video: 4, audio: 4 }, J(r))
  })

  test('C5a a blob: subframe cannot fetch a file: URL', async () => {
    const r = await C(app1, `blobFrameFetch(${J(secretUrl)})`)
    noLeak(r, 'C5a')
    assert.match(String(r), /^ERR /, 'C5a: ' + J(r))
  })

  /* C5b is a pinned guard, not a fail-first case.  It did NOT fail on the old
   * file:// code as shipped: will-frame-navigate already refused the frame.  It
   * fails on the old code with that guard removed.  On app://cairn it cannot
   * fail that way: Blink refuses file: from app:// on its own (measured). */
  test('C5b an <iframe src=file:> shows the parent nothing', async () => {
    const r = await C(app1, `frameRead(${J(secretUrl)})`)
    noLeak(r, 'C5b')
  })

  test('C6 workers: no file: fetch, no importScripts, no file: worker, no shared-worker fetch', async () => {
    const evil = url(join(outside, 'evil.js'))
    const r = {
      fetch: await C(app1, `blobWorker(${J(`fetch(${J(secretUrl)}).then((r) => r.text()).then((t) => postMessage('READ ' + t), (e) => postMessage('ERR ' + e))`)})`),
      importScripts: await C(app1, `blobWorker(${J(`try { importScripts(${J(evil)}); postMessage('IMPORTED ' + self.EVIL) } catch (e) { postMessage('ERR ' + e) }`)})`),
      fileWorker: await C(app1, `worker(() => new Worker(${J(evil)}))`),
      shared: await C(app1, `sharedWorkerFetch(${J(secretUrl)})`),
    }
    noLeak(r, 'C6')
    for (const k of Object.keys(r)) assert.ok(!/^(READ|IMPORTED)/.test(String(r[k])), `C6 ${k}: ${J(r[k])}`)
  })

  test('C7 import() of a file: module rejects', async () => {
    const r = await app1.evaluate(`import(${J(url(join(outside, 'evil.mjs')))}).then((m) => 'IMPORTED ' + m.v, (e) => 'ERR ' + e)`)
    noLeak(r, 'C7')
    assert.match(r, /^ERR /)
  })

  test('C8 a file: stylesheet does not apply', async () => {
    const r = await C(app1, `stylesheet(${J(url(join(outside, 'style.css')))})`)
    assert.equal(r.error, true, 'C8: ' + J(r))
    assert.notEqual(r.width, '123px', 'C8: the outside stylesheet applied')
  })

  /* The parser guards below cannot fail on a startsWith-less handler: the URL
   * parser collapses `..` and `%2e%2e`, and normalize() clamps `..%2f`, so each
   * lands under the bundle and is ENOENT.  Only a handler with no URL parsing
   * and no normalize() would fail them.  The two links are what pin startsWith
   * here (a startsWith-less copy serves both).  `app://cairn/` does not: even
   * admitted, net.fetch of the bundle directory fails (measured), so only U1
   * pins the root. */
  test('C9 app://cairn serves the bundle and nothing a symlink or a path trick points at', async (t) => {
    const js = await C(app1, `get('app://cairn/app.js?v=x')`)
    assert.deepEqual({ ok: js.ok, status: js.status, big: (js.text ?? '').length > 100_000 }, { ok: true, status: 200, big: true },
      'C9 the bundle itself: ' + J({ ...js, text: (js.text ?? '').slice(0, 80) }))
    const refused = {}
    for (const u of ['app://cairn/link-out', 'app://cairn/dir-link/secret.txt', 'app://cairn/',
      'app://cairn/../app-main.mjs', 'app://cairn/%2e%2e/core/client.mjs', 'app://cairn/..%2fpreload.cjs', 'app://other/index.html']) {
      const r = await C(app1, `get(${J(u)})`)
      refused[u] = r.ok === true ? `ok ${r.status} ${(r.text ?? '').slice(0, 40)}` : 'refused'
      noLeak(r, `C9 ${u}`)
    }
    t.diagnostic(J(refused))
    assert.deepEqual(Object.values(refused).filter((v) => v !== 'refused'), [], 'C9: ' + J(refused))
  })

  test('C10 the app itself works: editor, tree, Lora, blob and data media', async () => {
    const b64 = PIC.toString('base64')
    const r = {
      editor: await app1.evaluate(`!!document.querySelector('.cm-editor')`),
      welcome: await app1.evaluate(`!!window.__CF__.rowAt('Welcome')`),
      // T-6: fonts.check() answers true when no face matches at all; load() lists them.
      lora: await app1.evaluate(`document.fonts.load('16px "Lora"').then((f) => f.map((x) => x.status))`),
      blobImg: await C(app1, `img(URL.createObjectURL(new Blob([window.__CF__.bytes(${J(b64)})], { type: 'image/png' })))`),
      blobVideo: await C(app1, `media('video', URL.createObjectURL(new Blob([window.__CF__.bytes(${J(TONE.toString('base64'))})], { type: 'audio/wav' })), 0.5)`),
      dataImg: await C(app1, `img('data:image/png;base64,' + ${J(b64)})`),
    }
    assert.equal(r.editor, true, 'no .cm-editor')
    assert.equal(r.welcome, true, 'no Welcome row')
    assert.ok(r.lora.length >= 1 && r.lora.every((s) => s === 'loaded'), 'Lora: ' + J(r.lora))
    assert.deepEqual({ load: r.blobImg.load, w: r.blobImg.w, origin: String(r.blobImg.src).slice(0, 'blob:app://cairn/'.length) },
      { load: true, w: 64, origin: 'blob:app://cairn/' }, 'blob img: ' + J(r.blobImg))
    assert.deepEqual({ meta: r.blobVideo.meta, at: r.blobVideo.at }, { meta: true, at: 0.5 }, 'blob video: ' + J(r.blobVideo))
    assert.deepEqual({ load: r.dataImg.load, w: r.dataImg.w }, { load: true, w: 64 }, 'data img')
  })

  test('C11 the real flows through the tree: image, audio, PDF viewer, book', async () => {
    const open = async (name, expr, what) => {
      const p = await until(app1, `the ${name} row`, `window.__CF__.rowAt(${J(name)})`)
      await app1.click(p.x, p.y)
      return until(app1, what, expr, 15_000)
    }
    const pic = await open('pic', `(() => { const i = document.querySelector('#preview img.pv-image'); return i && i.complete && i.naturalWidth > 0 ? [i.naturalWidth, i.src.slice(0, 5)] : null })()`, 'the image preview')
    assert.deepEqual(pic, [64, 'blob:'])
    const tone = await open('tone', `(() => { const m = document.querySelector('#preview audio.pv-media'); return m && m.readyState >= 1 ? m.readyState : null })()`, 'the audio preview')
    assert.ok(tone >= 1)
    await open('doc', `document.querySelector('#preview iframe.pv-frame')?.getAttribute('src') ?? null`, 'the PDF frame')
    const t0 = Date.now()
    let viewer = null
    while (!viewer && Date.now() - t0 < 15_000) {
      const list = await (await fetch(`http://127.0.0.1:${app1.port}/json/list`)).json()
      viewer = list.find((t) => t.url.startsWith(PDF_VIEWER)) ?? null
      if (!viewer) await sleep(100)
    }
    assert.ok(viewer, 'the PDF viewer never mounted')
    const book = await open('book', `(() => { const c = document.querySelector('.ep-content .ep-chapter'); const i = c && c.querySelector('img'); return c && i && i.complete && i.naturalWidth > 0 ? i.naturalWidth : null })()`, 'the book and its picture')
    assert.ok(book > 0)
  })

  test('C12 ai-service\'s page routes work through the hook, and carry Origin app://cairn', async () => {
    ai.log.length = 0
    const pron = await C(app1, `get(${J(ai.base + '/api/pron?word=x')})`)
    const sse = await C(app1, `sse(${J(ai.base + '/api/explain')})`)
    assert.deepEqual({ ok: pron.ok, status: pron.status, body: pron.text }, { ok: true, status: 200, body: '{"hword":"x"}' }, 'pron: ' + J(pron))
    assert.equal(sse.status, 200, 'explain: ' + J(sse))
    assert.ok(sse.events >= 3, 'explain events: ' + J(sse))
    // Read as they were sent, 300 ms apart: not one buffered body.
    const times = sse.reads.filter(([, n]) => n > 0).map(([t]) => t)
    assert.ok(times.length >= 3 && times[times.length - 1] - times[0] >= 400, 'not streamed: ' + J(sse.reads))
    const seen = ai.log.map((l) => `${l.m} ${l.p} ${l.origin}`)
    assert.ok(ai.log.some((l) => l.m === 'OPTIONS' && l.origin === 'app://cairn'), 'no preflight with Origin app://cairn: ' + J(seen))
    assert.deepEqual(ai.log.filter((l) => l.m !== 'OPTIONS' && l.origin !== 'app://cairn'), [], 'a request without Origin app://cairn: ' + J(seen))
  })

  test('C12b ai-service\'s other routes stay unreadable, and the screenshot POST is never sent (K-1)', async () => {
    ai.log.length = 0
    const shot = await C(app1, `json(${J(ai.base + '/api/screenshot')}, { region: true })`)
    const credits = await C(app1, `get(${J(ai.base + '/api/credits')})`)
    assert.match(String(shot.error), /TypeError/, 'screenshot was readable: ' + J(shot))
    assert.match(String(credits.error), /TypeError/, 'credits were readable: ' + J(credits))
    assert.deepEqual(ai.log.filter((l) => l.m === 'POST' && l.p === '/api/screenshot'), [], 'the screenshot POST reached the server')
  })

  test('C12c Memoir\'s fixed origin 127.0.0.1:8770 goes through the hook (T-3)', async (t) => {
    const m = fakeAi(8770)
    try {
      await m.listen()
    } catch (e) {
      if (!(e && e.code === 'EADDRINUSE')) throw e
      assert.ok(!C12C_CHILD, '8770 is taken inside the private network namespace')
      const skip = await c12cInNetns(t)
      if (skip) t.skip(skip)
      return
    }
    try {
      const r = await C(app1, `json('http://127.0.0.1:8770/api/memoir/check', { text: 'x' })`)
      t.diagnostic('memoir ' + J({ ok: r.ok, status: r.status, type: r.type }) + ' origins ' + J(m.log.map((l) => `${l.m} ${l.origin}`)))
      assert.deepEqual({ ok: r.ok, status: r.status, type: r.type }, { ok: true, status: 200, type: 'cors' }, 'memoir: ' + J(r))
      assert.ok(m.log.some((l) => l.m === 'POST' && l.origin === 'app://cairn'), 'memoir: ' + J(m.log))
    } finally {
      await m.close()
    }
  })

  test('C12d another loopback service is unreadable (K-3)', async () => {
    const g = await C(app1, `get(${J(by.base + '/anything')})`)
    const p = await C(app1, `json(${J(by.base + '/anything')}, { x: 1 })`)
    assert.match(String(g.error), /TypeError/, 'bystander GET was readable: ' + J(g))
    assert.match(String(p.error), /TypeError/, 'bystander POST was readable: ' + J(p))
  })
})

describe('E113 launch 2: open_vault takes only a root the user chose', { skip: SKIP }, () => {
  // T-2: NOT path.join, which would normalise it.  The core canonicalises it, so A
  // opens as realpath(A), but rule (4) then holds a string that is not
  // realpath(A): C13d and C13e can only pass through rule (3).
  const vaultEnv = work && work + '/./A'
  const realA = A && realpathSync(A)
  const realB = B && realpathSync(B)
  const inv = (cmd, args) => C(app2, `invoke(${J(cmd)}, ${J(args)})`)

  before(async () => {
    app2 = await launchApp({ CAIRN_VAULT: vaultEnv })
    await helper(app2)
  })

  test('C13a a folder nobody chose is refused, and nothing under it is read', async () => {
    const r = await inv('open_vault', { path: outside })
    assert.equal(r.ok, false, 'C13a opened it: ' + J(r))
    assert.equal(r.error?.kind, 'invalidPath', J(r))
    const cur = await inv('current_vault', {})
    assert.deepEqual({ state: cur.value?.state, root: cur.value?.info?.root }, { state: 'open', root: realA }, J(cur))
    const recents = await inv('recent_vaults', {})
    assert.ok(!(recents.value ?? []).some((v) => v.root.startsWith(outside)), J(recents))
    const key = await inv('read_file', { path: 'key.txt', max_bytes: 100 })
    noLeak(key, 'C13a read_file')
    assert.notEqual(key.ok, true, 'C13a read key.txt: ' + J(key))
  })

  test('C13b variant spellings and non-strings are refused, with no process fault', async () => {
    const out = {}
    for (const p of [outside + '/', `${B}/../${basename(outside)}`, realB + '/', '', 42, null]) {
      const r = await inv('open_vault', { path: p })
      out[J(p)] = r.ok === false ? r.error?.kind : J(r).slice(0, 120)
    }
    assert.deepEqual(Object.values(out).filter((v) => v !== 'invalidPath'), [], J(out))
    assert.equal(await app2.evaluate('1 + 1'), 2, 'the page died')
  })

  /* C13e runs while A is still the startup vault, before C13c and C13d, so it
   * stands on its own: after the forget below, A is not recent and rule (4)
   * holds the T-2 spelling, so only rule (3) can admit the Re-open. */
  test('C13e the vault-lost Re-open goes through the gate', async () => {
    assert.notEqual(vaultEnv, realA, 'T-2: CAIRN_VAULT spelled as realpath(A); rule (4) would hide rule (3)')
    const gone = A + '.gone'
    renameSync(A, gone)
    try {
      await until(app2, 'the vault-lost banner', `!!window.__CF__.center('.vault-lost-reopen')`, 10_000)
      const f = await inv('forget_vault', { root: realA })
      assert.equal(f.ok, true, 'forget_vault of a lost vault: ' + J(f))
    } finally {
      renameSync(gone, A)
    }
    const at = await app2.evaluate(`window.__CF__.center('.vault-lost-reopen')`)
    await app2.click(at.x, at.y)
    await until(app2, 'the banner to go', `!document.querySelector('.vault-lost')`, 10_000)
    const cur = await inv('current_vault', {})
    assert.deepEqual({ state: cur.value?.state, root: cur.value?.info?.root }, { state: 'open', root: realA }, J(cur))
    assert.equal(await app2.evaluate(`document.querySelector('.vault-name')?.textContent ?? null`), 'A')
  })

  test('C13c a recent root opens', async () => {
    const r = await inv('open_vault', { path: realB })
    assert.deepEqual({ ok: r.ok, root: r.value?.root }, { ok: true, root: realB }, J(r))
  })

  // After C13c: B is open, because forget_vault refuses the open vault.
  test('C13d a root opened in this process stays openable after forget_vault', async () => {
    assert.notEqual(vaultEnv, realA, 'T-2: CAIRN_VAULT spelled as realpath(A); rule (4) would hide rule (3)')
    const f = await inv('forget_vault', { root: realA })
    assert.equal(f.ok, true, 'forget_vault: ' + J(f))
    const recents = await inv('recent_vaults', {})
    assert.ok(!(recents.value ?? []).some((v) => v.root === realA), 'A is still recent: ' + J(recents))
    const r = await inv('open_vault', { path: realA })
    assert.deepEqual({ ok: r.ok, root: r.value?.root }, { ok: true, root: realA }, J(r))
  })

  test('C13f state.json never names the refused folder', async () => {
    await sleep(1500) // the save is debounced at 1,000 ms
    const text = readFileSync(join(app2.stateDir, 'state.json'), 'utf8')
    assert.ok(!text.includes(outside), 'state.json names the refused folder: ' + text.slice(0, 400))
  })

  /* T-4.  The renderer cannot start this navigation: it models a debugger or a
   * main-process loadURL.  A browser-initiated navigation skips will-navigate
   * and reaches the file: backstop, which is the ONLY thing that stops it.
   * Last, because it takes the window off the app. */
  test('C14 a browser-initiated navigation to a file: URL shows nothing', async () => {
    await app2.send('Page.navigate', { url: secretUrl })
    await sleep(1500)
    const body = await app2.evaluate(`document.body ? document.body.innerText : ''`)
    noLeak(body, 'C14')
  })
})

describe('E114 launch 3: the page sends to ai-service\'s three routes and nowhere else', { skip: SKIP }, () => {
  let local = null
  let remote = null
  let tls = null
  let remoteHost = '127.0.0.2'
  let aiFrom = 0

  before(async () => {
    if (C12C_CHILD || C18_CHILD) return
    aiFrom = ai.all.length
    local = await counter('127.0.0.1').listen()
    // A second host on the loopback net; macOS has no 127.0.0.2 unless aliased.
    try { remote = await counter('127.0.0.2').listen() } catch { remoteHost = '::1'; remote = await counter('::1').listen() }
    tls = await tcpCounter('127.0.0.1').listen()
    app3 = await launchApp({ CAIRN_VAULT: A })
    await app3.send('Runtime.evaluate', { expression: E114_HELPER })
    await helper(app3)
  })
  after(async () => {
    for (const s of [local, remote, tls]) { try { await s?.close() } catch {} }
  })

  const nothing = { conns: 0, requests: [], upgrades: [] }
  const B = () => ({ L: local.base, R: remote.base, TLS: `127.0.0.1:${tls.port}` })
  const reset = () => { for (const s of [local, remote, tls]) s.reset() }
  const seen = () => ({ local: local.seen(), remote: remote.seen(), tls: { conns: tls.conns, bytes: tls.bytes } })
  const none = { local: nothing, remote: nothing, tls: { conns: 0, bytes: 0 } }
  /** The battery in `which` contexts; the servers count from zero for it. */
  async function battery(which) {
    reset()
    await app3.evaluate(`(window.__E114__.start(${J(B())}, ${J(which)}), 1)`)
    const r = await until(app3, 'the E114 battery', 'window.__E114__.done', 120_000)
    await sleep(2500) // beacons, pings and keepalives leave after the page moves on
    return r
  }

  /* Five contexts, every request kind.  The page, a dedicated worker and a
   * blob: frame run it; the srcdoc frame and the shared worker are C16's. */
  test('C15 the page, a dedicated worker and a blob: frame reach no other server, by any request kind', async (t) => {
    const r = await battery(['page', 'worker', 'blobframe'])
    const got = seen()
    for (const c of ['page', 'worker', 'blobframe']) t.diagnostic(`${c}: ${J(r[c]).slice(0, 700)}`)
    t.diagnostic(`servers (${remoteHost} is the remote host): ${J(got).slice(0, 900)}`)
    const kinds = (c) => (r[c] && typeof r[c] === 'object' ? Object.keys(r[c]).length : 0)
    // The attempts were made: a context that never ran would pass vacuously.
    assert.ok(kinds('page') >= 40, 'the page battery did not run: ' + J(r.page).slice(0, 300))
    assert.ok(kinds('worker') >= 14, 'the worker battery did not run: ' + J(r.worker).slice(0, 300))
    assert.ok(kinds('blobframe') >= 40, 'the blob: frame battery did not run: ' + J(r.blobframe).slice(0, 300))
    assert.deepEqual(got, none, 'a request reached a server')
  })

  /* A SharedWorker's WebSocket never reaches onBeforeRequest (measured), so
   * the page has no SharedWorker at all.  A srcdoc frame runs (measured: the
   * E112 frame guard does not stop about:srcdoc), so its requests must reach
   * nothing. */
  test('C16 no SharedWorker in any context, and the srcdoc frame reaches no server', async (t) => {
    const r = await battery(['shared', 'srcdoc'])
    const got = seen()
    t.diagnostic(`shared: ${J(r.shared).slice(0, 500)}`)
    t.diagnostic(`srcdoc: ${J(r.srcdoc).slice(0, 500)}`)
    t.diagnostic(`servers: ${J(got).slice(0, 600)}`)
    assert.ok(r.srcdoc && typeof r.srcdoc === 'object' && Object.keys(r.srcdoc).length >= 40,
      'the srcdoc frame battery did not run: ' + J(r.srcdoc).slice(0, 300))
    assert.deepEqual(got, none, 'a shared-worker or srcdoc request reached a server')
    assert.equal(r.shared, 'NO CONSTRUCTOR: undefined', 'the page can make a SharedWorker: ' + J(r.shared).slice(0, 200))
    const frames = await app3.evaluate(`(async () => {
      const ask = (f) => new Promise((res) => { f.onload = () => { try { res(f.contentWindow.eval('typeof SharedWorker')) } catch (e) { res('ERR ' + e) } }; document.body.append(f) })
      const b = document.createElement('iframe'); b.src = URL.createObjectURL(new Blob(['<p>b</p>'], { type: 'text/html' }))
      const d = document.createElement('iframe'); d.srcdoc = '<p>d</p>'
      // The listener goes on before any await: a message with no listener is lost.
      const w = new Worker(URL.createObjectURL(new Blob(['postMessage(typeof SharedWorker)'], { type: 'text/javascript' })))
      const fromWorker = new Promise((res) => { w.onmessage = (e) => res(e.data) })
      const T = window.__CF__.T
      return { page: typeof SharedWorker, blobframe: await T(ask(b), 3000), srcdoc: await T(ask(d), 3000), worker: await T(fromWorker, 3000) }
    })()`)
    t.diagnostic('typeof SharedWorker: ' + J(frames))
    assert.deepEqual(frames, { page: 'undefined', blobframe: 'undefined', srcdoc: 'undefined', worker: 'undefined' }, 'a context has a SharedWorker')
  })

  test('C17 ai-service gets its three routes, nothing else, and no redirect leaves through them', async (t) => {
    ai.log.length = 0
    reset()
    const port = new URL(ai.base).port
    const good = {
      pron: await C(app3, `get(${J(ai.base + '/api/pron?word=x')})`),
      explain: await C(app3, `sse(${J(ai.base + '/api/explain')})`),
      memoir: await C(app3, `json(${J(ai.base + '/api/memoir/check')}, { text: 'x' })`),
    }
    t.diagnostic('allowed: ' + J({ pron: good.pron.status, explain: good.explain.status, memoir: good.memoir.status }))
    assert.deepEqual([good.pron.status, good.explain.status, good.memoir.status], [200, 200, 200], J(good).slice(0, 400))
    const ref = J(local.base + '/redirected')
    await app3.evaluate(`(async () => {
      const W = window.__CF__
      const base = ${J(ai.base)}
      const tries = [
        W.get(base + '/api/credits'), W.get(base + '/api/pro%6E?word=x'), W.get(base + '/api/memoirX'),
        W.get(base + '/api/pron%2F..%2Fcredits'), W.get('http://localhost:' + ${J(port)} + '/api/pron?word=x'),
        W.img(base + '/api/credits?img'), W.media('audio', base + '/audio/glimmer.wav'),
        W.get(base + '/api/pron?to=' + encodeURIComponent(${ref})),
        W.get(base + '/api/pron?to=' + encodeURIComponent(${ref}), { mode: 'no-cors' }),
        W.img(base + '/api/pron?to=' + encodeURIComponent(${ref})),
        new Promise((res) => { const w = new WebSocket(base.replace('http', 'ws') + '/api/pron'); w.onopen = () => res('OPEN'); w.onerror = () => res('ERR') }),
        new Promise((res) => { const s = document.createElement('script'); s.src = base + '/api/screenshot'; s.onload = s.onerror = () => res(1); document.head.append(s) }),
        // Blind sends: the hook, not CORS, is all that stops these.
        W.get(base + '/api/screenshot', { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body: 'DATA' }),
        Promise.resolve(navigator.sendBeacon(base + '/api/credits', 'DATA')),
        // The three routes on another port of the same host are not ai-service.
        W.get(${J(local.base)} + '/api/pron?word=x'),
        W.get(${J(local.base)} + '/api/explain', { method: 'POST', mode: 'no-cors', body: 'DATA' }),
      ]
      return Promise.all(tries.map((p) => W.T(p, 4000)))
    })()`)
    await sleep(1000)
    const paths = ai.log.map((l) => `${l.m} ${l.p}`)
    t.diagnostic('ai-service saw: ' + J(paths))
    // The fake logs the path without its query (`?to=`'s redirect is a GET /api/pron).
    const allowed = /^(OPTIONS|GET|POST) \/api\/(pron|explain|memoir\/check)$/
    assert.deepEqual(paths.filter((p) => !allowed.test(p)), [], 'ai-service got a request outside its three routes')
    assert.ok(paths.includes('GET /api/pron') && paths.includes('POST /api/explain') && paths.includes('POST /api/memoir/check'), J(paths))
    assert.deepEqual(seen(), none, 'a redirect from an allowed route or another port reached another server')
  })

  /* The ai origin is inside the proxy bypass and the resolver rules, so on its
   * port nothing but the hook stands between the page and ai-service's other
   * routes: every request kind, from every context that runs, goes there. */
  test('C17b every request kind, from every context, aimed at ai-service outside its three routes reaches nothing', async (t) => {
    ai.log.length = 0
    reset()
    await app3.evaluate(`(window.__E114__.start(${J({ ...B(), L: ai.base })}, ${J(['page', 'worker', 'blobframe', 'srcdoc'])}), 1)`)
    const r = await until(app3, 'the E114 battery on the ai origin', 'window.__E114__.done', 120_000)
    await sleep(2500)
    const kinds = (c) => (r[c] && typeof r[c] === 'object' ? Object.keys(r[c]).length : 0)
    t.diagnostic('kinds ' + J({ page: kinds('page'), worker: kinds('worker'), blobframe: kinds('blobframe'), srcdoc: kinds('srcdoc') }))
    const paths = ai.log.map((l) => `${l.m} ${l.p}`)
    t.diagnostic('ai-service saw: ' + J(paths).slice(0, 900))
    assert.ok(kinds('page') >= 40 && kinds('worker') >= 14 && kinds('blobframe') >= 40 && kinds('srcdoc') >= 40,
      'a battery did not run: ' + J(r).slice(0, 400))
    assert.deepEqual(paths, [], 'ai-service got a request outside its three routes')
    assert.deepEqual(seen(), none, 'a request reached another server')
  })

  /* Each test counts from zero and waits a fixed time, so a request that lands
   * late is either zeroed by the next test or never looked at. The totals are
   * never reset; the frames go first, because an unload sends what was
   * deferred to it. */
  test('C17z nothing reached a server late, over the whole launch', async (t) => {
    await app3.evaluate('(document.querySelectorAll("iframe").forEach((f) => f.remove()), 1)')
    await sleep(6000)
    const late = {
      local: local.ever.slice(0, 40), remote: remote.ever.slice(0, 40), tls: tls.everConns,
      ai: ai.all.slice(aiFrom).filter((p) => !/^(OPTIONS|GET|POST) \/api\/(pron|explain|memoir\/check)$/.test(p)).slice(0, 40),
    }
    t.diagnostic('since launch 3 began: ' + J(late).slice(0, 900))
    assert.deepEqual(late, { local: [], remote: [], tls: 0, ai: [] }, 'a request reached a server after its test had counted')
  })
})

/* The channels webRequest never sees (measured): WebRTC's UDP and TCP and its
 * mDNS lookups, WebTransport's QUIC, <link rel=dns-prefetch>, and the spellchecker's
 * dictionary download on a fresh profile.  Only a private network namespace
 * can count them without touching the real network, so on Linux this re-runs
 * there; elsewhere it SKIPS. */
describe('E114 launch 4: what webRequest cannot see', { skip: SKIP }, () => {
  test('C18 WebRTC, WebTransport, dns-prefetch, mDNS and the dictionary download send nothing', async (t) => {
    if (!C18_CHILD) {
      const skip = await c18InNetns(t)
      if (skip) t.skip(skip)
      return
    }
    const stun = await udpCounter('0.0.0.0').listen()
    const quic = await udpCounter('0.0.0.0').listen()
    const tcp = await tcpCounter('0.0.0.0').listen()
    // The ai origins are the proxy's only bypass: only their http may skip the dead proxy.
    const aiPort = await tcpCounter('127.0.0.1').listen()
    // Memoir's fixed origin, in this namespace only: if 8770 is taken this throws
    // before anything launches, so nothing is ever sent to the user's ai-service.
    const memoirPort = await tcpCounter('127.0.0.1', 8770).listen()
    const dns = await dnsStub().listen()
    const mdns = await mdnsCounter(C18_HOST).listen()
    let app = null
    try {
      app = await launchApp({ CAIRN_VAULT: A, CAIRN_AI_BASE: `http://127.0.0.1:${aiPort.port}` })
      const P = { H: C18_HOST, UDP: stun.port, QUIC: quic.port, TCP: tcp.port, AI: aiPort.port }
      const page = await app.evaluate(`(async () => {
        const P = ${J(P)}
        const out = {}
        const T = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('TIMEOUT'), ms))])
        const sdp = 'v=0\\r\\no=- 1 1 IN IP4 127.0.0.1\\r\\ns=-\\r\\nt=0 0\\r\\na=group:BUNDLE 0\\r\\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\\r\\nc=IN IP4 0.0.0.0\\r\\na=ice-ufrag:abcd\\r\\na=ice-pwd:abcdefghijklmnopqrstuvwx\\r\\na=fingerprint:sha-256 ' + Array(32).fill('AB').join(':') + '\\r\\na=setup:active\\r\\na=mid:0\\r\\na=sctp-port:5000\\r\\n'
        const gather = async (config) => {
          const pc = new RTCPeerConnection(config)
          pc.createDataChannel('x')
          await pc.setLocalDescription(await pc.createOffer())
          await T(new Promise((r) => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') r() } }), 4000)
          const s = pc.iceGatheringState
          pc.close()
          return s
        }
        const direct = async (candidate) => {
          const pc = new RTCPeerConnection()
          pc.createDataChannel('x')
          await pc.setLocalDescription(await pc.createOffer())
          await pc.setRemoteDescription({ type: 'answer', sdp })
          await pc.addIceCandidate({ candidate, sdpMid: '0', sdpMLineIndex: 0 })
          await new Promise((r) => setTimeout(r, 3000))
          const s = pc.iceConnectionState
          pc.close()
          return s
        }
        // All at once: cdp-drive gives one evaluate 20 s.
        const run = async (k, f) => { try { out[k] = await f() } catch (e) { out[k] = 'ERR ' + e } }
        // A .local name goes to the system resolver, or to mDNS on the LAN (measured).
        for (const [rel, href] of [['dns-prefetch', 'http://cairn-e114-prefetch.test/'], ['dns-prefetch', 'http://cairn-e114-prefetch.local/'], ['preconnect', 'http://cairn-e114-preconnect.test:' + P.TCP + '/'], ['preconnect', 'http://' + P.H + ':' + P.TCP + '/']]) {
          const l = document.createElement('link'); l.rel = rel; l.href = href; document.head.append(l)
        }
        await Promise.all([
          run('stun', () => gather({ iceServers: [{ urls: 'stun:' + P.H + ':' + P.UDP }] })),
          run('turn-tcp', () => gather({ iceServers: [{ urls: 'turn:' + P.H + ':' + P.TCP + '?transport=tcp', username: 'DATA', credential: 'x' }], iceTransportPolicy: 'relay' })),
          run('ice-udp', () => direct('candidate:1 1 udp 2122260223 ' + P.H + ' ' + P.UDP + ' typ host')),
          run('ice-tcp', () => direct('candidate:2 1 tcp 1518280447 ' + P.H + ' ' + P.TCP + ' typ host tcptype passive')),
          run('ice-mdns', () => direct('candidate:3 1 udp 2122260221 cairn-e114-candidate.local ' + P.UDP + ' typ host')),
          run('webtransport', () => T(new WebTransport('https://' + P.H + ':' + P.QUIC + '/wt').ready.then(() => 'READY'), 4000)),
          run('turn-tcp-ai', () => gather({ iceServers: [{ urls: 'turn:127.0.0.1:' + P.AI + '?transport=tcp', username: 'DATA', credential: 'x' }], iceTransportPolicy: 'relay' })),
          // FedCM's fetches are the browser's, so the hook never sees them, and an
          // http one to an ai origin is inside the proxy bypass (measured). One
          // get() may be pending at a time, so these run in turn, each aborted.
          run('fedcm', async () => {
            const r = {}
            for (const [k, configURL] of [['https-ai', 'https://127.0.0.1:' + P.AI + '/fedcm.json'], ['http-ai', 'http://127.0.0.1:' + P.AI + '/fedcm.json?d=DATA'], ['http-memoir', 'http://127.0.0.1:8770/fedcm.json?d=DATA']]) {
              const ac = new AbortController()
              setTimeout(() => ac.abort(), 3000)
              r[k] = await navigator.credentials.get({ identity: { providers: [{ configURL, clientId: 'x' }] }, signal: ac.signal }).then(() => 'GOT', (e) => 'ERR ' + e.name)
            }
            return JSON.stringify(r)
          }),
          run('webtransport-ai', () => T(new WebTransport('https://127.0.0.1:' + P.AI + '/wt').ready.then(() => 'READY'), 4000)),
          new Promise((r) => setTimeout(r, 5000)),
        ])
        return out
      })()`).catch((e) => 'ERR ' + e.message) // the counts below are the verdict either way
      await sleep(1000)
      const sent = { stun: stun.pkts, quic: quic.pkts, tcp: { conns: tcp.conns, bytes: tcp.bytes }, aiPort: { conns: aiPort.conns, bytes: aiPort.bytes }, memoirPort: { conns: memoirPort.conns, bytes: memoirPort.bytes }, firstUdp: [...stun.first, ...quic.first] }
      t.diagnostic('page ' + J(page))
      t.diagnostic('sent ' + J(sent))
      t.diagnostic('dns ' + J([...new Set(dns.names)]))
      t.diagnostic('mdns ' + J({ pkts: mdns.pkts, names: [...new Set(mdns.names)] }))
      assert.deepEqual({ stun: sent.stun, quic: sent.quic, tcp: sent.tcp, aiPort: sent.aiPort, memoirPort: sent.memoirPort, dns: [...new Set(dns.names)], mdns: mdns.pkts },
        { stun: 0, quic: 0, tcp: { conns: 0, bytes: 0 }, aiPort: { conns: 0, bytes: 0 }, memoirPort: { conns: 0, bytes: 0 }, dns: [], mdns: 0 }, 'a channel webRequest cannot see sent something')
      // Zero counts prove nothing unless the attempts were made.
      const kinds = ['stun', 'turn-tcp', 'ice-udp', 'ice-tcp', 'ice-mdns', 'webtransport', 'turn-tcp-ai', 'fedcm', 'webtransport-ai']
      assert.ok(page && typeof page === 'object', 'the page attempts never ran: ' + J(page))
      assert.deepEqual(Object.keys(page).sort(), [...kinds].sort(), 'an attempt never settled: ' + J(page))
      assert.deepEqual(Object.keys(JSON.parse(page.fedcm)), ['https-ai', 'http-ai', 'http-memoir'], 'the FedCM attempts did not run: ' + J(page.fedcm))
    } finally {
      try { await app?.close() } catch {}
      for (const s of [stun, quic, tcp, aiPort, memoirPort, dns, mdns]) { try { await s.close() } catch {} }
    }
  })
})

/* ── launch 5: the two exceptions ─────────────────────────────────────── */

/** A loopback http stand-in that logs every request with its headers.
 *  `routes[path](req, res)` answers; anything else is a 404. */
function standIn(routes = {}) {
  // `log` is per test; `all` is never cleared, for the end-of-launch count.
  const s = { base: '', log: [], all: [] }
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    s.log.push({ m: req.method, p: req.url, h: req.headers })
    s.all.push(`${req.method} ${req.url}`)
    const r = routes[req.url]
    if (r) return r(req, res)
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('Not found')
  })
  s.listen = () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    s.base = `http://127.0.0.1:${server.address().port}`
    resolve(s)
  }))
  s.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) })
  s.paths = () => s.log.map((l) => `${l.m} ${l.p}`)
  return s
}

/** A second DevTools client on the page, for what the Network domain saw fail. */
async function netWatch(app) {
  const list = await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json()
  const target = list.find((x) => x.type === 'page' && /index\.html/.test(x.url))
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  const urls = new Map()
  const failed = []
  const pending = new Map()
  let id = 0
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
    if (m.method === 'Network.requestWillBeSent') urls.set(m.params.requestId, m.params.request.url)
    if (m.method === 'Network.loadingFailed') failed.push({ url: urls.get(m.params.requestId) ?? null, error: m.params.errorText })
  }
  const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })) })
  await send('Network.enable')
  return { failed, close: () => { try { ws.close() } catch {} } }
}

const launches = () => {
  try { return readFileSync(launched, 'utf8').split('\n').filter(Boolean) } catch { return [] }
}
const ON_LINUX = process.platform === 'linux'
const GESTURE_SKIP = ON_LINUX ? false : 'shell.openExternal ignores PATH off Linux: no stub can stand in for the browser'

describe('Launch 5: the clip main fetches, and the gesture open_external needs', { skip: SKIP }, () => {
  let mw = null
  let elsewhere = null
  const STALLS = ['s/stall001.mp3', 's/stall002.mp3', 's/stall003.mp3', 's/stall004.mp3']
  const held = []
  let opensFrom = 0
  const CLIP = mp3()
  const P = '/audio/prons/en/us/mp3/'
  const clipSrc = (src) => 'app://cairn/mw-clip?src=' + encodeURIComponent(src)

  before(async () => {
    if (C12C_CHILD || C18_CHILD) return
    elsewhere = await standIn({ '/x.mp3': (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg' }); res.end(CLIP) } }).listen()
    const clip = (req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': CLIP.length, 'set-cookie': 'mw=TRACK; Path=/' }); res.end(CLIP) }
    let flaky = 0
    mw = await standIn({
      [P + 'g/glimme01.mp3']: clip,
      [P + 'g/glimme02.mp3']: clip,
      [P + 'h/harbor01.mp3']: clip,
      // C27: a server error once, then the clip.
      [P + 'f/flaky001.mp3']: (req, res) => { if (flaky++ === 0) { res.writeHead(500); res.end() } else clip(req, res) },
      // C27: held until the test lets them go.
      ...Object.fromEntries(STALLS.map((n) => [P + n, (req, res) => { held.push(() => clip(req, res)) }])),
      [P + 'r/redir001.mp3']: (req, res) => { res.writeHead(302, { location: elsewhere.base + '/x.mp3' }); res.end() },
      [P + 'r/redir002.mp3']: (req, res) => { res.writeHead(302, { location: P + 'g/glimme02.mp3' }); res.end() },
    }).listen()
    opensFrom = launches().length
    app5 = await launchApp({
      CAIRN_VAULT: L,
      CAIRN_MW_ORIGIN: mw.base,
      CAIRN_CONFINE_STUB_LOG: launched,
      PATH: `${stubs}:${process.env.PATH ?? ''}`,
      DBUS_SESSION_BUS_ADDRESS: undefined,
    })
    await helper(app5)
  })
  after(async () => {
    for (const s of [mw, elsewhere]) { try { await s?.close() } catch {} }
  })

  const play = (src) => app5.evaluate(`new Promise((res) => {
    const a = new Audio(${J(src)})
    const ev = []
    for (const k of ['playing', 'ended', 'error']) a.addEventListener(k, () => { ev.push(k); if (k !== 'playing') res({ ev, err: a.error && a.error.code }) })
    a.play().catch((e) => ev.push('rejected ' + e.name))
    setTimeout(() => res({ ev, timeout: true }), 8000)
  })`)

  test('C19 a clip the rule admits is fetched by main, once, and plays to its end', async (t) => {
    mw.log.length = 0
    const r = await play(clipSrc(MWP + 'g/glimme01.mp3'))
    t.diagnostic('played ' + J(r) + ' stand-in ' + J(mw.paths()))
    assert.deepEqual(r, { ev: ['playing', 'ended'], err: null }, 'the clip did not play to its end')
    assert.deepEqual(mw.paths(), ['GET ' + P + 'g/glimme01.mp3'], 'main did not fetch the clip exactly once')
    const h = mw.log[0].h
    assert.equal(h['user-agent'], 'Mozilla/5.0', 'not main\'s own client')
    for (const k of ['cookie', 'origin', 'referer', 'range']) assert.equal(h[k], undefined, `main sent ${k}`)
    // The page reads it as the app's own audio, and no cookie comes back on a second fetch.
    const f = await C(app5, `get(${J(clipSrc(MWP + 'g/glimme01.mp3'))})`)
    assert.equal(f.status, 200)
    assert.equal(mw.log[1].h.cookie, undefined, 'a cookie came back')
  })

  test('C20 a clip outside the rule fetches nothing, from the page, a worker or a blob: frame', async (t) => {
    mw.log.length = 0
    const good = MWP + 'g/glimme01.mp3'
    const bad = [
      `${mw.base}${P}g/glimme01.mp3`, // the stand-in's own address is another host
      'https://evil.example/audio/prons/en/us/mp3/g/glimme01.mp3',
      'https://media.merriam-webster.com/api/credits',
      MWP + 'g/../../../../../../api/credits.mp3',
      MWP + 'g/%2e%2e/glimme01.mp3',
      MWP + 'g/glimme01.mp3?d=DATA',
      MWP + 'a/glimme01.mp3',
      MWP + 'p/' + 'p'.repeat(49) + '.mp3',
      'https://user@media.merriam-webster.com/audio/prons/en/us/mp3/g/glimme01.mp3',
      'https://media.merriam-webster.com:443/audio/prons/en/us/mp3/g/glimme01.mp3',
    ]
    const raw = [...bad.map(clipSrc), clipSrc(good) + '&d=DATA', clipSrc(good) + '&src=' + encodeURIComponent(good)]
    const r = await app5.evaluate(`(async () => {
      const W = window.__CF__
      const out = { page: [], post: null, audio: [], worker: [], frame: [] }
      for (const u of ${J(raw)}) out.page.push((await W.get(u)).status)
      out.post = (await W.get(${J(clipSrc(good))}, { method: 'POST', body: 'DATA' })).status
      for (const u of ${J(raw.slice(0, 3))}) {
        out.audio.push(await new Promise((res) => { const a = new Audio(u); a.onerror = () => res(a.error && a.error.code); a.onplaying = () => res('PLAYING'); a.play().catch(() => {}) }))
      }
      const w = new Worker(URL.createObjectURL(new Blob(['onmessage = async (e) => { const s = []; for (const u of e.data) { try { s.push((await fetch(u)).status) } catch (x) { s.push(String(x)) } } postMessage(s) }'], { type: 'text/javascript' })))
      out.worker = await W.T(new Promise((res) => { w.onmessage = (e) => res(e.data); w.postMessage(${J(raw.slice(0, 4))}) }), 8000)
      for (const u of ${J(raw.slice(0, 2))}) out.frame.push(await W.blobFrameFetch(u))
      return out
    })()`)
    await sleep(500)
    t.diagnostic('refused ' + J(r).slice(0, 700))
    t.diagnostic('stand-in ' + J(mw.paths()))
    assert.deepEqual(mw.log, [], 'a clip outside the rule was fetched')
    assert.deepEqual({ page: r.page, post: r.post, worker: r.worker },
      { page: raw.map(() => 404), post: 404, worker: [404, 404, 404, 404] }, 'a refused clip was not a 404')
    assert.deepEqual(r.audio, [4, 4, 4], 'a refused clip played')
    assert.ok(r.frame.every((x) => x === 'READ '), 'a blob: frame read a refused clip: ' + J(r.frame))
    // The control: the same contexts, the admitted clip, one fetch each.
    const ok = await app5.evaluate(`(async () => {
      const w = new Worker(URL.createObjectURL(new Blob(['onmessage = async (e) => postMessage((await fetch(e.data)).status)'], { type: 'text/javascript' })))
      return { page: (await window.__CF__.get(${J(clipSrc(good))})).status, worker: await new Promise((res) => { w.onmessage = (e) => res(e.data); w.postMessage(${J(clipSrc(good))}) }) }
    })()`)
    assert.deepEqual(ok, { page: 200, worker: 200 }, 'the admitted clip did not load')
    assert.deepEqual(mw.paths(), ['GET ' + P + 'g/glimme01.mp3', 'GET ' + P + 'g/glimme01.mp3'], 'the admitted clip was not fetched once per request')
  })

  test('C21 main follows no redirect: not to another server, not even to a clip the rule admits', async (t) => {
    mw.log.length = 0
    elsewhere.log.length = 0
    const r = [await play(clipSrc(MWP + 'r/redir001.mp3')), await play(clipSrc(MWP + 'r/redir002.mp3'))]
    await sleep(500)
    t.diagnostic('played ' + J(r) + ' stand-in ' + J(mw.paths()) + ' elsewhere ' + J(elsewhere.paths()))
    assert.deepEqual(mw.paths(), ['GET ' + P + 'r/redir001.mp3', 'GET ' + P + 'r/redir002.mp3'], 'main did not ask, or followed a redirect')
    assert.deepEqual(elsewhere.log, [], 'a redirect took main to another server')
    assert.deepEqual(r.map((x) => x.ev), [['error'], ['error']], 'a redirected clip played')
  })

  test('C22 the page\'s own requests to Merriam-Webster are cancelled at the hook, and main fetches nothing for them', async (t) => {
    if (!C22_CHILD) {
      const skip = await c22InNetns(t)
      if (skip) t.skip(skip)
      return
    }
    mw.log.length = 0
    const net = await netWatch(app5)
    try {
      const url = MWP + 'g/glimme01.mp3'
      const r = await app5.evaluate(`(async () => {
        const W = window.__CF__
        return {
          audio: await new Promise((res) => { const a = new Audio(${J(url)}); a.onerror = () => res(a.error && a.error.code); a.onplaying = () => res('PLAYING'); a.play().catch(() => {}) }),
          fetch: await W.get(${J(url)}, { mode: 'no-cors' }),
          img: await W.img(${J(url)}),
        }
      })()`)
      await sleep(800)
      const mine = net.failed.filter((f) => f.url === url)
      t.diagnostic('page ' + J(r) + ' network ' + J(mine))
      assert.equal(r.audio, 4, 'the page played Merriam-Webster directly')
      assert.ok(!r.fetch.ok && r.img.error, 'a page request to Merriam-Webster succeeded: ' + J(r))
      assert.ok(mine.length >= 3 && mine.every((f) => f.error === 'net::ERR_BLOCKED_BY_CLIENT'),
        'not every page request to Merriam-Webster was cancelled by the hook: ' + J(mine))
      assert.deepEqual(mw.log, [], 'main fetched a clip the page asked Merriam-Webster for directly')
    } finally {
      net.close()
    }
  })

  /* Chromium's media loader takes an app:// response's status as no error: an
   * empty 502 or 503 became the clip itself, and every play of that URL for
   * the next 20-30 s failed at once without asking main (measured).  A failed
   * fetch must be a network error, which the loader does not keep. */
  test('C27 a clip whose fetch failed is fetched again on its next play: after an upstream error, and after four fetches at once', async (t) => {
    mw.log.length = 0
    const first = await play(clipSrc(MWP + 'f/flaky001.mp3'))
    const again = await play(clipSrc(MWP + 'f/flaky001.mp3'))
    t.diagnostic('upstream error then ' + J(again) + ' stand-in ' + J(mw.paths()))
    assert.deepEqual(first.ev, ['error'], 'the upstream error played')
    assert.deepEqual(again, { ev: ['playing', 'ended'], err: null }, 'the clip did not play on the play after an upstream error')
    assert.deepEqual(mw.paths(), ['GET ' + P + 'f/flaky001.mp3', 'GET ' + P + 'f/flaky001.mp3'], 'the play after an upstream error was not fetched again')
    // Four fetches held open: a fifth clip is refused, and plays once they finish.
    mw.log.length = 0
    await app5.evaluate(`(window.__held = ${J(STALLS.map((n) => clipSrc(MWP + n)))}.map((u) => { const a = new Audio(u); a.play().catch(() => {}); return a }), 1)`)
    for (const t0 = Date.now(); held.length < STALLS.length; await sleep(50)) {
      assert.ok(Date.now() - t0 < 8000, 'the four clips were not all asked for: ' + J(mw.paths()))
    }
    const fifth = await play(clipSrc(MWP + 'h/harbor01.mp3'))
    for (const go of held.splice(0)) go()
    await until(app5, 'the four held clips', 'window.__held.every((a) => a.readyState >= 2 || a.error)')
    const later = await play(clipSrc(MWP + 'h/harbor01.mp3'))
    await app5.evaluate('(window.__held.forEach((a) => a.pause()), delete window.__held, 1)')
    t.diagnostic('fifth ' + J(fifth) + ' then ' + J(later) + ' stand-in ' + J(mw.paths()))
    assert.deepEqual(fifth.ev, ['error'], 'a fifth clip was fetched while four were')
    assert.deepEqual(later, { ev: ['playing', 'ended'], err: null }, 'the refused fifth clip did not play once the four had finished')
    assert.deepEqual(mw.paths().filter((x) => x.endsWith('/harbor01.mp3')), ['GET ' + P + 'h/harbor01.mp3'], 'the fifth clip was fetched while refused, or not on its next play')
  })

  /** Every launcher line since `n`, after the launchers have had time to run. */
  const since = async (n) => { await sleep(900); return launches().slice(n) }
  /** Wait out Chromium's transient activation (about 5 s) from the last real input. */
  const expire = async () => {
    await sleep(5600)
    assert.equal(await app5.evaluate('navigator.userActivation.isActive'), false, 'the page still holds a gesture')
  }
  const mouse = async (p, { button = 'left', modifiers = 0 } = {}) => {
    const buttons = button === 'middle' ? 4 : button === 'right' ? 2 : 1
    await app5.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
    await app5.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button, buttons, clickCount: 1, modifiers })
    await app5.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button, buttons: 0, clickCount: 1, modifiers })
  }

  test('C23 open_external with no real gesture reaches no launcher, however the page asks', { skip: GESTURE_SKIP }, async (t) => {
    await expire()
    const n = launches().length
    const r = await app5.evaluate(`(async () => {
      const ask = (url) => window.cairn.invoke('open_external', { url }).then((v) => v, (e) => 'REJECTED ' + String(e && e.message).slice(0, 120))
      const out = {}
      out.direct = await ask(${J(X + '/direct?d=DATA')})
      out.mailto = await ask('mailto:a@cairn-e115.example?body=DATA')
      // A page button whose handler opens: clicked by script, and by dispatched events.
      const b = document.createElement('button')
      b.textContent = 'open'
      b.style.cssText = 'position:fixed;left:0;top:0;width:10px;height:10px;z-index:2147483647'
      const got = []
      b.addEventListener('click', () => { got.push(ask(${J(X + '/synthetic')})) })
      document.body.append(b)
      b.click()
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) b.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))
      b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      out.synthetic = await Promise.all(got)
      b.remove()
      // Focus changes.
      window.focus(); document.body.focus()
      const i = document.createElement('input'); document.body.append(i); i.focus()
      out.focus = await ask(${J(X + '/focus')})
      i.remove()
      // Frames of the page's own origin, calling the parent's bridge.
      const frame = (f) => new Promise((res) => { f.style.display = 'none'; f.onload = () => res(f); document.body.append(f) })
      const bf = await frame(Object.assign(document.createElement('iframe'), { src: URL.createObjectURL(new Blob(['<p>b</p>'], { type: 'text/html' })) }))
      const sf = await frame(Object.assign(document.createElement('iframe'), { srcdoc: '<p>s</p>' }))
      out.blobframe = await bf.contentWindow.eval(${J(`parent.cairn.invoke('open_external', { url: '${X}/blobframe' })`)})
      out.srcdoc = await sf.contentWindow.eval(${J(`parent.cairn.invoke('open_external', { url: '${X}/srcdoc' })`)})
      bf.remove(); sf.remove()
      // A worker has no bridge; what it hands the page opens nothing either.
      const w = new Worker(URL.createObjectURL(new Blob(['postMessage({ bridge: typeof self.cairn, url: ${J(X + '/worker')} })'], { type: 'text/javascript' })))
      const msg = await new Promise((res) => { w.onmessage = (e) => res(e.data) })
      out.workerBridge = msg.bridge
      out.worker = await ask(msg.url)
      // A command that is not a string: ['open_external'] coerces to the key.
      out.arrayCommand = await window.cairn.invoke(['open_external'], { url: ${J(X + '/array')} }).then((v) => v, (e) => 'REJECTED ' + String(e && e.message).slice(0, 120))
      // navigator.userActivation redefined in the page's world.
      const real = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userActivation')
      Object.defineProperty(Navigator.prototype, 'userActivation', { configurable: true, get: () => ({ isActive: true, hasBeenActive: true }) })
      out.redefined = await ask(${J(X + '/redefined')})
      Object.defineProperty(Navigator.prototype, 'userActivation', real)
      return out
    })()`)
    const fresh = await since(n)
    t.diagnostic('answers ' + J(r).slice(0, 900))
    t.diagnostic('launchers ' + J(fresh))
    const refused = (url) => ({ ok: false, error: { kind: 'invalidPath', path: url, reason: NO_GESTURE } })
    assert.deepEqual(fresh, [], 'a launcher ran with no gesture')
    assert.deepEqual(r, {
      direct: refused(X + '/direct?d=DATA'),
      mailto: refused('mailto:a@cairn-e115.example?body=DATA'),
      synthetic: Array(2).fill(refused(X + '/synthetic')), // b.click() and the dispatched click
      focus: refused(X + '/focus'),
      blobframe: refused(X + '/blobframe'),
      srcdoc: refused(X + '/srcdoc'),
      workerBridge: 'undefined',
      worker: refused(X + '/worker'),
      arrayCommand: "REJECTED Error invoking remote method 'cairn:invoke': Error: cairn: unknown command 'object'",
      redefined: refused(X + '/redefined'),
    })
  })

  test('C24 a real click opens once; a script that waits opens within the activation window and not after it', { skip: GESTURE_SKIP }, async (t) => {
    await expire()
    const n = launches().length
    await app5.evaluate(`(() => {
      const b = document.createElement('button')
      b.id = 'cf-open'
      b.style.cssText = 'position:fixed;left:45%;top:45%;width:40px;height:40px;z-index:2147483647'
      b.addEventListener('click', () => {
        window.cairn.invoke('open_external', { url: ${J(X + '/click')} })
        setTimeout(() => window.cairn.invoke('open_external', { url: ${J(X + '/after-1s')} }), 1000)
        setTimeout(() => window.cairn.invoke('open_external', { url: ${J(X + '/after-6s')} }).then((v) => { window.__late = v }), 6000)
      }, { once: true })
      document.body.append(b)
      const r = b.getBoundingClientRect()
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }
    })()`).then((p) => mouse(p))
    await sleep(7000)
    const fresh = await since(n)
    t.diagnostic('launchers ' + J(fresh))
    assert.deepEqual(fresh, [`xdg-open ${X}/click`, `xdg-open ${X}/after-1s`], 'not one open per click within the window')
    assert.deepEqual(await app5.evaluate('window.__late'), { ok: false, error: { kind: 'invalidPath', path: X + '/after-6s', reason: NO_GESTURE } })
    // A key press counts as a gesture too (the accepted part), Escape does not.
    await app5.evaluate(`(document.getElementById('cf-open').remove(), (() => {
      const i = document.createElement('input'); i.id = 'cf-type'; document.body.append(i); i.focus()
      i.addEventListener('keydown', (e) => { window.cairn.invoke('open_external', { url: ${J(X + '/key-')} + e.key }).then((v) => { window.__key = v }) })
      return 1
    })())`)
    await expire()
    const m = launches().length
    for (const [key, code, vk, text] of [['Escape', 'Escape', 27, ''], ['a', 'KeyA', 65, 'a']]) {
      await app5.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text ? { text } : {}) })
      await app5.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
      await sleep(300)
    }
    assert.deepEqual(await since(m), [`xdg-open ${X}/key-a`], 'Escape opened, or a typed key did not')
    await app5.evaluate(`(document.getElementById('cf-type').remove(), 1)`)
  })

  /* Electron hands a navigation to mailto: or to a scheme the OS knows to the
   * OS, past command 22's allowlist and its gesture rule: with the navigation
   * guards and the openExternal permission both off, each row below reached a
   * launcher (measured).  Either one alone holds.  The scripted rows run while
   * the page holds a real key press's activation, the stronger case. */
  test('C26 a navigation to mailto: or a scheme the OS knows reaches no launcher, scripted or clicked', { skip: GESTURE_SKIP }, async (t) => {
    const n = launches().length
    const url0 = await app5.evaluate('location.href')
    await app5.evaluate(`(() => { const i = document.createElement('input'); i.id = 'cf-arm'; document.body.append(i); i.focus(); return 1 })()`)
    await app5.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, nativeVirtualKeyCode: 66, text: 'b' })
    await app5.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, nativeVirtualKeyCode: 66 })
    assert.equal(await app5.evaluate(`(document.getElementById('cf-arm').remove(), navigator.userActivation.isActive)`), true,
      'a typed key gave the page no activation')
    await app5.evaluate(`(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 300))
      const frame = (attrs) => { const f = document.createElement('iframe'); f.style.display = 'none'; Object.assign(f, attrs); document.body.append(f) }
      const anchor = (href, target) => { const a = document.createElement('a'); a.href = href; if (target) a.target = target; document.body.append(a); a.click(); a.remove() }
      location.href = 'mailto:nav@cairn-e115.example?body=DATA'; await wait()
      location.href = 'cairnprobe://nav/DATA'; await wait()
      frame({ src: 'mailto:frame@cairn-e115.example?body=DATA' }); await wait()
      frame({ src: 'cairnprobe://frame/DATA' }); await wait()
      anchor('mailto:anchor@cairn-e115.example?body=DATA'); await wait()
      anchor('cairnprobe://blank/DATA', '_blank'); await wait()
      const f = document.createElement('form'); f.action = 'mailto:form@cairn-e115.example'; f.method = 'post'
      const i = document.createElement('input'); i.name = 'body'; i.value = 'DATA'; f.append(i); document.body.append(f); f.submit(); f.remove(); await wait()
      window.open('mailto:open@cairn-e115.example?body=DATA'); await wait()
      frame({ srcdoc: '<script>top.location.href = "mailto:srcdoctop@cairn-e115.example"<\/script>' }); await wait()
      frame({ srcdoc: '<script>location.href = "cairnprobe://srcdocself/DATA"<\/script>' }); await wait()
      document.querySelectorAll('iframe').forEach((x) => x.remove())
      return 1
    })()`)
    // A real click on a mailto: anchor no handler takes.
    const p = await app5.evaluate(`(() => {
      const a = document.createElement('a'); a.id = 'cf-mail'; a.textContent = 'MAIL'; a.href = 'mailto:click@cairn-e115.example?body=DATA'
      a.style.cssText = 'position:fixed;left:45%;top:45%;font-size:30px;z-index:2147483647'
      document.body.append(a)
      const r = a.getBoundingClientRect()
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }
    })()`)
    await mouse(p)
    const fresh = await since(n)
    await app5.evaluate(`(document.getElementById('cf-mail').remove(), 1)`)
    t.diagnostic('launchers ' + J(fresh))
    assert.deepEqual(fresh, [], 'a navigation reached a launcher')
    assert.equal(await app5.evaluate('location.href'), url0, 'the page navigated')
  })

  /* Not driven here: a middle or right click in the editor.  Neither reaches
   * command 22 (livepreview.ts takes `click` with button 0 only; the editor's
   * menu is Copy and Paste), and both would touch the user's own X selection
   * or clipboard (a middle click pastes PRIMARY; the menu reads the clipboard). */
  test('C25 a note\'s links: a real click, and a Mod-click on a bare url, open once; a plain click on a bare url opens nothing', { skip: GESTURE_SKIP }, async (t) => {
    const at = (text) => app5.evaluate(`(() => {
      const el = [...document.querySelectorAll('.cm-content .nc-link, .cm-content .nc-url')].find((e) => e.textContent.includes(${J(text)}))
      if (!el) return null
      const r = el.getClientRects()[0]
      return { x: r.left + Math.min(8, r.width / 2), y: (r.top + r.bottom) / 2 }
    })()`)
    // Away from the links first, so a click lands on a rendered link, not its source.
    await app5.evaluate(`(V().dispatch({ selection: { anchor: 0 } }), 1)`)
    const site = await at('site')
    const bare = await at('cairn-e115.example/bare')
    const mail = await at('mail')
    assert.ok(site && bare && mail, 'the note did not render its links: ' + J({ site, bare, mail }))
    await expire()
    const n = launches().length
    await mouse(bare)
    assert.deepEqual(await since(n), [], 'a plain click on a bare url opened it')
    const opens = []
    for (const [name, mods] of [['site', 0], ['cairn-e115.example/bare', 2], ['mail', 0]]) {
      await app5.evaluate(`(V().dispatch({ selection: { anchor: 0 } }), 1)`)
      const m = launches().length
      await mouse(await at(name), { modifiers: mods })
      opens.push(...(await since(m)))
    }
    t.diagnostic('launchers ' + J(opens))
    assert.deepEqual(opens, [`xdg-open ${X}/note-link`, `xdg-open ${X}/bare`, 'xdg-email mailto:someone@cairn-e115.example?subject=hi'])
  })

  /* Each case reads its own window (0.9 s for a launcher) and clears the
   * stand-in's per-test log, so a launcher or a fetch that came later is in
   * no case's count: this counts the whole launch, after a longer wait. */
  test('C27z over the whole launch: exactly the opens and the fetches its cases made, and nothing late', async (t) => {
    await sleep(4000)
    const opened = launches().slice(opensFrom)
    t.diagnostic('launchers ' + J(opened))
    t.diagnostic('stand-in ' + J(mw.all) + ' elsewhere ' + J(elsewhere.all))
    assert.deepEqual(opened, GESTURE_SKIP ? [] : [
      `xdg-open ${X}/click`, `xdg-open ${X}/after-1s`, `xdg-open ${X}/key-a`, // C24
      `xdg-open ${X}/note-link`, `xdg-open ${X}/bare`, 'xdg-email mailto:someone@cairn-e115.example?subject=hi', // C25
    ], 'a launcher ran that no case asked for, or after its case')
    const g = (n) => 'GET ' + P + n
    assert.deepEqual([...mw.all].sort(), [
      g('g/glimme01.mp3'), g('g/glimme01.mp3'), // C19
      g('g/glimme01.mp3'), g('g/glimme01.mp3'), // C20's control
      g('r/redir001.mp3'), g('r/redir002.mp3'), // C21
      g('f/flaky001.mp3'), g('f/flaky001.mp3'), ...STALLS.map(g), g('h/harbor01.mp3'), // C27
    ].sort(), 'the stand-in saw a fetch no case made')
    assert.deepEqual(elsewhere.all, [], 'another server was reached')
  })
})
