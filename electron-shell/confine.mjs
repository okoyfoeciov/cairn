/**
 * electron-shell/confine.mjs -- CONTRACT §0.60 E113: what the renderer can read,
 * and §0.61 E114: where it can send (ai-service's three routes, nothing else),
 * with its one exception, the pronunciation clip main fetches (§0.63 E116); and
 * §0.62 E115's gesture rule for open_external.
 *
 * NO `electron` IMPORT, ON PURPOSE: app-main.mjs passes Electron's objects in,
 * so tests/frontend/confine.test.mjs runs every rule here under plain node.
 * electron-shell/confinement.test.mjs runs them in the engine.
 */
import { realpath } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export const APP_SCHEME = 'app'
export const APP_HOST = 'cairn'
export const APP_INDEX = 'app://cairn/index.html'
/** The measured set (§0.60): standard (relative URLs), secure (crypto.subtle, the
    clipboard), supportFetchAPI, stream (media), codeCache (app.js). */
export const APP_PRIVILEGES = Object.freeze({
  standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true,
})

/** The realpath of the bundle file `url` names, or null. Fails closed.
    Chromium's parser has already collapsed `..`, and normalize() clamps a
    decoded `..%2f` at `/`; the startsWith check is for symlinks inside the
    bundle and for the bundle directory itself. */
export async function resolveAppPath(appReal, url) {
  let u
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'app:' || u.host !== APP_HOST) return null
  let rel
  try { rel = decodeURIComponent(u.pathname) } catch { return null }
  if (rel.includes('\0')) return null
  let real
  try { real = await realpath(join(appReal, normalize(rel))) } catch { return null }
  return real.startsWith(appReal + sep) ? real : null
}

/** protocol.handle('app') body. `fetchFile(href, req)` is net.fetch with
    bypassCustomProtocolHandlers; `onDeny(url)` is told about each refusal.
    The realpath'd file is served, never `req.url`. */
export function appHandler(appReal, fetchFile, onDeny = () => {}) {
  return async (req) => {
    const real = await resolveAppPath(appReal, req.url)
    if (real === null) {
      onDeny(req.url)
      return new Response(null, { status: 404 })
    }
    return fetchFile(pathToFileURL(real).href, req)
  }
}

/** protocol.handle('file') body: the backstop. Measured: Blink refuses file: from
    app://cairn before a request exists, so the page never reaches this. What does
    reach it is a BROWSER-initiated navigation (CDP Page.navigate, a main-process
    loadURL): without this handler that one shows the file (measured). */
export const refuseFile = () => new Response(null, { status: 404 })

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** `raw` cut down to its origin when it is http on this machine, else null: the
    one rule for every variable that moves a service, because none of them may
    send anything off the machine. */
export function loopbackOrigin(raw) {
  let u
  try { u = new URL(raw) } catch { return null }
  return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname) ? u.origin : null
}

const AI_DEFAULT = 'http://127.0.0.1:8770'
const AI_BASE_REFUSED = 'http://127.0.0.1:9'

/** §0.56 E109: the ai-service CAIRN_AI_BASE gives the explanation panel, or null
    when it is not set.  The engine suites serve a fake one, so no test reaches a
    billed route; so a value that is refused FAILS CLOSED, on port 9, never on the
    billed default.  Chromium itself refuses a fetch to that port, and the band
    says it cannot reach 127.0.0.1:9. */
export function explainBase(raw) {
  return raw ? loopbackOrigin(raw) ?? AI_BASE_REFUSED : null
}

/** §0.60 E113: the origins the page's ai-service requests go to -- memoir's fixed
    MEMOIR_API (src/memoir.ts) and the explain base (src/main.ts).
    aiPatterns() writes the port of each, so `CAIRN_AI_BASE=http://localhost`
    cannot widen the hook to every localhost port. */
export function aiOrigins(raw) {
  const base = explainBase(raw)
  return base === null ? [AI_DEFAULT] : [AI_DEFAULT, base]
}

