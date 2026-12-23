/**
 * src/globals.d.ts
 * Owner: 07.  Spec: spec-07 §5.2 / CONTRACT.md §6.3.
 */

interface Window {
  /** Set by the preload script under `CAIRN_PIXELTEST=1` ONLY (CONTRACT §5.11).
   *  In a normal launch neither this flag nor tools/verify-geometry.js exists:
   *  the build never bundles the probe. */
  __PIXELTEST__?: boolean
  /** Harness-only, set alongside __PIXELTEST__ by the preload script.  `false`
   *  runs the probe in non-gate mode, which SKIPS the gate-only checks instead of
   *  failing them against a window size the gate was never written for.  Absent (and so
   *  `!== false`) on the contract path. */
  __PIXELTEST_GATE__?: boolean
  /** Installed by tools/verify-geometry.js when, and only when, the probe is
   *  injected.  `.ok` is gate G9: 0 failures AND 0 skips. */
  __verifyGeometry?: (opts?: { gate?: boolean; emit?: 'ipc'; allowSkip?: boolean }) => unknown
  /** §0.5 E7.  Set by the preload script on LINUX ONLY, where it is `'linux'`;
   *  absent everywhere else, including macOS and the unit tests.  chrome.ts's
   *  `applyPlatform()` reads it once at boot and index.html's `data-os="macos"`
   *  stands when it is absent.
   *
   *  It is `process.platform`, not a `navigator.userAgent` sniff, and that is
   *  deliberate: on Linux the window is UNDECORATED, so if the page guessed
   *  wrong it would draw no window controls over a frame that has none either
   *  and the user could not close the app.  A guess is not good enough for
   *  that. */
  __CAIRN_OS__?: 'linux'
  /** §0.7 E9.  The persisted sidebar width in px, set by the preload script: it
   *  has to be in the page BEFORE the first frame, or the sidebar renders at 412
   *  and jumps.
   *
   *  ABSENT under `--pixeltest`, deliberately: gate G9 measures the sidebar at
   *  412 and eight x-coordinates derived from it, and a width the user dragged
   *  to yesterday must not decide whether the gate passes today.
   *
   *  It is NOT trusted as-is. `applyPlatform`'s neighbour clamps it against the
   *  live `innerWidth`, so a width saved on a wide monitor cannot squeeze the
   *  editor to nothing on a narrow one. */
  __CAIRN_SIDEBAR_W__?: number
  /** §0.56 E109.  The persisted height of the reader's explanation panel in CSS
   *  px, handed over by the main process exactly like `__CAIRN_SIDEBAR_W__`
   *  (read from `state.json`'s `explain_h`).  Absent on a first run: the panel
   *  then opens at its 320px default.  Clamped again against the live reader
   *  height before use. */
  __CAIRN_EXPLAIN_H__?: number
  /** §0.56 E109.  An alternative ai-service origin (loopback http only),
   *  passed by the main process from `CAIRN_AI_BASE`.  Exists for the
   *  real-engine suites, which serve a fake ai-service on a free port; absent
   *  in normal use, where the panel talks to `http://127.0.0.1:8770`.  A
   *  refused `CAIRN_AI_BASE` arrives as `http://127.0.0.1:9`, which the engine
   *  will not fetch: it fails closed, never to the billed default. */
  __CAIRN_AI_BASE__?: string
  /** §0.64 E117.  The unsaved text a crashed page left behind, held by the main
   *  process and handed to the page that replaces it.  Absent when there is
   *  none, which is every ordinary launch. */
  __CAIRN_DRAFTS__?: import('./draft').HeldDraft[]
}
