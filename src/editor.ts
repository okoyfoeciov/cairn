/**
 * src/editor.ts
 * Owner: 03.  Spec: CONTRACT.md §5.3 (the editor surface), §5.4 (headings),
 * §5.4.1 (the marker reveal), §5.4.2 (the inline title and its rename),
 * §5.11 (the harness seam), §5.12.6 (what the editor gives up),
 * §7.1 (the three structural rules), §7.2 (the autosave contract),
 * §7.3 cases 3/4/5/7/8/11, §1.6 (the flush-on-quit handshake), M70.
 *
 * EXACTLY ONE `EditorView` FOR THE PROCESS LIFETIME (M70).  A note switch and a
 * vault switch are both `view.setState(EditorState.create({ doc, extensions }))`;
 * spec-04 §13.4 step 3's `editor.close()` is STRUCK.
 *
 * WHAT §5.12.6 COSTS THIS MODULE: `.cm-scroller` stays a real scroller, so
 * `scrollIntoView`, viewport virtualisation, selection autoscroll and keyboard
 * paging are the platform's and are untouched.  But the editor is THE PANE
 * GENUINELY GIVING SOMETHING UP: scrolling now blocks on main-thread work.  So
 * the §7.2 autosave serialise MUST NOT run on a frame in which a scroll is in
 * flight — `scrollBusy()` below is that guard, and the debounce is what gives
 * the write somewhere else to go.  The §5.4.1 marker reveal is driven by
 * `selectionSet`, which a scroll does not raise, and the decoration rebuild is
 * bounded by `visibleRanges` (livepreview.ts).
 *
 * `@codemirror/language` and `@lezer/highlight` are NOT INSTALLED (M23) and MUST
 * NOT be added: `insertIndent`/`removeIndent` below exist solely to avoid the
 * one import (`indentWithTab` -> `indentMore`) that drags `HighlightStyle`,
 * `syntaxTree` and `StreamLanguage` back in.  The pinned set is
 * @codemirror/state 6.7.2, @codemirror/view 6.43.10, @codemirror/commands 6.11.0.
 *
 * ---------------------------------------------------------------------------
 * THE IPC SEAM IS AN INJECTION, NOT AN IMPORT.  This module declares the calls
 * it needs as a narrow structural interface and takes them from
 * `configureEditor()`, so a test hands it a transport of its own, and neither
 * the shell (§1.1, ipc.ts) nor §2's frame (note_frame.js) is known here.
 * ------------------------------------------------------------------------- */

import { ChangeDesc, Compartment, EditorSelection, EditorState, StateEffect, StateField } from '@codemirror/state'
import type { ChangeSpec, Extension, Text, TransactionSpec } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, keymap } from '@codemirror/view'
import type { Command, DecorationSet, ViewUpdate } from '@codemirror/view'
import { history, historyKeymap, standardKeymap } from '@codemirror/commands'

import {
  blockIndex,
  endTitleEditing,
  frontmatterEnd,
  linkClicks,
  livePreview,
  listHangingIndent,
  livePreviewAtomicRanges,
  registerTitleRenameHost,
  setInitialTitle,
  setTitle,
  titleField,
} from './livepreview'
import { tables } from './tables'
import { totp } from './totp'
import { findMatches } from './find'
import { basename, displayName, flashBad, sanitizeNameInput, utf8Length } from './inline-edit'
import { isSecretText, renameCredentialForm, renderSecrets, unsentCredentials } from './secrets'
import { sameVault, vaultRoot } from './session'
/* §5.4.5.  It is TWO extensions behind one name — a `StateField` that replaces
   the frontmatter range with the Properties block, and a `transactionFilter`
   that keeps the selection out of it.  Both have to be here rather than inside
   `livepreview.ts`: `block: true` decorations may not come from a `ViewPlugin`,
   which is what `livePreview` is. */
import { modelOf, properties } from './properties'
/* `openMenu` is THE ONE context-menu primitive (owner 04): the note viewer's
 * Copy/Paste rows (`clipMenu`) and its image row (`imageMenu`) are built by
 * it, never as a second floating list.  `menu.ts` imports only `icons.ts`, so
 * this is not a cycle. */
import { clipMenu, imageMenu, openMenu } from './menu'
/* §7.3 case 3's prompt.  `src/modal.ts` (owner 01) is THE ONLY MODAL IN THE APP
 * (§1.6.1, errata 3 Z4); this module does not draw one and must never grow one.
 * The import is a VALUE import, not a type import, because the guard below
 * calls it — which is also why the modal has to be a module and not a
 * dependency injected through `configureEditor`: the guard is called from
 * `entry-flows.ts`, which already has the modal, and threading it through a fourth
 * transport field would make it optional at exactly the call site where it is
 * the whole point. */
import { openModal } from './modal'
import { plainField } from './plain-field'
import { createDraftSender } from './draft'
import { probeClipboard, writeClipboard } from './clip'
import type { DraftBody } from './draft'
import { confirmOverwriteWithoutCopy, keepOtherVersion } from './conflict-copy'

/* ===========================================================================
 * 0.  The wire shapes this module consumes (see the header note).
 * ========================================================================= */

/** §1.5 `NoteRead`, structurally.  Decoded by note_frame.js (owner 02). */
export interface NoteReadLike {
  text: string
  mtimeMs: number
  flags: number
  bytes?: number
}

/** §1.5 `WriteReceipt`, structurally. */
export interface WriteReceiptLike {
  mtimeMs: number
}

/** §1.5 `VaultError`, structurally.  The frontend switches on `kind` and MUST
 *  NOT parse `message`, which is OS-localised (§1.5). */
export interface VaultErrorLike {
  kind: string
  message?: string
  /** `notFound`, `tooLarge` and some others say which file they mean. */
  path?: string
}

export interface EditorIpc {
  /** §1.3 command 8 + §2's frame, already decoded. */
  readNote(path: string): Promise<NoteReadLike>
  /** §1.3 command 9 + §2.3.  `create` is `false` on every autosave path (§7.1 rule 1). */
  writeNote(
    path: string,
    text: string,
    flags: number,
    baseMtimeMs: number | null,
    create: boolean
  ): Promise<WriteReceiptLike>
  /** §1.3's rename.  Returns §1.5 `RenameResult`; only `path` is read here. */
  renameEntry(path: string, name: string): Promise<{ path: string }>
  /** §1.3 command 10, for the copy that *Keep mine* makes first. */
  createNote(parent: string, name?: string): Promise<{ path: string }>
  /**
   * §1.3 command 26, optional so older test transports keep working.
   * The note viewer's context menu probes this to decide whether the
   * clipboard holds text (the Paste row).  See `clip.ts`.
   */
  readClipboardText?(): Promise<string>
  /**
   * §1.3 command 23, optional so older test transports keep working.
   * Copy's fallback when the browser's clipboard refuses.  See `clip.ts`.
   */
  writeClipboardText?(text: string): Promise<void>
  /**
   * §1.3 command 27 (§0.54 E107), optional so older test transports keep
   * working.  Copy image: a base64 PNG or JPEG data URL, put on the
   * clipboard by the main process.  There is no renderer fallback — the
   * async clipboard is the path that fails in an unfocused window.
   */
  writeClipboardImage?(dataUrl: string): Promise<void>
}

export type FlushReason =
  | 'idle' | 'max' | 'switch' | 'blur' | 'hidden' | 'close' | 'manual'
  /** §7.3 case 3 step 3's "Save and delete" (errata 3, Z5). */
  | 'delete'

export type OpenResult =
  | { ok: true; path: string; bytes: number }
  | { ok: false; path: string; err: VaultErrorLike }

/** spec-03 §9.5's four states.  Only `live` autosaves. */
export type NoteState = 'live' | 'conflict' | 'detached' | 'vault-lost'

export interface EditorHooks {
  /** §7.3 case 4 / §5.4.2: activePath and the tab label follow RenameResult.path. */
  onPathChanged?: (path: string) => void
  onDirtyChanged?: (dirty: boolean) => void
  onNoteStateChanged?: (state: NoteState, err: VaultErrorLike | null) => void
  /** The note is `live` and its last save was refused: why, for the bar.  Null once
   *  the text is on disk, is discarded, or another state says what is wrong. */
  onSaveProblem?: (err: VaultErrorLike | null) => void
  /** §0.64 E117: the unsaved text for the main process to hold; null once it
   *  is on disk or discarded. */
  onDraft?: (d: DraftBody | null) => void
  /** A background flush (idle, max, blur, hidden) that was refused. */
  onFlushError?: (reason: FlushReason, err: VaultErrorLike) => void
  /** §7.4: no note open.  The shell hides the tab.  There is no longer a
   *  `.empty-state` line to show — §0.45 E91 deleted it. */
  onEmpty?: () => void
}

/* ===========================================================================
 * 1.  Module state.  One view, one open note, one set of timers.
 * ========================================================================= */

const IDLE_MS = 800     // §7.2 — quiet period after the last keystroke
const MAX_MS = 5000     // §7.2 — ceiling, from the FIRST unsaved keystroke
const RETRY_MS = 5000   // §7.2 — after a save that was refused
/** A file that is not there may be on its way back: some programs save by deleting
 *  it first.  So it is looked for soon, and is gone only after a while. */
const RETRY_MISSING_MS = 1000
const GONE_AFTER_MS = 2000
const SCROLL_QUIET_MS = 120   // §5.12.6 — how long after a scroll event a frame is "in flight"
const CURSOR_LRU_MAX = 20     // spec-03 §9.6

interface OpenNote {
  path: string
  baseMtimeMs: number
  flags: number
  bytes: number
}

interface CursorMemo {
  anchor: number
  head: number
  scrollTop: number
  /** The text, and CodeMirror's record of the place in it: a line, and how far it
   *  is from the top of the pane.  `scrollTop` alone is another line each time,
   *  because the height of what was never drawn is a guess, and every open
   *  guesses again.  Null for a credentials note: its text is not kept, and its
   *  viewer draws all of it, so there the number is exact. */
  text: { doc: EditorState['doc']; place: Place } | null
}

interface Place {
  effect: StateEffect<unknown>
  /** The same place in numbers that can be read back: the first line in the pane,
   *  and how much of it is above the pane. */
  line: number
  above: number
}

let view: EditorView | null = null
let ipc: EditorIpc | null = null
let hooks: EditorHooks = {}

/* A secret file (`cairn-type: secrets` frontmatter) hides the CodeMirror view
 * entirely and renders `secrets.ts`'s viewer in its place — `src/secrets.ts`
 * is the design, this is only the switch.  The document stays loaded, so
 * dirty tracking, the §7.2 autosave and every note state keep working: the
 * viewer mutates through ordinary dispatches. */
let secretMode = false
let secretsRoot: HTMLElement | null = null
let secretsParent: HTMLElement | null = null

let open: OpenNote | null = null
let dirty = false
let noteState: NoteState = 'live'
let lastError: VaultErrorLike | null = null

/** Bumped on every document change; a flush that outlives its generation must
 *  not clear `dirty`, or the keystrokes typed during the write are lost. */
let docGen = 0

let idleTimer: ReturnType<typeof setTimeout> | null = null
let maxTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
/** Not a `NoteState`: the crash copy knows four, and this note is still `live`. */
let saveProblem: VaultErrorLike | null = null
/** When a save of the open note first found no file. */
let missingSince: number | null = null
let scrollingUntil = 0
let chain: Promise<unknown> = Promise.resolve()
/** How often each note was saved: a read that began before a save is out of date. */
const saves = new Map<string, number>()

/** The title's field, while one is open. */
let titleInput: HTMLInputElement | null = null
/** A note that changed on the disk while the title or a composed word was typed. */
let news: OpenNote | null = null

const cursors = new Map<string, CursorMemo>()
/** Two vaults can have a note at the same path. */
const cursorKey = (path: string): string => vaultRoot() + '\n' + path
/** The place at the top of any note. */
let top: Place | null = null
const editable = new Compartment()

/* In-note find (src/find.ts, KNOWN-ISSUES.md X-13).  The panel lives outside
 * this module and must not reach the module-private view, so document changes
 * are fanned out here: one listener set, notified from `onUpdate` below. */
const findListeners = new Set<() => void>()

