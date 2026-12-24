/**
 * src/memoir.ts
 * Owner: 03.  THE MEMOIR PAGE (a user feature) — a deliberate
 * divergence from the Obsidian clone, second after the secret-note viewer:
 * the fixed Memoir tab shows a journal page, not a CodeMirror note.
 *
 * A faithful clone of memoir's single-page UI (`~/Downloads/memoir`, one
 * self-contained `public/index.html`): a textarea and `Check`
 * (whole-entry proofread) over localhost, rendering into its own drawer.  The
 * entry text is vault-root `Memoir.md` (path arrives via deps — this module
 * does not name it); the LLM call is ai-service's `/api/memoir/check` on
 * `127.0.0.1:8770`.  Server-side entry storage (`/api/entry`) was NOT ported:
 * the vault is the store.
 *
 * Takeover shape follows the secret view (editor.css): this module mounts a
 * `#memoir` host beside `#ed` inside `main.editor`, and the shell toggles
 * `.is-memoir` on the pane — which hides the `#ed` HOST, never the CM6 view
 * (its base theme's `display: flex !important` outranks an inline style, and
 * an emptied-but-visible `#ed` keeps its `height: 100%` and pushes this view
 * below the fold).  Hidden by default, so every gate row that probes the note
 * pane never sees it.
 *
 * §6.1: no innerHTML assignment anywhere here — DOM is built with
 * `createElement` and all model text lands via `textContent`, which is also
 * what makes a correction containing `<` or `&` unable to inject markup.
 * §6.4: this module never imports `ipc.ts`; the transport arrives via deps
 * from `main.ts`, whose whole job is wiring (same seam as the totp/secrets
 * hosts).
 *
 * KNOWN GAPS (v1, recorded not hidden):
 * - An outside edit to `Memoir.md` under unsaved text is not merged.  Every
 *   save sends the mtime it started from, so the edit is never overwritten: the
 *   page says 'conflict' (`onSaveState`) and saves nothing until the user has
 *   chosen a version.  A clean page re-reads.
 * - The check panel is read-only, like the one it clones: fixes are listed as
 *   wrong → correct with a reason and applied by hand.
 */

/* `openMenu`/`clipMenu` is THE ONE context-menu primitive (owner 04): the
 * journal's Copy/Paste rows are built by it, never as a second floating
 * list.  `menu.ts` imports only `icons.ts`, so this is not a cycle — and
 * like the transport, `ipc.ts` itself is never imported here (§6.4). */
import { clipMenu, openMenu } from './menu'
import { kindOf, messageOf } from './inline-edit'
import { createDraftSender } from './draft'
import { probeClipboard, writeClipboard } from './clip'
import { confirmOverwriteWithoutCopy, keepOtherVersion } from './conflict-copy'
import type { DraftBody } from './draft'

export const MEMOIR_API = 'http://127.0.0.1:8770/api/memoir'

/** Client-side mirror of the server's cap (ai-service enforces it). */
const MEMOIR_CHECK_MAX = 12000

/** Structural transport — `main.ts` hands down `ipc.ts`'s own functions. */
export interface MemoirTransport {
  readNote(path: string): Promise<{ text: string; mtimeMs: number; flags: number }>
  writeNote(
    path: string,
    text: string,
    flags: number,
    baseMtimeMs: number | null,
    create: boolean,
  ): Promise<{ mtimeMs: number }>
  createNote(parent: string, name?: string): Promise<{ path: string }>
}

/** Where the journal's text stands.  `gone`: Memoir.md is not there any more.
 *  `failed`: a save was refused for any other reason. */
export type MemoirSaveState = 'ok' | 'conflict' | 'gone' | 'failed'

/** Why, for `kindOf` and `saveProblem`.  `bytes`: of an entry that is too long. */
export interface MemoirSaveError { kind: string; message?: string; bytes?: number }

export interface MemoirDeps {
  /** Vault-relative path of the journal file (`MEMOIR_PATH`, owned by tree.ts). */
  path: string
  transport: MemoirTransport
  onDirtyChanged(dirty: boolean): void
  /** §0.64 E117: the unsaved entry for the main process to hold; null once it
   *  is on disk or discarded. */
  onDraft?(d: DraftBody | null): void
  /** Every change of the state, also while the page is hidden.  The page draws
   *  nothing for it: the bar is the shell's. */
  onSaveState?(state: MemoirSaveState, err?: MemoirSaveError): void
  /** After the lazy first create, so the shell can refresh the tree. */
  onFirstCreate(): void
  onError(err: unknown, ctx: string): void
  /**
   * §1.3 command 26, optional so older transports keep working. The journal's
   * context menu probes this to decide whether the clipboard holds text (the
   * Paste row).  See `clip.ts`.
   */
  readClipboardText?(): Promise<string>
  /**
   * §1.3 command 23, optional so older transports keep working. Copy's
   * fallback when the browser's clipboard refuses.  See `clip.ts`.
   */
  writeClipboardText?(text: string): Promise<void>
}

