import { app } from 'electron'

/* §1.6: every way out flushes through the SAME function. This is the ⌘Q leg:
   `app.quit()` is what ⌘Q raises on macOS and what a menu Quit raises on either
   platform.  MEASURED, it reaches `win.on('close')` and therefore the handshake,
   so the quit is PREVENTED and the flush runs before anything exits.  It REPORTS
   rather than asserting -- the assertions are the test's. */
export async function afterLoad({ reportClose }) {
  await new Promise((r) => setTimeout(r, 1500))
  app.quit()
  setTimeout(() => {
    // Reached only if the quit never came back through the handshake, which
    // is the failure this reports rather than hangs on.
    reportClose(false)
    app.exit(1)
  }, 6000).unref?.()
  return
}
