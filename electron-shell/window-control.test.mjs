/**
 * electron-shell/window-control.test.mjs -- §0.5 E7's three window controls,
 * on the Electron shell, end to end.
 *
 * ===========================================================================
 * WHY THIS IS A CHILD PROCESS AND NOT A UNIT TEST
 * ===========================================================================
 * The bug this guards against is NOT a wrong function.  Every function can be
 * correct -- `chrome.ts` wires the buttons, `ipc.ts`'s `emitWindowControl` sends
 * the action -- while the SEAM between the page and the shell is missing:
 * without `__CAIRN_OS__` the cluster stays `display: none`, and without a
 * `window-control` arm in `cairn:emit` the clicks reach nobody.  A unit test on
 * either end PASSES throughout.
 *
 * So the only test that can fail for the right reason is one that crosses
 * every link: a real click on the real button, through `chrome.ts`'s own
 * listener, through contextBridge, through `cairn:emit`, into
 * `handleWindowControl`, out to a real `BrowserWindow`, and back as
 * `nc://window-state` to a renderer subscriber. That needs a real Electron
 * process, so this spawns one and reads its stdout.
 *
 * ===========================================================================
 * THE ASSERTION THAT IS DOING THE REAL WORK, AND THE ONE THAT WAS WRONG FIRST
 * ===========================================================================
 * NO TWO CONSECUTIVE PAYLOADS MAY BE EQUAL. That is exactly the invariant
 * `app-main.mjs`'s `lastMaximized` provides, and nothing else in the app would
 * notice if it were deleted -- the glyph looks identical either way and every
 * individual payload is correct.
 *
 * This started life as `deepEqual(states, [true, false])` -- two events for
 * two clicks -- and that FAILED, for a reason worth recording. The raw stream
 * for one `maximize()` then one `unmaximize()`, measured on Debian/XWayland
 * 2026-09-07 with no dedupe at all, is:
 *
 *   maximize:true  unmaximize:false  maximize:true  resize:true
 *   unmaximize:false  resize:false
 *
 * A single maximize GENUINELY FLAPS true -> false -> true; the compositor
 * reports unmaximized mid-transition. So four events reach the renderer and
 * all four are honest. The dedupe is still doing its job -- it is what drops
 * `resize:true` and `resize:false` -- but it collapses REPEATS, not the flap,
 * and an assertion that expected two events was asserting a fiction about the
 * WM rather than a property of our code. The consecutive-pair check is the
 * property we actually implement, and it fails the moment the dedupe goes.
 *
 * ===========================================================================
 * REQUIREMENTS
 * ===========================================================================
 * A display connection. The window is `CAIRN_HEADLESS=1` -- offscreen and
 * never shown, so nothing reaches the screen and CLAUDE.md §3 is satisfied --
 * but Electron still needs to talk to a compositor to have a window at all.
 * Skipped, not failed, where there is none: a missing display is an absent
 * environment, not a broken seam.
 */

import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BIN, launch, sleep } from './cdp-drive.mjs'
import { NO_DISPLAY } from './have-display.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)

/** Not the SKIP the other suites share: a missing core fails here, loudly. */
const SKIP = !existsSync(BIN)
  ? `electron not installed at ${BIN} -- run npm install`
  : !existsSync(join(HERE, 'app', 'index.html'))
    ? 'electron-shell/app not built -- run node electron-shell/build-app.mjs'
    : NO_DISPLAY

/** Runs the probe once and returns its two reported lines, parsed. */
function runProbe() {
  const stateDir = mkdtempSync(join(tmpdir(), 'cairn-winctl-'))
  const inner = new Promise((resolve, reject) => {
    const child = spawn(BIN, [join(HERE, 'app-main.mjs')], {
      cwd: ROOT,
      env: {
        ...process.env,
        CAIRN_HEADLESS: '1',
        CAIRN_WINCTL_PROBE: '1',
        /* HERMETIC: a test that boots the app must not rewrite the vault, the
           recents or the sizes in the state.json of the person running it. */
        CAIRN_STATE_DIR: stateDir,
        // Not inherited: they would change what the probe is looking at.
        CAIRN_ELECTRON_GEOM: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })

    const kill = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('probe timed out after 60s\nstdout:\n' + out + '\nstderr:\n' + err))
    }, 60_000)

    child.on('error', (e) => { clearTimeout(kill); reject(e) })
    child.on('exit', () => {
      clearTimeout(kill)
      const pick = (tag) => {
        const line = out.split('\n').find((l) => l.startsWith(tag + ' '))
        return line ? JSON.parse(line.slice(tag.length + 1)) : null
      }
      const probe = pick('WINCTL_PROBE')
      if (!probe) {
        reject(new Error('no WINCTL_PROBE line\nstdout:\n' + out + '\nstderr:\n' + err))
        return
      }
      resolve({ probe, closed: pick('WINCTL_CLOSED'), out, err })
    })
  })
  return inner.finally(() => {
    try { rmSync(stateDir, { recursive: true, force: true }) } catch {}
  })
}

