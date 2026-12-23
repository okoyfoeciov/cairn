/**
 * electron-shell/harness/index.mjs -- the test probes: scripts that drive the
 * real app and print what they saw.  A probe reports and exits; the assertions
 * are in its suite.
 *
 * app-main.mjs loads this file only when a harness variable is set, and this
 * file loads only the probes asked for.  The package ships the two that a
 * packaged run needs (shell-files.mjs): the boot probe, which types into a note
 * when CAIRN_TYPE_PROBE is set as well, and gate G9's.  The probes that read the
 * clipboard, secrets or codes stay out.
 *
 * A probe module exports the moments it needs: beforeOpenVault(win),
 * onEmit(event, payload), beforeLoad(ctx), afterLoad(ctx).
 *
 * No `electron` import, so the display-free tests can read the table.
 */

/** In the order they run.  `test` is the suite, or the script, that reads it. */
export const PROBES = [
  { env: 'CAIRN_WINDOW_PROBE', file: 'window.mjs', test: 'electron-shell/lifecycle.test.mjs' },
  { env: 'CAIRN_TOTP_PROBE', file: 'totp.mjs', test: 'electron-shell/totp.test.mjs' },
  { env: 'CAIRN_SECRETS_PROBE', file: 'secrets.mjs', test: 'electron-shell/secrets.test.mjs' },
  { env: 'CAIRN_EMPTY_PROBE', file: 'empty.mjs', test: 'electron-shell/empty-pane.test.mjs' },
  { env: 'CAIRN_MEMOIR_PROBE', file: 'memoir.mjs', test: 'electron-shell/memoir.test.mjs' },
  { env: 'CAIRN_INDENT_PROBE', file: 'indent.mjs', test: 'electron-shell/indent.test.mjs' },
  { env: 'CAIRN_FOLD_PROBE', file: 'fold.mjs', test: 'electron-shell/fold.test.mjs' },
  { env: 'CAIRN_TREE_RING_PROBE', file: 'tree-ring.mjs', test: 'electron-shell/tree-ring.test.mjs' },
  { env: 'CAIRN_LINK_PROBE', file: 'link.mjs', test: 'electron-shell/live-preview.test.mjs' },
  { env: 'CAIRN_MENU_PROBE', file: 'menu.mjs', test: 'electron-shell/menu.test.mjs' },
  { env: 'CAIRN_PIXELTEST', file: 'pixeltest.mjs', test: 'tools/run-g9-electron.sh' },
  { env: 'CAIRN_CAPTURE', file: 'capture.mjs', test: 'electron-shell/pane-paint.test.mjs' },
  { env: 'CAIRN_QUIT_PROBE', file: 'quit.mjs', test: 'electron-shell/lifecycle.test.mjs' },
  { env: 'CAIRN_LP_PROBE', file: 'live-preview.mjs', test: 'electron-shell/live-preview.test.mjs' },
  { env: 'CAIRN_WINCTL_PROBE', file: 'winctl.mjs', test: 'electron-shell/window-control.test.mjs' },
  { env: 'CAIRN_BOOT_PROBE', file: 'boot.mjs', test: 'electron-shell/package.test.mjs' },
]

/** CAIRN_CAPTURE names the picture's path; the others are switches. */
const asked = ({ env }) =>
  env === 'CAIRN_CAPTURE' ? Boolean(process.env[env]) : process.env[env] === '1'

const WINCTL_PROBE = process.env.CAIRN_WINCTL_PROBE === '1'
const QUIT_PROBE = process.env.CAIRN_QUIT_PROBE === '1'
/** Which probe is watching the close, if any.  They drive DIFFERENT gestures, the
 *  ✕ and `app.quit()`, into the SAME handshake (§1.6). */
const CLOSE_TAG = WINCTL_PROBE ? 'WINCTL_CLOSED' : QUIT_PROBE ? 'QUIT_CLOSED' : null
let closeReported = false
/** Called from the QUIT, so the line means the gesture completed THROUGH §1.6
 *  and not merely that a window object went away. */
function reportClose(viaHandshake) {
  if (!CLOSE_TAG || closeReported) return
  closeReported = true
  console.log(CLOSE_TAG + ' ' + JSON.stringify({ viaHandshake }))
}

/** Loads what was asked for.  Rejects, naming the probe, when a file is missing
 *  or does not parse: carrying on would look like a run that is still going. */
export async function loadHarness() {
  const probes = []
  for (const p of PROBES.filter(asked)) {
    try {
      probes.push(await import('./' + p.file))
    } catch (e) {
      throw new Error(`${p.env}: harness/${p.file} did not load: ${e && e.message}`)
    }
  }
  return {
    async beforeOpenVault(win) {
      for (const p of probes) await p.beforeOpenVault?.(win)
    },
    onEmit(event, payload) {
      for (const p of probes) p.onEmit?.(event, payload)
    },
    onQuit: () => reportClose(true),
    beforeLoad(ctx) {
      for (const p of probes) p.beforeLoad?.(ctx)
    },
    /** One only: each of these ends the run. */
    async afterLoad(ctx) {
      await probes.find((p) => p.afterLoad)?.afterLoad({ ...ctx, reportClose })
    },
  }
}
