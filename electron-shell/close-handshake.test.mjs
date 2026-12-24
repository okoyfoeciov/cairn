/**
 * electron-shell/close-handshake.test.mjs -- CONTRACT §7.3 case 2: quit or close
 * with a dirty buffer. docs/DATA-LOSS-VERIFICATION.md cites the tests by their
 * ids, G-b/1 to G-b/6.
 *
 * The core exports `beginClose()` and `confirmClose()`, and the quit is a callback
 * that this file can watch, so the whole handshake runs in a child process in
 * about two seconds, without a window.
 *
 * WHAT IS BEING PROVED:
 *   - the deadline is a real TIMER, not a constant in a source file: this
 *     measures the wall clock;
 *   - `state.json` is on disk BEFORE the process is allowed to go, and by
 *     the flush rather than by the 1,000 ms debounce -- discriminated, not
 *     assumed;
 *   - **a rejecting flush cancels the close and the watchdog does NOT close
 *     anyway.** spec-03 §9.2's unconditional watchdog is STRUCK because "a
 *     watchdog that closes anyway is a silent discard wearing a timeout's
 *     clothes";
 *   - answering disarms the watchdog, so there is no second exit;
 *   - a yes latches, so the ✕ after a confirmed quit goes straight through;
 *   - the deadline is longer while the shell holds text the page has not saved.
 *
 * Run: node --test electron-shell/close-handshake.test.mjs
 * (`electron-shell/core` must be built: node electron-shell/build-core.mjs)
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CHILD = join(HERE, 'close-handshake-child.mjs')

/** CONTRACT §1.6, and `CLOSE_DEADLINE_MS` in core-ts/src/client.ts. */
const DEADLINE_MS = 2000

/**
 * Run one scenario in its own process and return its report plus its stderr.
 *
 * A FRESH PROCESS PER SCENARIO IS LOAD-BEARING: a yes is a process-wide
 * latch with no reset, so the accept path and the watchdog path cannot coexist
 * in one -- and a quit is a fresh process in the real app anyway.
 */
function run(scenario) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CHILD, scenario],
      { cwd: dirname(HERE), timeout: 30_000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`${scenario}: ${err.message}\n${stderr}`))
        const line = stdout.split('\n').find((l) => l.startsWith('RESULT '))
        if (!line) return reject(new Error(`${scenario}: no RESULT line\n${stdout}\n${stderr}`))
        resolve({ r: JSON.parse(line.slice('RESULT '.length)), stderr })
      }
    )
  })
}

/* ALL RUN ONCE, HERE, and the results are shared.
   Not for speed:
   it is what lets G-b/4 compare the reject run against the watchdog run as a
   MUTATION of it, which is the only way to show G-b/2's central assertion can
   fail: a test that has never been made to fail has not been shown to test
   anything. */
const [accept, reject, watchdog, held] = await Promise.all([
  run('accept'),
  run('reject'),
  run('watchdog'),
  run('held'),
])

test('G-b/1: the frontend answers YES — state.json lands before the process goes', async () => {
  const { r } = accept

  assert.equal(r.armed, true, 'the first close must be PREVENTED and the handshake armed')
  assert.deepEqual(
    r.flushEvents,
    [{ deadlineMs: DEADLINE_MS }],
    'exactly one nc://flush-and-close, and it tells the frontend how long it has'
  )
  assert.deepEqual(r.quits, [0], 'one quit, with code 0')

  // §7.6, and this is the pair that makes it discriminate. `save_ui_state` is
  // debounced 1,000 ms; if `state.json` already existed with the sentinel then
  // the debounce wrote it and this test would prove nothing about the flush.
  assert.equal(r.sentinelBefore, false, 'the debounce had NOT written yet')
  assert.equal(r.sentinelAfterQuit, true, 'the flush put §7.6 on disk before the quit')
  assert.ok(
    r.msFromSaveToQuit < 1000,
    `the quit came ${r.msFromSaveToQuit} ms after the save, inside the 1,000 ms debounce`
  )

  // A yes latches: the ✕ that follows a confirmed quit must not re-arm the
  // handshake and hang the second attempt.
  assert.equal(r.secondArm, false, 'a second beginClose after a YES returns false')

  // And the watchdog from the first arm was DISARMED by the answer. The child
  // waited 2,400 ms past it; a broken token would land a second quit here.
  assert.equal(r.quits.length, 1, 'no second exit after the deadline had passed')
})

test('G-b/2: a REJECTING flush cancels the close — and nothing closes anyway', async () => {
  const { r, stderr } = reject

  assert.equal(r.armed, true)
  assert.deepEqual(r.flushEvents[0], { deadlineMs: DEADLINE_MS })

  /* THE ASSERTION THIS GAP EXISTED FOR. The child waited 2,400 ms -- past
     CLOSE_DEADLINE_MS with room -- after answering NO. spec-03 §9.2's
     unconditional watchdog would have exited here, and that is precisely the
     "silent discard wearing a timeout's clothes" B11/B18/M55 struck. */
  assert.equal(r.quitsAfterDeadline, 0, 'a NO must survive the deadline without quitting')
  assert.deepEqual(r.quits, [], 'nothing ever quit')

  // A cancelled close leaves the window usable, so the ✕ has to work again.
  assert.equal(r.secondArm, true, 'the handshake is re-armable after a cancel')

  assert.match(
    stderr,
    /close cancelled by the frontend \(io\)/,
    'the cancel says WHY, and carries the reason the frontend gave'
  )
})