let cached = null
const probeOnce = async () => (cached ??= await runProbe())

test('§0.5 E7: the window controls are drawn, and only on Linux', { skip: SKIP }, async () => {
  const { probe } = await probeOnce()
  assert.equal(probe.probeError, undefined, 'renderer probe threw: ' + probe.probeError)

  if (process.platform === 'linux') {
    // The whole point of the `__CAIRN_OS__` injection. Before it, `data-os`
    // was the string "macos" on Debian and the cluster was display:none.
    assert.equal(probe.cairnOs, 'linux', '__CAIRN_OS__ not injected by preload.cjs')
    assert.equal(probe.dataOs, 'linux', 'chrome.ts did not flip data-os')
    assert.equal(probe.controlsVisible, true, '.window-controls present but not visible')
    assert.deepEqual(probe.buttons, [true, true, true], 'a control button is missing')
  } else {
    // macOS: the global absent, data-os stands at "macos", the cluster hidden.
    assert.equal(probe.cairnOs, null, '__CAIRN_OS__ must not be set off Linux')
    assert.equal(probe.dataOs, 'macos')
    assert.equal(probe.controlsVisible, false)
  }
})

test('§0.5 E7: a real click on ⬜ toggles the real window', { skip: SKIP }, async () => {
  const { probe } = await probeOnce()
  assert.equal(probe.maxBefore, false, 'window started maximized; probe cannot read a toggle')
  assert.equal(probe.maxAfter, true, 'first click did not maximize the BrowserWindow')
  assert.equal(probe.maxBack, false, 'second click did not restore it')
})

/* Only a real window has an edge, so this one is not offscreen. */
test('a window that is not maximized ends where its page ends', { skip: SKIP || (process.platform !== 'linux' && 'the border is Linux only') }, async () => {
  const app = await launch({ files: { 'Note.md': 'a note\n' }, note: 'Note.md', env: { CAIRN_HEADLESS: '' } })
  const size = () => app.evaluate('({ w: innerWidth, h: innerHeight, outerW: outerWidth, outerH: outerHeight })')
  try {
    // The window starts maximized, and the page may be ready before it is that wide.
    let was = await size()
    for (let i = 0; i < 50 && was.w <= 1200; i++) { await sleep(100); was = await size() }
    assert.ok(was.w > 1200, `the window never was maximized: ${JSON.stringify(was)}`)
    // The desktop drops a press that comes right after the start (measured), so press until it obeys.
    let now = was
    for (let i = 0; i < 80 && now.w >= was.w; i++) {
      if (i % 10 === 0) await app.evaluate(`document.querySelector('.win-maximize').click()`)
      await sleep(100)
      now = await size()
    }
    assert.ok(now.w < was.w, `the window is still maximized, and so shows no edge: ${JSON.stringify({ was, now })}`)
    assert.deepEqual({ w: now.outerW, h: now.outerH }, { w: now.w, h: now.h },
      'Electron added a band around the window: it takes the clicks beside it, and the edge is not held from inside any more')
  } finally { await app.close() }
})