function fail(kind: string, message?: string): VaultErrorLike {
  return message === undefined ? { kind } : { kind, message }
}

function asVaultError(e: unknown): VaultErrorLike {
  if (e && typeof e === 'object' && typeof (e as { kind?: unknown }).kind === 'string') {
    return e as VaultErrorLike
  }
  return fail('io', String(e))
}

const drafts = createDraftSender({
  snapshot: () => view === null || open === null || !dirty
    ? null
    : {
        path: open.path,
        text: view.state.doc.toString(),
        baseMtimeMs: open.baseMtimeMs,
        flags: open.flags,
        state: noteState,
      },
  send: (d) => hooks.onDraft?.(d),
  busy: scrollBusy,
})

/** Something the held copy records has changed while there is unsaved text. */
function touchDraft(): void {
  if (dirty && hooks.onDraft) drafts.touch()
}

function setDirty(v: boolean): void {
  if (dirty === v) return
  dirty = v
  if (!v) {
    drafts.clear()
    setSaveProblem(null)
  }
  hooks.onDirtyChanged?.(v)
}

function setSaveProblem(err: VaultErrorLike | null): void {
  if (err === null) missingSince = null
  if (saveProblem === err) return
  saveProblem = err
  hooks.onSaveProblem?.(err)
}

function setNoteState(s: NoteState, err: VaultErrorLike | null): void {
  noteState = s
  lastError = err
  if (s !== 'live') {
    cancelTimers()
    setSaveProblem(null)
  }
  touchDraft()
  reconfigureEditable()
  hooks.onNoteStateChanged?.(s, err)
}

/**
 * §9.5: `detached` and `vault-lost` are read-only; `conflict` stays editable.
 *
 * §0.45 E92 — THREE STATES, WHERE THIS USED TO HAVE TWO, and the third is the
 * one the user could see:
 *
 *   `open === null`           NOT AN EDITABLE SURFACE AT ALL
 *   detached / vault-lost     read-only, but still a document
 *   otherwise                 editable
 *
 * `EditorState.readOnly` FORBIDS EDITS AND STILL PAINTS A CARET.  It is a
 * transaction filter: it stops changes from being applied and changes nothing
 * about the DOM, so `.cm-content` keeps `contenteditable="true"` and Chromium
 * keeps blinking a caret in it.  With no note open that put a cursor in the
 * top-left of an empty pane, inviting the user to type into a document that
 * does not exist.
 *
 * `EditorView.editable.of(false)` is the one that clears `contenteditable`, and
 * the caret goes with it because **Cairn draws no cursor of its own**: there is
 * no `drawSelection` in `EXTENSIONS`, so the caret is the browser's native one
 * and `editor.css`'s `caret-color` merely colours it. Nothing to hide in CSS —
 * take away the editable host and there is no caret to begin with.
 *
 * THE TWO READ-ONLY STATES DELIBERATELY KEEP THEIRS. A detached or vault-lost
 * note still holds text the user may want to select and copy out — §7.3 case 5
 * exists so they can `Save as…` — and `base.css`'s blanket `user-select: none`
 * is lifted only for `[contenteditable="true"]`, so making those non-editable
 * would take the selection away with the caret. Empty is the only state with
 * nothing to lose.
 */
function reconfigureEditable(): void {
  if (!view) return
  if (open === null) {
    view.dispatch({
      effects: editable.reconfigure([
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
      ]),
    })
    return
  }
  const ro = noteState === 'detached' || noteState === 'vault-lost'
  view.dispatch({
    effects: editable.reconfigure(ro ? EditorState.readOnly.of(true) : []),
  })
}

/* ===========================================================================
 * 2.  Indentation — §7.1's twelve local lines, the reason
 *     `@codemirror/language` is not installed.
 * ========================================================================= */

const INDENT = '    '

/**
 * OBSIDIAN'S TAB IS CODEMIRROR'S `indentMore`, AND IT IS BOUND UNCONDITIONALLY.
 * `app.js:67972` is the markdown editor's own keymap entry —
 * `{ key: "Tab", run: () => (t.editor.indentList(), true),
 *    shift: () => (t.editor.unindentList(), true) }` — and `indentList` is
 * `this.exec("indentMore")` (`:41325`), which is `VH(this.cm6)` (`:53175`),
 * which is the library's `indentMore`. There is no list branch and no
 * cursor branch: Tab indents the LINES the selection touches, empty selection
 * included. Shift-Tab is `indentLess` by the same route.
 *
 * ── LINES, NEVER RANGES: THE OTHER WAY IS DATA LOSS ────────────────────────
 * An insert at `range.from`..`range.to` REPLACES a non-empty selection: select
 * three paragraphs, press Tab, and four spaces stand where the text was. And a
 * Shift-Tab per range dedents only the line holding `range.from`. spec-03 §7.1
 * says "at each selection range", which is true of a cursor and wrong of a
 * selection; that sentence is struck.
 *
 * ── WHY IT IS STILL LOCAL ──────────────────────────────────────────────────
 * M23 is a SOURCE ban and it stands: `@codemirror/language` is not imported
 * here, and `indentMore` cannot be borrowed from `@codemirror/commands` without
 * taking that package's `indentUnit` facet with it. So `changeBySelectedLine`,
 * `indentMore` and `indentLess` are transcribed from
 * `@codemirror/commands/dist/index.js:1567/1618/1630` against `INDENT` as the
 * unit. It is ~35 lines where §7.1 promised twelve; the twelve were the wrong
 * twelve.
 *
 * ── ONE DIVERGENCE, RECORDED AND NOT TAKEN ─────────────────────────────────
 * Obsidian's indent unit is a TAB by default (`useTab: true`, `tabSize: 4`), so
 * its Tab writes `\t` where Cairn writes four spaces. Both RENDER at the same
 * 36px — §0.51 E99 quantises "a whole tab or four whole spaces" to one indent
 * level precisely because Obsidian does — so this is invisible and it changes
 * the BYTES in the user's file. spec-03 §7.1 pinned four spaces; changing it is
 * a ruling about what this app writes into somebody's vault, not a fix.
 */

/** `@codemirror/commands:1567`'s `changeBySelectedLine`, transcribed. */
function changeBySelectedLine(
  state: EditorState,
  f: (line: { from: number; to: number; number: number; text: string }, changes: ChangeSpec[]) => void,
): TransactionSpec {
  let atLine = -1
  return state.changeByRange((range) => {
    const changes: ChangeSpec[] = []
    for (let pos = range.from; pos <= range.to;) {
      const line = state.doc.lineAt(pos)
      // `range.empty || range.to > line.from` is what stops a selection that
      // ENDS at a line start from indenting that line as well.
      if (line.number > atLine && (range.empty || range.to > line.from)) {
        f(line, changes)
        atLine = line.number
      }
      pos = line.to + 1
    }
    const set = state.changes(changes)
    return {
      changes,
      // `mapPos(_, 1)` associates forward, so a selection that started at a
      // line's first character still covers the same TEXT afterwards rather
      // than swallowing the indent that was just inserted in front of it.
      range: EditorSelection.range(set.mapPos(range.anchor, 1), set.mapPos(range.head, 1)),
    }
  })
}

/** Columns, counting a tab to the next multiple of `tabSize`. CM's `countColumn`. */
function columnsOf(ws: string, tabSize: number): number {
  let n = 0
  for (const ch of ws) n = ch === '\t' ? n + tabSize - (n % tabSize) : n + 1
  return n
}

const insertIndent: Command = (v) => {
  if (v.state.readOnly) return false
  v.dispatch(
    changeBySelectedLine(v.state, (line, changes) => {
      changes.push({ from: line.from, insert: INDENT })
    }),
    { scrollIntoView: true, userEvent: 'input.indent' }
  )
  return true
}

const removeIndent: Command = (v) => {
  const state = v.state
  if (state.readOnly) return false
  v.dispatch(
    changeBySelectedLine(state, (line, changes) => {
      const space = /^\s*/.exec(line.text)?.[0] ?? ''
      if (!space) return
      // ONE LEVEL, MEASURED IN COLUMNS, NOT `INDENT.length` CHARACTERS: a line
      // indented with a tab is one level in, and stripping four CHARACTERS off
      // it would take the whole tab and leave nothing — which is right — while
      // a line of `\t\t` must lose one tab and keep one. Columns are the only
      // unit in which "one level" means the same thing for both spellings.
      const want = ' '.repeat(Math.max(0, columnsOf(space, state.tabSize) - INDENT.length))
      let keep = 0
      while (keep < space.length && keep < want.length && space[keep] === want[keep]) keep++
      changes.push({ from: line.from + keep, to: line.from + space.length, insert: want.slice(keep) })
    }),
    { userEvent: 'delete.dedent' }
  )
  return true
}

/* ===========================================================================
 * 3.  The extension set (spec-03 §7.1).
 * ========================================================================= */

function onUpdate(u: ViewUpdate): void {
  if (!u.docChanged) return
  docGen++
  setDirty(true)
  touchDraft()
  scheduleAutosave()
  // Entering secret mode, leaving it, or re-rendering inside it.  The full
  // marker walk runs only when it can change the answer: already in secret
  // mode, or a first line that is a frontmatter opener.
  if (secretMode || u.state.doc.line(1).text === '---') syncSecretMode()
  for (const cb of [...findListeners]) {
    try {
      cb()
    } catch {
      /* a find listener must never break autosave */
    }
  }
}

/**
 * Re-evaluate the secret switch against the live document and reconcile the
 * pane.  Re-rendering on every document change while in secret mode is also
 * what re-masks every shown secret — the safe direction to fail in.
 *
 * THE TAKEOVER HIDES `#ed`, THE HOST — never the CM6 view itself, and that
 * is load-bearing twice over.  First, CM6's own base theme carries
 * `display: flex !important` on `.cm-editor`, and a stylesheet `!important`
 * outranks a normal inline style (§0.24.5 E53's mechanism): a plain
 * `view.dom.style.display = 'none'` is silently dead, and only `setProperty`
 * with the priority reaches it.  Second, and the one that shipped a black
 * pane: `#ed` is `height: 100%`, so an emptied-but-visible `#ed` keeps
 * occupying the whole pane and the viewer beside it is laid out BELOW the
 * fold, where `.editor`'s `overflow: hidden` clips it — mounted, rendered,
 * asserted present by every probe, and invisible.  Hiding the host costs
 * neither fight: `.editor.is-secret > #ed { display: none }` is an ordinary
 * rule over an ordinary element.
 */
function syncSecretMode(): void {
  if (!view || !secretsRoot) return
  // The frontmatter alone: this runs on every keystroke in a note that has
  // one, and the whole text can be megabytes of pasted images.
  const doc = view.state.doc
  const end = frontmatterEnd(doc)
  const next = open !== null && end >= 0 && isSecretText(doc.sliceString(0, end))
  if (next !== secretMode) {
    secretMode = next
    secretsParent?.classList.toggle('is-secret', next)
    secretsRoot.hidden = !next
  }
  if (next && open) renderSecrets(secretsRoot, view, cursorKey(open.path))
}

/**
 * §0.43 — SCROLL PAST THE END, and it is HALF the editor, not a line.
 *
 * Found in a user's DevTools screenshot of Obsidian, not by reading its CSS:
 * `.cm-content` carries an INLINE `padding-bottom`, 515px on a 1030.4px
 * scroller and 365px on the same editor shrunk by an open DevTools — i.e.
 * **exactly half the scroller's height**, recomputed as the editor resizes.
 * Cairn had none, so a note stopped dead at its last line while Obsidian lets
 * you pull that line up to the middle of the screen.
 *
 * IT IS ALSO MOST OF A 778px MYSTERY. Cairn's document measured 778px shorter
 * than Obsidian's for the same note, and three passes went looking for missing
 * content. There is none: 4292.7 − 515 = 3777.7 against Cairn's 3771.9. The
 * "missing" height was this padding.
 *
 * `@codemirror/view` ships its own `scrollPastEnd()`, and it is NOT this: it
 * pads by `editorHeight − defaultLineHeight`, a whole screen less one line.
 * The shape of the plugin below is that function's (a `ViewPlugin` whose value
 * provides `contentAttributes`, so the padding lands as an attribute CM6 owns
 * rather than a DOM write of ours); the NUMBER is Obsidian's own.
 *
 * spec-03 §8.2's `.cm-content { padding: … 30vh }` is STRUCK and stays struck —
 * that was a static 30% of the VIEWPORT in a stylesheet, and this is 50% of the
 * SCROLLER, maintained by the editor.
 */
