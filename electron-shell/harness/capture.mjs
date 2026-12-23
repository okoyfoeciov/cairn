import { app } from 'electron'
import { writeFileSync } from 'node:fs'

/* One picture of the page.  `CAIRN_CAPTURE=<path>` writes a PNG and exits;
   `CAIRN_CAPTURE_DPR` is the scale (default 1); `CAIRN_CAPTURE_EVAL` runs JS in the
   page and reports its value beside the picture.

   Through the DevTools protocol, not the compositor: `Page.captureScreenshot` asks
   the renderer, so macOS needs no screen-recording permission for it, and
   `Emulation.setDeviceMetricsOverride` sets the scale inside the renderer, where a
   Wayland compositor cannot override it. */
export async function afterLoad({ win, size }) {
  await new Promise((r) => setTimeout(r, Number(process.env.CAIRN_CAPTURE_SETTLE ?? 2000)))
  const dbg = win.webContents.debugger
  const report = { path: process.env.CAIRN_CAPTURE }
  try {
    if (!dbg.isAttached()) dbg.attach('1.3')
    const { width, height } = size
    /* A capture at 1 cannot see a defect that only exists at a fractional scale,
       and EMULATION ALONE IS NOT A SCALE (measured, CONTRACT §0.53.5 E104).  On a
       dpr-1 host, emulating 1.25 sets devicePixelRatio but Chromium still
       rasterises on the host's grid.  So a capture at a scale the host does not
       have must ALSO be launched with the real `--force-device-scale-factor`, as
       pane-paint.test.mjs does.  Only the upward direction was measured. */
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