test('§0.5 E7: nc://window-state reaches the renderer, deduped', { skip: SKIP }, async () => {
  const { probe } = await probeOnce()
  assert.ok(Array.isArray(probe.states), 'no states array')
  const seq = probe.states.map((s) => s.maximized)

  // It reached the renderer at all, and every payload is a real boolean.
  assert.ok(seq.length >= 2, 'expected at least one event per click; got ' + JSON.stringify(seq))
  assert.ok(seq.every((v) => typeof v === 'boolean'), 'a payload was not a boolean: ' + JSON.stringify(seq))

  // THE DEDUPE INVARIANT. See the header: the raw stream carries `maximize:true`
  // immediately followed by `resize:true`, so a consecutive duplicate is
  // exactly what appears the moment `lastMaximized` is removed.
  const dupeAt = seq.findIndex((v, i) => i > 0 && v === seq[i - 1])
  assert.equal(dupeAt, -1, 'consecutive duplicate at index ' + dupeAt + ': ' + JSON.stringify(seq))

  // The last thing the renderer was told must be the truth, because the
  // payload carries STATE and not a transition -- that is the property that
  // lets a dropped event self-heal.
  assert.equal(seq.at(-1), false, 'final published state disagrees with the restored window')

  // The glyph followed the window, which is what the event is for.
  assert.equal(probe.iconAfter, 'win-maximize', 'maximize glyph did not follow the state back')
})

test('§0.5 E7: an unknown action is ignored, never defaulted', { skip: SKIP }, async () => {
  const { probe } = await probeOnce()
  // Guessing `close` when the two ends have drifted is unthinkable. The window
  // must still exist, and must not have silently toggled either.
  assert.equal(probe.unknownActionSurvived, true, "'frobnicate' destroyed the window")
  assert.equal(probe.maxAfterUnknown, false, "'frobnicate' changed the maximize state")
})

test('§0.5 E7: the ✕ closes the window THROUGH the §1.6 handshake', { skip: SKIP }, async () => {
  const { closed } = await probeOnce()
  assert.ok(closed, 'no WINCTL_CLOSED line -- the close arm never reported')

  /* `viaHandshake` is reported from the QUIT CALLBACK, so it means the whole
     path ran and not merely that a window object went away: ✕ -> win.close() -> beginClose -> nc://flush-and-close ->
     the REAL frontend's flushAndClose() -> confirm_close(true) -> state.json
     -> the quit callback -> app.exit(0). A window destroyed by any other route
     reports `false` and fails here, which is exactly the `destroy()` regression
     dl_03/dl_04/dl_28 exist to prevent. */
  assert.equal(
    closed.viaHandshake,
    true,
    'the ✕ did not reach beginClose -- it closed the window some other way'
  )
})

test('a click on a window button leaves the keyboard in the note', { skip: SKIP }, async () => {
  const app = await launch({ files: { 'Note.md': 'first line\n' }, note: 'Note.md' })
  try {
    for (const name of ['minimize', 'maximize', 'close']) {
      const [x, y] = await app.evaluate(`(() => { const r = document.querySelector('.win-${name}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
      const mouse = (type, at) => app.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 })
      await mouse('mousePressed', [x, y])
      await sleep(100)
      // Let go elsewhere, or the window is minimized or closed.
      await mouse('mouseReleased', [x, y + 300])
      assert.equal(await app.evaluate(`document.activeElement.classList.contains('cm-content')`), true, name)
    }
  } finally { await app.close() }
})

test('the wheel seam is GONE, not merely switched off', { skip: SKIP }, () => {
  /* `src/wheel.ts` reproduced CHROMIUM's wheel glide on WebKit, and on this
     shell it was a main-thread JS clone of an animation the compositor already
     runs -- which it SUPPRESSED, by calling preventDefault() on a non-passive
     listener (spike P §5). The preload used to withhold it with
     `__CAIRN_WHEEL__ = false`.

     §8.2 step 10 deleted the module with the engine it was written for, so the
     assertion inverts: the seam must stay gone. It is worth keeping because the
     failure it guards is INVISIBLE -- a re-added JS glide reports a perfect
     120 Hz while the scroll stutters, since the probe measures cadence and is
     structurally blind to distance-per-frame. */
  const src = readFileSync(join(HERE, 'preload.cjs'), 'utf8')
  assert.doesNotMatch(src, /__CAIRN_WHEEL__/, 'the wheel seam is back in the preload')
  assert.ok(
    !existsSync(join(ROOT, 'src', 'wheel.ts')),
    'src/wheel.ts is back; on Chromium it fights the compositor (spike P §5)'
  )
})
