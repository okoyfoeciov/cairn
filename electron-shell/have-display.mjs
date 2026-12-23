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
