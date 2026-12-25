/**
 * electron-shell/drafts.mjs -- §0.64 E117: the unsaved text the main process
 * holds, so that a renderer that dies does not take it along.
 *
 * IN MEMORY ONLY.  §7.2 rules out a journal file, and a secret note's text must
 * not gain a second home on disk.  Nothing here writes, and nothing here may be
 * logged: a draft can be the credentials note.
 *
 * No `electron` import, so tests/frontend/drafts.test.mjs and
 * draft-store.test.mjs run it under node.
 */

const KINDS = new Set(['note', 'memoir'])
const STATES = new Set(['live', 'conflict', 'detached', 'vault-lost'])

/** The page's payload, or null when it is not a draft. */
function parse(d) {
  if (d === null || typeof d !== 'object') return null
  const { path, text, baseMtimeMs, flags, state, root } = d
  if (typeof path !== 'string' || path === '' || typeof text !== 'string') return null
  if (typeof baseMtimeMs !== 'number' && baseMtimeMs !== null) return null
  if (typeof flags !== 'number' || !STATES.has(state)) return null
  if (typeof root !== 'string' && root !== null) return null
  return { path, text, baseMtimeMs, flags, state, root }
}

/** The bases of the last few saves are enough: only a page that has not heard of
 *  its newest one can still send the base from before it. */
const LANDED_MAX = 8

export function createDraftStore() {
  /** kind -> { d, at }.  `at` orders drafts against saves: the page's messages
   *  arrive in the order it sent them. */
  const held = new Map()
  /** path -> { from, to }: the last save that landed there. */
  const landed = new Map()
  /** The journal's path: a note's saves are all the others. */
  let memoirPath = null
  const underway = new Set()
  let seq = 0

  /** A draft typed on top of a save the page has not heard of yet: without the
   *  new base it would come back in conflict with the user's own text. */
  const rebase = (d) => {
    const w = landed.get(d.path)
    if (!w || w.from !== d.baseMtimeMs) return d
    return { ...d, baseMtimeMs: w.to, state: d.state === 'conflict' ? 'live' : d.state }
  }

  /** The page has nothing unsaved of this kind, so it knows its base from here on.
   *  With an old save still remembered, text typed on an even older reading would
   *  get a base it was not typed on, and overwrite that save without a conflict. */
  function forgetLanded(kind) {
    for (const path of [...landed.keys()]) {
      if ((path === memoirPath) === (kind === 'memoir')) landed.delete(path)
    }
  }

  function onLanded(call, mtimeMs) {
    landed.delete(call.path)
    landed.set(call.path, { from: call.from, to: mtimeMs })
    if (landed.size > LANDED_MAX) landed.delete(landed.keys().next().value)
    for (const [kind, h] of held) {
      if (h.d.path !== call.path) continue
      // Sent before the save was: the save carried the same text or newer, and
      // putting this back would undo it.
      if (h.at < call.at) held.delete(kind)
      else held.set(kind, { ...h, d: rebase(h.d) })
    }
  }

  return {
    /** The page's newest unsaved text for `kind`; `draft: null` means saved. */
    put(payload) {
      const kind = payload && payload.kind
      if (!KINDS.has(kind)) return false
      if (payload.draft === null) {
        held.delete(kind)
        forgetLanded(kind)
        return true
      }
      const d = parse(payload.draft)
      if (d === null) return false
      if (kind === 'memoir') memoirPath = d.path
      held.set(kind, { d: rebase(d), at: ++seq })
      return true
    },
    /** Run a `write_note` and learn its outcome here as well: the page that
     *  asked may be dead by the time it lands. */
    async track({ path, baseMtimeMs }, write) {
      const mine = [...held.values()].find((h) => h.d.path === path)
      // *Keep mine* sends no base; what it replaces is what the page still holds.
      const call = { path, from: baseMtimeMs ?? mine?.d.baseMtimeMs, at: ++seq }
      const p = write()
      underway.add(p)
      try {
        const receipt = await p
        onLanded(call, receipt.mtimeMs)
        return receipt
      } finally {
        underway.delete(p)
      }
    },
    /** Resolves once no save is under way, or after `ms` on a hung disk. */
    async settled(ms) {
      if (underway.size === 0) return
      let timer
      await Promise.race([
        Promise.allSettled([...underway]),
        new Promise((r) => { timer = setTimeout(r, ms) }),
      ])
      clearTimeout(timer)
    },
    /** Everything held, for the page that replaces a dead one.  Not removed:
     *  the new page says when the text is safe, by the same `put`. */
    all: () => [...held].map(([kind, h]) => ({ kind, ...h.d })),
    empty: () => held.size === 0,
  }
}

/** Keys that change the text, as far as the main process can tell. */
const TEXT_KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Process'])

/** What a close waits for besides the copies above.  The copy of a large note can come
 *  seconds after its first letter, and a page that is busy has not looked at the last
 *  keys at all: then nobody but this process knows that there is something to save. */
export function createUnsaved(now = () => performance.now()) {
  const kinds = new Set()
  let keyAt = 0
  let heardAt = 0
  return {
    /** A key on its way to the page (Electron's `before-input-event`). */
    key({ type, key, control, meta, alt }) {
      if (type !== 'keyDown') return
      const types = control || meta ? /^[vx]$/i.test(key) : TEXT_KEYS.has(key) || (key.length === 1 && !alt)
      if (types) keyAt = now()
    },
    /** The page said something, so it is not standing still any more. */
    heard() { heardAt = now() },
    put(payload) {
      if (!KINDS.has(payload?.kind)) return
      if (payload.unsaved === true) kinds.add(payload.kind)
      else kinds.delete(payload.kind)
    },
    /** The page is gone, and what it held comes back as a draft or not at all. */
    pageGone() {
      kinds.clear()
      keyAt = 0
    },
    any: () => kinds.size > 0 || keyAt > heardAt,
  }
}

/** True once `limit` crashes fall inside `windowMs`: reloading is not helping. */
export function createCrashLoop({ limit = 3, windowMs = 60_000 } = {}) {
  let times = []
  return {
    crashed(now) {
      times = times.filter((t) => now - t < windowMs)
      times.push(now)
      return times.length >= limit
    },
    reset() { times = [] },
  }
}

/** How long a clipboard may take before the copy counts as failed. */
const COPY_WAIT_MS = 2_000

/** Whether `copy(text)` said within that time that it is done. */
async function copyDone(copy, text) {
  let timer
  try {
    return await Promise.race([
      Promise.resolve(copy(text)).then(() => true),
      new Promise((r) => { timer = setTimeout(r, COPY_WAIT_MS, false) }),
    ])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** The page has died three times in a minute, so reloading it again would only
 *  spin. The user decides, and can take the unsaved text along. */
export async function askAfterCrashLoop({ held, ask, copy }) {
  let copied = false
  for (;;) {
    const drafts = held()
    const buttons = drafts.length > 0 ? ['Try again', 'Copy unsaved text', 'Quit'] : ['Try again', 'Quit']
    const { response } = await ask({
      type: 'error',
      message: 'Cairn keeps crashing.',
      detail: drafts.length === 0
        ? 'There is no unsaved text to recover.'
        : copied
          ? 'Copied. Paste it somewhere safe before you quit: the copy can disappear with Cairn.'
          : 'Your unsaved text is still held in memory. Copy it before you quit: quitting discards it.',
      buttons,
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    const pick = buttons[response]
    if (pick === 'Copy unsaved text') {
      copied = await copyDone(copy, drafts.map((d) => d.text).join('\n\n'))
      continue
    }
    return pick === 'Quit' ? 'quit' : 'retry'
  }
}