class ScrollPastEnd {
  height = -1
  attrs: { style: string } = { style: 'padding-bottom: 0px' }

  constructor(view: EditorView) { this.read(view) }

  update(u: ViewUpdate): void {
    if (u.geometryChanged || u.viewportChanged) this.read(u.view)
  }

  private read(view: EditorView): void {
    const want = Math.max(0, Math.round(view.scrollDOM.clientHeight / 2))
    if (want === this.height) return
    this.height = want
    this.attrs = { style: `padding-bottom: ${want}px` }
  }
}

const scrollPastEnd = ViewPlugin.fromClass(ScrollPastEnd, {
  provide: (p) => EditorView.contentAttributes.of((v) => v.plugin(p)?.attrs ?? null),
})

/**
 * In-note find's mark layer (src/find.ts drives it through
 * `setFindHighlightInView` below).
 *
 * The panel keeps focus while it is open, so the editor is BLURRED while the
 * user reads the matches — and the editor's own selection is not a reliable
 * highlight there.  These marks are ordinary decorations and paint regardless
 * of focus: every match takes `.cm-find-match`, the current one
 * `.cm-find-current`.  A fresh `EditorState` (note switch, empty) builds fresh
 * fields, so the marks die with the note and nothing has to clear them there;
 * hiding or destroying the panel clears through the effect.
 */
export interface FindHighlightSpec {
  query: string
  caseSensitive: boolean
  from: number
  to: number
}

export const setFindHighlight = StateEffect.define<FindHighlightSpec>()

export const findSpecField = StateField.define<FindHighlightSpec>({
  create: () => ({ query: '', caseSensitive: false, from: -1, to: -1 }),
  update: (v, tr) => {
    for (const e of tr.effects) if (e.is(setFindHighlight)) return e.value
    return v
  },
})

const FIND_MATCH = Decoration.mark({ class: 'cm-find-match' })
const FIND_CURRENT = Decoration.mark({ class: 'cm-find-current' })

function findDeco(state: EditorState): DecorationSet {
  const spec = state.field(findSpecField)
  if (spec.query === '') return Decoration.none
  const { matches } = findMatches(state.doc.toString(), spec.query, spec.caseSensitive)
  if (matches.length === 0) return Decoration.none
  const out = []
  for (const m of matches) {
    out.push((m.from === spec.from && m.to === spec.to ? FIND_CURRENT : FIND_MATCH).range(m.from, m.to))
  }
  return Decoration.set(out, true)
}

export const findHighlightDeco = StateField.define<DecorationSet>({
  create: (state) => findDeco(state),
  update: (deco, tr) => {
    if (!tr.docChanged && !tr.effects.some((e) => e.is(setFindHighlight))) return deco
    return findDeco(tr.state)
  },
  provide: (f) => EditorView.decorations.from(f),
})

/** F80/F81/F82: whether a drag carries anything the editor must refuse — a
 *  tree row (the private MIME) or files. Pure, so the refusal rule is
 *  unit-testable without manufacturing a DropEvent. */
export function refuseDrop(
  dt: { types: ArrayLike<string> | readonly string[]; files?: ArrayLike<unknown> | null } | null,
): boolean {
  if (!dt) return false
  const types = Array.from(dt.types as ArrayLike<string>)
  if (types.includes('application/x-cairn-paths')) return true
  return !!dt.files && dt.files.length > 0
}

/**
 * Pasted clipboard images land inline as `![pasted image](data:…)` — the one
 * image use case.  A data URL keeps the image in the note's own text, so no
 * core change (the tree holds notes and books, not note attachments), no IPC
 * addition and no attachment
 * folder are owed.
 *
 * `firstClipboardImage` is the pure pick rule — the first `image/*` file, or
 * null — unit-testable without manufacturing a ClipboardEvent, like
 * `refuseDrop` above.  `blobToDataUrl` converts through `arrayBuffer` + `btoa`
 * rather than `FileReader`, so it runs identically in the renderer and in the
 * Node harness.
 */
export interface ClipboardImageLike {
  readonly type: string
  arrayBuffer(): Promise<ArrayBuffer>
}

export function firstClipboardImage(
  dt: { files?: ArrayLike<ClipboardImageLike> | null } | null,
): ClipboardImageLike | null {
  const files = dt?.files
  if (!files) return null
  for (let i = 0; i < files.length; i++) {
    const f = files[i] as ClipboardImageLike | undefined
    if (f !== undefined && typeof f.type === 'string' && f.type.startsWith('image/')) return f
  }
  return null
}

export async function blobToDataUrl(blob: ClipboardImageLike): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, Array.from(buf.subarray(i, i + CHUNK)) as number[])
  }
  return `data:${blob.type};base64,${btoa(bin)}`
}

/**
 * §0.54 E107 — the data URL command 27 is handed for Copy image.
 * The main process decodes through `nativeImage`, which reads PNG and JPEG
 * only (GIF, WEBP, BMP and SVG come back empty, measured), so those two cross
 * byte for byte — Obsidian's own copy does the same — and anything else goes
 * through `toPng`.  The pattern is command 27's own guard, so the two ends
 * agree on what passes through; a pass-through it still cannot decode is
 * redrawn by `copyPastedImage`.  Pure, like `firstClipboardImage`.
 */
const CLIPBOARD_IMAGE_RE = /^data:image\/(?:png|jpeg);base64,/

export function clipboardImageUrl(src: string, toPng: (src: string) => string): string {
  return CLIPBOARD_IMAGE_RE.test(src) ? src : toPng(src)
}

/** `toPng` for a rendered image: its decoded pixels, redrawn at natural
 *  size.  A data URL never taints the canvas (measured, SVG included). */
function redrawAsPng(img: HTMLImageElement): string {
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  const g = c.getContext('2d')
  if (!g) throw new Error('no 2d canvas to redraw the image on')
  g.drawImage(img, 0, 0)
  const url = c.toDataURL('image/png')
  // An over-large canvas answers `data:,` instead of throwing.
  if (!CLIPBOARD_IMAGE_RE.test(url)) throw new Error('the image is too large to redraw')
  return url
}

/**
 * The pasted image under a right-click, or null.  The X is part of the image
 * here: its own mousedown takes the left button only.  An image that did not
 * decode is not offered — Copy image could not act (§9 E4) — and the click
 * falls through to the Copy/Paste rows.
 */
function pastedImageAt(target: EventTarget | null): HTMLImageElement | null {
  if (!(target instanceof Element)) return null
  const img = target.closest('.nc-img-wrap')?.querySelector('.nc-img')
  return img instanceof HTMLImageElement && img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null
}

function copyPastedImage(img: HTMLImageElement): void {
  const report = (e: unknown): void => {
    let msg: string
    try { msg = e instanceof Error ? e.message : JSON.stringify(e) ?? String(e) } catch { msg = String(e) }
    console.error('cairn[image-copy]: ' + msg)
  }
  const write = ipc?.writeClipboardImage
  if (!write) {
    report('no clipboard IPC is configured')
    return
  }
  const src = img.src
  let url: string
  try {
    url = clipboardImageUrl(src, () => redrawAsPng(img))
  } catch (e) {
    report(e)
    return
  }
  void write(url).catch((e: unknown) => {
    // A pass-through the main process could not decode: the label said PNG or
    // JPEG and `nativeImage` trusts it, while the engine sniffed the bytes and
    // decoded them (a misnamed file pastes that way).  Redraw it once.
    if (url !== src) {
      report(e)
      return
    }
    let png: string
    try {
      png = redrawAsPng(img)
    } catch (e2) {
      report(e2)
      return
    }
    void write(png).catch(report)
  })
}

/** The core saves no longer note, and opens none (`MAX_NOTE_BYTES` in core-ts). */
const MAX_NOTE_BYTES = 8 * 1024 * 1024

/** Over the selection of the open note.  Not when it would make the note too big:
 *  no save would work after that. */
export async function pastePicture(url: string): Promise<void> {
  if (!view || !open) return
  const { doc, selection: { main: sel } } = view.state
  const insert = `![pasted image](${url})`
  const bytes = utf8Length(doc.toString()) - utf8Length(doc.sliceString(sel.from, sel.to)) + insert.length
    + (open.flags & 1 ? doc.lines - 1 : 0) + (open.flags & 2 ? 3 : 0) // CRLF line ends, a BOM (§2.4)
  if (bytes > MAX_NOTE_BYTES) {
    await openModal({
      title: 'This picture is too big for the note.',
      detail: 'With it the note would be over 8 MB, and Cairn could not save it.',
      buttons: [{ id: 'cancel', label: 'OK' }],
      defaultId: 'cancel',
    })
    return
  }
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    scrollIntoView: true,
    userEvent: 'input.paste-image',
  })
}

/**
 * The line end behind the properties stays when it is the last one, or when text
 * would come up to the closing `---`.  What is typed next would go into the hidden
 * last line of the block.  An empty line with more below it goes like any other.
 */
const keepLineAfterProperties: Command = ({ state }) => {
  const { empty, head } = state.selection.main
  if (!empty || head === 0) return false
  const line = state.doc.lineAt(head)
  if (line.from !== head || (line.length === 0 && head < state.doc.length)) return false
  const { end, entries } = modelOf(state.doc)
  return entries !== null && head === end + 1
}

const EXTENSIONS: Extension[] = [
  blockIndex,
  livePreview,
  /* F80/F81/F82: file drops and tree-row drags land nowhere. CM6's default
     drop reads every File whole (an 8 s freeze at 400 MB, then every save
     refused) and inserts into whichever note is open when the read FINISHES —
     including the secrets note, where the viewer never shows it. Obsidian
     never inlines a dropped file's contents, so refusal is transcription,
     not divergence. Tree drags carry the private MIME below; anything else
     with files is refused for the same reason. Returning true stops CM6's
     own handler from running at all. */
  EditorView.domEventHandlers({
    drop(event, _view) {
      if (refuseDrop(event.dataTransfer)) {
        event.preventDefault()
        return true
      }
      return false
    },
    dragover(event, _view) {
      if (refuseDrop(event.dataTransfer)) {
        event.preventDefault()
      }
    },
    // Not yet: the browser puts the finished word into the text after this event.
    compositionend() { setTimeout(showNews) },
    /* Pasted clipboard images land inline; everything else pastes as CM6
       pastes it.  Returning true stops CM6's own handler, which would
       otherwise insert the file's name (or nothing) beside our markdown. */
    paste(event, v) {
      const file = firstClipboardImage(event.clipboardData)
      if (!file) return false
      if (v.state.readOnly || open === null || secretMode) return false
      event.preventDefault()
      // F38's shape at paste scale: the read is async and the user may switch
      // notes while it is in flight — the image then belongs to neither note,
      // so it is dropped rather than written into the wrong one.
      const note = open
      void blobToDataUrl(file).then((url) => {
        if (open === note && !v.state.readOnly) return pastePicture(url)
      }).catch((e: unknown) => {
        console.error('cairn[image-paste]: ' + (e instanceof Error ? e.message : String(e)))
      })
      return true
    },
  }),
  /* §0.38 E85 — the link click, `KNOWN-ISSUES.md` LP-1 closed.  A `click`
     handler and not `mousedown`, which is Obsidian's own choice and load-
     bearing: it bails on a non-collapsed selection, so a drag that selects the
     text of a link does not navigate on release. */
  linkClicks,
  /* §0.31 E75 — the hanging indent on a wrapped list line.  A ViewPlugin with
     no decorations: it measures the bullet's prefix and writes `text-indent` /
     `padding-inline-start` on the line element inside CM6's own measure cycle,
     which is Obsidian's own mechanism and the only one that can answer for a
     prefix whose width is whatever the font makes it. */
  listHangingIndent,
  titleField,
  /* AFTER `titleField`, and the order is load-bearing for the reading order:
     the title is a block widget at position 0 with `side: -1`, so it renders
     BEFORE anything covering `[0, n]`, and the Properties block covering the
     frontmatter therefore lands between the title and the first body line —
     which is where Obsidian puts it (`sizerEl.prepend(metadataEditor)` then
     `sizerEl.prepend(inlineTitleEl)`, app.js 1.12.7). */
  properties,
  /* §0.40 E87 — a markdown table renders as a table.  AFTER `properties` for
     the same reason `properties` is after `titleField`: both are block
     replacements from a StateField, and the reading order is the order the
     ranges appear in the document, which CM6 resolves by position — the only
     thing declaration order decides here is that `tableIndex` is initialised
     before the field that reads it. */
  tables,
  /* §0.46 E94 — the `totp` fenced block.  AFTER `tables` for the same reason
     `tables` is after `properties`: these are all block widgets and CM6 takes
     block decorations in the order their fields are declared.  It contributes
     ONE field — `blockIndex` (from `livePreview`) and `editorFocused` (from
     `tables`) are already in the set, and this reads both rather than adding a
     second fence scanner or a second focus reporter. */
  totp,
  livePreviewAtomicRanges,
  /* In-note find's mark layer.  A pure mark set alongside the others: no block
     widget, no ordering constraint, initialised with the rest per M70. */
  findSpecField,
  findHighlightDeco,
  EditorView.lineWrapping,
  scrollPastEnd,
  EditorView.darkTheme.of(true),
  history({ minDepth: 40, newGroupDelay: 400 }),
  keymap.of([
    { key: 'Backspace', run: keepLineAfterProperties, shift: keepLineAfterProperties },
    { key: 'Mod-Backspace', mac: 'Alt-Backspace', run: keepLineAfterProperties },
    { mac: 'Mod-Backspace', run: keepLineAfterProperties },
    ...historyKeymap,
    ...standardKeymap,
    { key: 'Tab', run: insertIndent, shift: removeIndent, preventDefault: true },
    // Must return true: that is what cancels the key's default action.
    { key: 'Mod-s', run: () => { void flushNow('manual').catch(() => {}); return true } },
  ]),
  EditorState.tabSize.of(4),
  editable.of([]),
  EditorView.contentAttributes.of({
    spellcheck: 'false',
    autocorrect: 'off',
    autocapitalize: 'off',
    translate: 'no',
    'aria-label': 'Note editor',
  }),
  EditorView.updateListener.of(onUpdate),
]

