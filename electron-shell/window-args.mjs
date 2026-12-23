/**
 * electron-shell/window-args.mjs -- what the window is made with: its size, and
 * the values the page needs before it draws.
 *
 * The page's values travel as `additionalArguments`.  A sandboxed preload cannot
 * read a file, and the command table is closed (§1.3), so main reads them out of
 * `state.json` and the preload reads them out of its own `process.argv`.
 *
 * No `electron` import, so tests/frontend/window-args.test.mjs runs it under node.
 */
import { readFileSync } from 'node:fs'
import { explainBase, loopbackOrigin } from './confine.mjs'

/** The window's content size.  A malformed CAIRN_ELECTRON_GEOM is ignored
 *  (CONTRACT §5.11.1). */
export function windowSize(env) {
  const m = /^(\d+)x(\d+)$/.exec(env.CAIRN_ELECTRON_GEOM ?? '')
  if (m) return { width: Number(m[1]), height: Number(m[2]) }
  // §5.11: gate G9's window is 1920x964 INNER, the reference picture's whole
  // content box: that picture has no 1px frame to take off.
  if (env.CAIRN_PIXELTEST === '1') return { width: 1920, height: 964 }
  return { width: 1000, height: 700 }
}

/** The band of the core's prefs.ts (EXPLAIN_H_MIN, EXPLAIN_H_MAX).  Repeated
 *  because this reads the RAW file, before the core has tidied it. */
export const EXPLAIN_H_BAND = [140, 4000]

/** What the user last dragged the sidebar (§0.7 E9) and the explanation panel
 *  (§0.56 E109) to; null where the page keeps its default.  Each value is judged
 *  alone, and a file that is missing or cut short is no error (§7.6). */
export function savedSizes(stateFile) {
  let state = null
  try { state = JSON.parse(readFileSync(stateFile, 'utf8')) } catch {}
  const w = state?.sidebar_w
  const h = state?.explain_h
  return {
    sidebarW: Number.isFinite(w) ? w : null,
    explainH: Number.isFinite(h) && h >= EXPLAIN_H_BAND[0] && h <= EXPLAIN_H_BAND[1] ? h : null,
  }
}

/** `additionalArguments` for the preload.  `aiBase` is CAIRN_AI_BASE as it was
 *  given; `refuse` gets the one line to say when it is not used. */
export function pageArguments({ saved, aiBase, refuse }) {
  const args = []
  if (saved.sidebarW !== null) args.push(`--cairn-sidebar-w=${saved.sidebarW}`)
  if (saved.explainH !== null) args.push(`--cairn-explain-h=${saved.explainH}`)
  const base = explainBase(aiBase)
  if (base !== null) {
    if (loopbackOrigin(aiBase) === null) refuse(`CAIRN_AI_BASE refused: not a loopback http origin; the panel gets ${base}`)
    args.push(`--cairn-ai-base=${base}`)
  }
  return args
}