/** The ai-service routes the page calls -- src/explain-thread.ts (`/api/pron`,
    `/api/explain`) and src/memoir.ts (`/api/memoir/check`) -- and NO other. A
    route outside this list keeps failing its CORS check, so the page cannot read
    ai-service's other routes (`/api/screenshot`, `/api/ask`, `/api/credits`, …). */
export const AI_ROUTES = Object.freeze(['/api/pron*', '/api/explain*', '/api/memoir/*'])

/** webRequest filter patterns, one per origin x route. THE PORT IS ALWAYS
    WRITTEN: a pattern with no port matches EVERY port (measured), and
    `new URL('http://127.0.0.1:80').origin` drops a default port. */
export function aiPatterns(origins) {
  const out = new Set()
  for (const o of origins) {
    let u
    try { u = new URL(o) } catch { continue }
    if (u.protocol !== 'http:') continue
    const hostPort = `${u.hostname}:${u.port || '80'}`
    for (const r of AI_ROUTES) out.add(`http://${hostPort}${r}`)
  }
  return [...out]
}

/** §0.61 E114: the schemes a request can carry without leaving the machine.
    Measured at the hook: app (the bundle), chrome and chrome-extension (the PDF
    viewer). data: is the harness's focus window; devtools: is DevTools. Every
    other scheme that reaches the hook is cancelled. */
const LOCAL_SCHEMES = new Set(['app:', 'blob:', 'data:', 'file:', 'chrome:', 'chrome-extension:', 'devtools:'])

const portOf = (u) => u.port || '80'

/** §0.61 E114, the onBeforeRequest rule: may this request leave the renderer?
    Yes for a local scheme (file: is then refused by its own handler). Over the
    network, only http to exactly an ai origin's host and port, the port always
    compared (a default port counts as :80, as aiPatterns writes it), on a path
    under AI_ROUTES with the CORS hook's prefix semantics: `/api/pronX` is
    admitted as the hook's `/api/pron*` admits it, `/api/memoirX` is not.
    Stricter than the CORS patterns in two ways, both failing closed: no
    userinfo, and no %-escape in the path, because ai-service routes on the
    DECODED path (`/api/pro%6E` is its `/api/pron`). The URL is the whole input:
    the method and resource type are not needed, and a shared worker's request
    carries no webContentsId (measured), so it is not consulted. */
export function egressAllowed(url, origins) {
  let u
  try { u = new URL(url) } catch { return false }
  if (LOCAL_SCHEMES.has(u.protocol)) return true
  if (u.protocol !== 'http:' || u.username !== '' || u.password !== '') return false
  if (u.pathname.includes('%')) return false
  if (!AI_ROUTES.some((r) => u.pathname.startsWith(r.slice(0, -1)))) return false
  for (const o of origins) {
    let a
    try { a = new URL(o) } catch { continue }
    if (a.protocol === 'http:' && a.hostname === u.hostname && portOf(a) === portOf(u)) return true
  }
  return false
}

/** §0.61 E114: what webRequest never sees -- WebRTC's TCP, WebTransport and the
    spellchecker's dictionary download (measured) -- goes to a proxy that
    is not there. A refused connect to 127.0.0.1:1 ends it on this machine; a
    single fixed proxy never falls back to DIRECT (measured: nothing reached the
    target). `<-loopback>` drops Chromium's implicit loopback bypass, so local
    services are covered too; the ai origins are the only bypass, port written,
    and for http only: unqualified, it let FedCM's https and WebRTC's TCP reach
    the ai port directly (measured). */
export const DEAD_PROXY = 'socks5://127.0.0.1:1'
export function egressProxy(origins) {
  const bypass = ['<-loopback>']
  for (const o of origins) {
    let a
    try { a = new URL(o) } catch { continue }
    if (a.protocol !== 'http:') continue
    const rule = `http://${a.hostname}:${portOf(a)}`
    if (!bypass.includes(rule)) bypass.push(rule)
  }
  return { mode: 'fixed_servers', proxyRules: DEAD_PROXY, proxyBypassRules: bypass.join(',') }
}