/* ===========================================================================
 * 4.  Mounting.
 * ========================================================================= */

export function configureEditor(transport: EditorIpc): void {
  ipc = transport
}

export function setEditorHooks(h: EditorHooks): void {
  hooks = h
}

export function mountEditor(host: HTMLElement): void {
  if (view) return
  setInitialTitle(null)
  view = new EditorView({
    parent: host,
    state: EditorState.create({ doc: '', extensions: EXTENSIONS }),
  })
  top = placeOf(view)
  // The secrets viewer lives beside `#ed`, not inside it: hiding the CM6
  // view must not hide the viewer with it.
  const parent = host.parentElement ?? null
  if (parent) {
    const root = document.createElement('div')
    root.className = 'nc-secrets'
    root.hidden = true
    parent.appendChild(root)
    secretsRoot = root
    secretsParent = parent
  }
  reconfigureEditable()

  // §5.12.6: one number written per scroll frame, nothing read.  A
  // layout-forcing read here would cost a frame on every frame of every fling.
  view.scrollDOM.addEventListener(
    'scroll',
    () => { scrollingUntil = performance.now() + SCROLL_QUIET_MS },
    { passive: true }
  )

  // THE NOTE VIEWER'S CONTEXT MENU (Copy/Paste).  Guarded: the unit harness
  // mounts with a `dom` that has no `addEventListener`.
  if (typeof (view.dom as unknown as { addEventListener?: unknown }).addEventListener === 'function') {
    view.dom.addEventListener('contextmenu', onEditorContextMenu)
  }

  registerTitleRenameHost({ begin: beginTitleRename })

  window.addEventListener('resize', layOutAnew)

  // §7.2's unconditional flush points that belong to the window, not the shell.
  window.addEventListener('blur', () => { void backgroundFlush('blur') })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void backgroundFlush('hidden')
  })

  installPixeltestSeams()
}

export function focusEditor(): void {
  if (secretMode) return
  view?.focus()
}

/** Counts right-clicks, so a clipboard probe that lands late can tell it was
 *  superseded. */
let menuSeq = 0

/**
 * THE NOTE VIEWER'S CONTEXT MENU: Copy and/or Paste over
 * `menu.ts`'s one primitive — or, over a pasted image, its Copy image
 * (§0.54 E107).
 *
 * `preventDefault()` is synchronous and unconditional (the tree's §0.13 E15
 * rationale applies verbatim: without it the engine opens its own menu as
 * well as ours).  The rows are decided ASYNCHRONOUSLY — the clipboard probe
 * is an IPC round trip — and the menu opens at the event's own point, so no
 * caret is moved and no layout is read to get there.
 *
 * Copy is offered on a non-empty selection in ANY state that holds text,
 * including the read-only ones: `detached`/`vault-lost` keep their selection
 * precisely so it can still be copied out (see `reconfigureEditable`).
 * Paste additionally needs an editable document, so the read-only states
 * never offer it.  When neither holds, no menu opens at all.
 */
function onEditorContextMenu(ev: MouseEvent): void {
  if (!view || secretMode || open === null) return
  ev.preventDefault()
  const x = ev.clientX
  const y = ev.clientY
  const seq = ++menuSeq
  // §0.54 E107: a pasted image answers first, and in every state — copying an
  // image out of a read-only note is still only a copy.  No clipboard probe is
  // owed, so its menu opens now.
  const img = pastedImageAt(ev.target)
  if (img !== null) {
    openMenu(imageMenu({ copy: () => copyPastedImage(img) }), { x, y, label: 'Image actions', cls: 'ctx-clip' })
    return
  }
  // Decided twice: this synchronous pass only skips the probe when there is
  // provably nothing to offer (no selection, and paste refused) — the rows
  // themselves are read after the probe lands, against the live state.
  if (view.state.selection.main.empty && view.state.readOnly) return
  void (async () => {
    const clip = await probeClipboard(ipc?.readClipboardText)
    const v = view
    // A later right-click supersedes this one while its probe was in flight:
    // its menu (an image's opens at once) must not be replaced by this one.
    if (!v || secretMode || open === null || seq !== menuSeq) return
    const hasSelection = !v.state.selection.main.empty
    const canPaste = !v.state.readOnly && clip.length > 0
    if (!hasSelection && !canPaste) return
    openMenu(
      clipMenu({
        hasSelection,
        canPaste,
        copy: () => {
          const vv = view
          const s = vv?.state.selection.main
          if (!vv || !s || s.empty) return
          writeClipboard(vv.state.doc.sliceString(s.from, s.to), ipc?.writeClipboardText, (e) => {
            const why = e === null ? 'clipboard write failed and no IPC fallback is configured'
              : e instanceof Error ? e.message : String(e)
            console.error('cairn[editor-copy]: ' + why)
          })
        },
        paste: () => {
          const vv = view
          if (!vv || secretMode || open === null || vv.state.readOnly) return
          if (!clip) return
          const s = vv.state.selection.main
          vv.dispatch({
            changes: { from: s.from, to: s.to, insert: clip },
            scrollIntoView: true,
            userEvent: 'input.paste',
          })
        },
      }),
      { x, y, label: 'Note actions', cls: 'ctx-clip' }
    )
  })()
}

export function isDirty(): boolean {
  return dirty
}

export function currentPath(): string | null {
  return open ? open.path : null
}

export function currentNoteState(): NoteState {
  return noteState
}

/**
 * §7.3 cases 5 and 8: the file, or the vault, is there again, and the note is an
 * ordinary one.  Unsaved text is saved with the time of the version it was typed
 * on, so a file that changed meanwhile answers with the conflict bar.  Without
 * unsaved text the note is read again.
 */
async function comeBack(): Promise<void> {
  setNoteState('live', null)
  if (dirty) scheduleAutosave()
  else await reread()
}

export async function resumeAfterVaultRestored(): Promise<void> {
  if (noteState === 'vault-lost' && open) await comeBack()
}

export async function returnFromDetached(): Promise<void> {
  if (noteState === 'detached' && open) await comeBack()
}

export function lastNoteError(): VaultErrorLike | null {
  return lastError
}

/* ===========================================================================
 * 5.  Opening, switching and the empty state.
 * ========================================================================= */

function placeOf(v: EditorView): Place {
  const { scrollTop } = v.scrollDOM
  const line = v.lineBlockAtHeight(scrollTop)
  return { effect: v.scrollSnapshot(), line: line.from, above: scrollTop - line.top }
}

/** The caret and the reading place of the open note, for when it is opened again.
 *
 *  `note-tab.ts` calls this before another surface takes the pane: a hidden
 *  scroller answers 0, and then what was read before it was hidden must stay. */
export function rememberCursor(): void {
  const scroller = secretMode ? secretsRoot : view?.scrollDOM
  if (!view || !open || !scroller || scroller.clientHeight === 0) return
  const { anchor, head } = view.state.selection.main
  const key = cursorKey(open.path)
  cursors.delete(key)
  cursors.set(key, {
    anchor,
    head,
    scrollTop: scroller.scrollTop,
    text: secretMode ? null : { doc: view.state.doc, place: placeOf(view) },
  })
  while (cursors.size > CURSOR_LRU_MAX) {
    const oldest = cursors.keys().next()
    if (oldest.done) break
    cursors.delete(oldest.value)
  }
}

/** The pane shows the open note again that `rememberCursor` was called for.
 *
 *  While it was hidden, CodeMirror drew it for a pane without a size, and what is
 *  above the reading place can have another height now (a table without the
 *  focus).  By itself it looks 50 ms after a change of size.  This makes it look
 *  before the next frame is painted, and go back to the place. */
export function showAgain(): void {
  if (!view || !open) return
  const text = cursors.get(cursorKey(open.path))?.text
  if (text?.doc.eq(view.state.doc)) goTo(view, text.place)
  else view.requestMeasure()
}

/** The window has another size: the note is laid out as if it were opened now.
 *
 *  At a start it was laid out in the small window that nobody sees yet, and when
 *  the pane gets wider CodeMirror keeps the heights it guessed for the lines it has
 *  not drawn: a long list stays three times too tall.  Only until the user does
 *  something, because a new layout would empty a form in the note. */
function layOutAnew(): void {
  if (!view || !open || secretMode || navigator.userActivation?.hasBeenActive || view.scrollDOM.scrollTop > 0) return
  view.setState(view.state)
}

/** §7.3 case 4 / §5.4.2: re-key the caret memo in the same step as the path. */
function rekeyCursor(from: string, to: string): void {
  const memo = cursors.get(cursorKey(from))
  cursors.delete(cursorKey(from))
  if (memo) cursors.set(cursorKey(to), memo)
  renameCredentialForm(cursorKey(from), cursorKey(to))
}

/** §9.6: on delete, evict.  A recreated path is a different note. */
export function forgetCursor(path: string): void {
  cursors.delete(cursorKey(path))
  renameCredentialForm(cursorKey(path), null)
}

/** Which notes hold a credential that was typed and not sent, in words for a
 *  dialog.  Null: none. */
export function unsentCredentialPlaces(): string | null {
  const here = cursorKey('')
  const places = unsentCredentials().map((key) => {
    if (key.startsWith(here)) return '\u201c' + displayName(key.slice(here.length)) + '\u201d'
    const [root = '', path = ''] = key.split('\n')
    return '\u201c' + displayName(path) + '\u201d of the vault \u201c' + basename(root) + '\u201d'
  })
  return places.length > 0 ? places.join(' and in ') : null
}

function buildDoc(path: string, text: string): EditorState {
  // F42/F84: building the state can THROW (a decoration or widget over the
  // note's text). Callers build first and only assign `open` after success,
  // so a failed open leaves the previous note bound to its own path.
  // Set the title BEFORE the state exists so it is present on the very first
  // layout: the first body line's box top is then 116.0096 from frame one
  // (§5.4.2).
  setInitialTitle(displayName(path))
  return EditorState.create({ doc: text, extensions: EXTENSIONS })
}

