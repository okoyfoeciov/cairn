import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** electron-shell/, one level up. */
const HERE = dirname(dirname(fileURLToPath(import.meta.url)))
const PIXELTEST = process.env.CAIRN_PIXELTEST === '1'

/* CONTRACT §5.11's probe. Tauri compiles it in (`lib.rs:103`, `include_str!`)
   and injects it with `initialization_script`; the Electron equivalent is an
   `executeJavaScript` from the MAIN process, which -- unlike an inline script
   in the page -- is not subject to the page's CSP.
   Read at startup rather than per-injection so a mid-run edit of the file
   cannot make two injections disagree. */
const PROBE_JS = PIXELTEST
  ? readFileSync(join(HERE, '..', 'tools', 'verify-geometry.js'), 'utf8')
  : null

let probeInjected = false
/**
 * Idempotent, and awaited at the one moment that makes it RACE-FREE: inside
 * `open_vault`, immediately before `nc://vault-opened` goes out. `chrome.ts`'s
 * `runGeometryProbe()` fires on the first rAF AFTER that event, so the probe
 * cannot be missing by the time it looks -- there is no timing assumption left
 * to be wrong about.
 *
 * It is also called on `dom-ready`, which is belt to that braces and costs one
 * assignment. If it somehow still lost, `chrome.ts:751` emits
 * `ok:false, error:'__verifyGeometry missing under --pixeltest'` -- a LOUD red,
 * never a silent green. That asymmetry is the whole design.
 */
async function injectProbe(win) {
  if (!PIXELTEST || probeInjected || !win || win.isDestroyed()) return
  probeInjected = true
  await win.webContents.executeJavaScript(PROBE_JS).catch((e) => {
    console.error('PIXELTEST: probe injection failed:', e && e.message)
    probeInjected = false
  })
}

export { injectProbe as beforeOpenVault }

export function onEmit(event, payload) {
  /* CONTRACT §5.11, "consume it" -- the exact contract `lib.rs:508-515` keeps,
     through the exact frontend path: chrome.ts's `runGeometryProbe()` fires on
     the first rAF after `nc://vault-opened` and hands the report to
     `emitGeometryReport` (ipc.ts:369), which is one `emit('geometry-report')`.
     Print it as ONE JSON line, then exit 0 iff `ok`. THAT EXIT CODE IS GATE G9,
     and no other process needs to understand the event. */
  if (event === 'geometry-report' && PIXELTEST) {
    console.log(JSON.stringify(payload))
    // `ok` already folds fail AND skip (§5.11 errata 2: the field is `skip`,
    // singular, and there is no `skips` alias to read). A missing `ok` is a
    // malformed report and must NOT read as a pass.
    app.exit(payload && payload.ok === true ? 0 : 1)
  }
}

export function beforeLoad({ win }) {
  win.webContents.on('dom-ready', () => { void injectProbe(win) })

  /* THE SAFETY PROPERTY THAT MATTERS MOST HERE.
     Every failure mode of this path -- the frontend never calling
     `open_vault`, `nc://vault-opened` never arriving, `runGeometryProbe`
     returning early, the window failing to map -- is SILENT, and its silence
     looks exactly like a run still in progress. Without this the harness
     either hangs forever or, worse, is killed by a caller that then reports
     whatever exit code the kill produced.
     A gate that cannot reach a verdict must FAIL, and it must say why. */
  const budgetMs = 30000
  setTimeout(() => {
    console.log(JSON.stringify({
      ok: false, rows: 0, checks: 0, pass: 0, fail: 1, skip: 0,
      error: `no geometry-report within ${budgetMs} ms — the probe never reached a verdict`,
      probeInjected,
    }))
    app.exit(1)
  }, budgetMs).unref()
}