/** §0.61 E114: Chromium's --host-resolver-rules. `<link rel=dns-prefetch>`
    resolves any name the page writes, a `.local` one through the system
    resolver, and a WebRTC candidate named `x.local` sends an mDNS query to the
    LAN (all measured). So no name resolves but an ai origin's host, and a
    `.local` one is mapped to 127.0.0.1, because `~NOTFOUND` alone still went
    out as an mDNS query for the literal name "~NOTFOUND" (measured). DoH-only
    DNS with no server missed `.local` and added nothing beside these rules
    (both measured), so it is not used. Rules are first-match. */
export function egressHostRules(origins) {
  const keep = new Set()
  for (const o of origins) {
    let a
    try { a = new URL(o) } catch { continue }
    if (a.protocol === 'http:') keep.add(a.hostname.replace(/^\[(.*)\]$/, '$1'))
  }
  return ['MAP *.local 127.0.0.1', 'MAP * ~NOTFOUND', ...[...keep].map((h) => `EXCLUDE ${h}`)].join(', ')
}

/** §0.61 E114, the levers for the channels the hook cannot see (all measured):
    - a SharedWorker's WebSocket bypasses onBeforeRequest, so the page gets no
      SharedWorker (src/ uses none);
    - WebRTC's UDP ignores the proxy, so it is turned off; its TCP then goes to
      the dead proxy;
    - DNS and mDNS: egressHostRules. */
export const EGRESS_BLINK_OFF = 'SharedWorker'
export const WEBRTC_POLICY = 'disable_non_proxied_udp'

/** §0.61 E114: FedCM's fetches are made by the browser, so the hook never sees
    them, and an http one to an ai origin is inside the proxy bypass: it reached
    ai-service at any path the page chose (measured). The browser feature is
    turned off; the Blink switch alone hides the API but still sent (measured). */
export const EGRESS_FEATURES_OFF = 'FedCm'
/** Nothing to do with the network: it is here because one switch carries every
    feature that is turned off, and a second one would replace the first. A note
    has no layer of its own, so each step of a scroll is drawn anew. When the page
    is busy, with new lines for example, Chromium may hold that drawing back for
    four refreshes to save work, and the note stands still for one or two of them.
    busy-scroll.test.mjs notices when an engine no longer knows the name. */
export const SMOOTH_FEATURES_OFF = 'DeferImplInvalidation'
/** --disable-features with ours added, keeping whatever the command line had. */
export function withFeaturesOff(current) {
  const have = String(current ?? '').split(',').map((f) => f.trim()).filter((f) => f !== '')
  return [...new Set([...have, EGRESS_FEATURES_OFF, SMOOTH_FEATURES_OFF])].join(',')
}

/** onHeadersReceived body for the ai-service origins only. Strips any
    Access-Control-Allow-* the server sent (a duplicate ACAO fails CORS), then
    allows the page; a preflight becomes 204 (ai-service has no OPTIONS route).
    `*` is safe: these fetches carry no credentials. */
export function withCors(details) {
  const h = {}
  for (const [k, v] of Object.entries(details.responseHeaders ?? {})) {
    if (!/^access-control-allow-/i.test(k)) h[k] = v
  }
  h['Access-Control-Allow-Origin'] = ['*']
  h['Access-Control-Allow-Headers'] = ['content-type']
  h['Access-Control-Allow-Methods'] = ['GET, POST']
  return details.method === 'OPTIONS'
    ? { responseHeaders: h, statusLine: 'HTTP/1.1 204 No Content' }
    : { responseHeaders: h }
}

/** §0.60's open_vault rule: an EXACT string the user chose. A string compare
    makes no filesystem call, so a hung mount cannot block it, and a variant
    spelling of a chosen root is refused (fail closed). */
export function createVaultGate({ recentRoots, envVault }) {
  const chosen = new Set()
  const add = (p) => { if (typeof p === 'string' && p !== '') chosen.add(p) }
  add(envVault)
  return {
    notePicked: add,   // a pick_vault result, raw, before it is returned
    noteOpened: add,   // every nc://vault-opened root (canonical) in this process
    async allows(path) {
      if (typeof path !== 'string' || path === '') return false
      if (chosen.has(path)) return true
      try {
        const roots = await recentRoots()
        return Array.isArray(roots) && roots.includes(path)
      } catch {
        return false
      }
    },
  }
}