export interface MemoirView {
  show(): void
  hide(): void
  visible(): boolean
  /** Write the buffer if dirty; on failure the buffer stays dirty and the
   *  error is reported — resolution is not proof of a write. */
  flush(): Promise<void>
  isDirty(): boolean
  /** Is there text here that is not on disk?  Also while a save runs: that one is
   *  no longer dirty, and it can still be refused. */
  unsaved(): boolean
  /**
   * F47: `nc://note-external-change` for the journal path. A clean page
   * re-reads (even hidden, so the base is current on return); a dirty page
   * keeps its buffer and the conflict surfaces on the next save.
   */
  externalChange(): void
  /** §0.64 E117: put back the entry a crashed page left unsaved.  Nothing is
   *  read, so an entry changed on disk since still refuses the next save. */
  restoreDraft(d: DraftBody): boolean
  /* What the bar's buttons do.  None of them rejects: a failure comes as
     `onSaveState`. */
  /** Save the text here, after a copy of the version on the disk. */
  keepMine(): Promise<void>
  /** Show the version on the disk.  The unsaved words are dropped. */
  reloadFromDisk(): Promise<void>
  /** Try the save again now.  Does nothing on a clean page. */
  retry(): Promise<void>
  /** Make Memoir.md again, from the text here. */
  saveAgain(): Promise<void>
  /** Drop the unsaved text and open the journal as at the first visit. */
  discard(): void
  /** Memoir.md is the core's open note again, and may have changed while it was
   *  not: read it now, or after the next good save when there is unsaved text. */
  reclaim(): void
  /** Drop the session (vault switch/close): buffer, baseline and panels. */
  reset(): void
}

/* ── wire types (ai-service's shapes, structurally) ─────────────────────── */

interface CheckIssue {
  category?: unknown
  original?: unknown
  suggestion?: unknown
  reason?: unknown
  explanation?: unknown
}

interface CheckResult {
  corrected?: unknown
  issues?: unknown
  raw?: unknown
  warning?: unknown
}

/* ── the view ───────────────────────────────────────────────────────────── */

const SAVE_IDLE_MS = 700 // memoir's own autosave beat (the note editor's is 800, editor.ts)
/** §7.2: the longest that typing without a pause can put a save off. */
const SAVE_MAX_MS = 5000
/** After a refused save, and after a reading that failed twice. */
const RETRY_MS = 5000
/** A program that replaces Memoir.md can leave a moment without it: it is looked
 *  for again soon, and counts as gone only after GONE_MS. */
const SOON_MS = 1000
const GONE_MS = 2000
/** Saves that one `flush` makes while somebody goes on typing. */
const FLUSH_ROUNDS = 4

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

