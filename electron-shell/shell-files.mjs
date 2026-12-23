/** Every file of the shell that goes into the package, by its name in
 *  electron-shell/.  The packager copies this list and the tests check it: a
 *  file the shell loads that is missing here starts from a checkout, and the
 *  installed app fails with ERR_MODULE_NOT_FOUND before it can open a window. */
export const SHELL_FILES = [
  'app-main.mjs',
  'commands.mjs',
  'confine.mjs',
  'drafts.mjs',
  'menu.mjs',
  'native.mjs',
  'preload.cjs',
  'window-args.mjs',
  'harness/index.mjs', // the test probes a packaged run uses, and no other
  'harness/boot.mjs',
  'harness/pixeltest.mjs',
  'cairn.node',
  'core', // the TypeScript core: client.mjs and the two files its threads start from
  'app', // the built frontend: index.html (CSS inlined) + app.js
]