/* ── §0.63 E116, E114's one exception: the pronunciation clip ─────────────
   The page cannot reach Merriam-Webster.  It plays
   `app://cairn/mw-clip?src=<the clip URL ai-service gave>`; main judges that
   URL (clipSource), fetches the path with Node's own client, not the session
   (whose dead proxy holds every request the page makes), and serves the bytes
   on the app's own origin.  What a crafted address still carries is its file
   name, seen by Merriam-Webster; the rule holds it to MW's own name shape. */

export const MW_ORIGIN = 'https://media.merriam-webster.com'
export const CLIP_ROUTE = '/mw-clip'

/** ai-service's audioURL (internal/mw/mw.go) with the names MW uses: en/us
    (all 169 clip URLs in ai-service's cache), MW's subdirectory rule (bix, gg,
    number for a digit or `_`, else the first letter: all 169 follow it), and a
    name of lowercase letters, digits, `_` and `-` (real ones run 3-13
    characters; 48 leaves room for MW's longest headwords). */
const CLIP_RE = /^https:\/\/media\.merriam-webster\.com\/audio\/prons\/en\/us\/mp3\/(bix|gg|number|[a-z])\/([a-z0-9_][a-z0-9_-]{0,47})\.mp3$/

function mwSubdir(name) {
  if (name.startsWith('bix')) return 'bix'
  if (name.startsWith('gg')) return 'gg'
  return /^[a-z]/.test(name) ? name[0] : 'number'
}

/** The path main may fetch for `src`, or null.  The string is judged exactly
    as given: nothing is decoded or normalised first, so no spelling widens it. */
export function clipPath(src) {
  if (typeof src !== 'string') return null
  const m = CLIP_RE.exec(src)
  if (m === null || mwSubdir(m[2]) !== m[1]) return null
  return src.slice(MW_ORIGIN.length)
}

function clipUrl(url) {
  let u
  try { u = new URL(url) } catch { return null }
  return u.protocol === 'app:' && u.host === APP_HOST && u.pathname === CLIP_ROUTE ? u : null
}

/** Which app:// handler answers: the clip route or the bundle. */
export const isClipRoute = (url) => clipUrl(url) !== null

/** The MW path an `app://cairn/mw-clip?src=…` request names: exactly one
    `src` and no other parameter, or null. */
export function clipSource(url) {
  const u = clipUrl(url)
  if (u === null) return null
  const keys = [...u.searchParams.keys()]
  return keys.length === 1 && keys[0] === 'src' ? clipPath(u.searchParams.get('src')) : null
}

/** Where main fetches clips: Merriam-Webster, or the test seam
    CAIRN_MW_ORIGIN reduced to its origin when it is loopback http (as
    CAIRN_AI_BASE is).  Any other value is null, and then no clip is fetched. */
export function clipOrigin(raw) {
  if (raw === undefined || raw === null || raw === '') return MW_ORIGIN
  return loopbackOrigin(raw)
}

export const CLIP_MAX_BYTES = 1024 * 1024
export const CLIP_TIMEOUT_MS = 10_000
export const CLIP_MAX_INFLIGHT = 4
/** Generic: it names no person, app or version. */
export const CLIP_USER_AGENT = 'Mozilla/5.0'
const CLIP_TYPES = new Set(['audio/mpeg', 'audio/mp3'])

function clipError(why) {
  const e = new Error('clip: ' + why)
  e.why = why
  return e
}

/** GET origin + path with Node's own client: no proxy, no cookie jar, no
    redirect followed (a 3xx fails), identity encoding, an audio type, at most
    maxBytes, all within timeoutMs.  Rejects with `.why`, which names no URL. */