/** Assign `open` first: whether the pane is a secrets viewer is read from it.
 *  FALSE when no place in this note is known: the pane then still has the scroll
 *  position of whatever was in it before. */
function applyDoc(v: EditorView, path: string, next: EditorState): boolean {
  settlePlace = null
  v.setState(next)
  syncSecretMode()
  const memo = cursors.get(cursorKey(path))
  if (!memo) return false
  if ((memo.text === null) !== secretMode) {
    // It has become a credentials note, or stopped being one.
    cursors.delete(cursorKey(path))
    return false
  }
  if (memo.text === null) {
    scrollSecrets(memo.scrollTop)
    return true
  }
  const { doc } = v.state
  if (!memo.text.doc.eq(doc)) {
    // Another program changed it.  The caret and the reading place go with the
    // words around them, not to the same number of letters or pixels.
    const to = follow(memo.text.doc, doc)
    memo.anchor = to(memo.anchor)
    memo.head = to(memo.head)
    memo.text = { doc, place: placeAt(memo.text.place, memo.text.doc, to(memo.text.place.line)) }
  }
  v.dispatch({ selection: EditorSelection.range(memo.anchor, memo.head) })
  goTo(v, memo.text.place)
  return true
}

/** Where a place in one text is in the text that came after it. */
function follow(was: Text, now: Text): (pos: number) => number {
  const shorter = Math.min(was.lines, now.lines)
  let start = 0
  while (start < shorter && was.line(start + 1).text === now.line(start + 1).text) start++
  let end = 0
  while (end < shorter - start && was.line(was.lines - end).text === now.line(now.lines - end).text) end++

  /** Between the two equal parts, the same line can have moved a little. */
  const nearest = (n: number, text: string): number => {
    const last = now.lines - end
    const near = Math.min(n, Math.max(last, start + 1), now.lines)
    if (text.trim() === '') return near
    for (let d = 0; near - d > start || near + d <= last; d++) {
      if (near - d > start && now.line(near - d).text === text) return near - d
      if (near + d <= last && now.line(near + d).text === text) return near + d
    }
    return near
  }

  return (pos) => {
    const from = was.lineAt(pos)
    const to = now.line(
      from.number <= start ? from.number
        : from.number > was.lines - end ? from.number + now.lines - was.lines
          : nearest(from.number, from.text),
    )
    const before = pos - from.from
    const after = from.length - before
    let same = 0
    while (same < before && from.text[same] === to.text[same]) same++
    if (same === before) return to.from + before
    let tail = 0
    const most = Math.min(after, to.length - same)
    while (tail < most && from.text[from.length - 1 - tail] === to.text[to.length - 1 - tail]) tail++
    if (tail === after) return to.to - after
    // Not into the middle of an emoji.
    return to.from + (/[\uD800-\uDBFF]/.test(to.text[same - 1] ?? '') ? same - 1 : same)
  }
}

/** `place`, for a text in which its line now begins at `line`.  The start of the
 *  note stays the start: what is new there is meant to be seen. */
function placeAt(place: Place, was: Text, line: number): Place {
  if (place.line === 0) return place
  const moved = place.effect.map(ChangeDesc.fromJSON([place.line, line, was.length - place.line, -1]))
  return { effect: moved ?? place.effect, line, above: place.above }
}

/** No line above the top can still turn out taller, so going there once is enough,
 *  and `goTo` draws a table twice.  But a hidden editor does not scroll. */
function startAtTop(v: EditorView): void {
  if (secretMode) scrollSecrets(0)
  else if (v.scrollDOM.clientHeight > 0) v.scrollDOM.scrollTop = 0
  else if (top !== null) goTo(v, top)
}

/** Ends a `goTo` that still waits for its frame. */
let settlePlace: (() => void) | null = null

/** Twice, because a file that is still shown hides the viewer until this open is
 *  done, and a hidden element does not scroll. */
function scrollSecrets(to: number): void {
  const scroll = (): void => { if (secretsRoot) secretsRoot.scrollTop = to }
  const settle = (): void => {
    if (settlePlace !== settle) return
    settlePlace = null
    scroll()
  }
  scroll()
  settlePlace = settle
  requestAnimationFrame(settle)
}

/** CodeMirror goes to a place when it next measures, so this also works while a
 *  book or a file still hides the editor.  It then draws the lines there, learns
 *  how tall they are, and can move by the difference from the place it LEFT.  So
 *  the place is looked at when they are known, before anything is painted, and
 *  asked for again if it is not the right one. */
function goTo(v: EditorView, place: Place): void {
  v.dispatch({ effects: place.effect })
  const { doc, selection } = v.state
  const settle = (): void => {
    if (settlePlace !== settle) return
    settlePlace = null
    // A key was faster than the frame: the place is where the caret is now.
    if (v.state.doc !== doc || !v.state.selection.eq(selection)) return
    v.lineBlockAtHeight(0) // any question about a height makes it measure
    const should = v.lineBlockAt(place.line).top + place.above
    if (Math.abs(v.scrollDOM.scrollTop - should) < 1) return
    v.dispatch({ effects: place.effect })
    v.lineBlockAtHeight(0)
  }
  settlePlace = settle
  requestAnimationFrame(settle)
}

/** Raised by `cancelOpen`: an open that began before it may not apply. */
let openSeq = 0

/** The vault is closing: a note still being read must not open in the next one,
 *  which may have a note at the same path. */
export function cancelOpen(): void {
  ++openSeq
}

/**
 * spec-03 §3's public API.  A note switch flushes FIRST and is ABORTED on a
 * rejection (§9.2) — the buffer is never dropped to open something else.
 * A RESOLVED flush is NOT proof of a write (see `flushWouldSkip`): when the
 * note is conflicted/detached/vault-lost the flush resolves `skipped` and the
 * buffer stays dirty, so the switch aborts exactly as on rejection.
 */
export async function openNote(path: string): Promise<OpenResult> {
  const v = view
  const t = ipc
  if (!v) return { ok: false, path, err: fail('io', 'editor not mounted') }
  if (!t) return { ok: false, path, err: fail('io', 'editor transport not configured') }

  const seq = openSeq
  cancelTimers()
  // F83: a Properties field being typed is not in the doc — commit it into
  // the old buffer before the switch flush below can miss it.
  commitFocusedWidgetEditor()
  if (open && dirty) {
    try {
      await flushNow('switch')
    } catch (e) {
      return { ok: false, path, err: asVaultError(e) }
    }
    if (dirty) {
      return { ok: false, path, err: lastError ?? fail('conflict', 'the note was not saved') }
    }
  }

  let read: NoteReadLike
  for (let tries = 1; ; tries++) {
    const saved = saves.get(cursorKey(path))
    // F38: keystrokes typed into the old note while B's read is in flight.
    const gen = docGen
    try {
      read = await t.readNote(path)
    } catch (e) {
      return { ok: false, path, err: asVaultError(e) }
    }
    if (seq !== openSeq) return { ok: false, path, err: fail('io', 'the vault of ' + path + ' was closed') }
    if (open?.path === path && noteState === 'live' && (dirty || docGen !== gen)) {
      // The open note was asked for, and was typed in meanwhile.  What was read is
      // older than what is on the screen.
      hooks.onPathChanged?.(path)
      return { ok: true, path, bytes: open.bytes }
    }
    if (docGen !== gen) {
      try {
        await flushNow('switch')
      } catch (e) {
        return { ok: false, path, err: asVaultError(e) }
      }
      if (dirty) {
        return { ok: false, path, err: lastError ?? fail('conflict', 'the note was not saved') }
      }
      if (seq !== openSeq) return { ok: false, path, err: fail('io', 'the vault of ' + path + ' was closed') }
    }
    // Saved while it was read: that text, and its time, may be the older ones.
    if (saves.get(cursorKey(path)) === saved || tries === 5) break
  }

  let next: EditorState
  try {
    next = buildDoc(path, read.text)
  } catch (e) {
    // F42/F84: the new state failed to build — `open` still names the
    // previous note, which is what the view shows, so autosave keeps
    // writing A to A and the failed open reports instead of clobbering.
    return { ok: false, path, err: fail('io', 'could not open ' + path + ': ' + String(e)) }
  }
  // Not sooner: the caret, the text and the scroll can change until here.
  rememberCursor()
  open = {
    path,
    baseMtimeMs: read.mtimeMs,
    flags: read.flags,
    bytes: read.bytes ?? utf8Length(read.text),
  }
  docGen++
  if (!applyDoc(v, path, next)) startAtTop(v)
  setDirty(false)
  setNoteState('live', null)
  hooks.onPathChanged?.(path)
  return { ok: true, path, bytes: open.bytes }
}

/**
 * §0.64 E117: put back the text a crashed page left unsaved.
 *
 * NOTHING IS READ FROM DISK.  The draft keeps the base it was typed against, so
 * a file that changed since still answers the next write with a conflict, and a
 * note whose file is gone still shows its only copy.
 */
export function restoreDraft(d: DraftBody): boolean {
  const v = view
  if (!v || dirty || d.baseMtimeMs === null) return false
  let next: EditorState
  try {
    next = buildDoc(d.path, d.text)
  } catch {
    return false
  }
  open = { path: d.path, baseMtimeMs: d.baseMtimeMs, flags: d.flags, bytes: utf8Length(d.text) }
  docGen++
  applyDoc(v, d.path, next)
  setDirty(true)
  setNoteState(d.state, d.state === 'live' ? null : fail(
    d.state === 'conflict' ? 'conflict' : d.state === 'detached' ? 'notFound' : 'vaultLost',
    'recovered after the page crashed',
  ))
  scheduleAutosave()
  hooks.onPathChanged?.(d.path)
  return true
}

/**
 * Clicking a search result opens the note and SELECTS the match (spec-05 §9,
 * `SearchDeps.openResult(rel, line, col, len)`).  This is the second half, and
 * it is here because the CM6 `EditorView` is module-private and there is
 * exactly one of it for the process lifetime (M70).
 *
 * CLAMPED, deliberately.  `line`/`col`/`len` come from a scan that finished
 * before the click, and spec-05 §9 says so explicitly: the file may have been
 * shortened, or the line may have been deleted outright, between the grep and
 * the click.  An out-of-range line is not an error — it resolves to the end of
 * the document and the caret simply lands there.
 *
 * `line` is 1-BASED (§1.5 `Snippet.line`); `col` and `len` are UTF-16 code
 * units within that line, which is the same space CM6 counts in, so no
 * conversion happens anywhere.
 */
export function selectRange(line: number, col: number, len: number): void {
  const v = view
  if (!v || secretMode) return
  const doc = v.state.doc
  const n = Math.min(Math.max(1, Math.trunc(line)), doc.lines)
  const l = doc.line(n)
  const from = Math.min(l.from + Math.max(0, col), l.to)
  const to = Math.min(from + Math.max(0, len), l.to)
  // The note may have been opened a moment ago: the match is looked for from its
  // place, and the place must not come back after it.
  settlePlace?.()
  v.dispatch({
    selection: EditorSelection.range(from, to),
    scrollIntoView: true,
  })
  v.focus()
}

/**
 * In-note find's narrow seam into the single EditorView (src/find.ts).
 *
 * NOTE VIEWER ONLY: the Memoir journal page is a plain textarea outside this
 * module and never reaches these functions — `note-tab.ts` refuses the Mod-F
 * toggle while the page is visible and hides the bar on every route to it.
 * Secret files are refused here too: the viewer replaces the editor, so
 * `findDocText` is null and the panel cannot open over it.
 */
export function findDocText(): string | null {
  const v = view
  if (!v || !open || secretMode) return null
  try {
    return v.state.doc.toString()
  } catch {
    return null
  }
}

/** The current selection, for find prefill. Single short line only. */
export function findSelectionText(): string {
  const v = view
  if (!v || secretMode) return ''
  try {
    const sel = v.state.selection.main
    if (sel.empty) return ''
    const t = v.state.doc.sliceString(sel.from, sel.to)
    if (t.length === 0 || t.length > 100 || t.includes('\n')) return ''
    return t
  } catch {
    return ''
  }
}

/** Select [from, to) and scroll it into view. Keeps focus where it is, so
 *  typing in the find field is not interrupted by every keystroke's reveal. */
