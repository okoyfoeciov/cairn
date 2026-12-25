/**
 * electron-shell/have-display.mjs -- "can Electron map a window here?"
 *
 * On macOS there is no display variable to look at, and the answer is always yes.
 * On Linux it needs an X11 or Wayland server.  That arm must stay a real check of
 * the two variables, and not "is this macOS": a Linux box without a screen exists.
 *
 * ONE FILE, because a copy of the Linux check in a suite does not mean "no
 * display" on macOS but "not Linux", and the whole suite skips there while the run
 * is green (CONTRACT §0.22.2 E40).  shell-syntax.test.mjs keeps it the only one.
 */

/** True when Electron can map a real window in this process's environment. */
export const HAVE_DISPLAY =
  process.platform === 'darwin'
    ? true
    : Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)

/** The skip reason, or `false` when a window can be mapped. Shaped to drop
 *  straight into the `SKIP` ternaries these suites already use. */
export const NO_DISPLAY = HAVE_DISPLAY
  ? false
  : 'no DISPLAY or WAYLAND_DISPLAY -- Electron cannot map a window'

/** The environment of a program that shall be on another display than ours, or on none. */
export const onDisplay = (name) => ({ WAYLAND_DISPLAY: name, DISPLAY: undefined })

/** The switches for an offscreen run that is really drawn at `dpr`.  On Wayland an
 *  offscreen page always draws at 1, because there the scale is a window's and it has
 *  none; so on Linux such a run takes the engine's own platform without a screen.
 *  Without a size that screen is 1x1 and the window is cut to it, and without the last switch a capture may fail
 *  while the GPU process gives up (both measured). */
export const offscreenAt = (dpr) => [
  `--force-device-scale-factor=${dpr}`,
  ...(process.platform === 'linux'
    ? ['--ozone-platform=headless', `--ozone-override-screen-size=${Math.ceil(1920 * dpr)},${Math.ceil(1200 * dpr)}`, '--disable-gpu']
    : []),
]