export function fetchClip(origin, path, { timeoutMs = CLIP_TIMEOUT_MS, maxBytes = CLIP_MAX_BYTES } = {}) {
  let target
  try { target = new URL(origin + path) } catch { return Promise.reject(clipError('bad url')) }
  if (target.origin !== origin) return Promise.reject(clipError('bad url'))
  const request = target.protocol === 'https:' ? httpsRequest : target.protocol === 'http:' ? httpRequest : null
  if (request === null) return Promise.reject(clipError('bad url'))
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const req = request(target, {
      method: 'GET', agent: false, headers: { 'user-agent': CLIP_USER_AGENT, accept: 'audio/mpeg' },
    }, (res) => {
      if (res.statusCode !== 200) return done(clipError(`status ${res.statusCode}`))
      const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      if (!CLIP_TYPES.has(type)) return done(clipError(`type ${type || 'none'}`))
      // An empty coding list is no coding.
      const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase() || 'identity'
      if (encoding !== 'identity') return done(clipError(`encoding ${encoding}`))
      if (Number(res.headers['content-length']) > maxBytes) return done(clipError('too large'))
      const chunks = []
      let n = 0
      res.on('data', (c) => {
        n += c.length
        if (n > maxBytes) done(clipError('too large'))
        else chunks.push(c)
      })
      res.on('end', () => done(res.complete ? null : clipError('cut off'), Buffer.concat(chunks)))
      res.on('error', () => done(clipError('cut off')))
    })
    function done(err, bytes) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err === null) return resolve(bytes)
      req.destroy()
      reject(err)
    }
    timer = setTimeout(() => done(clipError('timeout')), timeoutMs)
    req.on('error', (e) => done(clipError(e && e.code ? e.code : 'network')))
    req.end()
  })
}

/** fetchClip bound to an origin; a refused origin (null) fetches nothing. */
export function clipFetcher(origin, opts) {
  return (path) => (origin === null ? Promise.reject(clipError('no origin')) : fetchClip(origin, path, opts))
}

/** protocol.handle('app') body for the clip route.  A refusal is an empty 404
    and fetches nothing; at most CLIP_MAX_INFLIGHT fetches run at once and the
    rest are refused (not queued).  The page always gets audio/mpeg, nosniff,
    and none of the upstream's headers.  Neither callback is told the URL.
    A fetch that failed or was turned away is a network error, never a status:
    Chromium's media loader keeps an app:// status response as the clip and
    replays it for 20-30 s without asking again (measured); it retries a
    network error on the next play.  A 404 is the rule's, so it may stay. */
export function clipHandler(fetchPath, { onDeny = () => {}, onFail = () => {} } = {}) {
  let inflight = 0
  return async (req) => {
    const path = req.method === 'GET' ? clipSource(req.url) : null
    if (path === null) {
      onDeny()
      return new Response(null, { status: 404 })
    }
    if (inflight >= CLIP_MAX_INFLIGHT) return Response.error()
    inflight += 1
    try {
      const bytes = await fetchPath(path)
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': 'audio/mpeg', 'content-length': String(bytes.length),
          'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
        },
      })
    } catch (e) {
      onFail(e && e.why ? e.why : 'error')
      return Response.error()
    } finally {
      inflight -= 1
    }
  }
}

/** The app:// handler: the clip route to `serveClip`, everything else to the bundle. */
export function withClips(serveClip, serveBundle) {
  return (req) => (isClipRoute(req.url) ? serveClip(req) : serveBundle(req))
}

/* ── §0.62 E115: open_external needs a real gesture ───────────────────── */

/** An isolated world of main's own: not the page's (0) and not the preload's (999). */
export const GESTURE_WORLD = 1009

/** Does the page that sent IPC event `e` hold transient user activation?
    Chromium grants it for about 5 s after a real mouse press or key press
    (Escape excluded) and never for a dispatched event, `element.click()`, a
    focus change, script, a frame or a worker (all measured).  It is read in
    GESTURE_WORLD, so the page cannot redefine what main sees (measured).
    Only the main frame carries the bridge; anything else fails closed. */
export async function hasUserActivation(e) {
  try {
    const wc = e?.sender
    if (!wc || wc.isDestroyed() || !e.senderFrame || e.senderFrame !== wc.mainFrame) return false
    const active = await wc.executeJavaScriptInIsolatedWorld(GESTURE_WORLD, [{ code: 'navigator.userActivation.isActive' }], false)
    return active === true
  } catch {
    return false
  }
}