export function findReveal(from: number, to: number): void {
  const v = view
  if (!v || !open || secretMode) return
  const len = v.state.doc.length
  const a = Math.max(0, Math.min(Math.trunc(from), len))
  const b = Math.max(a, Math.min(Math.trunc(to), len))
  v.dispatch({
    selection: EditorSelection.range(a, b),
    scrollIntoView: true,
  })
}

export function onFindDocChanged(cb: () => void): () => void {
  findListeners.add(cb)
  return () => {
    findListeners.delete(cb)
  }
}

/** Paint the find mark layer. No-op without a view; a fresh `EditorState`
 *  (note switch, empty) builds fresh fields and needs none. */
export function setFindHighlightInView(
  query: string,
  caseSensitive: boolean,
  from: number,
  to: number,
): void {
  const v = view
  if (!v) return
  v.dispatch({
    effects: setFindHighlight.of({ query, caseSensitive, from, to }),
  })
}

/** §7.4's empty state.  Writes nothing, ever. */
export function showEmpty(): void {
  cancelTimers()
  rememberCursor()
  open = null
  setDirty(false)
  docGen++
  const wasSecret = secretMode
  secretMode = false
  if (view) {
    // `#ed` was hidden only on entering secret mode (which needs
    // `secretsRoot`, and the unit harness mounts with a host that has none),
    // so leaving any other state resets nothing.
    if (wasSecret) secretsParent?.classList.remove('is-secret')
    setInitialTitle(null)
    view.setState(EditorState.create({ doc: '', extensions: EXTENSIONS }))
  }
  if (secretsRoot) secretsRoot.hidden = true
  setNoteState('live', null)
  hooks.onEmpty?.()
}

/**
 * §7.3 case 4: an in-app rename of the open note, or of a folder above it.
 * F35: adopt a finished rename/move — but only if the open note is still the
 * thing that was renamed. `oldPath` is re-read against `open.path` AT CALL
 * TIME, not captured before the await: a note switch during the IPC (which
 * re-walks the vault before replying) must not relabel the newly opened note
 * as the renamed file — the next autosave would then write B's text to A's
 * new path. A folder rename re-bases an open note under it; an unrelated
 * prefix (`Projectsx` vs `Projects`) is left alone.
 */
export function adoptRenamedPath(oldPath: string, newPath: string): void {
  // A credential can wait in a note that is not open.
  renameCredentialForm(cursorKey(oldPath), cursorKey(newPath))
  if (!open) return
  let next: string | null = null
  if (open.path === oldPath) next = newPath
  else if (open.path.startsWith(oldPath + '/')) next = newPath + open.path.slice(oldPath.length)
  if (next === null) return
  rekeyCursor(open.path, next)
  open.path = next
  touchDraft()
  view?.dispatch({ effects: setTitle.of(displayName(next)) })
  hooks.onPathChanged?.(next)
}

/** §7.3 case 5: the open path no longer resolves after a tree rebuild. */
export function markDetached(): void {
  setNoteState('detached', fail('notFound', 'renamed or removed outside the app'))
}

/** §7.3 case 8: `nc://vault-lost`.  Chrome owns the banner; this owns the buffer. */
export function markVaultLost(): void {
  setNoteState('vault-lost', fail('vaultLost'))
}

/**
 * §7.3 case 7 / spec-03 §9.5.  A CLEAN buffer reloads silently; a dirty one
 * does nothing at all until the next write refuses — the conflict guard is the
 * detector, not the event.
 */
export async function noteExternalChange(path: string, mtimeMs?: number, size?: number): Promise<void> {
  if (!open || !ipc || open.path !== path) return
  if (noteState === 'detached') return returnFromDetached()
  // F90: a metadata-only change carries the same mtime and size — it is not
  // a content change, so skip the reload (which rebuilds every widget and
  // drops uncommitted field text) instead of re-reading a clean note.
  if (
    mtimeMs !== undefined && size !== undefined &&
    mtimeMs === open.baseMtimeMs && size === open.bytes
  ) {
    return
  }
  // Not the title: half a name would become the name of the file.
  if (titleInput?.isConnected) {
    news = open
    return
  }
  // F83: a Properties field being typed is not in the doc — commit it first,
  // and the buffer a reload would destroy is dirty, so keep it instead.
  commitFocusedWidgetEditor()
  if (!dirty) await reread()
}

/** Reads the open note again and shows it.  Only over text that is on the disk:
 *  with anything unsaved it does nothing, and the next save refuses. */
async function reread(): Promise<void> {
  const note = open
  if (!note || !ipc) return
  if (typingElsewhere()) {
    news = note
    return
  }
  // F38: keystrokes typed while the read below is in flight.
  const gen = docGen
  const { path } = note
  const read = await ipc.readNote(path).catch(() => null)
  if (!read || open !== note || note.path !== path || dirty || docGen !== gen) return
  if (typingElsewhere()) {
    news = note
    return
  }
  try {
    showRead(note, read)
  } catch {
    // The old time stays, so the next write raises a real conflict.
  }
}

/** A new text would close the field of the title, and a word that is being
 *  composed would be written twice. */
function typingElsewhere(): boolean {
  return titleInput?.isConnected === true || view?.composing === true
}

/** The title is closed, or the word is finished. */
function showNews(): void {
  if (news === null || typingElsewhere()) return
  const note = news
  news = null
  if (open === note && !dirty) void reread()
}

/** What was read replaces the text of the open note.  THROWS before anything is
 *  changed when the new text cannot be drawn (F42). */
function showRead(note: OpenNote, read: NoteReadLike): void {
  const v = view
  if (!v) return
  rememberCursor()
  const next = buildDoc(note.path, read.text)
  note.baseMtimeMs = read.mtimeMs
  note.flags = read.flags
  note.bytes = read.bytes ?? utf8Length(read.text)
  docGen++
  applyDoc(v, note.path, next)
  setDirty(false)
}

/* ===========================================================================
 * 6.  Autosave (§7.2) and the flush points (spec-03 §9.2).
 * ========================================================================= */

function cancelTimers(): void {
  if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null }
  if (maxTimer !== null) { clearTimeout(maxTimer); maxTimer = null }
  if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null }
}

/** Not `Date`: with the clock set back, a scroll would seem to go on for hours. */
function scrollBusy(): boolean {
  return performance.now() < scrollingUntil
}

function scheduleAutosave(): void {
  if (noteState !== 'live' || !open) return
  if (idleTimer !== null) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => { idleTimer = null; timerFired('idle') }, IDLE_MS)
  // The ceiling is measured from the FIRST unsaved keystroke, not the last.
  if (maxTimer === null) {
    maxTimer = setTimeout(() => { maxTimer = null; timerFired('max') }, MAX_MS)
  }
}

/**
 * §5.12.6: the serialise must not land on a frame in which a scroll is in
 * flight.  The debounce already gives it somewhere else to go, so a timer that
 * fires mid-fling simply re-arms itself; it never drops the write.
 */
function timerFired(reason: FlushReason): void {
  if (scrollBusy()) {
    // The ceiling waits on its own timer: the next key takes the idle one away.
    if (reason === 'max') maxTimer = setTimeout(() => { maxTimer = null; timerFired('max') }, SCROLL_QUIET_MS)
    else idleTimer = setTimeout(() => { idleTimer = null; timerFired(reason) }, SCROLL_QUIET_MS)
    return
  }
  void backgroundFlush(reason)
}

function backgroundFlush(reason: FlushReason): Promise<void> {
  return flushNow(reason).catch((e: unknown) => {
    hooks.onFlushError?.(reason, asVaultError(e))
  })
}

/**
 * A save of the open note was refused.  Nothing is lost by that: the text stays,
 * and the note stays editable.  What comes next hangs on the reason.
 *
 *   - `conflict`: the user decides.  Nothing is tried until then.
 *   - no file: nobody is told yet, it is looked for again.  Still none after
 *     two seconds, and the note is gone (§7.3 case 5).
 *   - anything else (a full disk, no permission): the bar says so, and it is tried
 *     again until it works.  A note that is too large only after the next change.
 *
 * Every further try is an ordinary autosave: with the time of the version that was
 * read, and never creating.  So it cannot overwrite, bring back or misplace a file.
 */
function saveRefused(note: OpenNote, err: VaultErrorLike): void {
  if (err.kind === 'conflict') {
    setNoteState('conflict', err)
    return
  }
  // Given up meanwhile, by "Delete without saving".
  if (!dirty) return
  const missing = err.kind === 'notFound' && (err.path ?? note.path) === note.path
  // *Keep mine*, and the version it was about is gone too.
  if (noteState === 'conflict' && missing) markDetached()
  if (noteState !== 'live' || err.kind === 'vaultLost') return
  if (missing) {
    const now = performance.now()
    missingSince ??= now
    if (now - missingSince >= GONE_AFTER_MS) {
      markDetached()
      return
    }
  } else setSaveProblem(err)
  if (err.kind === 'tooLarge') return
  if (retryTimer !== null) clearTimeout(retryTimer)
  retryTimer = setTimeout(() => { retryTimer = null; timerFired('idle') }, missing ? RETRY_MISSING_MS : RETRY_MS)
}

/**
 * THE one write chain.  EVERY call that reaches `writeNote` goes through here —
 * autosave, `flushNow`, `keepMine` and `saveAs` alike — because `settleWrites()`
 * can only wait for work that is ON the chain.  A write issued outside it is
 * invisible to the §7.3 case 3 guard, which is exactly how `saveAs` used to
 * re-open finding F3's ~5.04 ms in-flight window: the guard could return
 * `'proceed'` with a *Save as…* rename still running in the core.
 *
 * `chain` keeps a SWALLOWED copy of the tail, so one refused write can never
 * poison the next caller (dirty-delete.test.mjs pins that).  The returned
 * promise is the UNswallowed one — `flushNow`'s rejection is load-bearing.
 */
function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const p = chain.then(run, run)
  chain = p.catch(() => {})
  return p
}

/**
 * F35: run `fn` on the editor's serialising write chain. A rename or move of
 * the open note (or its ancestor) must not overlap a write: a write that
 * passed step 1 renames its temp over the OLD path after the move (a
 * duplicate the self-write suppression can hide from the tree), and the
 * rename's own receipt handling races the write's. `entry-flows.ts` runs the tree's
 * rename/move through this; `delete` already goes through
 * `guardDeleteOfOpenNote` for the same reason.
 */
export function runOnWriteChain<T>(run: () => Promise<T>): Promise<T> {
  return enqueue(run)
}

/**
 * TRUE when a flush for `reason` would return WITHOUT WRITING ANYTHING.
 *
 * THIS IS `write()`'s OWN GUARD, NAMED AND EXPORTED, and `write()` calls it
 * rather than restating it — the two cannot drift.  It exists because the
 * silent-skip case is not observable from `flushNow()`'s promise: that promise
 * RESOLVES on every row below.
 *
 *   - no note open, no view, no transport  — nothing to write;
 *   - `!dirty`                             — nothing to write;
 *   - `noteState !== 'live'` and `reason !== 'manual'` — §7.2/§9.5 STOP autosave
 *     for a conflicted, detached or vault-lost note.  `manual` is the single
 *     exemption, because it is the user asking in so many words.
 *
 * The third row is a data-loss path the moment a caller treats a resolved
 * `flushNow()` as "the bytes are on disk": that is precisely what §7.3 case 3's
 * "Save and delete" did on a conflicted note before errata 3 Z5 — it reported a
 * save, saved nothing, and deleted the file.  Any caller that acts destructively
 * on a resolved flush (deleting the file, closing the window, dropping the
 * buffer) MUST consult this or `isDirty()` first.
 */
export function flushWouldSkip(reason: FlushReason): boolean {
  if (view === null || ipc === null || open === null) return true
  if (!dirty) return true
  return noteState !== 'live' && reason !== 'manual'
}

