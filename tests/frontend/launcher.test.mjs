// tools/launcher.sh, the installed /usr/bin/cairn, run on made-up computers.
// Whatever the computer looks like, the app starts, with its arguments and with
// nothing on stderr.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test as nodeTest } from 'node:test'

const SKIP = process.platform === 'linux' ? false : 'the start script is for Linux only'
const test = (name, f) => nodeTest(name, { skip: SKIP }, f)

const scratch = mkdtempSync(join(tmpdir(), 'cairn-launcher-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const script = readFileSync(new URL('../../tools/launcher.sh', import.meta.url), 'utf8')

const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const program = (path, text) => {
  put(path, `#!/bin/bash -p\n${text}\n`)
  chmodSync(path, 0o755)
}

/** `cores`: for each one its top speed in kHz, and whether it has the third
 *  cache. The rest is what differs from an ordinary computer. */
let computers = 0
function start(cores, { online, allowed = online, driver, taskset = 'log', limit, env = {}, args = [] } = {}) {
  const root = join(scratch, String(++computers))
  const cpus = join(root, 'sys/devices/system/cpu')
  const all = online ?? `0-${cores.length - 1}`
  if (cores.length > 0) put(join(cpus, 'online'), `${all}\n`)
  for (const [i, [speed, hasCache]] of cores.entries()) {
    mkdirSync(join(cpus, `cpu${i}/cache/index2`), { recursive: true })
    if (speed !== undefined) put(join(cpus, `cpu${i}/cpufreq/cpuinfo_max_freq`), `${speed}\n`)
    if (hasCache) mkdirSync(join(cpus, `cpu${i}/cache/index3`))
  }
  put(join(root, 'status'), `Name:\tbash\nCpus_allowed:\t3fff\nCpus_allowed_list:\t${allowed ?? all}\nMems_allowed:\t1\n`)
  if (driver !== undefined) {
    mkdirSync(join(root, 'drivers', driver), { recursive: true })
    mkdirSync(join(root, 'sys/class/drm/card1/device'), { recursive: true })
    symlinkSync(join(root, 'drivers', driver), join(root, 'sys/class/drm/card1/device/driver'))
  }

  const bin = join(root, 'bin')
  mkdirSync(bin)
  for (const name of ['basename', 'readlink']) symlinkSync(`/usr/bin/${name}`, join(bin, name))
  if (taskset === 'log') program(join(bin, 'taskset'), `echo "$*" >> ${root}/taskset; echo changed`)
  if (taskset === 'fails') program(join(bin, 'taskset'), 'echo "failed to set the affinity" >&2; exit 1')
  program(join(root, 'app'), `
    echo "$$"
    for arg; do printf '%s\\0' "$arg"; done > ${root}/args
    while read -r name value; do [ "$name" = FDSize: ] && echo "$value"; done </proc/self/status
    [ -e /proc/self/fd/511 ] && echo "511 is open"
    exit 7`)

  let text = script
  for (const [real, fake] of [
    ['/sys/', `${root}/sys/`],
    ['/proc/self/status', join(root, 'status')],
    ['exec /usr/lib/cairn/cairn ', `exec ${root}/app `],
  ]) {
    assert.ok(text.includes(real), `${real} is not in the script`)
    text = text.replaceAll(real, fake)
  }
  const launcher = join(root, 'cairn')
  put(launcher, text)
  chmodSync(launcher, 0o755)
  const command = limit === undefined ? [launcher] : ['/bin/bash', '-c', `ulimit -n ${limit}; exec "$0" "$@"`, launcher]
  const r = spawnSync(command[0], [...command.slice(1), ...args], {
    env: { PATH: bin, DISPLAY: ':0', ...env },
    encoding: 'utf8',
  })
  assert.equal(r.status, 7, `the app did not start: ${r.stderr}`)
  assert.equal(r.stderr, '')
  const [pid, size, ...more] = r.stdout.trim().split('\n')
  let calls = ''
  try { calls = readFileSync(join(root, 'taskset'), 'utf8') } catch {}
  return {
    args: readFileSync(join(root, 'args'), 'utf8').split('\0').slice(0, -1),
    cores: calls.replace(` ${pid}\n`, ''),
    tableSize: Number(size),
    more,
  }
}

const times = (n, core) => Array.from({ length: n }, () => core)
/* Two quiet cores: 2.5 GHz and no third cache, beside 6.2 and 6.1 GHz. */
const HYBRID = [...times(4, [6_200_000, true]), ...times(8, [6_100_000, true]), ...times(2, [2_500_000, false])]
const FAST = '-cp 0,1,2,3,4,5,6,7,8,9,10,11'

test('the app stays off cores that are slow and have no share in the large cache', () => {
  assert.equal(start(HYBRID).cores, FAST)
  assert.equal(start([...HYBRID].reverse()).cores, '-cp 2,3,4,5,6,7,8,9,10,11,12,13')
})

test('every other computer keeps all its cores', () => {
  const others = {
    'all the same': times(8, [4_000_000, true]),
    'slower ones that share the cache': [...times(4, [6_000_000, true]), ...times(8, [2_500_000, true])],
    'ones without the cache that are not slow': [...times(4, [5_100_000, true]), ...times(4, [3_700_000, false])],
    'no large cache at all': [...times(4, [3_000_000, false]), ...times(4, [1_400_000, false])],
    'too few fast ones': [...times(3, [6_000_000, true]), ...times(4, [2_000_000, false])],
    'no speeds, as in a virtual machine': times(4, [undefined, true]),
    'one speed is missing': [...HYBRID.slice(0, -1), [undefined, false]],
    'speeds that are no numbers': [...HYBRID.slice(0, -1), ['<unknown>', false]],
    'an empty speed': [...HYBRID.slice(0, -1), ['', false]],
    'a speed of nothing': [...HYBRID.slice(0, -1), ['0', false]],
    'nothing in /sys': [],
  }
  for (const [name, cores] of Object.entries(others)) assert.equal(start(cores).cores, '', name)
})

test('a choice of cores that somebody has made stays', () => {
  assert.equal(start(HYBRID, { allowed: '0-3' }).cores, '')
  assert.equal(start(HYBRID, { online: '0-12', allowed: '0-13' }).cores, '')
})

test('the app starts without taskset, and when that fails', () => {
  for (const taskset of ['none', 'fails']) start(HYBRID, { taskset })
})

test('the table of open files is large before the app starts, and nothing stays open', () => {
  const { tableSize, more } = start(HYBRID)
  assert.ok(tableSize >= 512, `${tableSize}`)
  assert.deepEqual(more, [])
})

test('the app starts where so many files are not allowed', () => {
  for (const env of [{}, { POSIXLY_CORRECT: '1' }]) start(HYBRID, { limit: 256, env })
})

test('the settings of the person\'s own bash do not matter', () => {
  const rc = join(scratch, 'rc')
  put(rc, 'exit 1\n')
  const env = { BASH_ENV: rc, SHELLOPTS: 'errexit:nounset', 'BASH_FUNC_read%%': '() { exit 1; }' }
  assert.equal(start(HYBRID, { env }).cores, FAST)
})

test('the arguments reach the app as they are', () => {
  const args = ['--one', 'two words', '', '*', "it's", 'cairn://x?a=1&b=$HOME']
  assert.deepEqual(start(HYBRID, { args }).args, args)
  assert.deepEqual(start([], { args }).args, args)
})

test('Wayland is asked for only when there is no X server', () => {
  const wayland = { WAYLAND_DISPLAY: 'wayland-0' }
  assert.deepEqual(start([], { env: { ...wayland, DISPLAY: '' }, args: ['x y'] }).args, ['--ozone-platform=wayland', 'x y'])
  assert.deepEqual(start([], { env: wayland }).args, [])
  assert.deepEqual(start([], { env: { DISPLAY: '' } }).args, [])
})

test('only a virtual graphics card is left alone', () => {
  assert.deepEqual(start([], { driver: 'virtio-pci', args: ['x y'] }).args, ['--disable-gpu', 'x y'])
  assert.deepEqual(start([], { driver: 'i915' }).args, [])
})
