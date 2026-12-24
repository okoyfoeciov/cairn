// A HELPER, NOT A TEST — no `.test.` segment, so the glob does not run it.
//
// Fake time.  The page measures every wait with `performance.now()`, which node's
// mock timers leave alone, so it is moved along with them here.

let hours = 0

/** `t.mock.timers.tick()` then moves the timers, `Date` and `performance.now()`.
 *  Each call starts an hour later: the editor remembers when it last sent a copy. */
export function fakeTime(t) {
  const now = 1_700_000_000_000 + ++hours * 3_600_000
  const at = performance.now() + hours * 3_600_000
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now })
  // Bound now: a test may set the clock back, and that must not move this one.
  const date = Date.now.bind(Date)
  t.mock.method(performance, 'now', () => at + date() - now)
}