/**
 * REJECTS with a VaultError when the write is refused.  The rejection is
 * load-bearing: §1.6 cancels the close on it and §4.3 aborts the vault switch
 * on it.  It must never be swallowed into a resolved promise.
 *
 * A RESOLUTION, HOWEVER, IS NOT PROOF OF A WRITE.  This resolves unchanged
 * whenever `flushWouldSkip(reason)` is true — most sharply on a note whose
 * `noteState` is not `live`, where §7.2 has stopped autosave — and it resolves
 * after a write whose generation was outrun, which re-arms the debounce instead
 * of clearing `dirty`.  The signature cannot say so (`Promise<void>` is what
 * `chrome.ts` and `tabstrip.ts` accept), so the check is `flushWouldSkip()`
 * BEFORE and `isDirty()` AFTER.  `guardDeleteOfOpenNote` below does both.
 */
export function flushNow(reason: FlushReason): Promise<void> {
  cancelTimers()
  return enqueue(async (): Promise<void> => { await write(undefined, reason) })
}

/* ===========================================================================
 * 6a.  §7.3 case 3 — the dirty-delete guard (errata 3, Z5).
 *
 * F1 in `docs/DATA-LOSS-VERIFICATION.md`: steps 1-4 of Z5's table are here,
 * steps 5-6 in `entry-flows.ts`.
 *
 * WHY THE DECISION LIVES HERE AND NOT IN THE CALLER.  A delete that misses
 * unsaved edits trashes the PRE-EDIT file and drops the buffer.  A caller that
 * reads `isDirty()` and then acts on it across two awaits is reading a value
 * that can change under it: the idle timer, the 5 s ceiling, a blur flush and a
 * `visibilitychange` flush can all land in between.  The dirty flag, both
 * timers, the write chain and `flushNow` are all module state in here, so the
 * decision is made where it cannot go stale.
 * ========================================================================= */

/**
 * Resolve when no write is in flight.  Issues no write of its own and NEVER
 * rejects.
 *
 * THIS IS WHAT CLOSES FINDING F3'S WINDOW, and it is three lines because
 * `flushNow`, `keepMine` and every autosave already serialise through one
 * promise chain.  F3, exactly: `create: false` (§7.1 rule 1) makes an autosave
 * issued AFTER the delete unable to resurrect the note — the core finds the
 * destination gone and answers `notFound`.  It says nothing about a write that is
 * already under way when the delete lands: the rename at its end creates the
 * destination whether or not it existed.  Writing and flushing before that rename
 * was measured at 5.04 ms for an 11 KB note on APFS.  Cancelling the timers does
 * not close that window either: cancelling stops a write from being ISSUED and
 * does nothing to one already running.  (The core runs one command at a time,
 * which closes it from the other side too.  This holds whatever the core does.)
 *
 * Awaiting the chain does, because the chain's tail is the `writeNote` INVOKE,
 * and that promise resolves only after the core has returned a receipt — i.e.
 * after its rename has already happened.  So when this resolves, there is no
 * rename left to race.
 *
 * THAT HOLDS ONLY WHILE EVERY WRITE IS ON THE CHAIN.  `saveAs` used to call
 * `writeNote` outside it, which made this claim ("closed, not merely narrowed")
 * false for an in-flight *Save as…*; `enqueue()` is now the single door and
 * `flushNow`, `keepMine` and `saveAs` all go through it.  Anything added here
 * that writes must too, or F3's window silently re-opens.
 */
export function settleWrites(): Promise<void> {
  const done = (): void => {}
  const p = chain.then(done, done)
  chain = p
  return p
}

export type DeleteGuard = 'proceed' | 'abort'

/**
 * §7.3 case 3, steps 1-4.  Call before `delete_entry` whenever the entry being
 * deleted IS the open note or is an ancestor folder of it.  Never throws.
 *
 * The caller is responsible for the "is it the open note" test — `currentPath()`
 * — because deleting an UNRELATED note while the open one happens to be dirty
 * must not prompt.
 */
export async function guardDeleteOfOpenNote(displayName: string): Promise<DeleteGuard> {
  // Step 1: cancel BOTH timers, then settle.  The settle comes first so that
  // the `dirty` the modal branches on is not about to be invalidated by a write
  // that is already landing — if it is, `dirty` goes false and there is nothing
  // to prompt about.
  cancelTimers()
  const note = open

  // Round again whenever text was typed after the answer: nobody has said yet what
  // is to become of that.  Nothing is awaited between the last look at `dirty` and
  // the end.
  for (;;) {
    // Not only before the question: §7.2 flushes unconditionally on window blur and
    // `visibilitychange`, and the user can blur the window while the modal below is
    // open, so a write can have been issued since.
    await settleWrites()

    // Another note can take the pane during any wait here: a slow open ends, or
    // the vault is switched.  Either wrote this note before it replaced it, so
    // there is nothing left to ask or to drop, and what is open now, its text and
    // its dirty flag, is not this guard's.
    if (note === null || open !== note) return 'proceed'
    if (!dirty) break

    // Step 2.
    const gen = docGen
    const pick = await openModal({
      title: `${displayName} has unsaved changes.`,
      detail: 'Deleting it now will move the file to the Trash without these changes.',
      buttons: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'save', label: 'Save and delete' },
        { id: 'delete', label: 'Delete without saving', destructive: true },
      ],
      defaultId: 'cancel',
    })

    // Cancel.  F52: and anything else that is not one of the two deletes —
    // including a refusal answered with another dialog's default.  Reading an
    // unknown id as 'delete' discarded the buffer and deleted the note.
    if (pick !== 'save' && pick !== 'delete') {
      if (dirty) scheduleAutosave()
      return 'abort'
    }
    if (open !== note) return 'proceed'

    if (pick === 'save') {
      // Step 3.  ON REJECT, ABORT THE DELETE AND SHOW THE ERROR.  The file on
      // disk is then the only copy of the old content and the buffer is the
      // only copy of the edits; deleting anyway destroys both in one move.
      const saving = docGen
      try {
        await flushNow('delete')
      } catch (e) {
        hooks.onFlushError?.('delete', asVaultError(e))
        return 'abort'
      }
      // A RESOLVED FLUSH IS NOT PROOF OF A WRITE — see `flushWouldSkip()`.
      // `write()` returns `'skipped'`, resolving, when `noteState !== 'live'`
      // and the reason is not `manual`.  The buffer is then still dirty and
      // "Save and delete" has not saved anything, so treat it exactly like a
      // rejection.  Without this row the conflict state is a silent data-loss
      // path straight through the button whose label promises a save.
      if (dirty && docGen === saving) {
        hooks.onFlushError?.('delete', lastError ?? fail('conflict', 'the note was not saved'))
        return 'abort'
      }
    } else if (docGen === gen) {
      // 'delete' — the explicitly labelled destructive choice.  Clearing dirty
      // is step 4's first half and is what stops every later flush point:
      // `write()` returns on `!dirty && !create`.
      setDirty(false)
    }
  }

  // Step 4, second half.
  // "Clear the frontend's activePath."  Dropping the handle is what makes a
  // further write IMPOSSIBLE rather than merely unlikely: `scheduleAutosave()`
  // returns on `!open`, `write()` returns on `!note`, and `flushNow` therefore
  // resolves without touching the disk.  Without it the user can still type
  // during `delete_entry`'s IPC round trip, and only `create: false` would be
  // left to catch the result.
  //
  // The contract prints this on the two dirty branches; it is done on the
  // clean branch too, which is strictly safer and never loses anything —
  // `dirty` is false on every path that reaches this line.
  //
  // THE CALLER'S OBLIGATION, and `entry-flows.ts` honours it: when this returns
  // `'proceed'` and the editor has no open note, `showEmpty()` MUST run on every
  // exit path afterwards — including the one where `delete_entry` itself fails
  // — or the pane is left showing text it can no longer save.
  rememberCursor()
  open = null
  setDirty(false)
  reconfigureEditable()

  return 'proceed'
}

/**
 * What a flush actually did.  `'skipped'` is returned, never thrown, on every
 * `flushWouldSkip()` row; `'written'` means `writeNote` returned a receipt —
 * i.e. the core's atomic rename has already happened.
 *
 * The two are a TYPE and not a comment so that a future edit which adds another
 * early return has to say which one it is.
 */
type WriteOutcome = 'written' | 'skipped'

function countSave(path: string): void {
  const key = cursorKey(path)
  saves.set(key, (saves.get(key) ?? 0) + 1)
}

/**
 * §7.1 rule 1 IS THIS SIGNATURE: there is no `create` parameter, so no autosave,
 * idle, blur, close or *Keep mine* write can ever ask for a new file.  The one
 * `create: true` call site in the app is `doSaveAs` below (X16), and
 * core-ts/tests/dataloss.test.ts reads this source to keep it so.
 */
async function write(
  baseOverride: number | null | undefined,
  reason: FlushReason
): Promise<WriteOutcome> {
  const v = view
  const t = ipc
  const note = open
  // The three narrowings are TypeScript's; the policy is `flushWouldSkip`'s, and
  // it is tested there so the guard above and this line cannot drift apart.
  if (!v || !t || !note || flushWouldSkip(reason)) return 'skipped'

  const gen = docGen
  const text = v.state.doc.toString()
  const base = baseOverride === undefined ? note.baseMtimeMs : baseOverride
  try {
    const receipt = await t.writeNote(note.path, text, note.flags, base, false)
    countSave(note.path)
    if (open === note) {
      note.baseMtimeMs = receipt.mtimeMs
      note.bytes = utf8Length(text)
      setSaveProblem(null)
      if (docGen === gen) setDirty(false)
      if (noteState === 'conflict') setNoteState('live', null)
      // Last: the autosave does not start while the note is in conflict.
      if (docGen !== gen) {
        touchDraft()
        scheduleAutosave()
      }
    }
    return 'written'
  } catch (e) {
    const err = asVaultError(e)
    if (open === note) saveRefused(note, err)
    throw err
  }
}

/**
 * §7.3 case 7's *Keep mine*.  The version on the disk is put beside the note first
 * (`conflict-copy.ts`), and then the text here is saved on top of exactly that
 * version: one that another program wrote meanwhile brings the bar back, and was
 * not overwritten.
 *
 * Without a copy nothing is overwritten before the user has said so.  The question
 * is asked off the chain, because a quit and a delete wait for the chain.
 */
export async function keepMine(): Promise<void> {
  const note = open
  const same = sameVault()
  const asked = (): boolean => open === note && noteState === 'conflict' && same()
  if (!note || !ipc || !asked()) return
  const t = ipc
  const ifAsked = <A extends unknown[], R>(f: (...args: A) => Promise<R>) => (...args: A): Promise<R> =>
    asked() ? f(...args) : Promise.reject(fail('io', 'the note is not open any more'))

  const done = await enqueue(async (): Promise<boolean> => {
    let copied: number | null
    try {
      copied = await keepOtherVersion({
        readNote: ifAsked((path) => t.readNote(path)),
        createNote: ifAsked((parent, name) => t.createNote(parent, name)),
        writeNote: ifAsked((path, text, flags, base) => t.writeNote(path, text, flags, base, false)),
      }, note.path)
    } catch (e) {
      hooks.onFlushError?.('manual', asVaultError(e))
      return false
    }
    // Null is a file that is gone: the save finds that out, and never makes it again.
    if (asked()) await write(copied ?? undefined, 'manual')
    return true
  })
  if (done || !asked() || !(await confirmOverwriteWithoutCopy())) return
  await enqueue(async () => { if (asked()) await write(null, 'manual') })
}

/** §7.3 case 7's *Reload from disk*: discard the buffer after re-reading. */
export async function reloadFromDisk(): Promise<void> {
  const note = open
  if (!note || !ipc || !view) return
  const { path } = note
  const gen = docGen
  const saved = saves.get(cursorKey(path))
  const read = await ipc.readNote(path)
  // On the chain: Save as or Keep mine may have been clicked during a slow read, and
  // they count what is on the screen as saved.
  await enqueue(async () => {
    if (open !== note || note.path !== path || saves.get(cursorKey(path)) !== saved) return
    // Words typed since the click are not the ones that the button drops.
    if (docGen !== gen) return
    // A note whose new text cannot render keeps its old base, so the conflict bar
    // (not a silent overwrite) is what surfaces.
    try {
      showRead(note, read)
    } catch (e) {
      throw fail('io', 'could not reload ' + path + ': ' + String(e))
    }
    setNoteState('live', null)
  })
}