test('G-b/3: the watchdog is a real timer, and it flushes §7.6 before it gives up', async () => {
  const { r, stderr } = watchdog

  assert.equal(r.armed, true)
  assert.deepEqual(r.quits, [0], 'the watchdog closed the app after the deadline')

  /* THE DEADLINE, MEASURED. The window is generous on the upper side, because this
     may be a loaded machine and it is not a benchmark -- but a watchdog that fired
     instantly or never fired at all is what it has to exclude. */
  assert.ok(
    r.msFromArmToQuit >= DEADLINE_MS - 100 && r.msFromArmToQuit <= DEADLINE_MS + 1000,
    `expected the quit ~${DEADLINE_MS} ms after arming, got ${r.msFromArmToQuit} ms`
  )

  /* THE WATCHDOG IS FOR A HUNG DISK, NOT A REFUSED WRITE (§1.6), so what it
     discards is the editor buffer -- but `state.json` it must still write.
     Discriminated by timing: the sentinel was saved 1,500 ms after arming, so
     ITS debounce would land at 2,500 ms, 500 ms AFTER the watchdog fires. The
     file was read INSIDE the quit callback. If the sentinel is there, only
     the flush can have put it there. */
  assert.equal(r.sentinelBeforeIt, false, 'the debounce had not written the sentinel')
  assert.equal(r.sentinelAtQuit, true, 'the flush wrote §7.6 on the way out')

  /* AND IT SAYS WHAT IT IS DISCARDING. A watchdog that exits quietly is
     indistinguishable from a clean quit in a bug report. */
  assert.match(stderr, /did not answer flush-and-close within 2000 ms/)
  assert.match(stderr, /discarding whatever was unflushed/)
})

test('G-b/4: G-b/2 is shown to DISCRIMINATE — the same path with the answer withheld DOES quit', () => {
  /* THE MUTATION IS ALREADY IN THE FILE, and that is the point of running all
     three together. `reject` and `watchdog` arm the identical handshake on the
     identical code path; the ONLY difference between them is whether
     `confirm_close(false, …)` is ever called. Both then wait past the deadline.

     If G-b/2's `quitsAfterDeadline === 0` could not fail, it would be
     unfalsifiable and worth nothing. Here is the arm where it does fail. */
  assert.equal(reject.r.armed, true)
  assert.equal(watchdog.r.armed, true)
  assert.equal(reject.r.quits.length, 0, 'answered NO  -> nothing quit')
  assert.equal(watchdog.r.quits.length, 1, 'answered nothing -> the watchdog quit')

  // And they are distinguished by the answer alone, not by the deadline: both
  // waited past it.
  assert.ok(
    watchdog.r.msFromArmToQuit >= DEADLINE_MS - 100,
    'the arm that quit did so only after the deadline'
  )
})

test('G-b/5: the ✕ is WIRED to the handshake — a cheap guard on top of the executed proof', () => {
  /* `window-control.test.mjs` EXECUTES this: a real click on the real
     `.win-close` drives ✕ -> win.close() -> beginClose ->
     nc://flush-and-close -> the real frontend's flushAndClose() ->
     confirm_close(true) -> state.json -> the quit callback -> app.exit(0), and the
     report comes from the QUIT so it cannot be satisfied by a window merely
     going away. `lifecycle.test.mjs` does the same for `app.quit()`, which is
     what ⌘Q, Ctrl-Q and a menu Quit all raise.

     This test stays as the CHEAP half: it costs no process and it fails the
     instant somebody reintroduces `win.destroy()` on the ✕ path -- the same
     defect class dl_03/dl_04/dl_28 exist to prevent -- without waiting for a
     four-second Electron launch to notice. Belt to those braces, not a
     substitute for them. */
  const read = (p) => readFileSync(join(dirname(HERE), p), 'utf8')

  const main = read('electron-shell/app-main.mjs')
  const closeHandler = /win\.on\('close',[\s\S]{0,400}?\n  \}\)/.exec(main)
  assert.ok(closeHandler, "app-main.mjs must register a win.on('close') handler")
  assert.match(closeHandler[0], /core\.beginClose\(\)/, 'the ✕ arms the handshake')
  assert.match(closeHandler[0], /preventDefault\(\)/, 'and PREVENTS the close while it is armed')

  // The frontend's half has to be reachable, or a YES can never arrive.
  assert.match(read('electron-shell/native.mjs'), /confirm_close:.*core\.confirmClose/)
  assert.match(read('src/ipc.ts'), /export function confirmClose/)
  assert.match(read('src/main.ts'), /onFlushAndClose\(\(\) => \{ void flushAndClose\(\) \}\)/)

  // `destroy()` would skip the event entirely and discard the buffer -- the
  // same defect class dl_03/dl_04/dl_28 exist to prevent.
  assert.doesNotMatch(main, /\bwin\.destroy\(\)/, 'the ✕ path must never call destroy()')
})

test('G-b/6: while the shell holds unsaved text, a page that is slow gets the long limit', () => {
  /* The page may only be busy, and what it has not saved is in the shell's hands: at
     the deadline the close would throw it away. The only difference to G-b/3 is
     `held`. The end still comes, or a page that hangs could never be closed. */
  const { r } = held
  assert.equal(r.armed, true)
  assert.deepEqual(r.quits, [0], 'it does end')
  assert.ok(
    r.msFromArmToQuit >= r.hardCapMs - 100 && r.msFromArmToQuit <= r.hardCapMs + 1000,
    `expected the quit ~${r.hardCapMs} ms after arming, got ${r.msFromArmToQuit} ms`
  )
})