export function mountMemoir(pane: HTMLElement, deps: MemoirDeps): MemoirView {
  const t = deps.transport

  const host = el('div', '')
  host.id = 'memoir'
  host.hidden = true

  const bar = el('div', 'mm-bar')
  const tools = el('div', 'mm-tools')
  const checkBtn = document.createElement('button')
  checkBtn.type = 'button'
  checkBtn.id = 'mm-checkBtn'
  checkBtn.textContent = 'Check'
  checkBtn.title = 'Check grammar, spelling and flow with AI'
  tools.appendChild(checkBtn)
  // By ruling the page has NO date and NO sync status.  The bar holds the verb
  // alone; save state rides the tab's dirty dot.
  bar.appendChild(tools)

  // Not shown (the ruling above) but still updated: the engine's live leg
  // polls this text for the autosaved signal, and it reads in DevTools.
  const statusEl = el('div', 'mm-status')
  statusEl.id = 'mm-status'
  statusEl.hidden = true

  const frame = el('div', 'mm-frame')
  const editor = document.createElement('textarea')
  editor.id = 'mm-editor'
  editor.spellcheck = false
  editor.autocapitalize = 'sentences'
  editor.autocomplete = 'off'
  editor.readOnly = true
  editor.setAttribute('aria-label', 'Journal entry')
  frame.appendChild(editor)

  const backdrop = el('div', '')
  backdrop.id = 'mm-backdrop'
  backdrop.setAttribute('aria-hidden', 'true')

  const drawer = el('div', '')
  drawer.id = 'mm-checkPanel'
  drawer.setAttribute('aria-hidden', 'true')
  drawer.setAttribute('aria-label', 'Writing check')
  const drawerHead = el('div', 'mm-panel-head')
  const drawerClose = document.createElement('button')
  drawerClose.type = 'button'
  drawerClose.className = 'mm-close'
  drawerClose.textContent = '×'
  drawerClose.setAttribute('aria-label', 'Close panel')
  drawerHead.appendChild(el('h2', '', 'Writing check'))
  drawerHead.appendChild(drawerClose)
  const drawerScroll = el('div', 'mm-scroll')
  const drawerList = el('div', 'mm-list')
  drawerScroll.appendChild(drawerList)
  drawer.appendChild(drawerHead)
  drawer.appendChild(drawerScroll)

  host.appendChild(bar)
  host.appendChild(statusEl)
  host.appendChild(frame)
  host.appendChild(backdrop)
  host.appendChild(drawer)
  pane.appendChild(host)

  /* state */
  let loaded = false
  let loading = false
  let baseMtime: number | null = null
  let flags = 0
  let dirty = false
  let saveTimer: number | null = null
  /** When the first key came that no save has taken yet.  `performance.now()`: the
   *  clock of the computer can be set back. */
  let unsavedSince: number | null = null
  let saveState: MemoirSaveState = 'ok'
  let saveError: MemoirSaveError | undefined
  /** Was a state told since the last click on the bar? */
  let told = false
  let answering = false
  /** When a save first found no Memoir.md, with none that found it since. */
  let missingSince: number | null = null
  let retryTimer: number | null = null
  let rereadTimer: number | null = null
  let rereads = 0
  /** Memoir.md is to be read once there is no unsaved text (`reclaim`). */
  let readWanted = false
  let inFlight = false
  let queued = false
  // F50: the session token. A load or write that is still running when the
  // vault switches belongs to the OLD vault: it must not touch the new
  // session's buffer, baseline or flags when it lands. `reset()` retires the
  // token; every application point below checks it after its await.
  let generation = 0
  // One gateway, one turn: a second Check mid-run does nothing rather than
  // billing two calls at once.
  let busy = false
  // F48: the one live LLM request, if any. A hung service must not disable
  // the button for the rest of the session: every request carries a deadline,
  // and leaving the UI (drawer close, tab leave, vault switch) cancels it. A
  // full-size entry (12000 characters) takes about 210 s to check, so the
  // deadline sits well past that.
  const LLM_DEADLINE_MS = 300_000
  let llmAbort: AbortController | null = null

  /** Cancel the live request, if any. Idempotent. */
  function abortLlm(): void {
    if (llmAbort !== null) {
      try {
        llmAbort.abort()
      } catch {
        /* already settled */
      }
      llmAbort = null
    }
  }

  /** Arm the deadline for a request that just became the live one. */
  function armLlmDeadline(): { abort: AbortController; done: () => void } {
    const abort = new AbortController()
    llmAbort = abort
    const timer = setTimeout(() => {
      try {
        abort.abort()
      } catch {
        /* already settled */
      }
    }, LLM_DEADLINE_MS)
    return {
      abort,
      done: () => {
        clearTimeout(timer)
        if (llmAbort === abort) llmAbort = null
      },
    }
  }

  function setDirty(next: boolean): void {
    if (dirty === next) return
    dirty = next
    deps.onDirtyChanged(next)
  }

  // Cleared after the receipt and never in `setDirty`: `flushSave` drops the
  // dirty flag BEFORE its write, while the text is still only here.
  const drafts = createDraftSender({
    snapshot: () => !loaded || baseMtime === null || !(dirty || inFlight)
      ? null
      : { path: deps.path, text: editor.value, baseMtimeMs: baseMtime, flags, state: 'live' },
    send: (d) => deps.onDraft?.(d),
  })

  function setStatus(text: string): void {
    statusEl.textContent = text
  }

  /** The same refusal again is no news; another reason for it is. */
  function setSaveState(next: MemoirSaveState, err?: MemoirSaveError): void {
    if (next === saveState && err?.kind === saveError?.kind
        && err?.message === saveError?.message && err?.bytes === saveError?.bytes) return
    saveState = next
    saveError = err
    told = true
    deps.onSaveState?.(next, err)
  }

  /** Every try goes out with the base we know and never makes a file, so it can
   *  neither overwrite nor bring back what another program did (§7.1 rule 1). */
  function retryIn(ms: number): void {
    stopRetry()
    retryTimer = window.setTimeout(() => {
      retryTimer = null
      saveQuietly()
    }, ms)
  }

  function stopRetry(): void {
    if (retryTimer !== null) window.clearTimeout(retryTimer)
    retryTimer = null
  }

  /** What follows from a refused save.  The text stays here, and editable. */
  function refused(err: unknown): void {
    const kind = kindOf(err, 'io')
    const e: MemoirSaveError = err !== null && typeof err === 'object' && 'kind' in err
      ? err as MemoirSaveError
      : { kind, message: messageOf(err) }
    const path = (err as { path?: unknown } | null)?.path
    if (kind === 'notFound' && (path === undefined || path === deps.path)) {
      missingSince ??= performance.now()
      const left = missingSince + GONE_MS - performance.now()
      if (left > 0 && saveState !== 'gone') {
        retryIn(Math.min(SOON_MS, left))
        return
      }
      setSaveState('gone', e)
      retryIn(RETRY_MS)
      return
    }
    missingSince = null
    if (kind === 'conflict') {
      setSaveState('conflict', e)
      return
    }
    setSaveState('failed', e)
    // The same text will be too long again, and a lost vault is opened again by a click.
    if (kind !== 'tooLarge' && kind !== 'vaultLost') retryIn(RETRY_MS)
  }

  /* entry load / save (the vault is the store) */

  /** Put what is on disk into the page.  The caret opens at the end of a real
   *  entry, for appending, and on the first line of a blank one: the end of a
   *  stray newline is line 2 of an empty-looking page. */
  function adopt(r: { text: string; mtimeMs: number; flags: number }): void {
    editor.value = r.text
    baseMtime = r.mtimeMs
    flags = r.flags
    loaded = true
    editor.readOnly = false
    try {
      const end = /\S/.test(r.text) ? editor.value.length : 0
      editor.setSelectionRange(end, end)
    } catch {
      /* a shim textarea may not implement selection */
    }
    setStatus('Saved')
  }

  /** Another program's version of the text.  The caret and the selection stay with
   *  their words: what is the same at both ends of the two texts is kept. */
  function replaceText(next: string): void {
    const old = editor.value
    const [from, to] = selection()
    const top = editor.scrollTop
    const most = Math.min(old.length, next.length)
    let head = 0
    while (head < most && old[head] === next[head]) head++
    let tail = 0
    while (tail < most - head && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++
    const moved = (at: number): number => at <= head ? at
      : at >= old.length - tail ? at + next.length - old.length
        : Math.min(at, next.length - tail)
    editor.value = next
    try {
      editor.setSelectionRange(moved(from), moved(to))
    } catch {
      /* a shim textarea may not implement selection */
    }
    editor.scrollTop = top
  }

  async function load(): Promise<void> {
    if (loaded || loading) return
    loading = true
    // F50: retired by `reset()` below — the vault switched under the read.
    const gen = generation
    try {
      try {
        const r = await t.readNote(deps.path)
        if (gen === generation) adopt(r)
        return
      } catch (err) {
        if (gen !== generation) return
        if (kindOf(err) !== 'notFound') {
          deps.onError(err, 'open-memoir')
          setStatus('Could not open the journal.')
          return
        }
      }
      // LAZY: a fresh vault gains no file until the tab is first selected.
      // `createNote` is exact-or-throw, so `alreadyExists` is the lost race
      // with a watcher refresh, not a guess about the name.
      try {
        await t.createNote('', 'Memoir')
        if (gen !== generation) return
        deps.onFirstCreate()
      } catch (err) {
        if (gen !== generation) return
        if (kindOf(err) !== 'alreadyExists') {
          deps.onError(err, 'create-memoir')
          setStatus('Could not create the journal.')
          return
        }
      }
      try {
        const r = await t.readNote(deps.path)
        if (gen === generation) adopt(r)
      } catch (err) {
        if (gen !== generation) return
        deps.onError(err, 'open-memoir')
        setStatus('Could not open the journal.')
      }
    } finally {
      // A retired load must not clear the flag of the one that replaced it.
      if (gen === generation) loading = false
    }
  }

  /** `overwrite`: whatever is there, and only after the user has said so. */
  async function put(base: number | 'overwrite' | null): Promise<void> {
    if (base === null) throw { kind: 'conflict', message: 'no baseline to save against' }
    const gen = generation
    const receipt = await t.writeNote(deps.path, editor.value, flags, base === 'overwrite' ? null : base, false)
    // F50: retired mid-write — the receipt names the OLD vault's file.
    if (gen !== generation) throw { kind: 'conflict', message: 'the vault switched during the save' }
    baseMtime = receipt.mtimeMs
  }

  /**
   * F47: re-read the journal when the page holds no unsaved work. A clean
   * page shows the latest disk text and re-bases, so an outside edit neither
   * displays stale nor poisons the next save. A dirty page is never touched:
   * its buffer is unsaved work, and its next save reports the conflict instead
   * of writing over the disk version.
   */
  async function refreshIfClean(): Promise<void> {
    stopReread()
    if (!loaded || loading || dirty || inFlight) return
    const gen = generation
    let r: { text: string; mtimeMs: number; flags: number }
    try {
      r = await t.readNote(deps.path)
    } catch (err) {
      if (gen !== generation) return
      if (rereads === 0) deps.onError(err, 'reload-memoir')
      if (kindOf(err) !== 'vaultLost') rereadIn(rereads === 0 ? SOON_MS : RETRY_MS)
      rereads++
      return
    }
    if (gen !== generation) return
    rereads = 0
    if (dirty || inFlight) return // typed while the read was in flight
    readWanted = false
    if (r.text !== editor.value) replaceText(r.text)
    baseMtime = r.mtimeMs
    flags = r.flags
    setStatus('Saved')
  }

  /** Only while the journal is in front.  A reading makes Memoir.md the core's
   *  open note, and behind a note that would take the note's place.  The next
   *  `show()` reads anyway. */
  function rereadIn(ms: number): void {
    stopReread()
    rereadTimer = window.setTimeout(() => {
      rereadTimer = null
      if (!host.hidden) void refreshIfClean()
    }, ms)
  }

  function stopReread(): void {
    if (rereadTimer !== null) window.clearTimeout(rereadTimer)
    rereadTimer = null
  }

  async function flushSave(base: number | 'overwrite' | null = baseMtime): Promise<void> {
    if (!loaded || inFlight || !dirty) return
    stopRetry()
    unsavedSince = null
    setDirty(false)
    inFlight = true
    setStatus('Saving…')
    const gen = generation
    try {
      await put(base)
      if (gen !== generation) return
      missingSince = null
      setSaveState('ok')
      if (dirty) {
        drafts.touch()
        // Keys typed under a conflict have set no timer.
        if (saveTimer === null && !queued) scheduleSave(SAVE_IDLE_MS)
      } else {
        drafts.clear()
        // Not at once: this save can be the one made on the way out of the page.
        if (readWanted) rereadIn(0)
      }
      setStatus('Saved')
    } catch (err) {
      // F50: a write retired mid-flight reports, but must not dirty the NEW
      // session's clean buffer.
      if (gen === generation) {
        setDirty(true)
        drafts.touch()
        setStatus('Unsaved — will retry')
        refused(err)
      }
      deps.onError(err, 'flush-memoir')
      throw err
    } finally {
      if (gen === generation) {
        inFlight = false
        if (queued) {
          queued = false
          scheduleSave(0)
        }
      }
    }
  }

  /** A save that nobody waits for: what is wrong with it is told by `refused`. */
  function saveQuietly(): void {
    void flushSave().catch(() => {})
  }

  async function saveSettled(): Promise<void> {
    while (inFlight) {
      await new Promise((res) => setTimeout(res, 50))
    }
  }

  /**
   * One button of the bar.  `run` may write or replace text only while `here()`
   * is true: the vault can be switched under every wait.  The bar may have gone
   * at the click, so a state that is still not good is told once more.
   */
  async function answer(run: (here: () => boolean) => Promise<void>): Promise<void> {
    if (!loaded || answering) return
    answering = true
    told = false
    const gen = generation
    const here = (): boolean => gen === generation
    try {
      await saveSettled()
      if (here()) await run(here)
    } catch (err) {
      if (here()) refused(err)
    }
    if (!here()) return
    answering = false
    if (saveState !== 'ok' && !told) deps.onSaveState?.(saveState, saveError)
  }

  async function keepMine(here: () => boolean): Promise<void> {
    if (!dirty || saveState !== 'conflict') return
    let base: number | 'overwrite' | null
    try {
      base = await keepOtherVersion(t, deps.path)
    } catch (err) {
      if (!here()) return
      deps.onError(err, 'keep-mine')
      if (!(await confirmOverwriteWithoutCopy())) return
      base = 'overwrite'
    }
    if (!here()) return
    if (base === null) throw { kind: 'notFound', path: deps.path }
    if (base !== 'overwrite') {
      // Also for the tries that follow, should this save fail.
      baseMtime = base
      drafts.touch()
    }
    // A quit asked for a save meanwhile: it was refused, but it may still run.
    await saveSettled()
    if (here()) await flushSave(base).catch(() => {})
  }

  async function reloadFromDisk(here: () => boolean): Promise<void> {
    const old = editor.value
    const r = await t.readNote(deps.path)
    // Words typed since the click are not the ones that the button drops.
    if (!here() || inFlight || editor.value !== old) return
    clearTimers()
    setDirty(false)
    drafts.clear()
    adopt(r)
    setSaveState('ok')
  }

  /** The one place that makes Memoir.md for text that is here already. */
  async function saveAgain(here: () => boolean): Promise<void> {
    if (!dirty || saveState !== 'gone') return
    let made = true
    try {
      await t.createNote('', 'Memoir')
    } catch (err) {
      if (kindOf(err) !== 'alreadyExists') throw err
      made = false
    }
    if (!here()) return
    if (made) {
      deps.onFirstCreate()
      const r = await t.readNote(deps.path)
      if (!here()) return
      // Not empty: another program was faster, and the save must meet that.
      if (r.text === '') baseMtime = r.mtimeMs
    }
    drafts.touch()
    await saveSettled()
    if (here()) await flushSave().catch(() => {})
  }

  function scheduleSave(ms: number): void {
    // §7.2: after a conflict nothing is written before the user has said which
    // version it shall be.
    if (saveState === 'conflict') return
    if (saveTimer !== null) window.clearTimeout(saveTimer)
    const limit = unsavedSince === null ? ms : unsavedSince + SAVE_MAX_MS - performance.now()
    saveTimer = window.setTimeout(() => {
      saveTimer = null
      if (!loaded || saveState === 'conflict') return
      if (inFlight) {
        queued = true
        return
      }
      saveQuietly()
    }, Math.max(0, Math.min(ms, limit)))
  }

  editor.addEventListener('input', () => {
    unsavedSince ??= performance.now()
    setDirty(true)
    drafts.touch()
    setStatus('Editing')
    scheduleSave(SAVE_IDLE_MS)
  })
  // F82: a sidebar row dropped on the journal used to paste raw vault paths
  // as text and autosave them. Tree drags carry the private MIME (see
  // tree.ts); file drops land nowhere either (the editor refuses them too).
  const refuseForeignDrag = (e: DragEvent): void => {
    const dt = e.dataTransfer
    if (!dt) return
    if (dt.types.includes('application/x-cairn-paths') || (dt.files && dt.files.length > 0)) {
      e.preventDefault()
    }
  }
  editor.addEventListener('dragover', refuseForeignDrag)
  editor.addEventListener('drop', refuseForeignDrag)
  editor.addEventListener('blur', () => {
    if (dirty) scheduleSave(0)
  })
  // Right-clicking selected text must not collapse it: Chromium moves the
  // caret on a right mousedown as its default action, so by `contextmenu`
  // time the selection the user right-clicked is already gone and Copy could
  // never be offered.  Preventing the default keeps a live selection; with
  // no selection the caret still lands at the click point (the Paste target),
  // which is the native behaviour the Paste row relies on.
  editor.addEventListener('mousedown', (ev) => {
    const e = ev as MouseEvent
    if (e.button !== 2) return
    const [from, to] = selection()
    if (to > from) e.preventDefault()
  })
  // THE JOURNAL'S CONTEXT MENU (Copy/Paste): the same two rows
  // as the note viewer, built by the same `clipMenu` primitive so the two
  // cannot drift. `preventDefault()` replaces the engine's own menu (the
  // tree's §0.13 E15 rationale); the clipboard probe is async, so the menu
  // opens after it lands, at the event's own point.
  editor.addEventListener('contextmenu', (ev) => {
    onContextMenu(ev as MouseEvent)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && dirty) scheduleSave(0)
  })

  /** The selected range, or `fallback` where a shim textarea has none. */
  function selection(fallback: readonly [number, number] = [0, 0]): readonly [number, number] {
    try {
      return [editor.selectionStart ?? fallback[0], editor.selectionEnd ?? fallback[1]]
    } catch {
      return fallback
    }
  }

  /**
   * Copy is offered on a non-empty selection; Paste additionally needs an
   * editable journal (before the first load it is `readOnly`) and text on
   * the clipboard.  When neither holds, no menu opens at all.  The rows are
   * read AFTER the probe lands, against the live state — the selection may
   * have moved while the IPC was in flight.
   */
  function onContextMenu(ev: MouseEvent): void {
    ev.preventDefault()
    const x = ev.clientX
    const y = ev.clientY
    const atOpen = selection()
    if (atOpen[1] <= atOpen[0] && editor.readOnly) return
    void (async () => {
      const clip = await probeClipboard(deps.readClipboardText)
      if (host.hidden) return
      const atProbe = selection(atOpen)
      const hasSelection = atProbe[1] > atProbe[0]
      const canPaste = !editor.readOnly && clip.length > 0
      if (!hasSelection && !canPaste) return
      openMenu(
        clipMenu({
          hasSelection,
          canPaste,
          copy: () => {
            const [a, b] = selection(atProbe)
            if (b <= a) return
            writeClipboard(editor.value.slice(a, b), deps.writeClipboardText, (err) => {
              deps.onError(err ?? new Error('clipboard write failed'), 'memoir-copy')
            })
          },
          paste: () => {
            if (editor.readOnly || !clip) return
            try {
              editor.focus()
            } catch {
              /* a shim textarea may not implement focus */
            }
            const [a, b] = selection(atProbe)
            // `setRangeText` is undoable and keeps the caret; the manual
            // `input` event is what marks the buffer dirty and re-arms the
            // autosave beat, exactly as a typed keystroke would.
            try {
              editor.setRangeText(clip, a, b, 'end')
            } catch {
              return
            }
            try {
              editor.dispatchEvent(new Event('input', { bubbles: true }))
            } catch {
              /* without Event there is no dispatch to perform */
            }
          },
        }),
        { x, y, label: 'Journal actions', cls: 'ctx-clip' }
      )
    })()
  }

  /* drawer */

  function fillDrawer(...cards: HTMLElement[]): void {
    drawerList.textContent = ''
    for (const card of cards) drawerList.appendChild(card)
  }

  function openPanel(): void {
    host.classList.add('mm-check-open')
    drawer.setAttribute('aria-hidden', 'false')
    backdrop.setAttribute('aria-hidden', 'false')
  }

  function closePanel(): void {
    // F48: leaving the UI cancels the request behind it.
    abortLlm()
    host.classList.remove('mm-check-open')
    drawer.setAttribute('aria-hidden', 'true')
    backdrop.setAttribute('aria-hidden', 'true')
  }

  drawerClose.addEventListener('click', closePanel)
  backdrop.addEventListener('click', closePanel)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && host.contains(document.activeElement)) {
      if (host.classList.contains('mm-check-open')) closePanel()
    }
  })

  editor.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey
    if (!mod || e.key !== 'Enter') return
    e.preventDefault()
    e.stopPropagation()
    void runCheck()
  })

  function emptyState(...lines: string[]): HTMLElement {
    const d = el('div', 'mm-empty')
    lines.forEach((line, i) => {
      if (i > 0) d.appendChild(document.createElement('br'))
      d.appendChild(el('span', '', line))
    })
    return d
  }

  function checkingAnim(head: string, sub: string): HTMLElement {
    const d = el('div', 'mm-checking')
    d.setAttribute('aria-live', 'polite')
    const ink = el('div', 'mm-ink')
    ink.setAttribute('aria-hidden', 'true')
    ink.appendChild(el('div', 'mm-ink-ring'))
    ink.appendChild(el('div', 'mm-ink-dot'))
    const lines = el('div', 'mm-lines')
    lines.setAttribute('aria-hidden', 'true')
    lines.appendChild(el('span', ''))
    lines.appendChild(el('span', ''))
    lines.appendChild(el('span', ''))
    const tx = el('div', 'mm-checking-text')
    const strong = document.createElement('strong')
    strong.textContent = head
    const em = el('em', '', sub)
    tx.appendChild(strong)
    tx.appendChild(em)
    d.appendChild(ink)
    d.appendChild(lines)
    d.appendChild(tx)
    return d
  }

  /* check */

  function renderCheck(result: CheckResult): void {
    const issues = Array.isArray(result.issues) ? (result.issues as CheckIssue[]) : []
    if (issues.length === 0) {
      if (!editor.value.trim()) {
        fillDrawer(emptyState('Your entry is empty.', 'Write something first.'))
      } else if (typeof result.warning === 'string' && result.warning) {
        const card = el('div', 'mm-issue')
        card.appendChild(el('div', 'mm-issue-body', typeof result.corrected === 'string' ? result.corrected : ''))
        card.appendChild(el('div', 'mm-issue-reason', result.warning))
        fillDrawer(card)
      } else {
        fillDrawer(el('div', 'mm-empty', '✓ No issues. Your English looks natural here.'))
      }
      return
    }
    fillDrawer(...issues.map((it, idx) => {
      const cat = String(it.category ?? 'grammar').toLowerCase()
      const orig = String(it.original ?? '')
      const sugg = String(it.suggestion ?? '')
      const reason = String(it.reason ?? it.explanation ?? '').trim() || 'fix'
      const card = el('div', 'mm-issue')
      const head = el('div', 'mm-issue-head')
      // ai-service's tenth category marks a British or regional American
      // form: correct English, only not General American. Its pill says so in
      // words, and memoir.css takes the error red off the card.
      const label = cat === 'not_general_american' ? 'not General American' : cat
      head.appendChild(el('span', 'mm-issue-cat ' + cat, label))
      head.appendChild(el('span', '', '#' + (idx + 1)))
      const body = el('div', 'mm-issue-body')
      body.appendChild(el('span', 'mm-orig', orig))
      body.appendChild(el('span', 'mm-arrow', '→'))
      body.appendChild(el('span', 'mm-sugg', sugg))
      card.appendChild(head)
      card.appendChild(body)
      card.appendChild(el('div', 'mm-issue-reason', reason))
      return card
    }))
  }

  async function runCheck(): Promise<void> {
    if (busy) return
    const content = editor.value
    if (!content.trim()) {
      openPanel()
      fillDrawer(emptyState('Your entry is empty.'))
      return
    }
    if (content.length > MEMOIR_CHECK_MAX) {
      openPanel()
      fillDrawer(emptyState('That entry is too long to check.'))
      return
    }
    busy = true
    checkBtn.disabled = true
    checkBtn.classList.add('mm-checking')
    const prevText = checkBtn.textContent
    checkBtn.textContent = 'Checking…'
    openPanel()
    fillDrawer(checkingAnim('Reading your entry…', 'This takes a few seconds'))
    const llm = armLlmDeadline()
    try {
      const r = await fetch(MEMOIR_API + '/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
        signal: llm.abort.signal,
      })
      const data = (await r.json().catch(() => ({}))) as CheckResult & { error?: unknown }
      if (!r.ok) {
        const msg = typeof data.error === 'string' ? data.error : 'HTTP ' + r.status
        fillDrawer(el('div', 'mm-empty', 'Could not check right now. ' + msg))
        return
      }
      renderCheck(data)
    } catch (e) {
      fillDrawer(el('div', 'mm-empty', 'Check failed: ' + (e instanceof Error ? e.message : String(e))))
    } finally {
      llm.done()
      busy = false
      checkBtn.disabled = false
      checkBtn.classList.remove('mm-checking')
      checkBtn.textContent = prevText
    }
  }

  checkBtn.addEventListener('click', () => {
    void runCheck()
  })

  /* visibility + lifecycle */

  function focusTextarea(): void {
    // By ruling, selecting the tab puts the caret in the text.
    // Plain focus() preserves the caret (a return visit lands where it left);
    // the fresh load below already placed it at the end of a real entry, or
    // at the start of a blank one.
    try {
      editor.focus({ preventScroll: true })
    } catch {
      try {
        editor.focus()
      } catch {
        /* a shim textarea may not implement focus */
      }
    }
  }

  function openJournal(): void {
    void load()
      .then(() => {
        if (loaded && !host.hidden) focusTextarea()
        // Asked for during the load, which may have read before it.
        if (readWanted) void refreshIfClean()
      })
      .catch(() => {
        /* reported inside */
      })
  }

  function reclaim(): void {
    rereads = 0
    readWanted = true
    void refreshIfClean()
  }

  function show(): void {
    host.hidden = false
    if (loaded) {
      // F47: after an outside edit (sync from the other machine) a page that
      // never re-read would conflict on every later save. A clean page
      // re-reads; a dirty one keeps its unsaved buffer.
      reclaim()
      focusTextarea()
    } else if (!loading) openJournal()
  }

  /** No timer may save, or read, what is dropped. */
  function clearTimers(): void {
    if (saveTimer !== null) window.clearTimeout(saveTimer)
    saveTimer = null
    unsavedSince = null
    missingSince = null
    stopRetry()
    stopReread()
    rereads = 0
    readWanted = false
  }

  /** Back to the page before its first load, with nothing of the text left. */
  function drop(): void {
    // F50: retire the session FIRST, so a load or write still running from it
    // cannot touch the next one when it lands, and no timer revives it.
    generation++
    clearTimers()
    inFlight = false
    queued = false
    answering = false
    loaded = false
    loading = false
    baseMtime = null
    setDirty(false)
    drafts.clear()
    setSaveState('ok')
    editor.value = ''
    editor.readOnly = true
    setStatus('')
  }

  function hide(): void {
    closePanel()
    host.hidden = true
  }

  return {
    show,
    hide,
    visible: () => !host.hidden,
    externalChange: () => {
      void refreshIfClean()
    },
    flush: async () => {
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer)
        saveTimer = null
      }
      // F50: wait out the running write instead of resolving over it — a
      // flush that returns while the write is still going reports success
      // for bytes that may still fail. No time cap: the §1.6 watchdog bounds
      // the quit handshake, and a bounded wait here is what cleared a buffer
      // under its own write.
      //
      // More than once, because a key that comes during a save is not in it, and
      // that is no refusal.  A refused save ends this at once: it throws.
      for (let i = 0; i < FLUSH_ROUNDS; i++) {
        await saveSettled()
        await flushSave()
        if (!dirty) return
      }
      throw { kind: 'conflict', message: 'the journal was not saved' }
    },
    isDirty: () => dirty,
    unsaved: () => dirty || inFlight,
    restoreDraft: (d) => {
      if (dirty || inFlight || d.path !== deps.path || d.baseMtimeMs === null) return false
      // A load still running would land over the restored text.
      generation++
      loading = false
      editor.value = d.text
      baseMtime = d.baseMtimeMs
      flags = d.flags
      loaded = true
      editor.readOnly = false
      unsavedSince = performance.now()
      setDirty(true)
      drafts.touch()
      setStatus('Editing')
      scheduleSave(SAVE_IDLE_MS)
      return true
    },
    keepMine: () => answer(keepMine),
    reloadFromDisk: () => answer(reloadFromDisk),
    retry: () => answer(() => flushSave().catch(() => {})),
    saveAgain: () => answer(saveAgain),
    discard: () => {
      drop()
      if (!host.hidden) openJournal()
    },
    reclaim,
    reset: () => {
      drop()
      // F48: leaving the page cancels the request behind it.
      abortLlm()
      busy = false
      checkBtn.disabled = false
      // F49: a switch that leaves the page visible strands a dead page (and a
      // dead tab) in the new vault — `openMemoir` early-returns on visible.
      host.hidden = true
      fillDrawer()
      closePanel()
    },
  }
}
