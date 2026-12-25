/**
 * electron-shell/hidden-desktop.mjs -- a GNOME session of the test's own, on a
 * screen that does not exist.  For what only a real window has: a scale that
 * changes, and a picture with the desktop behind it.
 *
 * The person who runs the test sees nothing of it, and it touches none of their
 * settings: it has buses, folders and a display of its own.
 */

import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { decodePng } from '../tools/png.mjs'
import { onDisplay } from './have-display.mjs'

const run = promisify(execFile)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const installed = (name) => (process.env.PATH ?? '').split(delimiter).some((dir) => {
  try { accessSync(join(dir, name), constants.X_OK); return true } catch { return false }
})

/** The skip reason, or false. */
export const NO_DESKTOP = process.platform !== 'linux'
  ? 'a hidden desktop needs Linux'
  : ['gnome-shell', 'dbus-daemon', 'gdbus'].filter((name) => !installed(name)).map((name) => `no ${name} to make a hidden desktop with`)[0] ?? false

/** No folder of services, so nothing else is started on these buses. */
const BUS = `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
`
/** Without the feature GNOME offers whole scales only. */
const SETTINGS = `[org/gnome/shell]
welcome-dialog-last-shown-version='99'
[org/gnome/mutter]
experimental-features=['scale-monitor-framebuffer']
`

/** ALWAYS call `close()` (a `finally`).  `env` is for the app that shall be on this desktop. */
export async function hiddenDesktop() {
  const work = mkdtempSync(join(tmpdir(), 'cairn-desk-'))
  const dir = (name) => { const d = join(work, name); mkdirSync(d, { recursive: true, mode: 0o700 }); return d }
  writeFileSync(join(work, 'bus.conf'), BUS)
  const env = {
    HOME: work, XDG_RUNTIME_DIR: dir('run'), XDG_CONFIG_HOME: dir('config'), XDG_DATA_HOME: dir('data'), XDG_CACHE_HOME: dir('cache'),
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(work, 'session')}`, DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${join(work, 'system')}`,
    GSETTINGS_BACKEND: 'keyfile', XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME',
    ...onDisplay('cairn-test'),
  }
  writeFileSync(join(dir('config/glib-2.0/settings'), 'keyfile'), SETTINGS)
  const own = Object.fromEntries(Object.entries({ ...process.env, ...env, ...onDisplay() }).filter(([, v]) => v !== undefined))

  // Each in a group of its own: the shell starts helpers, and they must end with it.
  const started = []
  let said = ''
  const start = (cmd, args) => {
    const child = spawn(cmd, args, { env: own, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { said += d })
    child.on('error', (e) => { said += e.message })
    started.push(child)
  }
  const end = () => { for (const { pid } of started.splice(0)) { try { process.kill(-pid, 'SIGKILL') } catch {} } }
  const clear = () => { try { rmSync(work, { recursive: true, force: true, maxRetries: 5 }) } catch {} }
  // Groups of their own do not hear Ctrl+C: a test that is stopped ends them itself.
  const stopped = () => { end(); clear(); process.exit(130) }
  process.on('exit', end)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stopped)
  const close = async () => {
    end()
    process.off('exit', end)
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, stopped)
    await sleep(100)
    clear()
  }

  const call = async (dest, path, method, ...args) =>
    (await run('gdbus', ['call', '--session', '--dest', dest, '--object-path', path, '--method', method, ...args], { env: own, maxBuffer: 1 << 26 })).stdout
  const shell = (js) => call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell.Eval', js)
  const display = (method, ...args) =>
    call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig.' + method, ...args)

  async function setScale(scale) {
    const state = await display('GetCurrentState')
    const [serial, connector, mode] = [/uint32 (\d+)/, /\(\('([^']+)'/, /'(\d+x\d+@[^']*)'/].map((re) => re.exec(state)[1])
    await display('ApplyMonitorsConfig', serial, '1', `[(0, 0, ${scale.toFixed(6)}, 0, true, [('${connector}', '${mode}', {})])]`, '{}')
  }

  /** The whole screen, as tools/png.mjs reads it. */
  let taken = 0
  async function picture() {
    const file = join(work, `picture-${taken += 1}.png`)
    await call('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot', 'org.gnome.Shell.Screenshot.Screenshot', 'false', 'false', file)
    return decodePng(readFileSync(file))
  }

  try {
    for (const bus of ['session', 'system']) start('dbus-daemon', [`--config-file=${join(work, 'bus.conf')}`, '--nofork', `--address=unix:path=${join(work, bus)}`])
    for (let i = 0; i < 50 && !['session', 'system'].every((bus) => existsSync(join(work, bus))); i++) await sleep(50)
    // `--unsafe-mode` lets a program that is not the shell's own take a picture.
    start('gnome-shell', ['--headless', '--no-x11', '--unsafe-mode', '--wayland-display=cairn-test', '--virtual-monitor', '1920x1080'])
    let up = false
    for (let i = 0; i < 150 && !up; i++) {
      await sleep(100)
      up = await shell('Main.layoutManager._startingUp').then((answer) => /\(true, 'false'\)/.test(answer), () => false)
    }
    if (!up) throw new Error('the hidden desktop did not come up\n' + said.slice(-2000))
    // Its own messages would lie over the window.
    await shell('Main.overview.hide(); Main.messageTray.bannerBlocked = true; for (const s of Main.messageTray.getSources()) s.destroy(); 1')
    await sleep(400)
    return { env, setScale, picture, close }
  } catch (e) {
    await close()
    throw e
  }
}