/**
 * §7.3 case 5's *Save as…* — the ONLY producer of `create: true` in the whole
 * app (X16).  No base mtime: there is nothing to conflict against.  An existing
 * destination comes back `alreadyExists` (§7.1 step 1c) and the editor stays open.
 *
 * The body is separate from the export below only so that the export can put it
 * ON the chain; see `saveAs`.
 */
async function doSaveAs(newPath: string): Promise<void> {
  const note = open
  if (!note) return
  const v = view
  const t = ipc
  if (!v || !t) return
  const gen = docGen
  const text = v.state.doc.toString()
  const receipt = await t.writeNote(newPath, text, note.flags, null, true)
  countSave(newPath)
  if (open !== note) return
  rekeyCursor(note.path, newPath)
  note.path = newPath
  note.baseMtimeMs = receipt.mtimeMs
  note.bytes = utf8Length(text)
  v.dispatch({ effects: setTitle.of(displayName(newPath)) })
  hooks.onPathChanged?.(newPath)
  setNoteState('live', null)
  // Typed while the file was written: into the new one with it, by the autosave.
  if (docGen === gen) setDirty(false)
  else scheduleAutosave()
}

/**
 * ON THE CHAIN, AND THAT IS THE WHOLE POINT OF THIS WRAPPER.
 *
 * `saveAs` used to call `writeNote` directly.  Two things were wrong with that,
 * and only the second one is visible from a branch test:
 *
 *   1. It raced the autosave.  A *Save as…* issued while an idle flush was on
 *      the wire could interleave `note.path` and `note.baseMtimeMs` with the
 *      older write's receipt handling, so the receipt for the OLD path could
 *      land on the NEW one.
 *   2. `settleWrites()` could not see it.  The chain's tail is the `writeNote`
 *      invoke, which resolves only after the core's rename — that is what
 *      makes `settleWrites()` close finding F3's ~5.04 ms window rather than
 *      narrow it.  A write outside the chain is simply not waited for, so
 *      `guardDeleteOfOpenNote` could return `'proceed'` with a rename genuinely
 *      in flight.  It targets a DIFFERENT path, so it could not resurrect the
 *      note being deleted — but the invariant the contract states ("closed, not
 *      merely narrowed") was false as written, and an invariant that is true
 *      only by accident of the destination path is not an invariant.
 */
export function saveAs(newPath: string): Promise<void> {
  return enqueue(() => doSaveAs(newPath))
}

/**
 * F83: commit a Properties field being typed. The value/key editors hold
 * their text in widget DOM until Enter or blur; blurring commits it into the
 * CM6 document (and marks it dirty) through the editors' own blur handlers.
 * Scoped to `.cm-content` so a focused control elsewhere (search, prompts)
 * is never yanked.
 */
function commitFocusedWidgetEditor(): void {
  const v = view
  // `typeof` on both names: this runs in test bundles with neither global.
  if (!v || typeof document === 'undefined' || typeof HTMLElement === 'undefined') return
  const ae = document.activeElement
  if (!ae || !(ae instanceof HTMLElement)) return
  // A widget field only: blurring the content host itself would drop the
  // editor's own focus (and with it the table reveal) on every reload.
  if (ae === v.contentDOM || !v.contentDOM.contains(ae)) return
  ae.blur()
}

/**
 * §1.6's frontend half.  The shell listens for `nc://flush-and-close` and calls
 * this; `{ok:false}` means `confirm_close(false, kind)` and the modal — a flush
 * that REJECTS cancels the close.  Only a flush that has not returned at all
 * after 2,000 ms may fall through to the core's watchdog, which is why this never
 * imposes a timeout of its own.
 */
export async function onFlushAndClose(): Promise<{ ok: true } | { ok: false; kind: string }> {
  cancelTimers()
  // F83: a Properties value or key being typed lives only in widget DOM until
  // Enter or blur — the CM6 doc is clean, so the handshake would quit over it.
  // Blurring commits it into the doc first (a no-op when nothing is focused).
  commitFocusedWidgetEditor()
  try {
    await flushNow('close')
    // Typed while that save ran.  A few rounds, because typing can go on.
    for (let round = 1; dirty && noteState === 'live' && round < 10; round++) await flushNow('close')
  } catch (e) {
    return { ok: false, kind: asVaultError(e).kind }
  }
  // A resolved flush is not proof of a write: a conflicted/detached note
  // resolves `skipped` with the buffer intact. Report it as a refusal so the
  // shell cancels the close instead of quitting over unsaved edits.
  if (dirty) {
    return { ok: false, kind: (lastError ?? fail('conflict', 'the note was not saved')).kind }
  }
  return { ok: true }
}

/* ===========================================================================
 * 7.  The inline title's rename editor (§5.4.2, §7.3 case 11).
 * ========================================================================= */

const DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i

/** §7.3 case 11's name-level rules, in the title's own words.  The character
 *  rules are `inline-edit.ts`'s, shared with the tree, and the core's
 *  `validateName` is the authority for both. */
export function validateName(name: string): string | null {
  if (name.trim() === '') return 'Name cannot be empty'
  if (sanitizeNameInput(name) !== name) return 'Name contains an illegal character'
  if (name === '.' || name === '..') return 'Name cannot be "." or ".."'
  if (name !== name.trim()) return 'Name cannot start or end with a space'
  if (name.endsWith('.')) return 'Name cannot end with a dot'
  if (DEVICE_RE.test(name)) return 'Name is reserved on Windows'
  if (new TextEncoder().encode(name).length > 255) return 'Name is too long'
  return null
}

/**
 * One click on `.nc-title` swaps its contents for an `<input>` of the same
 * metrics, pre-filled with the basename WITHOUT `.md` and fully selected.
 * While it is open the buffer keeps autosaving to the OLD path: a rename never
 * flushes and a flush never renames (§5.4.2).
 */
function beginTitleRename(el: HTMLElement, base: string, caret?: number): void {
  const v = view
  // Taken when the field OPENS: a note switch can be what blurs it, and `open`
  // is then already the new note, which must not get this name.
  const note = open
  if (!v || !note) return

  const input = document.createElement('input')
  input.className = 'nc-title-edit'
  input.type = 'text'
  plainField(input)
  input.value = base
  // A field drops line ends: what it shows, not `base`, is what nobody changed.
  const shown = input.value
  titleInput = input
  const msg = document.createElement('div')
  msg.className = 'nc-title-error'
  msg.hidden = true

  el.textContent = ''
  el.appendChild(input)
  el.appendChild(msg)
  input.focus()
  // A CLICK places the caret where it landed; a PROGRAMMATIC open (New note,
  // which passes no pointer position) selects the whole name. Both are
  // measured against Obsidian 1.13.7 (§5.4.2, §0.17 E20). The field's look is
  // `.nc-title-edit` in src/styles/editor.css.
  if (caret === undefined) input.select()
  else input.setSelectionRange(caret, caret)

  /**
   * Put the widget's DOM back to its resting state: the title as a TEXT NODE,
   * with no editor left mounted inside it.
   *
   * THE DISPATCH BELOW IS NOT ENOUGH AND THAT IS THE WHOLE POINT. `setTitle`
   * re-renders only if the widget compares unequal, and on Escape/blur the
   * basename has not changed, so CM6 reuses the existing DOM node and
   * `toDOM()` never runs. Measured: after one cancelled edit `.nc-title` was
   * left holding `[INPUT.nc-title-edit, DIV.nc-title-error]` with `textContent`
   * empty -- the "title" on screen was still the input. The next click then
   * bubbled out of that stale input, found no text node to locate a caret in,
   * and fell back to selecting the whole name.
   */
  const restoreResting = (): void => {
    input.remove()
    msg.remove()
    el.textContent = open ? displayName(open.path) : base
  }
  /** The caret goes into the note, unless the user has gone to another field.  Ask
   *  before the field is removed: that takes the focus from it. */
  const mayTakeFocus = (): boolean => {
    const at = document.activeElement
    return at === null || at === input || at === document.body
  }

  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    const focus = mayTakeFocus()
    endTitleEditing(v)
    restoreResting()
    // Still dispatched: when the name DID change this is what re-renders the
    // widget from state, and it is a no-op when it did not.
    v.dispatch({ effects: setTitle.of(open ? displayName(open.path) : base) })
    if (focus) v.focus()
    showNews()
  }

  // Rejected characters never land (§7.3 case 11); the field flashes .bad.
  input.addEventListener('beforeinput', (e) => {
    const data = (e as InputEvent).data
    if (data === null || data === undefined) return
    const cleaned = sanitizeNameInput(data)
    if (cleaned === data) return
    e.preventDefault()
    flashBad(input)
    if (cleaned) {
      const s = input.selectionStart ?? input.value.length
      const t2 = input.selectionEnd ?? s
      input.value = input.value.slice(0, s) + cleaned + input.value.slice(t2)
      input.setSelectionRange(s + cleaned.length, s + cleaned.length)
    }
  })

  // The blur that follows an Enter must not send the rename a second time.
  let busy = false
  const commit = async (): Promise<void> => {
    if (closed || busy) return
    const name = input.value
    const t = ipc
    // Before `validateName`: a name nobody typed is neither sent nor refused.
    if (!t || !open || name === shown) {
      // A blur arrives in the middle of the focus change, or of the CM6 update,
      // that caused it.  Closing dispatches and takes the focus, so it waits.
      await new Promise((r) => setTimeout(r))
      if (open === note) close()
      else closed = true   // the field went with its note: nothing to put back
      return
    }
    const bad = validateName(name)
    if (bad) { msg.textContent = bad; msg.hidden = false; flashBad(input); return }
    busy = true
    const same = sameVault()
    try {
      // F35: on the write chain, so a rename never overlaps a write.
      await enqueue(async () => {
        // The next vault can have a note of the same path, and nobody named that.
        if (!same()) return
        // Read when the turn comes: the note can be moved during the wait.
        const before = note.path
        // Never a locally computed string: the new path comes from RenameResult.
        const r = await t.renameEntry(before, name + '.md')
        closed = true
        if (open === note) endTitleEditing(v)
        // F35: relabels the open note only if it is still the renamed one.
        adoptRenamedPath(before, r.path)
      })
      if (open !== note) return
      // AFTER adoptRenamedPath, so the restored text is the new basename.
      const focus = mayTakeFocus()
      restoreResting()
      if (focus) v.focus()
      showNews()
    } catch (e) {
      // invalidName / alreadyExists: the editor STAYS OPEN with the message
      // inline.  Nothing is silently accepted-then-rejected.
      const err = asVaultError(e)
      msg.textContent = err.kind === 'alreadyExists' ? 'That name is already taken' : 'Invalid name'
      msg.hidden = false
      flashBad(input)
      input.focus()
    } finally {
      busy = false
    }
  }

  input.addEventListener('keydown', (e) => {
    // F79: the Return or Escape that ends an IME composition belongs to the IME.
    if (e.isComposing || e.keyCode === 229) return
    // Tab as Enter: by itself it goes on to the first property, and the next words
    // would rename that.
    const tab = e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey
    if (e.key === 'Enter' || tab) { e.preventDefault(); void commit() }
    else if (e.key === 'Escape') { e.preventDefault(); close() }
  })
  input.addEventListener('blur', () => { void commit() })
}

/* ===========================================================================
 * 8.  The §5.11 harness seam.  Installed ONLY under --pixeltest, so it is
 *     absent from every normal launch, exactly like the probe itself.
 * ========================================================================= */

interface HarnessWindow {
  __PIXELTEST__?: boolean
  /** A harness that wants the view but NOT the geometry probe — preload.cjs. */
  __HARNESS__?: boolean
  __CM_VIEW__?: EditorView
}

function installPixeltestSeams(): void {
  const w = window as unknown as HarnessWindow
  // EITHER flag. `__PIXELTEST__` is the gate run; `__HARNESS__` is any other
  // harness that needs to read the document — §5.4.5's editing probe reaches
  // `view.state.doc` through `__CM_VIEW__` and nothing else can, because CM6
  // 6.43 attaches no `cmView` to the DOM.
  if (!w.__PIXELTEST__ && !w.__HARNESS__) return
  const v = view
  if (!v) return
  // The probe's supported hook: it reaches the view through this, else through
  // CM6's own `.cm-content.cmView.rootView.view` walk.
  w.__CM_VIEW__ = v
}
