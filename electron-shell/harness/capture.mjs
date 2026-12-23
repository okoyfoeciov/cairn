import { app } from 'electron'
import { writeFileSync } from 'node:fs'

/* ── GATE G10's CAPTURE (§8.4) ─────────────────────────────────────────
   `CAIRN_CAPTURE=<path>` writes one PNG of the rendered page and exits.
   `CAIRN_CAPTURE_DPR` chooses the scale (default 1); `CAIRN_CAPTURE_EVAL`
   runs JS in the page and reports its value beside the picture.

   THROUGH THE DEVTOOLS PROTOCOL, NOT THROUGH THE COMPOSITOR, and §8.4 says
   why that is the whole reason G10 became possible: CONTRACT §5.11 records
   the macOS pixel diff as STRUCK because `screencapture` is TCC-blocked, so
   no run could take a picture of itself. `Page.captureScreenshot` asks the
   renderer, not the window server, and needs no permission from anybody.

   `Emulation.setDeviceMetricsOverride` with `deviceScaleFactor: 1` is the
   other half, and it is the thing `--force-device-scale-factor=1` could NOT
   do: that switch is a client hint the Wayland compositor overrides through
   `wp_fractional_scale` (§0.19.1, measured three runs per arm). Emulation is
   applied inside the renderer, below the compositor, so a 1.25 desktop can
   still produce a 1x capture -- which the reference is.

   Inert unless asked for, and it REPORTS rather than asserting. */
export async function afterLoad({ win, geometry }) {
  await new Promise((r) => setTimeout(r, Number(process.env.CAIRN_CAPTURE_SETTLE ?? 2000)))
  const dbg = win.webContents.debugger
  const report = { path: process.env.CAIRN_CAPTURE }
  try {
    if (!dbg.isAttached()) dbg.attach('1.3')
    const { width, height } = geometry()
    /* `CAIRN_CAPTURE_DPR` defaults to 1, which is G10's reference scale and
       the only scale this block could take until S0.52 E100. A capture at 1
       CANNOT SEE A DEFECT THAT ONLY EXISTS AT A FRACTIONAL SCALE, and E100's
       is exactly that: Chromium snaps a painted box to whole device pixels,
       so a pane whose left edge is a whole number of device pixels at dpr 1
       has nothing to snap. S0.26.2 E66 met the same wall from the other side
       and forced `--force-device-scale-factor=1.25` on its regression test.
       ~~Emulation is the better lever here~~ -- EMULATION ALONE IS NOT A
       SCALE, measured on macOS 2026-09-13 (CONTRACT S0.53 E104, and the table
       in electron-shell/pane-paint.test.mjs's header). On a dpr-1 host,
       emulating 1.25 sets devicePixelRatio to 1.25 but Chromium does not
       rasterise at that scale: a 1.2px box lays out as 1.1875 (the HOST's
       grid), and `contain: paint` against `none` differs in 0 of 2,892,000 px.
       So a capture at a scale the host does not really have must ALSO launch
       with the real `--force-device-scale-factor`, which pane-paint.test.mjs
       now does. Where the two agree -- G10's dpr-1 captures on a dpr-1 host,
       or 1.25 on a 1.25 desktop -- emulation and the real scale are the same
       thing. Only the upward direction was measured; E37's 1x capture on a
       1.25 desktop was not re-measured. S0.19.1's reason still holds for what
       it measured: on Wayland that switch is a client hint the compositor can
       override, and this is applied inside the renderer, below it. */
    const captureDpr = Number(process.env.CAIRN_CAPTURE_DPR ?? 1)
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: captureDpr,
      mobile: false,
    })
    /* `CAIRN_CAPTURE_EVAL` runs in the page AFTER the scale is applied and
       lands in the report as `eval`. It exists so a pixel assertion can carry
       the LAYOUT numbers it is meant to be checked against, from the same
       frame -- a painted column compared with a layout position measured in a
       different run is a comparison of two runs. */
    if (process.env.CAIRN_CAPTURE_EVAL) {
      report.eval = await win.webContents
        .executeJavaScript(process.env.CAIRN_CAPTURE_EVAL)
        .catch((e) => ({ error: String(e && e.message) }))
    }
    const shot = await dbg.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
    })
    const png = Buffer.from(shot.data, 'base64')
    writeFileSync(process.env.CAIRN_CAPTURE, png)
    Object.assign(report, {
      ok: true,
      bytes: png.length,
      asked: `${width}x${height}`,
      // What the PAGE thinks it is, after the override -- so a capture that
      // silently came out at 1.25x is visible in the report rather than in a
      // diff nobody can explain.
      dpr: await win.webContents.executeJavaScript('window.devicePixelRatio'),
      inner: await win.webContents.executeJavaScript(
        '`${window.innerWidth}x${window.innerHeight}`'
      ),
    })
  } catch (e) {
    Object.assign(report, { ok: false, error: String(e && e.message) })
  }
  console.log('CAPTURE ' + JSON.stringify(report))
  app.exit(report.ok ? 0 : 1)
  return
}
