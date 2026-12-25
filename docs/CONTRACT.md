# CONTRACT.md — the single normative source of truth

**Status: normative. This document OVERRIDES every `spec-0N-*.md` wherever they disagree.** A spec
section named STRUCK in §0 or in the body is void: do not implement it, do not cite it, and delete
it on the next editing pass over that spec.

Authority, in precedence order: **a measurement beats any assertion, including this document's**;
where no measurement settles it, this document rules and names its loser. Prose marked `[C]` is a
choice this document makes and the user may reverse; §9 records the standing user decisions.

Marks used below: `[M]` measured, `[S]` read from pinned dependency source, `[D]` derived from `[M]`,
`[C]` a choice this document makes, `[O]` read out of Obsidian's own bundle. **No `[PENDING]` marks
remain: every escalation is settled in §9.**

---

## 0. Ruling index

One row per ruling id, with the rule as it stands and where it lives. **Section numbers and ids are
never renumbered or reused** — code cites them (ids like `E14` and section numbers like `§7.3`), so a
superseded id points at the rule that replaced it or at its own tombstone rather than disappearing.
Sections are numbered in the order below: §0's passes are §0.1–§0.64, then the body is §1–§10.

| Id | Current rule | Where |
|---|---|---|
| B1 | Tree crosses the boundary once, as **TreeBlob v1** raw bytes | §3.1 |
| B2 | The 24-byte self-describing note frame; one copy in the core and one in the page | §2 |
| B3 | `write_note` takes typed args, not headers; `flags` carries CRLF/BOM, never `eol` | §1.3, §2.3 |
| B4 | The core's own line engine ships; 4 threads, which end when no search comes | §4.1 |
| B5 | `VaultSnapshot` built lazily, cached, epoch-invalidated | §4.2 |
| B6 | One command table (§1.3); `VaultError` everywhere; `src/ipc.ts` is owner 02's seam | §1.1, §1.3 |
| B7 | An error in the core never costs the page its unsaved text | §6.2 |
| B8 | Code block: `margin: 0`, `padding: 0 16px`, 14px/21px, `nc-cb*`; no overhang | §5.3 |
| B9 | Tree box model: `--cx0`/`--tx0`/`--gx0`/`--row-indent` (corrected by E96/E97) | §5.2 |
| B10 | macOS chrome: `frame:false` + `titleBarStyle:'hidden'` + `trafficLightPosition {19,12}` | §5.6 |
| B11 | Flush-on-quit handshake; a rejecting flush cancels the close | §1.6 |
| B12 | The shell ships **no CSP**; confinement is the `app://cairn` origin (§0.60 E113) and a main-process request hook (§0.61 E114), not a policy; the live rule is no `innerHTML` except `icons.ts` literals | §6.1 |
| B13–B16 | The memory position is **retired**, not gated | §8 |
| B17 | `write_note` never creates unless told; delete of the open note is ordered, not raced | §7.1, §7.3 case 3 |
| B18 | `confirm_close` + `nc://flush-and-close`; the watchdog is for a hung disk only | §1.6 |
| B19 | Expansion is frontend-owned, keyed on the vault-relative path | §3.4 |
| B20 | spec-05's engine and search policy are normative | §4.1, §4.4 |
| B21 | The same rule as B7 | §6.2 |
| M22 | The frontend build: esbuild, `iife`, `chrome156`, CSS inlined — `electron-shell/build-app.mjs` | §6.3 |
| M23 | A **source** rule: no `src/` import of `@codemirror/language` / `@lezer/*` (they are in the bundle transitively) | §6.3 |
| M24 | The core has no manifest of its own: it imports Node's own modules and nothing else | §6.2 |
| M25 | One `state.json` per install, per-vault keyed | §7.6 |
| M26 | Exact `(abs, mtime_ns, len)` echo fingerprints, never a time window | §3.5 |
| M27 | `MAX_NOTE_BYTES = 8 MiB`, `TooLarge` | §7.3 case 15 |
| M28 | Four sort orders, wire `u8`; no created-time, no `ctime` | §1.5, §3.2 |
| M29 | Search policy resolved (0 ms filenames, 90 ms content, caps) | §4.4 |
| M30 | Vault switch order, both sides; the old vault is left before the new one is read | §4.3 |
| M31 | **Removed** — the nav toolbar | §0.12 E14 |
| M32 | `tokens.css` is the only declaration site | §5.1 |
| M33 | The editor surface and heading rules live in `editor.css`, owner 03 | §5.3, §5.4 |
| M34 | Code surface: insets, code block, fences as ordinary lines | §5.3 |
| M35 | The heading ladder is Obsidian's own | §5.4 |
| M36 | `tokens.css` is the only declaration site | §5.1 |
| M37 | Startup: hand-rolled walk, no index phase | §7.5, §4.1 |
| M38 | 50,000-node and 255-depth caps, signalled in the blob header | §3.3 |
| M39 | One `nc://tree-changed { epoch }`, 150 ms debounce | §1.4, §3.5 |
| M40 | One thread runs every command of the core; search has 4 threads of its own | §8.5, §4.1 |
| M41 | The file table and the glyph-host rule ("every literal has a host") | §6.4 |
| M42 | macOS chrome | §5.6 |
| M43 | Every `spec-NN §X` cross-reference is void; cite this document | §10 |
| M44 | CJK JSON inflation is ×1.0141, not 6× | §1.2 |
| M45 | `write_note`'s `flags` bitfield, no `eol` | §2.3 |
| M46 | **Removed** — the memory-lever magnitude | §8 |
| M47 | The search engine and policy | §4.1, §4.4 |
| M48 | `VaultSnapshot` lazily built | §4.2 |
| M49 | TreeBlob v1, one crossing | §3.1 |
| M50 | The same rule as B7 | §6.2 |
| M51 | The core owns normalise/denormalise, never the caller | §2.1, §2.4 |
| M52 | `validateName` (create/rename) and `validateRelForLookup` (resolution) are different functions | §7.3 case 11 |
| M53 | Four sort orders; no `ctime` | §1.5 |
| M54 | The core's open note is updated on rename and cleared on delete | §7.3 cases 4–6 |
| M55 | The flush handshake | §1.6 |
| M56 | The tab strip, owner 03 — now two fixed tabs | §7.4 |
| M57 | `nc://vault-lost` has a handler; there is no refresh affordance | §7.3 case 8, §0.12.2 |
| M58 | **Removed** — the Linux target block | §6.2 |
| M59 | Rule 5: no transitions anywhere, with five named exemptions | §5.1, §0.24.5 E53, §0.44 E90, §0.56 E109 |
| M60 | **Struck by E9** — the sidebar resizes, and `sidebar_w` is a global field | §0.7, §7.6 |
| M61 | **Overturned by E19** — every folder draws a chevron | §0.17, §5.2 |
| M62 | **Removed** — the retired memory composition | §8 |
| M63 | **Not enforced** — cold start was measured on Tauri; G6 is not re-derived | §6.5 |
| M64 | Search policy | §4.4 |
| M65 | `current_vault()` returns a discriminated `VaultState` | §1.5, §7.5 |
| M66 | The parent folder is synced after the rename on Linux (step 8b) | §7.1 |
| M67 | Temp debris is unlinked on sight when its embedded PID is dead, or when it is older than the start of the computer | §7.3 case 1 |
| M68 | `0o644` for a new note, `0o600` for a new credentials note; a conflict copy gets the rights of its note; preserve the destination's mode on overwrite | §7.1 |
| M69 | A node's mtime is updated on every content hit | §3.5 |
| M70 | `view.setState()` on vault switch; exactly one `EditorView` per process | §4.3 |
| X1 | `--row-indent` is the one name for the indent step | §5.2 |
| X2 | **Struck by E98** — the chevron is an inline `<svg>`, not a `--chev` mask token | §0.50, §5.2 |
| X3 | `--text-error` is a token (`#f26d6d`, Oceanic; Obsidian's `#fb464c`), never an inline literal | §5.1 |
| X4 | `--lh-code` is the integer `21px` | §5.1, §5.3 |
| X5 | **Moot** — the nav toolbar is gone | §0.12 E14 |
| X6 | The sidebar scroller's gutter is 8px, reserved always | §5.2 |
| X7 | The vault bar's geometry (R2, resolved) | §5.10 |
| X8 | **Removed** — the runtime and picker crates; `pick_vault` is Electron's dialog in the main process | §0.20.2 |
| X9 | The banners have an owner (01) and a geometry; the row pool is sized from live `clientHeight` | §3.3 |
| X10 | The `--pixeltest` probe, its owner table and its exit code | §5.11 |
| X11 | `reveal_in_os` is command 20 and is macOS-only, permanently | §1.3, §0.25 E59 |
| X12 | The binding layer (`electron-shell/native.mjs`) holds no logic | §1.1 |
| X13 | Every wire type is camelCase, `VaultError` included | §1.1, §1.5 |
| X14 | Files-only and blob index spaces are distinct; resolve by path | §4.2 |
| X15 | The frontend owns the search generation | §4.3 |
| X16 | Save as… is the only `create: true` | §7.1, §7.3 case 5 |
| X17 | Heading markers reveal on the caret's line | §5.4.1 |
| X18 | The inline title: a block widget at position 0, at the H1 tokens | §5.4.2 |
| X19 | The construct-scanner seam (`ConstructSource` / `buildDecorations`) | §5.4.4 |
| Y3 | Active equals hover; the active fill is an inset rounded rect, withheld under a selection | §5.1, §0.22.6 |
| Y5 | Row pool = `ceil(clientHeight / --row-h) + 2·OVERSCAN + 1`, `OVERSCAN = 8` | §3.3 |
| Y6 | **Superseded** — the glyph-host rule, not a count | §6.4, §0.30 E71 |
| Y13 | The grouped `.tree-scroller, .search-scroller` rule is declared once, in `tree.css` | §5.2 |
| Y17 | The cap banners show in both views | §3.3 |
| Z1 | **Retired** — the JS size gate | §0.47 E95 |
| Z2 | `VaultInfo` carries `expanded` and `scrollTop` | §7.6.1 |
| Z3 | Mixed-EOL files unify on CRLF; uniform files round-trip byte-exact | §2.4, §2.4.1 |
| Z4 | `src/modal.ts`, owner 01 — the one modal | §1.6.1 |
| Z5 | The dirty-delete guard, and `settleWrites()` awaited twice | §7.3 case 3 |
| Z6 | `layers.scrollers` counts RENDERED boxes: computed overflow **and** `getClientRects().length > 0` | §5.12.4 |
| Z7 | The modal consumes the real token names; no aliases | §1.6.1 |
| Z8 | The macOS trash goes through Electron's `shell.trashItem`, never through Finder | §7.3.1 |
| E1 | Product name Cairn; identifier `com.cairn.app`; never infer identity from a path | §9 E1 |
| E2 | **Removed** — macOS-only for v1; lifted by E6 | §9 E2 |
| E3 | **Removed** — the WebKit single-surface lever; deleted with the engine | §9 E3 |
| E4 | No inert decoration: four reference controls omitted | §9 E4 |
| E4a | The `panel-left` button is omitted | §9 E4a |
| E5 | Cairn is publicly developed; ad-hoc signing is permanent | §9 E5 |
| E6 | Debian/Linux is a supported dev and usage platform | §9 E6 |
| E7 | The Linux title bar is Cairn's own, 39px with a right-flush cluster | §0.5, §9 E7 |
| E8 | The tab strip: 40px, active tab inset/radius 6/ring/shoulders, two fixed tabs | §0.6 |
| E9 | The sidebar resizes by drag; `SIDEBAR_MIN` 180 / `EDITOR_MIN` 320 | §0.7 |
| E10 | `--accent` `#6ba8d9` (Oceanic); `--tab-top` 7, which makes the tab 33px high | §0.8 |
| E11 | `.tab`'s vertical padding is 1px top / 3.5px bottom | §0.9 |
| E12 | **Refuted** — the UI font is Obsidian's own stack | §0.10, §0.18 E23 |
| E13 | **Overturned** — the tab label is 13px | §0.11, §0.26 E63 |
| E14 | No nav toolbar; the row menus; tree band 881; sorting pinned | §0.12 |
| E15 | A right-click the tree answers cancels the engine's menu | §0.13 |
| E16 | The row menu's box: 24.9px rows, 4/8 padding, 8 gap, rule separator | §0.14 |
| E17 | Row glyphs are named for Obsidian's `setIcon()` strings | §0.15 |
| E18 | A file row offers no create rows | §0.16 |
| E19 | Every folder draws a chevron, empty or not | §0.17 |
| E20 | A click on the inline title places the caret | §0.17 |
| E21 | Electron's traffic lights are Obsidian's own 19/12 | §0.17, §5.6 |
| E22 | Neither create gesture prompts | §0.17 |
| E23 | `--font-ui` is Obsidian's own stack, verbatim | §0.18 |
| E24 | The type spine: 25.888px and the whole ladder | §0.19, §5.4 |
| E25 | `--editor-inset-x` / `-y` are both 32px | §0.19, §5.3 |
| E26 | The CSS gate is RETIRED | §0.19 |
| E27 | G9 states its comparison on the device grid (`exact` / `snap` / `device-px`) | §0.19.2, §5.11 |
| E28 | **Superseded by E35** | §0.20.6 |
| E29 | Every command result crosses as `{ok,value}` / `{ok,error}`; non-§1.5 faults throw | §0.20, §1.1 |
| E30 | **Removed** — the K4 copy measurement | §0.20 |
| E31 | A search subscription ends on `complete` or `error`, not at call return | §0.20, §1.3 |
| E32 | **Removed** — G-b's closure; the handshake it proved is §1.6 | §1.6 |
| E33 | **Removed** — step 7; single-instance and the quit paths are §1.6 | §1.6 |
| E34 | Packaging: `tools/package-electron.mjs`, no electron-builder, refuses to package without the page's bundle | §0.20.5 |
| E35 | Tauri is deleted; the stack is Electron and the TypeScript core in `core-ts/` | §0.20.6 |
| E36 | **Removed** — the two defects the deletion found; the sidebar width now crosses via `additionalArguments` | §0.7 |
| E37 | **Removed** — G10's instrument | §0.21.3 |
| E38 | `shipped-binary.test.mjs` drives the packaged binary | §0.21 |
| E39 | `tools/cairn.entitlements` is load-bearing; `codesign --verify` ≠ launch | §0.22.1 |
| E40 | One display predicate (`have-display.mjs`); a SKIP is a third kind of green | §0.22.2 |
| E41 | The gate window is 1920 × 964; `treeH` 881; `editorW` 1508; `lineW` 1432 | §0.22.3 |
| E42 | `--inline-title-space-after` 12.944; first line top 116.0096 | §0.22.4 |
| E43 | **Removed** — the G10 verdict; the capture lessons survive | §0.22.8 |
| E44 | The active row is the hover value, as an inset rounded rect; `--row-h` is measured | §0.22.6 |
| E45 | The watcher judges a replayed event by ctime, not mtime; `fullRescan` is for events that do not say what changed; on macOS it also looks for changes that no event told | §0.22.7 |
| E46 | Obsidian runs live preview on a CM5 mode; no `@lezer/markdown` | §0.23.1 |
| E47 | The construct set and the three-scope reveal rule | §0.23.2, §5.4.4 |
| E48 | The reveal is gated on focus; `app-main.mjs` takes focus with three calls | §0.23.3 |
| E49 | Frontmatter is hidden and rendered as the Properties block | §0.24.1, §5.4.5 |
| E50 | Unparseable frontmatter is not hidden; the parser bails | §0.24.2, §5.4.5 |
| E51 | Inline state is paragraph-scoped, bounded | §0.24.3, §5.4.4 |
| E52 | The inline title's margin is its own 12.944px token | §0.24.5 |
| E53 | Rule 5's exemptions: the fold slide and the fold arrow | §0.24.5 |
| E54 | The property glyphs take `--icon-color`, not `--text-faint` | §0.24.6 |
| E55 | The Properties block edits; every write is one line | §0.24.6, §5.4.5 |
| E56 | `.metadata-property-icon` gets `flex-shrink: 0` | §0.24.7 |
| E57 | **Retired** — the JS gate | §0.47 E95 |
| E58 | A relative unit is consumed at exactly one level | §0.24.9 |
| E59 | "Reveal in Finder" is macOS-only, permanently | §0.25 |
| E60 | iCloud is out of scope; gap G-d (Dropbox and OneDrive) is closed: not measured, not claimed | §0.25, §7.3 case 9 |
| E61 | The 120 Hz run: 3.59% deficit, and above 120 Hz the bench measures its driver | §0.25, §0.53.7 |
| E62 | No CSS margin may exist inside `.cm-content` | §0.26, §5.4.5 |
| E63 | The tab label is 13px | §0.26 |
| E64 | `body` pins no cursor | §0.26 |
| E65 | The window opens maximized on a normal launch | §0.26, §7.5 |
| E66 | The tab is top-anchored; the label carries Obsidian's line-height | §0.26.2 |
| E67 | The menu tick is a trailing glyph; the icon slot is unconditional | §0.27 |
| E68 | The dismissal set is closed: outside click, Escape, a row, right-click | §0.28 |
| E69 | A menu is placed at the pointer | §0.29 |
| E70 | `forget_vault` (command 21) edits `state.json` only | §0.30.1, §1.3 |
| E71 | The tab strip's `+` is deleted | §0.30.2 |
| E72 | 24px of empty space under the tree's last row | §0.30.3 |
| E73 | 16px above every heading; rule 2 NOT transcribed (LP-18) | §0.30.4 |
| E74 | A heading has no space below it | §0.30.5 |
| E75 | A hard-wrapped continuation hangs under its own text | §0.31, §0.51 |
| E76 | `.cm-line > * { text-indent: 0 }` is E75's mandatory companion | §0.31.6 |
| E77 | The tree's bottom space is Obsidian's 24px; the sequence is withdrawn | §0.32 |
| E78 | The search panel's back button is `arrow-left` | §0.33 |
| E79 | Filename search is a case-insensitive substring match | §0.33 |
| E80 | The tree's top padding is 12px, a literal | §0.34 |
| E81 | A continuation's leading whitespace carries 1em, on three conditions | §0.35, §0.51 |
| E82 | A continuation takes `--list-spacing` on its bottom only | §0.35.1 |
| E83 | Links render: a bare url and a `[[wikilink]]` | §0.36 |
| E84 | The editor's scrollbar gutter is 12px; the sidebar's stays 8 | §0.37 |
| E85 | A clicked link goes somewhere; command 22 `open_external` (http, https, mailto; since E115 only right after a real click or key press) | §0.38, §0.62 |
| E86 | `<https://…>` is an autolink | §0.39 |
| E87 | A markdown table renders as a table | §0.40 |
| E88 | Scroll past the end is half the scroller | §0.43 |
| E89 | The first-run panel is deleted | §0.44.1, §7.5 |
| E90 | The folder fold is Obsidian's, on pooled rows | §0.44.2 |
| E91 | `.empty-state` is struck; the pane is empty | §0.45, §7.4 |
| E92 | `editable(false)` removes the caret; `readOnly` does not | §0.45 |
| E93 | The caret was white; CM6 outranked the token | §0.45 |
| E94 | The `totp` block: four divergences, no code on screen, click-to-copy | §0.46 |
| E95 | `JS_MAX` is RETIRED | §0.47 |
| E96 | The tree box model was 1px left; guides and the step | §0.48 |
| E97 | `--row-indent: calc(16px + var(--hairline))` | §0.49 |
| E98 | The tree chevron is an inline `<svg>`; no SVG loaded as a CSS image | §0.50 |
| E99 | A nested list item is not a continuation | §0.51 |
| E100 | The editor pane is a paint containment box | §0.52 |
| E101 | **Removed** — the G10 harness fix | §0.53 |
| E102 | **Removed** — V-2's closure went with G10 | §0.53 |
| E103 | Test expectations are derived from the page; line boxes move with dpr | §0.53.4 |
| E104 | CDP emulation is not a rasterisation scale | §0.53.5 |
| E105 | The built-page SVG row matches per `url()` | §0.53.6 |
| E106 | Canonical roots; `forget_vault`'s silent no-op; the scroll driver above 120 Hz | §0.53.7 |
| E107 | Copy image on a pasted image: one row, command 27, PNG/JPEG as they are, the rest redrawn | §0.54 |
| E108 | EPUB files are first-class tree entries (OS copy or Import move) with an in-house reader, commands 28/29, and per-vault bookmarks | §0.55 |
| E109 | Click-to-explain in the reader: a press (or a drag of ≤ 8 words) on a book word asks the local ai-service; the answer streams into a bottom band with comart's frozen pronunciation badges; book text is not selectable | §0.56 |
| E110 | The band's answer fills its width; a pick on a band that holds an answer is STAGED, then placed over the whole band or in a half (comart §3h); the split lasts until the band closes or both halves have ended empty | §0.57 |
| E111 | **Removed** — the reader's microphone | §0.58 |
| E112 | Every regular file is a tree entry: an attachment row (stem + extension tag, its own grey ink) opens a simple preview through command 30 `read_file`; commands 8/9 refuse a non-note | §0.59 |
| E113 | The page is served from `app://cairn` (realpath-confined to the bundle; `file:` refused); main adds CORS headers for ai-service's three page routes only; `open_vault` takes only a root the user chose; `search_expand` resolves through the scanned tree; holds only while K6 keeps Node out of the page | §0.60 |
| E114 | The page sends only to ai-service's three routes: one filterless `onBeforeRequest` in main cancels every other request (http, https, ws, wss); the SharedWorker switch, FedCM turned off, a WebRTC UDP policy, a dead proxy and host-resolver rules close what that hook cannot see; the one exception is the pronunciation clip, which main fetches (E116); `open_external` still sends, only right after a real click or key press (E115) | §0.61 |
| E115 | Command 22 `open_external` opens a link only while the page holds transient user activation (a real click or key press, about 5 s), read by main in its own isolated world; a refusal is `invalidPath`; main refuses Electron's `openExternal` permission; typing counts and one activation is not used up | §0.62 |
| E116 | Main fetches the pronunciation clip: the page plays `app://cairn/mw-clip?src=<MW URL>`; main admits only Merriam-Webster's `/audio/prons/en/us/mp3/<folder>/<name>.mp3` shape and fetches it with Node's own client; the clip's file name, seen by Merriam-Webster, is the accepted leak | §0.63 |
| E117 | Unsaved text survives a crashed page: the page sends its unsaved note and journal entry to main, which holds them in memory only and hands them to the page it reloads; three crashes in a minute stop the reloads and ask | §0.64 |

### §0.1 — DELETED (the errata changelog; the X/Y/Z ids it alone defined are folded into §0's index).

### §0.2 — DELETED (Tauri-era reconciliation pass; no live ruling).

### §0.3 — DELETED (the live-preview parser seam now lives in §5.4.4).

### §0.4 — DELETED (mechanism was Tauri/tao/WebKitGTK; the decision lives in §9 E6).

### §0.5 — The Linux title bar is Cairn's own (E7)

On Linux the 39px strip IS the title bar. The window is built `frame: false` on every platform
(`electron-shell/app-main.mjs`), and the right-flush control cluster is drawn in the strip under
`html[data-os="linux"]`. Three buttons, each **44 × 39** (a 12px glyph with `padding: 0 16px`),
flush to the window's right edge, minimize / maximize-restore / close in that order. Their glyphs
are four hand-drawn 12 × 12 SVGs in `icons.ts`'s second table (`W`); `restore` replaces `maximize`
while maximized. Ink is `--text-normal` at full opacity (the one deliberate divergence from
Obsidian's focused value); hover is `--bg-modifier-hover`; close-hover is `--bg-close-hover:
#f26d6d` (Oceanic; Obsidian's `#fb464c`) with white ink. `--macos-tl-inset` is **8px on Linux** (88px on macOS, §5.6). `data-os` is
set from the shell-supplied platform before `paintIcons`, and correcting it is what binds Mod to
Ctrl on Debian rather than to Super, so Ctrl-S no longer falls through to the engine's save panel.

The cluster is the LAST child of `.titlebar` and is `display: none` off Linux, so its 132px comes
out of `.tab-strip`'s grow share and the tab stays at x 430 / width 200. `minimize` and
`toggle-maximize` are handled in `electron-shell/app-main.mjs`; maximize state arrives as
`nc://window-state`, because the WM can maximize on its own. `close` is `win.close()`, NOT
`destroy()`, so it raises the `close` event and takes §1.6's flush handshake — a rejecting flush
still cancels the quit. Covered by `electron-shell/window-control.test.mjs` and
`tests/frontend/window-controls.test.mjs`.

### §0.6 — The tab strip (E8)

The strip is **40px border-box** (`--titlebar-h`): 39px of fill plus a 1px `--tab-outline` rule. The
**active tab is inset, curved and ringed** — `--tab-top: 7px` (the height, 33px, follows from it and has
no token), `--tab-radius: 6px`, two `::before`/`::after` shoulders (a 12×12 circle parked outside each
bottom corner with a `--tab-curve × 4` spread of the tab's own fill, clipped to the facing quadrant) and
a 1px ring. The tab bleeds 1px over the rule so tab and pane read as one surface. `.tab` is anchored
from the TOP (`align-self: stretch` + `margin-top`) at every scale — §0.26 E66 — and its vertical
padding is asymmetric: **1px top, 3.5px bottom** (§0.9). Horizontal padding composes Obsidian's mod-root
terms (header 3px + inner 6px start / 3px end). The label is **13px**, `--fs-ui-small`, weight 400
(§0.26 E63).

The two `.titlebar-left` buttons (`search`, `folder-open`) are DELETED — a user ruling; their routes
are Mod-Shift-F and the vault bar's own switcher. The strip's `+` button is deleted too (§0.30 E71).
**Two FIXED tabs (user ruling):** the note tab and a second `Memoir` tab, neither
closable — there is no close button anywhere in the strip. Exactly one carries `.is-active`; the
inactive style is transparent, no ring, no curves, and its hover fill is an inset pill on
`.tab-inner` (Obsidian's `.workspace-tab-header-inner`, radius `--tab-radius` platform-scoped).
Mod-1 / Mod-2 select the note / Memoir tab. With no note open the note tab is NOT RENDERED and the
pane is empty (§0.45 E91); the Memoir tab shows whenever a vault is open. `.tab[hidden]` is
`display: none`.

### §0.7 — The sidebar is resizable (E9)

A 3px `.sidebar-resize` handle, `position: absolute; right: 0` inside `.sidebar`, takes no layout
space. At rest its ground is transparent and its right border is the divider between the sidebar and the
editor (`--hairline`, `--divider-color`); on hover and while dragging it is `--accent`. The drag is
pointer-captured and sets `--sidebar-w` as an inline style on `<html>`, so `tokens.css` remains the
only file that DECLARES a custom property (§5.1). Bounds are `SIDEBAR_MIN` 180 and `EDITOR_MIN` 320,
both exported pure from `chrome.ts` and driven by tests rather than grepped for.

`sidebar_w` is a GLOBAL field in `state.json` (absent = never resized), bounded to `[120, 4000]` by
`core-ts/src/prefs.ts` on both apply and load — the core rejects nonsense; the frontend
enforces policy. It reaches the page at boot through Electron's `additionalArguments`
(`--cairn-sidebar-w=…`, read by the preload bridge): the main process reads it out of `state.json`
itself, just before it makes the window (`savedSizes`, `electron-shell/window-args.mjs`).

G9 is protected by construction: the persisted width is NEVER injected under `--pixeltest` — a width
the user dragged to yesterday must not decide whether the gate passes today. The boot path applies
that number as it is in the file, which the core's bound has not touched, and clamps it on the first
frame and on `resize`, without persisting
(the window chose that width, not the user). The `sidebar.resize` gate row asserts the handle's
right edge IS the sidebar's right edge, so a handle accidentally laid out in flow fails loudly.

### §0.8 — `--accent` is `#6ba8d9` (E10, Oceanic)

`--accent` is `#6ba8d9` — Oceanic ice-blue, by user ruling 2026-09-30 (was 1.13.7's
`hsl(258,88%,66%)` `#8a5cf5`). Among its consumers are the resize handle, the inline-edit focus ring,
the selection in the tree and in the text, the quote border and the checkbox; the modal's buttons do
not use it. `--tab-top` is 7px, and the tab's height of 33px follows from it. (The
`+` button this ruling sized is deleted — §0.30 E71.)

### §0.9 — `.tab`'s vertical padding is 1px top / 3.5px bottom (E11)

Obsidian's `.workspace-tab-header { padding: 1px 4px 3.5px }` lifts the tab's content 1.25px above
its geometric centre; Cairn had no vertical padding, so everything inside the tab sat 1.6px low.
Horizontal padding composes Obsidian's mod-root terms rather than a flat inset, so the label ink
still sits 9px from the tab's left edge. (The tab-close glyph this pass measured is gone with the
close button — §0.6.)

### §0.10 — DELETED (the `+` gap, and the Inter diagnosis — the UI font is Obsidian's own stack, §0.18 E23; the button is gone, §0.30 E71).

### §0.11 — DELETED (the tab label is 13px — §0.26 E63; the 12px cap-height inversion is refuted, and the method with it).

### §0.12 — There is no nav toolbar, and the row menus (E14)

The five-slot `<nav class="nav-toolbar">` is deleted from the markup, its rules from `chrome.css`,
`--navbar-h` from `tokens.css`, and its five glyphs (plus §9 E4a's dead `panel-left`) from
`icons.ts`. The 40px band is gone: `.tree-scroller` is content **y 40..920, height 881**. No
capability was lost that was not rehomed or ruled away: New note had three other routes, New folder
moved to the row menus, Refresh became the banner below, sorting is pinned, and **Collapse all is
gone and has no replacement**.

**The row menus, current state:**

| target | rows |
|---|---|
| file (a note) | Rename… · Copy absolute path · Copy file content ‖ Delete |
| book (§0.55 E108), attachment (§0.59 E112) | Rename… · Copy absolute path ‖ Delete |
| folder | New note · New folder · New secret file · Import EPUB ‖ Rename… · Copy absolute path ‖ Delete |
| empty space | New note · New folder · New secret file · Import EPUB ‖ Copy absolute path |

`fileRowMenu` takes `FileActions` — the shared `EntryActions` (`rename`, `copyPath`, `remove`) plus
the file-only `copyContent` — and nothing else, so a file menu has nowhere to put a create row
(§0.16 E18). `New secret file` (a Cairn-only `cairn-type: secrets` note) is a later addition, and so
is `Import EPUB` (§0.55 E108). `entry-flows.ts`'s `rowMenu` gives `fileRowMenu` to a note (`*.md`) only;
a book or an attachment gets `bookRowMenu`, which is `entryRows` alone (§0.59 E112).
`Copy absolute path` is in every menu; on empty space its subject is the vault root, `''` (user
ruling, 2026-10-23, restoring the row removed on 2026-09-14).

**`Copy file content` is a Cairn user feature (2026-11-15), not an Obsidian transcription.** It
copies the file's name, a blank line, then its body: `c.md\n\n# body\n`. The read is command 8 with
`claimOpen: false`, so copying a row does not make it the core's open note and does not steal the
watcher's external-change filter from the note the editor actually holds. The write tries
`navigator.clipboard` first (no length cap) and command 23 second (the unfocused-window fallback,
which refuses more than 4,096 characters). A folder has no body to copy, so the row is file-only by
TYPE: `folderRowMenu` takes `FolderActions`, which has no `copyContent`.

Row glyphs are named for the string Obsidian's own `setIcon()` receives, minus `lucide-` (§0.15 E17).

**Sorting is pinned in the UI only.** `SortMode`, §1.3 command 7 and the persisted per-vault `sort`
all stay; the menu is gone and the frontend only ever sends 0, which is file name A–Z.

**The watcher-degraded banner.** A lit nav slot is replaced by a `.watch-degraded` banner with its
own `[ Refresh ]` action. The button must stay labelled `Refresh`: both of the core's hint strings
end *"Use Refresh to pick up changes."*, and that sentence is shown in this bar's own tooltip.
Banner rank is `gone > stale > truncated`:

```
.sidebar
  .vault-lost       48px  §7.3 case 8    the root is gone
  .watch-degraded   48px  §7.3 case 16   the tree is not live
  .cap-banner*    2×24px  §3.3           the vault is truncated
  .tree-scroller | .search-panel
  .vault-bar
  .sidebar-resize   (absolute, no layout space)
```

**`Copy absolute path` adds no command and crosses no IPC.** `VaultInfo.root` is the absolute vault
root, `absolutePath(root, rel)` is the join, and the write is `navigator.clipboard.writeText`. The
call is deliberately not async and awaits nothing before the write, because the engine requires
transient activation for it.

#### §0.12.2 — A network vault has no refresh (user decision)

A network (NFS/SMB) vault emits no watcher events at all, so external changes require a re-open. On a network vault the watcher STARTS successfully —
`watching` is `true` and `nc://watch-degraded` is never emitted — so **the degraded banner is never
drawn there and there is no refresh route**: `rescan_all` keeps its one caller (the banner's button
on a degraded LOCAL watcher) and re-picking the same vault is a no-op. This is a user decision taken
with the alternatives on the table, not an oversight: **do not draw the banner when `watching` is
true**, and do not re-litigate. The remaining recovery is a re-open: switch to another vault and
back, or restart. (On macOS the look at the folders' times, §0.22.7, reaches such a vault too, so
what comes or goes there shows by itself. It adds no banner and no button.)

### §0.13 — A right-click the tree answers MUST cancel the engine's menu (E15)

`ev.preventDefault()` is called on BOTH paths that open a menu — the row path and the empty-space
path (`nodeAt` returning −1 is a menu, not the absence of one). The two early returns differ in
meaning: `inEdit` lets the inline rename field keep the engine's own cut/copy/paste menu, which Cairn
does not reimplement, and the frozen branch cancels both. Without the call the engine's menu opens
as well as Cairn's, and on an engine that draws one it wins. (On Electron the renderer draws no
default context menu, so Cairn's menus are the only ones; the call is kept as the guard it was
always meant to be.)

### §0.14 — The row menu is Obsidian's own box (E16)

`.ctx-menu` padding `6px`, radius `8px`, `13px` on a `1.3` line-height. `.ctx-item` padding
`4px 8px`, gap `8px`, radius `4px`. `.ctx-sep` is a RULE not a box — `height: 0`, `margin: 6px -6px`,
`border-bottom: 1px` — bleeding 6px past the menu's own padding so the line runs edge to edge. A
16px glyph at stroke 2 on every row, `--text-muted`, red on the Delete row. **The row height is
24.9px and is DERIVED (13 × 1.3 + 4 + 4), never pinned.** The icon slot is UNCONDITIONAL (§0.27
E67): a row with no icon gets an empty, zero-width slot and pays only the row's `gap` for it.

#### §0.14.1 — DELETED (the 1.12.7-vs-reference-PNG palette conflict; the palette is settled on 1.13.7 — §5.1).

### §0.15 — The row-menu glyphs are Obsidian's own names (E17)

Each row-menu glyph is named for the string Obsidian's own `setIcon()` receives, minus the `lucide-`
prefix, so the mapping is settled by grep and not by judgement: `edit`, `folder-open`, `edit-3`,
`clipboard`, `trash-2`. **`edit` IS `square-pen`** — Obsidian's registry holds both names against
character-for-character identical path data. `edit-3` is not `pencil-line`: it has the underline and
no nib. `Copy file content` (a Cairn-only row, §0.12) carries `file`, the glyph Obsidian's own drag
ghost uses (`lucide-file`); no menu row exists there to transcribe, so the NAME is still Obsidian's
rather than recalled from memory.

### §0.16 — A file row offers no create rows (E18)

`New note` / `New folder` / `New secret file` appear only where a create has an unambiguous
destination: on a folder row (inside that folder) and on empty space (at the vault root). A
right-click on a FILE offers `Rename… · Copy absolute path · Copy file content ‖ Delete` and nothing
else. This is Obsidian's own behaviour for the create rows: they sit inside a folder-type guard
while Rename and Delete sit outside it. `Copy file content` is the one Cairn-only addition (§0.12).
`fileRowMenu` carries the rule in the type; `folderRowMenu` shares its entry rows with the creates
above them and takes no `copyContent`; `emptySpaceMenu` offers the creates plus `Copy absolute path`
for the vault root. `destinationFor()` is deleted — Mod-N calls `parentOf` directly. **Reported, not
changed:** with the cursor on a FOLDER, Mod-N still creates in that folder's parent.

### §0.17 — Four rulings read out of Obsidian's own bundle (E19–E22)

**E19 — EVERY FOLDER DRAWS A CHEVRON, empty or not.** Obsidian's `setCollapsible(true)` is
unconditional and is what creates the collapse icon; `tree.ts`'s predicate is keyed off `kind`
alone. `treeblob.ts`'s `subtree[i]` says how many entries lie below a folder. **M61 is struck.**

**E20 — a click on the inline title places the caret; only a programmatic open selects all.**
`livepreview.ts` computes a character offset from the pointer via `caretRangeFromPoint`, and the
select-all is the New-note path.

**E21 — the Electron window options are Obsidian's own:** `frame: false` +
`titleBarStyle: 'hidden'` + `trafficLightPosition { x: 19, y: 12 }` (`app-main.mjs`). §5.6's
`20 / 17.5` was fitted to tao's container-height law and does not apply. On Linux three more are
Cairn's own `[C]`, which keep the window's edge where the page ends (§5.6).

**E22 — neither create gesture prompts.** New note creates `Untitled.md`, opens it and focuses the
title; New folder opens an inline editor on a fresh tree row (`tree.beginCreate`), and a rename opens
the same one on its own row (`tree.beginRename`). The centred `promptForName` dialog is for `Save as…`,
and the fallback for New folder, New secret file and rename when the tree has no row to host the editor.

### §0.18 — The UI font is Obsidian's own stack (E23)

Obsidian bundles Inter and never reaches it: its own `--font-default` begins `ui-sans-serif,
-apple-system, BlinkMacSystemFont, system-ui, …` and `"Inter"` sits ninth. `--font-ui` is that stack
copied byte for byte, verified by extracting both from the shipped CSS and the asar and comparing
the normalised strings — so the two resolve identically by construction. **The fix is the stack, not
the font**: nobody has to be right about what it resolves to.

### §0.19 — The type spine, the fitted insets, and a retired gate (E24–E26)

**E24 — the heading ladder is Obsidian's own, and it is stated once, in §5.4.** `--h1-size: 1.618em`
= 25.888px; weights 700/680/660/640/620/600; line-heights 1.2/1.2/1.3/1.4/1.5/1.5; letter-spacings
−0.015…0em. `--lh-tight` is deleted. `tools/verify-geometry.js`'s `K.h1Size` is held against
`tokens.css` by `geometry-probe.test.mjs`, so the two cannot drift.

**E25 — `--editor-inset-x` and `--editor-inset-y` are both 32px**, Obsidian's `--file-margins-x/y`
(`--size-4-8`). The 30/33 pair was a fit — two free parameters against two ink targets — and is
gone.

**E26 — the CSS size gate is RETIRED** by user ruling. `build-app.mjs` still prints `css=`;
nothing fails on it, and 20,000 is not to be restored.

#### §0.19.1 — DELETED (the probe's DPI-insensitivity is retired; the rule that replaces it is E27, below).

#### §0.19.2 — G9 states its comparison on the DEVICE GRID (E27)

A numeric check records WHICH rule admitted it:

| rule | test | when |
|---|---|---|
| `exact` | `\|got − want\| ≤ EPS` | the rule that has always applied |
| `snap` | `got` is `want` snapped to the device grid, within EPS | one snapped edge |
| `device-px` | `\|got − want\| ≤ 1 device px + EPS` | a value summed from more than one snapped edge; fractional scales only, and counted in the report |

At an integer scale `snap` degenerates to `exact` and `device-px` is unreachable, so nothing changes
at dpr 1 or 2. The report carries `dpr`, `tolerance`, `integerScale` and `viaDevicePx`, so a green
run at a fractional scale can never be quoted as a green run at 1.

### §0.20 — The core behind the shell, and the wire's value envelope (E28–E31)

The core is TypeScript (`core-ts/`), bundled by `electron-shell/build-core.mjs`, and runs on a thread
of its own (§8.5). `electron-shell/native.mjs` maps §1.3's commands onto it; `src/ipc.ts` is the
frontend's only IPC module. **Every §1.3 result crosses as a value envelope `{ ok, value }` /
`{ ok, error }`** (E29); faults that are not §1.5 `VaultError`s still throw. **A search subscription
ends on `complete` or `error`, not at call return** (E31), so a caller that starts one keeps it alive
until it ends.

#### §0.20.1 — Three mechanisms that fail silently

Each cost time and none produced an error message.

1. **`await app.whenReady()` at the top level of an ESM main entrypoint DEADLOCKS.** Reproduced in a
   four-line file. `app-main.mjs` is shaped `whenReady().then(...)`.
2. **A running worker thread keeps its process alive**, so a process that starts the core never exits
   on its own: `node --test` runs every assertion, passes, and hangs. The core's threads and its
   shell child are `unref`ed (`core-thread.ts`, `search-thread.ts`, `disk-probe.ts`).
3. **A renderer's `performance.now()` is clamped to 100 µs** (a Spectre mitigation). Time the whole
   loop and divide.

#### §0.20.2 — Open items, named rather than fixed

- **`pick_vault` is Electron's `dialog.showOpenDialog`, in the MAIN process, deliberately.** The
  renderer only asks. The core has no picker.
- **The write path has no `x-` headers.** Its guarantees are carried by argument CHECKS: the core's
  thread (`worker.ts`) refuses a `baseMtimeMs` that is neither a number nor `null`, and `undefined` is
  what a dropped field arrives as.
- **`reveal_in_os` (command 20) is macOS-only permanently** — E59, §0.25.

#### §0.20.5 — Packaging (E34)

`tools/package-electron.mjs` builds the artefact with no `electron-builder` and no dependency. It
builds the core itself, every time. It REFUSES to package when Electron's own files or the page's
bundle are missing, and says which. It cannot tell that a bundle is old, so `npm run package:deb` and
`npm run package:mac` build that first. The stylesheet is INLINED into the page
(`build-app.mjs`), so a package cannot render unstyled; Electron's `default_app.asar` is removed so
a packaging mistake cannot fall back to the welcome screen. `electron-shell/package.test.mjs` runs
the shipped binary through a real tree-row click and a real contenteditable insertion and then reads
the bytes on disk. There is no `Depends:` line in the control file — a dependency list is a promise
about machines, and §9 E5 says the only machines are the author's. `postinst` sets the setuid bit on
`chrome-sandbox`. `/usr/bin/cairn` is `tools/launcher.sh`: it sets the two window flags that app code
sets too late, leaves out processor cores that are less than half as fast as the best and have no
third cache, and starts the app with room for 512 open files. A step that cannot be done on a computer
is left out in silence, and the app starts all the same (`tests/frontend/launcher.test.mjs` runs the
script on made-up computers). **macOS packaging is verified** (packaged, signed and launched 2026-09-09, K8):
releases ship the signed `.dmg` through the 1.0.0 release; day-to-day dev still runs from
the checkout with `npm run electron:app`.

#### §0.20.6 — DELETED (Tauri was deleted — E35; the stack is Electron 45.8.2 / Chrome 156 and the TypeScript core in `core-ts/`).

#### §0.20.6.1 — DELETED (the two defects the Tauri deletion found — E36; the persisted sidebar width now reaches the page via `additionalArguments`, §0.7, and `__PIXELTEST__` is not platform-gated).

### §0.21 — `shipped-binary.test.mjs` drives the packaged binary (E38)

`electron-shell/shipped-binary.test.mjs` drives the PACKAGED binary — the artefact `dpkg -i`
installs — through a real startup and asserts M67's sweep exactly: a dead-PID temp is unlinked, a
live-PID one is spared, a nested dead one under a subdirectory is swept (so the walk really
descends), and `.hidden.tmp-notes` is untouched. Plus §7.6 (the seeded `state.json` is the one it
read and rewrote, proved by a decoy at the front of `recents`), G8 (the vault holds the notes and
nothing else), and **the watcher started**. `CAIRN_DIAG=1` logs the event bus in both directions.

#### §0.21.1 — DELETED (a deleted app's artefacts outlive the deletion; a measurement of a stale binary is not a measurement).

#### §0.21.3 — DELETED (G10's instrument — E37; G10 and `tools/g10.mjs` were removed. `tools/png.mjs` remains as a PNG reader. `tools/pixel-gate.mjs` compares two BUILDS of Cairn, never Cairn with Obsidian; one picture of the page comes from the `CAIRN_CAPTURE` seam in `electron-shell/harness/capture.mjs`, and the pixel gate and some suites take their own through the DevTools protocol).

### §0.22 — macOS runs, the gate window, the watcher (E39–E45)

**Say the dpr with every geometry number.** It is not a property of a machine — monitors get
swapped — so measure the scale, do not assume it.

#### §0.22.1 — macOS and the ad-hoc launch (E39)

`tools/cairn.entitlements` — `disable-library-validation`, `allow-jit`,
`allow-unsigned-executable-memory` — is **load-bearing**. An ad-hoc signature has no Team ID and
hardened-runtime library validation reads two absent Team IDs as two different ones, so **ad-hoc and
library validation are mutually exclusive by construction**; without the entitlement the app dies at
image load. `tools/sign-macos.sh` signs the nested bundles NUL-safely (the depth counted in bash).
The core is JavaScript, so there is no library of ours to sign. An XML comment may not contain two
consecutive hyphens; prose lives in the `.sh`, not the plist. **`codesign --verify --strict --deep`
passes on a bundle that cannot start** — it answers "is this signature well formed", never "will
this run" — so the last step of any signing change is to open the app.

#### §0.22.2 — The display guard is one predicate (E40)

`electron-shell/have-display.mjs` is THE display predicate. The old guard
(`!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY`) meant "not Linux" — on macOS neither
variable is ever set — and skipped 16 tests that all pass. **A SKIP is a third kind of green**:
nothing in a summary line distinguishes "16 skipped" from "16 that cannot fail here".

#### §0.22.3 — The gate window is 1920 × 964 (E41)

`winW` / `winH` are **1920 × 964** (the reference's content box — there is no 1px frame),
`editorW` **1508**, `treeH` **881** (§0.12 E14's own number), the vault bar's rule at content y
**921** (a 43px bar), and `lineW` **1432** (1508 − the 12px editor gutter of §0.37 E84 − 2 × 32
insets). **The gate size is not the window's default**; nothing in the app moves with these, they
are the fixture. All other geometry is derived from them.

#### §0.22.4 — The inline title's gap is its own token (E42)

`.nc-title`'s bottom margin is `--inline-title-space-after: 12.944px` — Obsidian's
`--inline-title-margin-bottom: 0.5em` of the title's own 25.888px, read off the live app's computed
style rather than resolved on paper. It is a token of its own because the inline title and the body
headings are separate models. `K.firstLineTop` is **116.0096**, and the `title | margin-bottom` row
moves with it.

#### §0.22.6 — The active row is Obsidian's (E44)

Obsidian declares `--nav-item-background-active = var(--background-modifier-hover)`, so **the active
nav item IS the hover value**; Y3's `.15` was Obsidian's LIGHT-theme hover, and the distinction it
built is one Obsidian has never drawn. The fill is Obsidian's **inset rounded rect**: `.tr::before`
is inset from the row's edges with `border-radius: 4px` and `corner-shape: var(--tree-corner-shape)`
(the macOS superellipse), stopping 2px short of the row's bottom because `.tr` is absolutely
positioned at a fixed pitch and a margin there would desynchronise the row pool. **`--row-h` is a
MEASURED value**, re-seated at runtime by `chrome.ts`'s `applyRowH` (26.890625 on the Mac's font;
27 is only the DOM shim's fallback). While a shift-selection is live, the active fill is **withheld
everywhere** and the selection fill (`color-mix(in oklch, var(--accent) 15%, transparent)`) is the
only one.

#### §0.22.7 — The watcher, and FSEvents history (E45)

On macOS the watcher notes the time BEFORE it starts to watch, and drops an event about any path
whose inode has not moved since and which is as the watcher knows it — because FSEvents reports the
accumulated flag set for each path in its latency window, so a write from before the stream started
arrives after it, indistinguishable from a live external edit. **It reads ctime, not mtime, and that
is the design:** mtime is caller-controlled (`rsync -t`, `cp -p`, `tar -x`, a backup restore all set
it backwards), so an mtime guard swallows exactly the file a user just restored; ctime cannot be set
by any API. It is not enough alone: HFS+ leaves it as it is in a rename, so an entry that is new
here is news, whatever its ctime. A vanished path is never guarded — a deletion must always
propagate.

`fullRescan` is for events that do not say what changed: 1,024 in one turn, one without a name, and
on Linux one about the watched folder itself. The watcher then lists every folder again, and the
core looks at the open note by itself, so its new text is not missed. On macOS an event about the
vault folder or about a folder that is already known asks for a look at every file instead (below):
events further down may have been dropped, but mostly it is a chmod, and nothing is said then.

**On macOS an event can be missing without a word**, for three reasons. `fs.watch` returns before the
system has started the stream, and on a busy machine a change made right after it is lost. All
watches of one thread share one stream in libuv: each `fs.watch` and each `close` on that thread
ends it and starts another one "from now", so everything that was not delivered yet is lost for the
watches that stay, measured as the changes of about 40 ms before it (GitHub's macos-15, Node 24 and
Electron 39 alike). And when the system drops events because there are too many, libuv skips its
message. So there the watcher also asks the disk:

- **Once a second it looks at the times of the folders**, and lists only a folder whose time has
  moved. The rest between two looks is at least 50 times as long as a look took.
- **It compares every file** 0.9 s after a watch began, and when `lookAgain()` is called, which is
  for the moment the window gets the focus. A look lets saves go first after each 10 ms.
- **What it finds counts only if the next look, half a second later, finds it too**, because its
  event may be on the way. It is then handled as if the event had come, so our own save is not news.
- **When a look finds a change, and the watch is older than 10 s and has said nothing since the look
  before, the watch is started anew.** In a quiet vault it is left alone.

With one watch for the vault and one vault at a time, the watcher opens and closes nothing while a
vault is open, so that this look is for the start, for dropped events and for a stream that died.

#### §0.22.8 — Packaging scope, and two capture rules

**Packaging ships through the 1.0.0 release** (§9 E5): day-to-day dev still runs from the
checkout, and `electron-shell/package.test.mjs` and `shipped-binary.test.mjs` still skip on macOS
in a checkout — their assertions are Linux-layout-specific, so **`shipped-binary.test.mjs` has never run
on macOS**. There the signed `Cairn.app` has a suite of its own, `electron-shell/mac-app.test.mjs`: the
real Trash, the Finder's tags, other programs, ⌘Q. Only `release.yml` runs it, before anything is
published.

**Two capture rules, both bought with a wrong number:** force `--force-color-profile=srgb` on BOTH
sides of any pixel comparison, or a colour profile invents a palette defect (Obsidian stores
`#242424` for a surface its own computed style calls `#282828` — a capture tool must refuse a
tagged capture); and kill every leaked dev process before capturing, or a capture can come out at
the wrong scale **while its report still says `dpr=1`**.

### §0.23 — Full live preview (E46–E48)

Live preview is **one CodeMirror 6 editor with decorations over the source**; Obsidian has no second
pane, and `src/livepreview.ts` has had that architecture since v1. This pass grew the construct set.

#### §0.23.1 — The tokeniser is Obsidian's own CM5 mode, transcribed (E46)

**Obsidian does not use `@lezer/markdown`.** Its live preview runs the stock CodeMirror 5 `markdown`
stream mode — `lib/codemirror/markdown.js`, configured with `highlightFormatting`, `taskLists`,
`strikethrough`, an `highlight` option and `tokenTypeOverrides` — wrapped by
`@codemirror/language`'s `StreamLanguage`, plus Obsidian's own wrapper mode
(`defineMode("hypermd", …)` inside `app.js`) which adds classes and carries the bare-URL and
`[[wikilink]]` rules. Cairn transcribes that tokeniser by hand: **a line-at-a-time tokeniser, no
`@lezer/markdown`, no new dependency.** **Seam rule 3 is amended**: a nested inline construct closes
before its parent, so ranges are collected into an array and applied with
`Decoration.set(ranges, true)` — which is what Obsidian's own decorator does.

#### §0.23.2 — The reveal rule, and what renders (E47)

**The reveal is three rules.** A caret anywhere on a heading line reveals its `## ` but NOT the bold
on the same line; inline formatting is revealed against the construct's own span; a list bullet is
revealed only for a caret exactly on the bullet (a one-character group). **An unfocused editor
reveals nothing** (§0.23.3).

Constructs: ATX headings, fenced code blocks, thematic breaks, blockquotes (nested), bullet and
ordered lists, task checkboxes, bold / italic / bold-italic / strikethrough / `==highlight==`,
inline code, `[text](url)`, `<url>` autolinks, `[[wikilink]]`, bare urls, backslash escapes, tables,
`totp` fenced blocks, and pasted clipboard images (`![…](data:image/…)` — Ctrl/Cmd-V writes the
data URL into the note, one atomic widget, Backspace/Delete or the Cairn `[C]` X removes it).
`![[embed]]`, `#tag`, `[^footnote]`, callouts, math, mermaid, non-pasted images and
inline HTML remain absent, each named — `docs/KNOWN-ISSUES.md` LP-2 is the live list. **Two
deviations from Obsidian remain:** list depth is not tracked (`grep` of `app.css` finds no rule for
`.cm-list-1/2/3`, so the stack would move no pixel), and the `<hr>` widget is inline rather than
block (CM6 refuses block decorations from a `ViewPlugin`). Both put a real `<hr>` on the line; the
difference is the line box around it.

#### §0.23.3 — The reveal is gated on focus (E48)

Obsidian's decorator opens `hasFocus ? selection.ranges : []`. Cairn matches through `view.hasFocus`,
and **`electron-shell/app-main.mjs` takes the focus the window is entitled to**: `show()`,
`focus()` AND `webContents.focus()` — all three measured necessary on Debian/GNOME, where
focus-stealing prevention leaves a shown window unfocused. `verify-geometry.js`'s `caretTo()`
focuses the view for the same reason: a caret is on a line because a user put it there.

### §0.24 — The Properties block (E49–E58)

A note whose first line is exactly `---` hides its YAML and renders Obsidian's **Properties** panel
in its place — one block `Decoration.replace` from a `StateField`. Unparseable frontmatter is NOT
hidden, which is Obsidian's own rule. The inline title is a block widget at 0 with `side: -1`, so
the ordering comes out as Obsidian's even though Obsidian's panel is a DOM sibling of `.cm-content`
and Cairn's is a widget inside it.

#### §0.24.1 — The frontmatter rule (E49)

Line 1 must be exactly `---`, and the block ends at the first later line that is exactly `---`. `--- `,
`----` and ` ---` are not frontmatter, and a note opening with `----` gets an ordinary thematic
break. The type icons are Obsidian's own table, transcribed value by value:
`registeredTypeWidgets` (`aliases, checkbox, date, datetime, file, folder, multitext, property,
number, tags, text`) plus its inference (`datetime` / `date` by regex, `number`, `checkbox`,
`multitext` for an array of strings, else `unknown`), with `aliases`, `tags` and `cssclasses` fixed
by key. An unknown value renders Obsidian's orange JSON string (`lucide-file-question` +
`JSON.stringify`).

#### §0.24.2 — The parser bails; it does not guess (E50)

`parseFrontmatter` returns `null` for anything outside its subset, and `null` means *leave the
frontmatter on screen as source* — Obsidian's own behaviour on a parse error. Out of the subset,
each with a named test: block scalars (`|`, `>`), anchors (`&`), aliases (`*`), explicit tags (`!`),
flow mappings (`{a: b}`), tab indentation, a map more than one level deep, a sequence of maps, a
nested flow collection, and any line that is not a key. `KEY_RE` needs a space after the colon, so
`- https://example.com` is still a scalar.

#### §0.24.3 — The paragraph is the inline unit (E51)

A maximal run of lines that open no block (no blank, quote, heading, thematic break, list marker or
fenced block), joined with their newlines, so a delimiter's flanking test sees `\n` as the
whitespace it is; and the walk goes BACK to the paragraph's first line, so a viewport opening
mid-paragraph is tokenised with the state it really has. **Both are bounded** — 200 lines and 20,000
characters. `emit` drops any construct with no intersection with `[from, to]`, so seam rule 1 is not
weakened.

#### §0.24.4 — The fold arrow

Invisible at rest; visible on the heading's hover, or while collapsed. `--text-faint` at rest,
**`--text-accent` while collapsed**. **10px at stroke 4**, rotated on the SVG itself — the box is
`position: absolute` with 6px of side padding, so rotating the box pivots around a point 6px off the
glyph's centre. `setCollapse` toggles `is-collapsed` on THREE elements (container, heading, fold) and
each drives a different rule. The property-type icons are `--icon-m`: **18px, stroke 1.75**. The
hover rule is asserted as a declaration in `tests/frontend/properties.test.mjs`, because a
pseudo-class needs a real pointer.

#### §0.24.5 — The inline title's spacing, and the rule that was eating transitions (E52, E53)

The inline title's bottom margin is §0.22.4's 12.944px token; `K.firstLineTop` is 116.0096.

**§5.1 rule 5** — `*, *::before, *::after { transition: none !important; animation: none
!important }` — outranks a NORMAL inline style, so it defeats `element.style.transition` as surely
as it defeats a sheet. Three declarations written to match Obsidian were dead on arrival and nothing
failed. Two are now exempted — the fold slide (inline `!important`, 100ms
`cubic-bezier(.02, .01, .47, 1)`) and the fold arrow's rotation — and the task checkbox's
`box-shadow` transition is **still dead and named** (its `:hover` changes `border-color`, and
nothing ever sets `box-shadow` on it). Rule 5's stated reason is gone — the engine it was written
for was deleted — but whether a blanket ban still earns its keep is a user ruling, not taken. **A
settled-state assertion cannot tell a transition from a class flip**, so the fold test samples 40ms
into the animation and asserts the height is strictly between 0 and the resting height.

#### §0.24.6 — The block edits (E54, E55)

The property icons take `--icon-color` (`--text-muted`), not `--text-faint` — the LIST MARKER's
colour. A brightness profile down one glyph column separates the two: peak 151 against 74 over the
same ground. (A difference reported as one dimension can be another: peak POSITION is the
contrast-free size measure, peak HEIGHT is the colour measure, and the bounding box confounds them.)

**The block EDITS, and `+ Add property` exists because it works.** The key is a real `<input>`, a
scalar value a real `contentEditable`, the checkbox toggles, and Add property renders a row, focuses
its empty key, and **writes nothing** until the key has a name. **EVERY WRITE IS ONE LINE and never
a re-serialisation, and that is the whole safety argument** — Cairn's parser is deliberately
incomplete, so rebuilding the YAML from it would silently drop a comment, a quoting style or one of
the ten constructs it refuses. **rename** replaces the KEY TEXT only (so a sequence like `- alpha` /
`- beta` under `tags:` is not orphaned), **set** replaces what follows the colon on that one line,
**add** inserts one line before the closing `---`. The tests assert the WHOLE DOCUMENT after each
edit. Still absent, each a feature: deleting a property, editing a LIST, the type picker, drag
reorder and vault-wide name autocomplete. One departure from `app.js`: `inferType(key, null)`
returns `text`, not `unknown` — Cairn infers per note, and only a scalar gets an editor, so the
literal transcription would render every empty property uneditable.

#### §0.24.7 — The icon was flex-shrunk (E56)

`.metadata-property-icon` gets **`flex-shrink: 0`**. That declaration is NOT in `app.css`: the 9em
key row holds the icon beside an input whose `width: 100%` makes its flex base the whole 144px, and
an outermost `<svg>` is a scroll container by UA rule, so the span's automatic minimum size is 0 and
it shrank to 0.8535 of its 22px. **It is chosen to reproduce a MEASURED box** — Obsidian's
`span.metadata-property-icon` is `[22, 28]` — rather than transcribed, and `editor.css` says so at
the rule. The box origin is pinned as relations, not numbers: `xSvg === xContent`,
`xSpan === xContent − 4`.

#### §0.24.8 — DELETED (the JS size gate — E57; RETIRED by §0.47 E95. 374,000 is not to be restored).

#### §0.24.9 — A relative unit is consumed at exactly one level (E58)

`--metadata-input-font-size` is `0.875em` and belongs on the value's CHILDREN only; declaring it on
the cell as well applied the em twice and every value compounded to 12.25px. The chain is pinned:
`container 16 · key 16 · keyInput 14 · value 16 · longtext 14 · unknown 14`.
#### §0.24.10 — The template-literal trap

A backtick inside a comment in a page script passed to `executeJavaScript` ends the template
literal and makes its file a `SyntaxError` at load. The page scripts are the probes in
`electron-shell/harness/`: `app-main.mjs` names the probe that did not load and exits 1. In a file
`app-main.mjs` imports itself the same mistake presents as a launch that hangs with no output.
`tests/frontend/shell-syntax.test.mjs` runs `node --check` over every `.mjs` / `.cjs` in
`electron-shell/` and its `harness/`, in about 40 ms a file, and fails with the diagnosis.



### §0.25 — Two features ruled out, and the 120 Hz run (E59–E61)

**E59 — "Reveal in Finder" is macOS-only, permanently.** `revealInOs` (`core-ts/src/entries.ts`)
keeps its macOS `/usr/bin/open -R` path and answers a §1.5 `io` everywhere else; the D-Bus arm
(`org.freedesktop.FileManager1.ShowItems` with an `xdg-open` fallback) is **cancelled, not
deferred**. `entry-flows.ts`'s delete-failure dialog still offers `Show in Finder`, and pressing it
on Debian produces an error toast — the user was told the behaviour and chose it.

**E60 — iCloud is out of scope.** §7.3 case 9's evicted-placeholder path was never measured and the
ask is withdrawn; Dropbox and OneDrive are named for the same reason: never measured, and not claimed.
**DATA-LOSS gap G-d is CLOSED** in this sense: nobody owes a test of them, and its row in that table only
says what is not proved. Case 9 was PASS on the sync client it was measured against (two real Syncthing daemons and
a real divergent edit — `electron-shell/sync-client.test.mjs`). The mechanism is unchanged:
temp+rename inside one directory, the `.`-prefixed temp name, the PID-aware sweep, and sync-client
writes handled as case 7. The measurement was taken with the core before this one and is still to be
repeated (KNOWN-ISSUES X-23).

**E61 — the 120 Hz deficit was measured on Debian:** Cairn presents **115.70 fps of a 120.00 Hz
panel** — deficit 3.59%, 0.49% janky, §5.12.6(d) passing at p99 0.281 ms — against the live Obsidian
on the same panel at **103.04 fps** (deficit 14.14%, handler p99 11.259 ms). The ≈13% does not
reproduce. Neither window was the gate size and the bias runs against Cairn. **Above 120 Hz,
`tools/scroll-bench.mjs`'s fps and deficit measure its own synthetic driver**, not the app —
KNOWN-ISSUES V-6.

### §0.26 — CM6's height map, the tab label, and the half-pixel (E62–E66)

**E62 — NO CSS MARGIN MAY EXIST INSIDE `.cm-content`.** CM6 records every block's height as a
BORDER box (`measureVisibleLineHeights`) and `posAtCoords` picks its block out of that map, so a
margin is real to the layout, invisible to the map, and **the map is what decides**. Both block
widgets are wrapped in `.nc-block { display: flow-root }`, which CONTAINS a child margin instead of
collapsing it through. Obsidian pays nothing for the same `margin-block-end` declarations because
its inline title and its Properties panel are DOM siblings of `.cm-contentContainer` and CM6 never
measures either; Cairn draws them as block widgets INSIDE `.cm-content` (§5.4.2 X18), and that is
where the bill arrives. Where Obsidian does put spacing on a line inside the content it uses
PADDING, never a margin.

**E63 — the tab label is 13px** (`--fs-ui-small`, Obsidian's `--font-ui-small`, weight 400). The 12 was
inverted out of the reference PNG through Inter's 0.7275 cap ratio, and Obsidian never reaches Inter
(§0.18 E23).

**E64 — `body` pins no cursor.** `cursor` inherits, so a `body { cursor: default }` reached every
glyph in every note and the editor never got its UA `auto`; the companion rule
`body [contenteditable] { user-select: text }` had also never been transcribed. After the fix the
note body, headings, inline title and Properties inputs set `text`; tree rows, tab label, vault bar
and property glyphs set the arrow.

**E65 — the window opens MAXIMIZED on a normal launch** (user ruling), never under `--pixeltest` —
which must stay deterministic — and never headless. The call site is Obsidian's own: maximize the
hidden window, then show it. The shipped size is still the restore size.

#### §0.26.1 — Why a margin inside `.cm-content` broke the caret

The user's report: *"I clicked. The caret jumps down 2 lines. Other notes work fine."* CM6 resolves
a coordinate in two steps — `posAtCoords` picks the BLOCK out of its height map, then hit-tests
inside that block's DOM — and the map is built from border boxes. Three margins were leaking (the
inline title's 12.944px, the Properties block's 2rem, and the old `--hN-space-after`), so the map ran
44.944px short before the first line of a note with frontmatter: the caret landed up to two lines
below the pointer. "Other notes work fine" is exactly right — a note with no frontmatter lost only
half a line. **Nothing below a real engine could see it**: the decorations, the DOM and the CSS were
all correct. Two rows now exist in `electron-shell/live-preview.test.mjs`: one clicks the centre of
every visible text row and requires CM6's answer to equal `caretRangeFromPoint` at the same pixel,
and one requires `viewState.docHeight` to equal the height actually laid out, to half a pixel (the
one with no tolerance).

#### §0.26.2 — The tab is top-anchored and its label carries Obsidian's line-height (E66)

The user saw a half-pixel. It is **0.45 CSS px of box geometry that Chromium's baseline snapping
turns into a whole device ROW**, from two independent causes, **neither of which moves the glyphs
alone**. `.tab` was anchored from the BOTTOM (`height` against `align-items: flex-end`), so its top
was *strip content height − 33* — and the strip's content box is **39.2** at dpr 1.25, because
`.titlebar`'s 1px `border-bottom` snaps to 0.8; Obsidian lays its tab out from the TOP. And
`.tab-label`'s line box was a flat **13px** where Obsidian's title inherits `--line-height-tight:
1.3` = 16.9px. The fix is `align-self: stretch` + `margin-top: var(--tab-top)` on `.tab`, and
`line-height: 1.3` on the label. Fixing either alone leaves the ink one row low; both together put
it on Obsidian's rows row for row. **It exists only at fractional scales** — at dpr 1 and 2 the old
code was already right — so the regression test forces `--force-device-scale-factor=1.25`.

#### §0.26.4 — Compare at identical settings, both maximized, from the window origin

The tab's horizontal x is NOT off: `pane + 18.000` in both apps, producing identical device pixels
at every sidebar width. `18 × 1.25 = 22.5` puts the tab's edge permanently on a rounding boundary,
so the tab AMPLIFIES a difference the seam physically cannot show. **Compare only at an identical
`sidebar_w`, both windows maximized, capturing from the window origin** — a
`Page.captureScreenshot` clip at a fractional CSS x resets the rasteriser's sub-pixel phase and
makes the whole question invisible. **And compare at identical SETTINGS**, not just an identical
`sidebar_w` — a fresh Obsidian profile is Obsidian's DEFAULTS (readable line length ON, sidebar
300), which answers for a configuration nobody runs (§0.41).

### §0.27 — The vault switcher popover (E67)

**The tick is a TRAILING glyph.** Obsidian's `MenuItem.setChecked` appends a SECOND
`.menu-item-icon.mod-checked` (`lucide-check`) AFTER the title; `.menu-item-title` is `flex: 1 0 0`,
so it grows and pushes the glyph against the row's right padding edge. It is a normal icon slot:
**16px at stroke 2**, not spec-01 §7.2's 14, and not a `::before` in a left gutter — which would put
the mark on the wrong side and indent every ticked row's label out of line.

**The icon slot is UNCONDITIONAL.** Obsidian's `MenuItem` constructor emits `menu-item-icon` on
EVERY row; `.menu.mod-no-icon` is an opt-in (`setNoIcon()`) that nothing in this popover calls. An
iconless row gets an EMPTY, zero-width slot and pays only the row's 8px `gap`. **§0.14 E16's
all-or-nothing rule was an inference**, and its hard `flex: 0 0 16px` plus its whole-menu
suppression were two compensating errors; both are gone. E16's row metrics are untouched and were
right.

**The border and the shadow.** `--menu-border-color` is `--background-modifier-border-hover`
(Oceanic `#43536a`; Obsidian's `#3f3f3f`); `--bg-modifier-border` (Oceanic `#334052`; Obsidian's
`#333333`) is the SEPARATOR's. `--menu-shadow` is `--shadow-s`, three layers, not
`--shadow-popover`'s single `0 2px 8px` — a second shadow in an app whose §5.1 says there is one.
`--shadow-popover` itself is NOT changed; the name dialog (`name-prompt.ts`), `.inline-edit-msg` and the
find bar are its remaining consumers (KNOWN-ISSUES UI-4).

**The last row keeps Cairn's label and takes Obsidian's `open-vault` glyph.** The action is the
native folder picker; the glyph comes from Obsidian's own CUSTOM table, not Lucide (same root
attributes, different viewBox family — checking which table a glyph is in is not optional). It is
what makes the popover the right shape: in both apps the last row's label sits 16px right of the
vault names above it, because its slot is filled and theirs are not.

### §0.28 — What dismisses a menu is a closed set (E68)

The user: *"Obsidian persists this menu even when I alt+tab. It only disappears when I click away or
click on an item inside that menu!"* That is the complete dismissal set. Obsidian's `Menu.onload`
registers exactly three window events — `mousedown`, `click` and (desktop) `contextmenu` — plus
`Escape` in the keymap scope it pushes. **There is no `blur`, no `resize` and no `scroll` handler
anywhere in the class.** Cairn's set: outside `pointerdown` / `click` · `Escape` · activating a row ·
`contextmenu`.

**`contextmenu` is in CAPTURE here and BUBBLE there**, because **Cairn's menu is a singleton**:
a bubble-phase listener on `document` would run after a tree row's own handler had already called
`openMenu` and would close the menu that had just been opened. In capture it runs first; same
observable behaviour, opposite phase, and the reason is Cairn's data structure.

Pinned two ways. `tests/frontend/chrome-ui.test.mjs` reads `menu.ts` and pins the registrations as
an ordered list and the ABSENCE of a `window` listener — it reads the source because the stubs make
a behavioural row blind to a registration coming back. `electron-shell/menu.test.mjs` takes a REAL
mapped window and hands focus to a second one, because **`win.blur()` is a no-op on Wayland**; it
SKIPS a run where focus did not move, and says NOT TAKEN, rather than passing on a question it never
asked.

### §0.29 — A menu is placed at the POINTER (E69)

The user: *"The left bottom corner of the dialog is always the place I place my cursor."* Obsidian's
`showAtPosition` is one clamp:

```
left = (x + 2 + w <= vw) ? x + 2 : max(0, x - 2 - w)
if (y + h > vh) y = max(topInset, y - h)
top  = y + 2
```

With room below, the TOP-left corner lands at the cursor; without it the menu is lifted by its own
height first, so its BOTTOM-left corner lands at `y + 2`. One rule, not two. **There is no viewport
margin** — Obsidian floors at 0 and will sit a menu flush against the edge; `clampPopup`'s 4px
margin was a Cairn invention and is gone. (`clampPopup` itself survives for `inline-edit.ts`'s own
popup, which is not a menu, and `MenuOptions.alignRight` / `flipAboveY` are deleted.) The tree row
menus already pass `ev.clientX/clientY` and inherit the fix for free.

**The keyboard case Obsidian does not have.** ⌘⇧O opens the popover, and a keyboard has no pointer:
`openPopup(at?)` falls back to the bar's own top-left, and a `<button>` activated with Enter or
Space fires a `click` at 0,0 — a real coordinate that cannot be told from a click in the corner by
the numbers. `event.detail` separates them: the click count for a mouse, **0 for a synthesised
activation**. Without that check, ⌘⇧O would drop the popover in the window's top-left corner.

### §0.30 — Four user requests, and the mistake one of them caught (E70–E74)

#### §0.30.1 — `Close` on a non-active vault row (E70)

§1.3 gains command 21, `forget_vault(root)`. It writes `state.json` and **touches nothing in the
vault** — the folder is not read, moved or deleted. It answers §1.5 `invalidPath` for the OPEN vault,
which is Obsidian's own refusal reached from the other end; the UI cannot reach the non-canonical
spelling where that refusal is a silent no-op (KNOWN-ISSUES X-10). Clearing `State.vault` when it
names the forgotten root is part of it, or a vault forgotten while vault-lost (§7.3 case 8) reopens
on the next launch.

The control is `menu.ts`'s optional `trailing` — a real `<button>`, absolutely positioned and
hover-revealed so the RESTING popover keeps §0.27 E67's box (`widthAtRest === widthWhenShown`,
asserted in a real engine). It is **omitted** on the open vault's row rather than drawn disabled
(§9 E4), and **kept** on a missing vault's row: that row is disabled, forgetting it is the one thing
left to do with it, and the core prunes missing vaults on the NEXT launch
(`pruneMissingVaults`), so the row only ever describes a deletion that happened while the app was
running.

#### §0.30.2 — The tab strip's `+` is deleted (E71)

It was a New note button wearing Obsidian's new-TAB glyph in a single-tab viewer. New note keeps its
real routes — Mod-N and the tree menus — where the destination is unambiguous. The element, its CSS
rule, `TabStripDeps.newNote` and its handler are gone. Nothing in the strip moves: the tab is the
first child and was never positioned by it.

**The mistake, and it is the useful part:** `plus` had a SECOND host — `properties.ts` draws
`+ Add property` with it — and deleting the glyph left that button **blank** while `tsc` stayed
clean and the frontend suite stayed green, because `chrome-ui.test.mjs`'s glyph-host row ran one
direction only (*every glyph has a host*, never *every host has a glyph*). It runs both directions
now; only the four window-control glyphs, which have a table of their own, are left out.

#### §0.30.3 — 24px of empty space under the tree's last row (E72)

`.tree-scroller` takes `padding-bottom: 24px` (`[S]`, Obsidian's `--size-4-6`), bottom only — the
other three sides are §5.2's measured box model, which G9 asserts to the pixel. `safe-area-inset-
bottom` is 0 on both targets and the `max()` is dropped rather than transcribed as a value that can
never win. Scoped to the tree; the search panel draws no context menu. Padding leaves the border box
alone, so G9 is unmoved; it changes `scrollHeight`, which is the point. (The 72 / 216 / 144 / 108
sequence is withdrawn — §0.32.4.)

#### §0.30.4 — 16px above every heading (E73)

A heading line takes `padding-top: var(--p-spacing)` = **16px** (`[S]`, Obsidian's
`.cm-line.HyperMD-header`), and a heading exactly ONE blank line below another takes NONE — the blank
line is already a full line of space. **PADDING, NEVER MARGIN** — a margin on a `.cm-line` is
invisible to CM6's height map (§0.26 E62), and at 16px per heading this would have been the largest
such trap the app has had. `livepreview.ts` writes a shared `nc-h` beside `nc-hN` (Obsidian's own
`HyperMD-header` class), or rule 3 is a 36-way selector and rule 1 is six rules.

**RULE 2 IS NOT TRANSCRIBED, and that is a KNOWN DIVERGENCE.** Obsidian's
`.cm-line.HyperMD-header + .cm-line:not(.HyperMD-header):not(:has(>br:only-child)) { padding-top:
var(--p-spacing-empty) }` is 0 and outranks the `padding-top: var(--list-spacing)` a list line
carries, so the first list line after a heading is **25.19px** tall in Obsidian and **26.38** in
Cairn, and every line below it sits **+1.19px** low. It needs a ruling or a fix — KNOWN-ISSUES
LP-18. G9's `K.firstLineTop` is unmoved, because padding is inside the border box.

#### §0.30.5 — …and no space below one (E74)

**A heading has NO space below it.** Obsidian's base is `.cm-line { padding: 0 }` and no rule adds a
`padding-bottom` to a heading, so the gap under one is the next line box touching.
`--h1-space-after` … `--h6-space-after`, their six rules and `K.h1Space` are **DELETED**. Measured
both ways on the same DOM in the pinned engine: `heading.top → next.top` **47.0625 in both** after,
against Cairn's 57.0625 before. The 10/9/8/7/6/6 ladder was a hand-made ladder, not six measurements.

### §0.31 — A wrapped list line hangs under its own text (E75, E76)

#### §0.31.1 — Obsidian does this in JavaScript, and the offset is measured (E75)

There is no CSS rule for it. A CM6 ViewPlugin (`listHangingIndent`) measures where the text after the
prefix begins (`coordsAtPos(line.from + prefix.length, 1)`) and writes `text-indent: -k` with
`padding-inline-start: k`. **The answer is always the one a line WITHOUT an indent gives**, which is
Obsidian's: it resets the line before it measures. Here a line keeps its indent meanwhile, because the
two styles cancel on the first row, and only a line that does not show the answer that way is reset
first, all such lines in one go: its text starts on a later row, its prefix has a loose tab, or it
holds a picture or a rule. After a change of width every line is reset, and behind the journal, where
nothing has a width, every line stays as it is. (Resetting every line costs
two layouts at every key and every wheel step.) **A token could not produce `k`:** `- `,
`- [ ] ` and `1. ` measure **22 / 34 / 28 px** in Cairn's own font, and `--list-indent` is
Obsidian's `tab-size` — how wide a TAB inside the prefix is — a different quantity.

#### §0.31.2 — The predicate is the PREFIX, not the list

Obsidian's regex `/^([>\s]*)(([*+-] |(\d+)([.)] ))(?:\[(.)\] )?)?/` has an **optional marker
group** and a mandatory leading `[>\s]*`, so `> quoted` and a bare indent hang too. (Cairn's
`.nc-li` class was the wrong predicate; a test failing found it.)

#### §0.31.3 — `requestMeasure`, because §0.26 E62

CM6 forbids DOM writes from `update`, and a write that changes how a line **wraps** changes its
height — the precise hazard E62 records. `requestMeasure({read, write})` runs both halves inside
CM6's own measure cycle, and an indent that is another one than before asks for one more turn of it,
so the heights CM6 records are the heights after the write. **It must know them before the cycle
ends**, because that is where it scrolls to the caret: a height it learns later moves the note once
more, and the caret out of sight. A line that was reset and gets its old indent back asks for nothing,
or the cycle would never end. A line that is not reset has its own indent taken off the measured
number, or it would walk right on every update (`hanging-indent.test.mjs`).

**The writes go through CodeMirror's internal `observer.ignore`** (`quietly`). In the open, CodeMirror
writes every list line's attributes again at the next key, the indents come off and go on again, and
that costs two layouts (`page-cost.test.mjs`). Where a version has no `ignore`, the write is made in
the open: the same indents, only slower.

#### §0.31.6 — `.cm-line > * { text-indent: 0 }` is E75's mandatory companion (E76)

`text-indent` **inherits**. The negative value on the line reached the **anonymous flex item**
inside `.nc-bullet` (`display: inline-flex`) — a block container, which is what `text-indent`
applies to — and took its max-content width to `max(0, advance − k)`, collapsing the FIRST row of
every bullet. Obsidian has the fix at `app.css:3621` and it had been read and dismissed as
unrelated. **A negative `text-indent` on a line is not safe without it**; the two ship together, and
the engine test asserts BOTH (plus that the line still has its hanging indent), so the row cannot
pass by both being zero.

### §0.32 — The tree's bottom space is a ruling, not a transcription (E77)

The 72 / 216 / 144 / 108 sequence — three user rulings taken in the app, the last of which found the
ceiling — is **withdrawn**: §0.32.4. The lesson it was written for survives: a comfort margin is the
one kind of number this project cannot measure its way to, so it is answered by the person using the
app.

#### §0.32.4 — Obsidian's own 24, `[S]`, and the divergence is WITHDRAWN (E77)

`padding-bottom: 24px` `[S]` — §0.30 E72's transcription of `.nav-files-container
{ padding-bottom: max(var(--safe-area-inset-bottom), var(--size-4-6)) }` (`--size-4-6: 24px`) is the
shipped value once more.

**The policy, stated once:** pixel-identity is the default, not the tiebreaker. Where Obsidian's own
number makes the app worse to use, the user rules — and what this project owes in return is that the
divergence is marked `[C]`, carries Obsidian's transcribed value beside it, and is pinned by a test
that fails on a silent correction back to it. `tests/frontend/chrome-ui.test.mjs` pins the literal.

### §0.33 — The back arrow, and filename search (E78, E79)

**E78 — the search panel's back button glyph is `arrow-left`**, Obsidian's `app:go-back` glyph. It
wore `files` because Obsidian's registry maps `"file-explorer-glyph": "files"` — right about the
NAME, wrong about the PICTURE, which is two overlapping documents and reads as COPY. `files` is now
only the drag ghost of several entries.

**E79 — filename search is a case-insensitive SUBSTRING match**, never a fuzzy subsequence: a
subsequence matcher returns `feedback_clear_site_da*t*a_fr*es*h_boo*t*` as the first hit for `test`.
Fuzzy subsequence is Obsidian's QUICK SWITCHER; its SEARCH panel matches substrings, and Cairn has no
quick switcher. Current rules (`core-ts/src/search.ts`): a plain substring of a lowered name, with
**ASCII-only lowercasing deliberately** — a full Unicode lowering can change a string's LENGTH and
invalidate every span after it; the cost is that `STRASSE` does not match `straße`, and neither does
Obsidian's search. Ranking is occurrence **COUNT**, then tree order, and **every occurrence is
highlighted**.

### §0.34 — One row of space above the tree (E80)

`.tree-scroller`'s `padding-top` is **12px** `[S]` — Obsidian's ribbon-to-first-row gap, measured
over its own DOM (nav-header bottom 8 + files container 4), replacing the withdrawn
`var(--row-h)` (27px) and `calc(var(--row-h) / 2)` (13.5px).

#### §0.34.1 — Why the top is not the bottom

`padding-bottom` was free: it adds scrollable space **after** all the content. `padding-top` is not.
**`scrollTop` is measured from the padding box**, so row `i` sits at `padTop + i·rowH` in SCROLL
coordinates while every row is still laid out at `i·rowH` inside `.sz`. Four places convert between
the two: `onScroll`'s window (`(st − padTop) / rowH`), `maxScroll()`
(`padTop + count·rowH − clientH`), and two `reserveRowHost` reveal comparisons
(`padTop + at·rowH`). `padTop` is cached in `measure()` — the one place `clientHeight` and `--row-h`
are already read, so `onScroll` still performs the single DOM read §5.12.6 requires — and it is
**read from the computed style, never hardcoded**. Without it `maxScroll()` is short by `padTop`, so
a `scroll_top` restored from `state.json` (§7.6) clamps one row above where it was saved.

#### §0.34.4 — The number is 12 because the element the other half lives on is gone

Obsidian carries the 12 as two declarations on two elements: `.nav-header { padding: var(--size-4-2) }`'s
bottom 8px and `.nav-files-container`'s opening `var(--size-4-1)` 4px. Box to box, the distance from
the nav-header's edge to the first row **is** 4 — and copying THAT would be wrong: the 8 is padding
INSIDE a nav-header Cairn does not draw (§0.12 E14 deleted the nav toolbar), so 4 would seat the
first row 8px above Obsidian's. **When the element the other half lived on is gone, transcribe the
SPACE, not the declaration.** It is a literal, not an expression on `--row-h`, because Obsidian's
gap is not a function of its row pitch either. Measured live: `12 + 1620 + 24 = 1656`, no blank
strip anywhere in the viewport at max scroll.

### §0.35 — A hard-wrapped continuation hangs under its own text (E81, E82)

**These lines are not soft wraps.** The source breaks them itself, so each continuation is its own
`.cm-line` with literal leading spaces, and §0.31 E75's hanging indent — which is about SOFT wraps —
never applied to them. That is why the same user reported indentation twice in two days about two
different mechanisms.

**E81 — the horizontal half.** Obsidian's chain is three parts: its stream mode tags the run; a
ViewPlugin splits it into a whole tab or four whole spaces (`.cm-indent`) and a partial leftover
(`.cm-indent-spacing`); and one CSS rule gives the LAST spacing group
`calc(var(--list-indent-editing) + var(--list-marker-space))` = **1em**, because
`--list-marker-space` is `0.25em` under `.is-live-preview`. Cairn emits the two group kinds as
`.nc-indent` / `.nc-indent-sp`; **the current three-condition predicate lives in §0.51** (E99
narrowed it: the 1em lands on the last group of the run, and only when that group is a spacing
group, on a continuation).

**A BLANK LINE ENDS THE ITEM.** Obsidian carries a stream-mode `listStack` down the document;
`listIndentAt` walks back instead, bounded at `LIST_LOOKBACK = 200` for the same reason
`PARA_LOOKBACK` is bounded — an unbounded walk makes a 50,000-line document quadratic on every
viewport change. A loose list whose second paragraph is indented gets the padding in Obsidian and not
here; **the conservative direction is the safe one.** (KNOWN-ISSUES LP-22: Obsidian draws an
indentation guide beside a nested bullet and Cairn draws none — that needs a ruling or a fix.)

#### §0.35.1 — …and the bottom half of `--list-spacing` (E82)

A continuation takes `--list-spacing` on its **BOTTOM only**. Obsidian's
`.HyperMD-list-line-nobullet { padding-top: initial }` gives the top back, because the item above has
already opened that gap and paying for it twice is visible. Cairn's `nc-li` carries the shared rule
and `nc-li-cont` overrides it at **(0,5,0)** — one class more specific than the rule it overrides, so
it wins by specificity and not by source order; tied at (0,4,0) the two would swap silently the next
time anyone reorders `editor.css`. The line box is **25.188 at dpr 1** — the literal moves with dpr
(§0.53 E103).

### §0.36 — Links render: a bare url and a `[[wikilink]]` (E83)

**Neither rule is in the CodeMirror mode Obsidian ships.** Its only autolink is `<https://…>`
(§0.39 E86); the bare-url and `[[wikilink]]` rules live in Obsidian's own
`defineMode("hypermd", …)` wrapper inside `app.js`. **"Read Obsidian" has a second step now: when
the transcribed file does not contain the rule, the wrapper does.**

**The wikilink.** The mode looks ahead with `/^(!?\[\[)(.*?)]]/` and records `hasAlias` when the inner
text contains `|`. Its decorator HIDES `[[target|` and underlines only the ALIAS —
`link-has-alias` and `link-alias-pipe` are in the hidden group, not the underlined one — so the open
marker Cairn hides is `[[` PLUS `target|`, which is not what a reader of the rendered output would
infer. `.*?` never crosses a line, so a wikilink must close on its own line, and `![[embed]]` is
excluded: it renders the embedded note, and hiding an embed's brackets to draw a link that is not an
embed would be worse than leaving the source visible.

**The bare url** is Obsidian's own 1.0 kB literal, transcribed character for character — `URL_RE` /
`EMAIL_RE` including the IANA scheme list — with its guards read across, so neither runs inside a
code span, inside a link's text or inside its destination. **It is tried at EVERY position, not at
word starts** — `xhttps://x.com/ab` IS a link, from the `h` — because CM5's fallback emits one
character per token. A **necessary** prefilter — the run of `[A-Za-z0-9.-]` must end in `:` or `/`,
or be `www…` — changes no answer and skips **89.5%** of the attempts (120,694 letter positions of
the reported vault, 1,340 matches, 0 misses).

**Two CSS rules, because Obsidian has two.** `.nc-ilink` takes `--link-color` + underline + a
pointer cursor; `.nc-url` takes `--link-external-color` + underline + `word-break: break-all` and
**NO pointer** — Obsidian does not put `.cm-underline` on a bare url and its own click handler
refuses a plain click on one, so a pointer would promise a behaviour neither app has. The
`break-all` is the visible half of the report: Obsidian breaks a long url mid-token at the wrap
where Cairn pushed the whole thing down.

**Every wikilink renders RESOLVED** (KNOWN-ISSUES LP-7): Obsidian dims a link whose target does not
exist (`is-unresolved`), and that state, not the rendering, is what the metadata cache was ever
needed for.

### §0.37 — The editor's scrollbar gutter is 12px, not 8 (E84)

**Two panes, two tokens.** `--scrollbar-w-editor` is **12px** — Obsidian's `--scrollbar-width` —
and `--scrollbar-gutter-w` stays **8px** for the sidebar, because 8px plus the pane's own 3px right
padding lands the same seven columns of thumb ink Obsidian's 12px track does (402..408 in both).
Both panes reserve the track unconditionally (`scrollbar-gutter: stable`), so the editor's 12px comes
out of `.cm-content` — and therefore out of the column every line wraps in. `K.lineW` 1436 →
**1432** = 1508 − 12 − 2 × 32; `K.edGutterL` 1912 → **1908**; `edGutterW: 12` beside `gutterW: 8`.
**G9 could not have caught this** — its gutter row compares Cairn's computed width to Cairn's own
constant — and the row with teeth is the `line box` literal.

**Ink is not the box, for the fourth time:** the visible thumb is 7px in both (a 12px track less a
`3px 3px 3px 2px` transparent border; an 8px track less a 1px one), which is why the 8 was tagged
`[M]` and nobody saw the difference until a url wrapped one unit early.

**ON macOS THIS IS UNSETTLED — KNOWN-ISSUES UI-10.** `styled-scrollbars` is added on every platform
BUT macOS, so the 12px track is not Obsidian's there: measured on macOS at dpr 1 the line box was
1432 in Cairn against 1444 in Obsidian, and Obsidian's own macOS gutter moved between runs. E84's 12 is
not changed here. On macOS the thumb is an opaque Oceanic pair, `#6e7d90` and `#8fa0b5` on hover (`[C]`;
Obsidian's are the native `#808080` / `#595a5b`); Linux keeps the translucent pair.

### §0.38 — A clicked link goes somewhere (E85)

**The policy is Obsidian's `onEditorClick`, transcribed.** **`click`, NOT `mousedown`** — because the
branch after it returns when the window's selection is non-collapsed inside the target, so **a drag
that selects the text of a link does not then navigate on release**; a mousedown handler cannot tell
those two apart at all. A plain left click navigates unless alt or shift is held; Mod-click always.
**And a plain click on a BARE url is refused in Obsidian too** — its handler requires
`.cm-underline` for an external link and a bare url never gets one, the same fact that decides its
cursor (§0.36).

**The seam: pixels decide WHETHER, the document decides WHERE.** `linkTargetAt(state, pos)` takes a
STATE, not a view. The DOM answers one question — did the pointer land on a `.nc-url`, `.nc-ilink` or
`.nc-link` — and everything else is read from the document: the scheme defaulting (`x.com/ab` →
`https://`, an email → `mailto:`, by the scanner's own `EMAIL_RE`), the alias (`[[some/where|an
alias]]` goes to `some/where`, not to the alias), and the `#subpath` (parsed then ignored — there is
no heading index, so the note opens at the top; parsing it is what stops `[[Note#Heading]]` looking
for a file called `Note#Heading`). All of it is unit-tested with no DOM.

**Resolution lives on the blob, and the order is TOTAL.** `TreeBlob.resolveLink(target, fromPath)`:
a target containing `/` must match a path **exactly** — Obsidian falls back to the basename here, and
falling back means opening a file the user did not name; otherwise the note in the reader's own
folder wins; then the shallowest; then lexicographic. **One pass over BYTES** — it compares the
target's last segment against `names` directly, so one click on a 50,000-node vault decodes only the
hits (`nameCacheSize === 1` on a hit, 0 on a miss) and never evicts the row cache the virtualiser is
using. Case-insensitive in ASCII only, §0.33 E79's rule and reason.

**An unresolved wikilink does nothing**, where Obsidian creates the note — it is a write to the
vault from one click, and every wikilink renders resolved, so the click that would create a file
looks exactly like the click that opens one. **A write nobody can see coming is worse than a click
that does nothing.** KNOWN-ISSUES LP-8.

#### §0.38.3 — Command 22, and an allowlist that is Cairn's own

**§1.3 gains `open_external(url)`, shell-implemented** — `shell.openExternal` is Electron's and the
core has no business launching a browser. **The scheme allowlist is `http:`, `https:`, `mailto:`,
enforced in the MAIN process and marked `[C]`:** Obsidian normalises the url and does not restrict
the scheme there, and the string comes out of somebody's markdown. `file:`, `javascript:` and every
registered custom scheme are launchable through `shell.openExternal`; widening the list is a ruling,
not a patch. Anything else answers §1.5 `invalidPath` and lands in `reportError`.

**And the engine test launches nothing.** Its mod-click goes at an **`ftp://`** url, so the whole
path runs — handler, `linkTargetAt`, command 22, the allowlist — and the allowlist REFUSES it. An
`http:` fixture would have tested the same code and opened a browser on whoever ran it.

**And only right after a real click or key press (§0.62 E115, user ruling 2026-12-07).** After the
allowlist, main asks whether the page holds transient user activation; without it the answer is
`invalidPath` ("Cairn opens a link only right after a click or a key press."). The allowlist is
still checked first, so the `ftp://` test above gets the allowlist's refusal, unchanged.

### §0.39 — `<https://…>` is an autolink (E86)

**This one IS in the CodeMirror mode Obsidian ships** — it is the only autolink
`lib/codemirror/markdown.js` has, and §0.36 E83 read past it while looking for a bare-url rule that
is not in that file. `linkInline` tags the `<` and the `>` `formatting-link` (hidden) and the inside
`link` (underlined) — which is exactly the treatment `[text](url)`'s TEXT gets, so Cairn reuses that
decoration instead of inventing a class. **The scheme set is `(https?|ftps?)` and NOT E83's 1.0 kB
IANA list** — an angle autolink is the narrower construct, and `<magnet:?xt=…>` is not one. It is
scanned BEFORE the bare-url branch, and it has to be: that branch starts at a letter, so it would
otherwise linkify the inside of the angles and leave them on screen.

### §0.40 — A markdown table renders as a table (E87)

**It needed neither of the two things it was said to need.** The parser is `livepreview.ts` §3's own
inline tokeniser through a new `inlineIn(text, sink)` — a cell is inline markdown and nothing else,
so `` `apps/client` `` is inline code in a cell by the same code as in a paragraph. The renderer is
`<table>`. What it actually needed was a **block widget**, and §5.4.5 had already built one.

**Obsidian's opening rule is stricter than GFM's.** Its mode carries
`if (!K && o.prevLine && o.prevLine.stream.string.trim() && !o.wasHeading) J = false`, so **a table
must follow a blank line, a heading, or the top of the note** — GFM opens one straight after a
paragraph line. **And the column counts are NOT checked**: `| A | B |` over `|---|` is a table there,
where GFM refuses the mismatch. Both were asserted the GFM way in this file's first test and the
transcription disagreed; the transcription ships.

**A `StateField`, an incremental index, and a bound.** CM6 refuses a plugin-supplied replacement
spanning a line break, so the decorations come from a field; a field cannot be viewport-bounded, so
the cost comes out of the CHANGE in `blockIndex`'s own shape: rescan the changed neighbourhood, map
the rest. **A table cannot cross a blank line** — every line must match the row pattern and a blank
one does not — so expanding the rescan to the nearest blank line on each side is exact rather than
approximate, and `NEIGHBOURHOOD = 200` bounds it. The test asserts the incremental index equals a
full rescan after an edit inside a table, after an edit that destroys one, and after an edit far
away.

**The reveal is §5.4.1's at block scale**: a table whose range the selection touches shows its
markdown, which is what makes a read-only widget editable. **An unfocused editor reveals nothing**
(§0.23 E48), pushed into the field through CM6's `focusChangeEffect` — without it the caret sits at
position 0 in a freshly opened note and a table on its FIRST line shows markdown the moment the note
appears.

**The widget wears `.nc-block`** (`display: flow-root`), never `.cm-line`: a first draft that classed
it `cm-line` tripped §0.26 E62's hit test immediately, because a `<td>`'s text is not the document's
text. Its `margin-block` is the same `--p-spacing` token as §0.30 E73's heading padding, declared
under Obsidian's own name with `--heading-space-before` pointing at it.

**The style is measured, not resolved by eye** — a `<table>` rendered under Obsidian's own sheet in
the pinned engine: `border-collapse: collapse`, line-height 20.8, `margin: 16px 0`, cells `4px 8px` +
`1px solid` Obsidian's `rgb(51,51,51)` (Cairn now paints `--bg-modifier-border`, Oceanic
`rgb(51,64,82)`), `min-width: 6ch`, `vertical-align: top`, `white-space: break-spaces`,
`text-align: start`, `overflow: hidden`, header weight 600. The engine test asserts the border
THROUGH Chromium's snapping rather than against it — 1px lays out as `floor(dpr)/dpr` = 0.8 at dpr
1.25 — and `6ch` with a tolerance, because it is font-relative.

**Cairn's table is read-only** and reveals its source where Obsidian's cells are nested editors.
KNOWN-ISSUES LP-9.

### §0.41 — The Properties gap is identical, and there is a live Obsidian to prove it

**NOT A DEFECT, and the numbers are here so it is not re-chased.** Measured on the LIVE Obsidian
1.13.7, maximized, against Cairn at the same emulated viewport: `.metadata-container`
`margin-bottom` **32px in both**, container bottom → first body line **56.0 in both**, Add-property
box bottom → first line **64.9 in both**, its label's text box → first line **71.5 in both**. Both
render the blank line after the closing `---` for the same reason: Obsidian's decoration ends at the
END of the closing `---` line, which is exactly what `properties.ts` computes independently.

#### §0.41.1 — Compare at identical SETTINGS (the ruling of this pass)

The first pass measured a one-device-pixel difference and blamed sub-pixel phase. **The cause was
the INSTRUMENT: a fresh Obsidian profile is Obsidian's DEFAULTS** — `readableLineLength: true` and a
300px sidebar — which capped its content column at 700px against Cairn's 1064, wrapped one value onto
extra lines, and moved everything below it 21px. With the vault's own `app.json` copied in and the
sidebar set to 412 on both sides at 2048×1070, every number is identical: content width **1560**,
description height **50**, add-button bottom **309.2**, gap **64.9**, device phase **0.5**.
**§0.26.4's rule gains a second half: compare at identical SETTINGS, not just an identical
`sidebar_w`.** A default profile is not a neutral reference; it is a different configuration, and it
produces a difference that looks exactly like a defect.

`tools/obsidian-live.mjs` is the instrument. It starts the live Obsidian on an ISOLATED profile (a
fresh `--user-data-dir` is a different single-instance lock, so the user's own Obsidian is not
touched), copies the newest `obsidian-*.asar` out of `~/.config/obsidian` first (without it,
`/opt`'s binary answers as **1.12.7**), maximizes before measuring, takes `--config-from VAULT` /
`--sidebar N` (without them it answers for an Obsidian nobody is running), and waits for the
instance to die. It is Debian-only now: Obsidian is no longer installed on the Mac.

### §0.42 — `text-rendering: optimizeLegibility` was never transcribed

`body { text-rendering: optimizeLegibility }` (app.css) is in every Obsidian build this project has
read and was absent from Cairn. **It is inert on this machine** — a full-frame diff of 3,425,280
pixels with the declaration toggled live on the running `body` shows 0 differing — and it is still
transcribed on its own merits: `optimizeLegibility` turns on kerning and standard ligatures, a font
carrying either renders different ADVANCE WIDTHS, and that moves where every line wraps. The stack
resolves per machine, so "no difference" is a fact about this box's fontconfig, not about the
declaration.

**Two measurement traps from this pass.** (1) **Check the user's own state files before choosing a
test geometry:** every measurement before it used sidebar 412, Cairn's `[M]` default, while both apps
on this machine persist **200** — and with `readableLineLength: false` the pane width IS the wrap
column, so 212px of sidebar changes every wrap in the note. (2) **CM6 reports ESTIMATED block
heights until it has measured them:** a height read from a document CM6 has not finished measuring
is not a measurement, and any conclusion from one is worth exactly nothing.

### §0.43 — Scroll past the end, and it is HALF the editor (E88)

> The user, after four passes of being told the region was identical: *"FIRST, YOU MUST ADMIT THAT
> THERE'S A MISMATCH BETWEEN TWO APPS."* There was one: `.cm-line` measured 24 in Obsidian and
> 24.8 in Cairn in the user's own windows. **The 0.8px is real, was NOT FOUND here, and was closed
> later by §0.50 E98** — a Chromium font-strike race triggered by an SVG loaded as a CSS image.

#### §0.43.1 — `.cm-content` has a bottom padding, and Cairn had none (E88)

Obsidian's `.cm-content` carries an INLINE `padding-bottom` of **exactly half the scroller's
height**, recomputed as the editor resizes (`style="tab-size: 4; padding-bottom: 515px"` at a 1030.4
scroller). Cairn had none, so a note stopped dead at its last line where Obsidian lets you pull that
line to the middle of the screen. **It was also most of a 778px mystery** — Cairn's document measured
778px shorter for the same note and three passes went looking for missing content; there is none
(`4292.7 − 515 = 3777.7` against Cairn's 3771.9).

The plugin's SHAPE is `@codemirror/view`'s own `scrollPastEnd()` — a `ViewPlugin` whose value
provides `contentAttributes`, so the padding is an attribute CM6 owns rather than a DOM write — and
the NUMBER is Obsidian's. spec-03 §8.2's static `padding: … 30vh` stays STRUCK: that was a percentage
of the VIEWPORT in a stylesheet; this is half the SCROLLER, maintained by the editor.

### §0.44 — The first-run prompt is deleted (E89), and the fold is Obsidian's (E90)

#### §0.44.1 — §7.5's `Open folder as vault…` panel is STRUCK (E89)

`.first-run`, `#first-run-open`, `setFirstRun()` and the `.first-run` CSS block are all deleted, and
**§7.5's normative sentence is void**: `{state:'none'}` renders the shell and nothing else
(`bar.setVault(null)`, so the button reads `No vault`; its accessible name is `Open a vault`).

**M65's reason expired rather than being overruled.** It was that a fresh install would wait forever
behind an empty pane *with no prompt* — and the vault bar is drawn in every state, its
`.vault-switch` opens the recents popover in every state, and that popover's last row is the same
`Open folder as vault…` wired to the same `pickAndSwitch()` (§0.27 E67). The route is singular, not
lost. `ChromeDeps.pickVault` keeps its other caller, §7.3 case 8's `[ Switch vault… ]`.

**A normal launch reopens the last vault `state.json` recorded**, through the core's
`startupOpen()` — not a §1.3 command.

#### §0.44.2 — The fold is Obsidian's, rebuilt on a virtualised list (E90)

Measured frame by frame in the live 1.13.7, not derived: the arrow is `transform 100ms ease-in-out`
and the band is 100ms on `cubic-bezier(.02, .01, .47, 1)` under `overflow-y: clip`; expand appends
then animates, collapse animates then detaches. **THE FINDING THAT DECIDED THE IMPLEMENTATION: THE
CHILDREN DO NOT MOVE.** Through the whole 100ms the first child's viewport top held at **113.10** and
the second's at **140.00**, while the row below the folder travelled **113.00 → 166.90** — the band
is static at its final positions and is revealed by a GROWING CLIP, and everything after it is
lifted by whatever part of the band is still closed.

**Obsidian's mechanism does not transfer, and that is the whole of the work.** It animates the
`height` of a real `.nav-folder-children`; Cairn's rows are absolutely positioned inside `.sz` at a
fixed pitch and there is no element whose height IS the band. So the fold is driven from rAF over
**one number** — `anim.shift` — which `yOf()`, `sizeSizer()` and `paint()`'s `clip-path` all read,
with no second source of truth about where a row is mid-fold. Obsidian's curve is evaluated in JS
rather than swapped for `ease-in-out`: at 100ms the two differ by **21% of the band's height** at
the midpoint. The duration and curve are the values `properties.ts` already ports (§0.24.5 E53) and
are deliberately NOT shared across §6.4's owner seam.

**The arrow is the half a transcription gets wrong, because the rows are pooled.** A flat
`transition: transform 100ms` would also animate a slot that merely changed WHICH NODE IT DRAWS — a
fast scroll through mixed folders would spin arrows all over the sidebar. The duration is therefore
`var(--chev-ms, 0ms)`, `0ms` everywhere but the one row `tree.ts` arms for ~100ms. The chevron is an
inline `<svg>` (§0.50 E98), so the custom property reaches it by inheritance, and the transition is
`!important` because `base.css`'s `*, *::before, *::after` rule is §5.1 rule 5's blanket — **the third exemption to rule 5 and
the first outside the Properties block.** Cairn's glyph rotates **+90°** where Obsidian's rotates
−90°, because the two base glyphs point different ways; do not "fix" the sign to match the
declaration.

`animate` **defaults false** on `setOpen`, so every pre-existing caller keeps the instant path (a
`reserveRowHost()` open must not delay the field the user is about to type into), and a fold is
**refused** while an inline editor is open.

**The test is in the engine, because nothing below one could have failed.** The DOM shim has no
`requestAnimationFrame`, so `canAnimate` is false there by construction — all **63** `tree.test.mjs`
tests stayed green when this landed and not one could have caught a broken fold.
`electron-shell/fold.test.mjs` (5 tests) asserts in a real engine, and each claim is mutation-tested:
killing the animation fails all five; a global chevron transition fails ONLY the pooling guard;
shifting the band's rows fails ONLY the children-hold-position test.

### §0.45 — The empty pane is empty (E91), the caret with it (E92), and CM6 was winning the cascade (E93)

**E91 — §7.4's `.empty-state` is STRUCK.** The element, its CSS block, and `tabstrip.ts`'s toggling
of it are deleted. **With no note open the pane is EMPTY**, which is what Obsidian shows — it has no
editor in that state at all, so it has neither a placeholder line nor a caret. spec-03 §7.2's
rejection of the CM6 `placeholder` extension is unaffected: nothing replaces this, a placeholder
least of all. `setNote(null)` survives because it hides the TAB, which is §7.4's own row.

**E92 — `readOnly` does not remove a caret; `editable` does.** `reconfigureEditable()` has three
states:

| | |
|---|---|
| `open === null` | **not an editable surface at all** — `EditorView.editable.of(false)` |
| detached / vault-lost | read-only, but still a document — `EditorState.readOnly.of(true)` |
| otherwise | editable |

**`EditorState.readOnly` is a transaction filter.** It stops changes from being applied and changes
nothing about the DOM, so `.cm-content` kept `contenteditable="true"` and Chromium kept blinking a
caret in an empty pane — inviting the user to type into a document that does not exist. **No CSS was
needed, because Cairn draws no cursor of its own:** there is no `drawSelection`, so the caret is the
browser's native one and `caret-color` merely colours it. **The two read-only states deliberately
keep their carets** — §7.3 case 5's `Save as…` needs the text selectable, and making those
non-editable would take the selection away with the caret. Empty is the only state with nothing to
lose.

**E93 — the caret was WHITE since CM6 was mounted, against an `[M]` token.** `editor.css` declared
`caret-color: var(--caret-color)` at **(0,1,0)**; CM6's base theme ships
`"&dark .cm-content": { caretColor: "white" }` → `.cm-editor.cm-dark .cm-content` at **(0,3,0)**, and
ordering cannot rescue it because StyleModule injects at the TOP of `<head>`. Measured live
(pre-Oceanic): `--caret-color` resolved to `#dadada` on that very element while `caret-color`
computed **`rgb(255, 255, 255)`**. Out-specified with the real element chain it computes
`--text-normal` — Obsidian's `#dadada`, Oceanic's `#d7dfe9` — the value Obsidian declares at
`.cm-content`. **It is §0.24.5 E53's shape for the
fourth time: a rule that is correct, present and OUTRANKED fails in total silence**, so the test
asserts on `getComputedStyle`, never on the source. `electron-shell/empty-pane.test.mjs` (4 tests)
covers all three, and the pair also pins that a note open is editable again — taking the caret away
permanently would make the app unusable while every existing editor test still passed.

### §0.46 — The `totp` block (E94)

**§0.17's method does not apply here, and that is the first thing to say.** Obsidian ships nothing
like this; the reference is the USER'S OWN plugin (`~/totp-obsidian-getter`, 140 lines, read
directly), and the user released the identity requirement. So the divergences below are **design**,
each recorded with its reason — the opposite of how every other UI ruling in this document works.

**What is transcribed exactly, because it is a wire format.** RFC 6238, pinned against **RFC 6238
Appendix B's published vectors** rather than against Cairn's output — a TOTP implementation that is
self-consistent and wrong is indistinguishable from a correct one until it locks somebody out. All
six SHA-1 vectors pass. **The BLOCK GRAMMAR is transcribed too, and that was not optional:** a live
credentials note holds nine of these fences, and a parser that disagreed with the plugin would
silently stop producing codes for a real account. The plugin's own shape — one `# Label`, one seed —
is the suite's first grammar assertion. (One `# comment: …` line per row is a later user feature,
rendered beside the label.)

**The four divergences.** (1) **Many entries per block** — asked for; `# Label` opens an entry where
the plugin joins every label with `" / "` and concatenates every token into one seed. (2) **The seed
is never rendered**: the widget REPLACES the fence, so the base32 seed leaves the screen where a
plain note shows it in the clear. (3) **`otpauth://` URIs**, with their own digits/period/algorithm —
the plugin hardcodes 6/30/SHA-1 and silently produces WRONG CODES for an 8-digit or SHA-256 issuer.
(4) **`+ Add TOTP secret`**, which REFUSES an unusable seed instead of writing it. **And one plugin
behaviour kept verbatim:** failure is per-entry and VISIBLE — a bad seed renders a row with the
reason in it; it does not throw, blank the block, or take the other eight accounts down.

**Two things were measured before they were assumed, and both decided the architecture.**
**`crypto.subtle` IS available** — the page's `app://cairn` origin is registered `secure`, so it is
a secure context (`isSecureContext === true`, measured again under §0.60) and HMAC-SHA-1 returns its
20 bytes — so there is **no hand-rolled SHA-1 and no new dependency**. And
**`navigator.clipboard.writeText` FAILS** with *"Document is not focused"* — every windowed run this
repo takes is of an unfocused window (§0.23 E48) — and for a credential a copy that silently fails
is the worst outcome there is: the user pastes whatever was in the clipboard before. **§1.3 gains
command 23, `copy_text`**, shell-implemented through Electron's main-process `clipboard`, which has
no focus requirement. **No allowlist**, unlike command 22, and the asymmetry is deliberate:
`open_external` hands a string to `xdg-open` and can launch anything; this hands it to nothing. A
4,096-character cap is a sanity bound on an unbounded main-process write, marked as such.

**The reveal is also the edit path.** The block reuses `blockIndex` (already incremental) and
`tables.ts`'s exported `editorFocused` rather than adding a second fence scanner or a second
`focusChangeEffect`. Put the caret in the block and the source appears — which is how a seed is
edited or deleted — and an unfocused editor reveals nothing (§0.23 E48).

#### §0.46.6 — No code and no countdown on screen (user ruling)

The first version shipped a live code with a one-second countdown. The user overruled it: *"No. I
don't want code or countdown, really. Please remove it!"* **The plugin's posture is restored — a row
is a label and a click — and the deletions are the design, not tidying:** the shared 1 Hz ticker,
every cached code, `groupCode` (`482915` → `482 915`), `secondsLeft`, and the `is-expiring` state
and its three CSS rules. The two model helpers were DELETED rather than left exported-and-tested,
and their tests now assert they are `undefined`, so a readout cannot creep back in by way of a
helper. **The code is generated AT CLICK TIME** — the freshest the app can hand over — and the expiry
risk the countdown warned about is narrowed to the paste itself and **ACCEPTED by ruling**, not
re-argued.

**The row IS the copy control; there is no `Copy` button.** Clicking a healthy row generates a fresh
code and copies it, and a transient `Copied` pill confirms inside the row; a failed copy shows the
word in the row AND reports through the app's own error path, because a credential that did not copy
must not fail quietly. **The assertion is on RENDERED TEXT** — a unit test cannot express "not on
screen" — and it is mutation-tested by putting a code back. `cairn-type: secrets` notes reuse this
same code path.

### §0.47 — `JS_MAX` is RETIRED (E95)

`electron-shell/build-app.mjs` has no `JS_MAX`; the `js=` byte count is still printed on
the build line and **nothing fails the build**. The gate was an RSS gate wearing a byte count,
derived from **G5a's headroom** — and G5a was retired, which is the same reason the CSS
gate fell (§0.19 E26). The measured ~15 bytes of `phys_footprint` per byte of minified JS is a
**measurement and stands**; optimisation is deferred, not abandoned. **DO NOT RESTORE 374,000** — it
was a function of a requirement that no longer exists, and a future gate is re-derived against a
live one.

### §0.48 — The tree box model, and the indent guides (E96)

**A gradient stop is not a border.** Obsidian's guide is a real `border-inline-start: 1px` and
Chromium snaps a USED border to `floor(dpr)/dpr` (0.8 at dpr 1.25), so its guides land on whole
device columns at every depth. Cairn's row is ONE pooled element and cannot carry N borders, so its
guides are `repeating-linear-gradient` stops, which are rasterised by coverage and never snapped — a
flat 1px stripe is 1.25 device px and painted TWO columns wherever it began on a fractional one.
Fixed with **`--hairline`** (renamed by §0.49 from `--guide-w`), written by `chrome.ts` as
`floor(dpr)/dpr` and declared `1px` in `tokens.css` as a fallback that is right at dpr 1 and 2.

**The extra line.** `background-size` was `calc(var(--d) * var(--row-indent))`, which ended the box
exactly where the next stripe starts, and the rasteriser painted that boundary column at partial
coverage. It is now `max(0px, calc((var(--d) − 0.5) * var(--row-indent)))`. **The half is not
arbitrary:** any edge strictly between stripes removes the bleed, and the half is the one that needs
no reference to `--hairline` and therefore none to dpr. The first draft used
`(d − 1) * step + --hairline` and **G9 rejected it at once** (`expect 17 got 0.8`), because
`verify-geometry.js`'s header requires that nothing in it touches `devicePixelRatio`.

**The finding underneath: the WHOLE tree box model was 1px left.** Four independent measurements
against the live Obsidian 1.13.7: its guides at device 30/51/72 against Cairn's 29/50/71; its chevron
ink from 24 against 23; its text ink 67/88/108 against 66/87/108; and `.tree-item-inner` at exactly
**36.000** at depth 0 against `--tx0: 35`. **The cause was a "− 1px frame" correction this project had
already struck:** the reference PNG has no frame — its edge is a wash over content, the same finding
that took the window to 1920 × 964 (§0.22 E41) — and the tree box model was never re-derived after
it. **`--cx0` 15 → 16, `--tx0` 35 → 36, `--gx0` 23 → 24**; `--gut` is unmoved at 4, because all three
of its terms shifted together. **A measurement of the LIVE APP beats a derivation from the reference
PNG**, taken as a user ruling because it moved three `[M]` tokens and nine G9 constants.

### §0.49 — The indent step carries a snapped border (E97)

Obsidian's step is **three terms — `margin 12 + border 1 + padding 4`** — and its design value is 17
while its RENDERED step is 16.8 at dpr 1.25, because only the border term snaps. **Cairn has no
border in its chain to do that snapping for it** — the whole indent is one `padding-left` — so the
step now spells the terms out: **`--row-indent: calc(16px + var(--hairline))`**, which is 17 at
dpr 1 and 2 and 16.8 at 1.25, i.e. Obsidian's rendered step at every scale. Guides and text ink are
now identical to Obsidian at every depth (guides 30 / 30,51 / 30,51,72; first text ink
67 / 88 / 108). Depth 3's ink was 109 against Obsidian's 108 before.

**The gate had to learn the hairline, and then had to be given a row that can fail.** `verify()`
re-seats `K.hairline` and `K.step` from the page's own `--hairline` before `buildTable()` — a CSS-px
read of a custom property, exactly like every other read in that file, with **nothing consulting
`devicePixelRatio`**. A row ties `--hairline` to the USED `border-bottom-width` of `.titlebar` — a
real 1px border in the same document, snapped by Chromium itself — because comparing it to a
constant would only compare Cairn to Cairn (§0.37 E84's trap).

**And a mutation test then showed the gate still could not fail.** Reverting `--row-indent` to a flat
`17px` passed **all 134 checks**: the loose device-grid tolerance at dpr 1.25 is 0.82 CSS px and the
quantity in dispute is 0.2 per level, so no MAGNITUDE row can separate 17 from 16.8 at any depth the
gate probes. **That blindness predates this pass** — but leaving it would have been a gate that looks
green for the wrong reason. Fixed with a BOOLEAN row, which takes no numeric tolerance:
`step == 16 + a snapped border`. Re-mutated: the flat `17px` now fails **exactly that row**.
**G9 137/137.**

### §0.50 — LP-10 closed: the 0.8px line was a font-strike race (E98)

The line measured **24.8px in Cairn on the user's screen and 24.0 in every instance the project could
launch**, and the gap between them was the measurement protocol: every launch in the handoff was
settled with a two-pass scroll before anything was read, and a scroll makes CodeMirror re-create
every line's DOM, re-laying the text out with whatever strikes are cached — so the evidence was
destroyed before it was read. Read WITHOUT the scroll, **12 of 21 fresh launches** rendered 24.8 and
the live Obsidian on the same box rendered 24.0 in 5 of 5.

**The cause is a Chromium/Linux race.** An SVG reached through `url(data:image/svg+xml…)` is rendered
in an isolated `SVGImage` page whose `LayoutRoot` writes scale **1.0** into Blink's process-wide
font-strike scale (`FontCache::DeviceScaleFactor`), and a text strike populated OUTSIDE layout — at
STYLE time, which is what a `ch` unit forces, since `min-width: 6ch` needs the font's zero advance —
then sees the stale value. Its ascent splits 19/5 instead of 20/4, the baseline sits one device pixel
lower, and one line is 31 device px = **24.8 CSS px**. The tree chevron's `--chev` mask was such an
image, painted when the tree first renders; the note's `th` cells (weight 600) populate the bold body
strike at style time, so whether a main-document layout happened to run between the two was the coin
flip. After the fix: **20 of 20 launches at 24.0**.

**The chevron is an inline `<svg class="chev">` child of every pooled row** — Obsidian's own
construction — and `--chev` is gone from `tokens.css` (§5.1 X2, "the chevron is a token, not an
icon", is struck). **`tests/frontend/no-svg-images.test.mjs` refuses any `url(data:image/svg+xml…)`**
in any sheet or the built page, matched per `url()`, with the sheet list taken from
`build-app.mjs`'s `CSS_ORDER` plus its `@import`s.

**The task tick stays Obsidian's SVG-image mask, deliberately.** Chromium snaps a CSS image's
destination rectangle to device pixels before drawing it, so the tick both apps render is a snapped
raster; an exact vector clip-path differed from it by 143 channels. Pixel identity wins over a narrow
hazard: the poison needs a checked task's FIRST paint to be followed by a style-time population
before any layout, and with the chevron gone nothing paints an SVG image before the note. It is
KNOWN-ISSUES LP-11, with both candidate fixes.

**The trap, named:** a settle scroll is not neutral — it re-creates the very DOM whose first
population is the evidence — and a fresh-strike probe cannot see a transient static, because
populating a strike takes a layout and the layout rewrites the static first. Only a style-time
population (`ch`) observes it.

### §0.51 — A nested list item is not a continuation (E99)

**The report was measured in the currency it arrived in.** The user's two crops share no stated
origin, so the unindented rows were cross-correlated first — **0.204 device px apart**, i.e. aligned
— and the nested rows then came back **19.999 device px** apart at dpr 1.25, which is **16.000 CSS px
exactly**. **The bullet DOT said 21, and the dot was the wrong instrument:** a `border-radius: 50%`
disc is a BOX, and Chromium snaps a painted box to whole device pixels, so two dots 20.0 apart whose
origins straddle a boundary land 21 apart while the glyphs beside them, positioned at subpixel, do
not. Hundreds of columns of glyph ink beat six columns of a snapped disc; the DOM then agreed with
the glyphs to three decimals.

**The cause is one predicate, and it produced both symptoms.** `listIndentLength` asked *is this line
indented, and is there an open list item above it* — which a nested ITEM answers yes to exactly as a
hard-wrapped continuation does. So every nested bullet took both `.nc-li-indent`'s **1em** (§0.35
E81 — the 16.000 the user saw) AND `.nc-li-cont`'s **`padding-top: 0`** (§0.35.1 E82), leaving its
line box **25.2 against Obsidian's 26.4**. **Only the first was reported**; a fix aimed at the 16px
alone would have left the second. `listIndentAt` now returns `{ n, cont }`, and `cont` is false
whenever the line carries its own marker — Obsidian tags such a line `HyperMD-list-line-2` and never
`-nobullet`.

**A third defect nobody had reported, found by reading the live DOM.** Obsidian splits the leading
run into two kinds of group (`indentGroups`, transcribed from `Bq.getDeco` in `app.js`): a
**`.nc-indent`** — a whole tab or four whole spaces — is `min-width: var(--list-indent)` = **36px**,
and a **`.nc-indent-sp`** (the leftover run of fewer than four spaces) takes its natural advance.
**A level of indent is a level wide whatever the file spelled it with**, and Cairn had neither the
token nor the quantisation: a tab-indented nested bullet measured **30.087** against Obsidian's
**36.000**. **§0.35 E81's deferral is withdrawn** — the split carries a `min-width`, which is
geometry and not a guide — and its 1em is now **three conditions instead of one**: the last group, a
spacing group, on a continuation. A two-space continuation takes it (7.05 + 16 = 23.05) and a
FOUR-space one does not (36.000, `padding-inline-start: 0`).

**One departure from Obsidian's DOM, taken on a measurement.** Obsidian's loop drops the tab that ENDS
a partial group — and that survives there only because the bare tab is inside an `inline-block`
wrapper that re-origins its tab stop at the start of the run. Cairn emits no wrapper, so a bare tab
would take its stop from the LINE, whose origin §0.31 E75's hanging indent has moved: **46.05 against
Obsidian's 59.05**. Cairn keeps the tab inside the group it ended, which re-origins the stop where
the wrapper does — **59.05 exactly**. A doubly-mixed run differs by 0.05px (KNOWN-ISSUES LP-12).
`.nc-li` also gains Obsidian's `tab-size: var(--list-indent)`; its computed value reads back as
`45px` at dpr 1.25 while the used value is 36, because Chromium reports `tab-size` in device pixels.

**The test is `electron-shell/indent.test.mjs`**, a new file with its OWN fixture — because
`live-preview.test.mjs`'s note carries §0.26 E62's hit-test row at ZERO tolerance. Widths are
asserted EXACT (two are a font's space advance, two are a token); a tolerance would admit the 16.000
that was reported. Each mutation is tested against the mutation it exists for: the old predicate
fails all three engine tests and five unit rows; dropping `min-width: var(--list-indent)` fails ONLY
the widths test — and it is the `minW` token row that catches it, because a tab's own stop at
`tab-size: 36` happens to land on 36 too; letting the terminating tab escape its group fails ONLY the
mixed-run row. Since §0.53 E103 the expectations are DERIVED, not Debian literals. **G9 137/137** —
an indent is inside the editor's content box and moves no gated edge.

### §0.52 — The editor pane is a paint containment box (E100)

**It was one pixel, and the text beside it was not.** Cross-correlated against Obsidian's crop: the
ordered row −0.207, the four bullet rows' TEXT −0.199 / −0.203 / −0.199 / −0.193 — aligned — and the
four rows' DOT **−1.000, exactly, on every one.** An integer translation is not a measurement error.
**And the layout was already identical**, so it was never going to be a CSS-value fix: the dot's box
was **23.5562** rel `.cm-content` in Obsidian and **23.5563** in Cairn, both 4.8 wide. Three
hypotheses were tested and killed rather than argued: the containing block's origin (moved Cairn's
onto Obsidian's with `padding`→`margin` — no change), the four `::after` declarations Obsidian has
and Cairn lacked, and **the ENGINE — which is the one worth ruling out loudly: `Chrome/142.0.7444.265
/ Electron 39.8.3` in BOTH** on Debian.

**The cause is an ancestor Cairn did not have: `main.editor` carries `contain: paint`.** Obsidian's
`.workspace-leaf` is `contain: strict`, which makes the pane its own paint origin, and **Chromium
SNAPS that origin** — the pane's left edge is the sidebar's width, which at dpr 1.25 is almost never
whole (221 CSS px = **276.25** device). So Obsidian's subtree paints 0.25 device px left of where an
uncontained one puts it, and a box Chromium snaps — a `border-radius: 50%` disc — rounds the other
way. **The 0.25 is also the text's 0.20**, which is how the mechanism was confirmed instead of
assumed: after the fix the text rows measure **−0.002 / −0.003 / +0.001 / +0.004** — the two editors
are on the same device grid now, not merely close. **The bullet was the messenger, not the subject.**

**`paint`, not Obsidian's `strict`, and that is a divergence with a reason.** `strict` is
`size layout style paint`; size containment is layout-neutral here only because `.editor`'s
`flex: 1 1 auto` is paired with `flex-grow: 1`, and a containment that could collapse the editor to
nothing if somebody edited that shorthand is not worth taking for a rasterisation origin; `paint` is
measured to be the whole of the effect. One `position: fixed` descendant is newly clipped — CM6's
`.cm-announced`, the screen-reader live region parked off-screen — and the accessibility tree is
unchanged.

#### §0.52.5 — Which sidebar widths separate the two predictions

With `p = frac(sidebar × dpr)` and `f = frac(the dot's offset in device px)`, the contained and
uncontained predictions differ **iff**: `p = .25 ∧ f ∈ [.25, .5)`; `p = .5 ∧ f ∈ [.5, 1)`;
`p = .75 ∧ f ∈ [.5, .75)`; and never at `p = 0`. **The offset is FONT-dependent, so which widths
separate is too:** Debian's 69.4453 device px at dpr 1.25 gives one width in four (221), which is
where the user's own width was; the Mac's `.SF NS` at a real 1.25 gives 72.21875 and NONE of 221..224
separates (348/348, 350/350, 351/351, 352/352); at a real 1.5 it is 86.67195 and 221 and 223 separate
(418/419, 421/422). Chromium's ties were measured round-half-UP. **E100 itself is measured WORKING on
macOS** at a real fractional scale: the disc at the contained column **419** against **418** with
`contain: none`.

**The test pre-flights its fixture.** `electron-shell/pane-paint.test.mjs` launches with a REAL
`--force-device-scale-factor` and asserts the RASTERISATION scale, because **CDP emulation is not a
rasterisation scale**: on a dpr-1 host, emulation alone reports `devicePixelRatio` 1.25 while a
1.2px box lays out at 1.1875, the disc spans 7 unsnapped columns, and `contain: paint` against
`none` differ in **0 of 2,892,000 px**. It picks a (dpr, sidebar) where the two predictions differ —
the 1.25 residues first, then 1.5, then 1.75 — and keeps the vacuity guard. The Mac picks 221 at
dpr 1.5; Debian picks 221 at 1.25 by arithmetic. The expectation is COMPUTED from the pane's and the
dot's own edges and requires the two predictions to differ, so a fixture that ever drifts onto an
unseparating width reports itself instead of passing vacuously. The residual is ≤ 6 of 255 of disc
anti-aliasing on 16 pixels (KNOWN-ISSUES UI-6).

### §0.53 — The macOS verification pass: every failure was the harness (E101–E106)

Taken on an Apple M2 at **dpr 1 and 144 Hz**. Four electron-shell suites went red on the first real
macOS run, and **every failure was a test or harness defect, not an app regression**: no app source
changed. The vocabulary this pass keeps: **MEASURED** means taken on the machine today, **READ**
means read from a source file, **INFERRED** says so where it stands.

#### §0.53.4 — A test's expectation is derived from the page, and the line boxes move with dpr (E103)

**The font-advance literals were Debian's font.** On macOS the live Obsidian 1.13.7 measured
identical to Cairn on every row — widths 12.5625 / 8.375 / 36 / 24.375 / 36, marker x
12.5625 / 8.375 / 36, item / continuation line boxes 26.375 / 25.1875 at dpr 1, the `th`'s `1ch` at
10.6614px — because macOS resolves a different face (the engine reports **`.SF NS`**). **So the
widths the old §0.35 / §0.51 A/B records quoted are measurements in DEBIAN'S font**: valid as records, and never
constants a test may pin on another machine.

**THE LINE BOXES MOVE WITH dpr.** Chromium stores layout in **1/64 DEVICE px and truncates**, so
`--list-spacing`'s 1.2px is 1.1875 at dpr 1:

| dpr | item | continuation |
|---|---|---|
| 1 | 26.375 | 25.1875 |
| 1.25 | 26.4 | 25.2 |
| 2 | 26.390625 | 25.1953125 |

**What the tests do now.** Expectations are DERIVED: widths from a reference run of spaces in
`.cm-content`'s computed font, laid out in an independent body-level hidden span and never in the
element under test (mutation-tested — sourcing it from the group under test would be a tautology);
`6ch` from the engine's resolved `min-width: 1ch` of the `th`'s face; line boxes from the probe's dpr
through 1/64-device-px truncation. **Token literals are kept** (36px, 16px) — they are the design,
not the font. `indent.test.mjs` is **4 tests** (+1 arithmetic-only formula test, which needs no
display).

Three engine facts, measured, recorded because each will be re-derived wrongly otherwise:

- **`ch` is not the `0` glyph's advance** in this engine — they are 0.30px apart before any
  snapping. The cause was not investigated.
- **An inline-block's text width snaps UP** (ceil) to 1/64 device px.
- **`DOMRect` is float32**, so comparing three-decimal numbers after adding is unsafe at non-dyadic
  scales.

#### §0.53.5 — CDP emulation is not a rasterisation scale (E104)

A page that reports `devicePixelRatio` 1.25 while rasterising at 1 cannot test a snap that exists
only at 1.25. On a dpr-1 host, CDP `Emulation` alone lays a 1.2px box out at **1.1875** (the host's
grid) and `contain: paint` against `none` differ in **0 of 2,892,000 px**; with the real
`--force-device-scale-factor` the box is 1.2000000477 and they differ by **8,372 px**. Tests that
depend on snapping launch with the REAL switch and assert the rasterisation scale, not merely
`devicePixelRatio`. The same goes for any `CAIRN_CAPTURE_DPR` capture whose scale is not the host's.
**E100 is measured working on macOS** — §0.52.5's predicate says which (dpr, sidebar) pairs
separate, and the test pre-flights one.

#### §0.53.6 — DELETED (the frontend count is 509, not 510 — a stray gitignored `_index.css` from the deleted `build.mjs` — and the built-page SVG row now matches per `url()` so it can fail — E105).

#### §0.53.7 — native E70, `forget_vault`'s no-op, and the scroll bench above 120 Hz (E106)

**`native.test.mjs` now realpaths its temp root.** The core stores CANONICAL roots on purpose, and
the test compared `os.tmpdir()`'s `/var/folders/…` spelling with the canonical `/private/var/…` one;
it passed on Debian only because `/tmp` is not a symlink. Mutation-tested five ways.

**`forget_vault` with a non-canonical spelling of the OPEN vault is a silent no-op** — it returns
`ok: true` and neither refuses nor removes (KNOWN-ISSUES X-10). **The UI
cannot reach it:** the roots it passes come from `recent_vaults`, which are canonical.

**Above 120 Hz, `tools/scroll-bench.mjs`'s `fps` and `deficit` measure its own synthetic driver.**
`Input.synthesizeScrollGesture` dispatches every **8.333 ms** — the driver's ceiling is
`1 − 120/143.97 = 16.65%` — so the 16.8% deficit on a 144 Hz panel is not Cairn, Chromium or macOS;
wheel events measured **120.2/s**. With a 144/s trusted CDP wheel, Cairn's tree presents
**143.99 fps, 0 of 864 janky, 0 dropped**, and the compositor animation is ~143.9 in both apps.
KNOWN-ISSUES V-6.

### §0.54 — Copy image on a pasted image (E107)

**User ruling (2026-10-23).** A right-click on a pasted image in the note viewer opens the viewer's
menu (`.ctx-clip`) with ONE row, **Copy image**, which puts the IMAGE on the system clipboard. The row
stands in for the Copy/Paste rows (`clipMenu`) rather than joining them: a right-click on an image is
about the image, whatever text is selected elsewhere. It is offered in every note state, read-only
included. Over an image that did not decode, the right-click falls through to the Copy/Paste rows,
because a Copy image that cannot act is an inert control (§9 E4).

- **The label is Obsidian's**, "Copy image" (`interface.menu.copyImage`, app.js 1.13.7). **Its
  glyph is `[C]`:** Obsidian draws `lucide-copy` on the row; Cairn draws none, like the Copy/Paste
  rows. Both pinned by `tests/frontend/chrome-ui.test.mjs`.
- **The write is command 27, `copy_image`** (§1.3, reopened by this ruling): main-process
  `clipboard.write` of the PNG of `nativeImage.createFromDataURL(url)`. Obsidian also writes through
  `nativeImage` + `clipboard.writeImage` (via `createFromBuffer`). The renderer's
  `navigator.clipboard.write` was MEASURED to reject *"Document is not focused"* in an unfocused
  window — the failure that made command 23 (§0.46 E94).
- **PNG and JPEG cross as they are; anything else is redrawn as PNG** in the renderer, at natural
  size, because `nativeImage` decodes those two only (GIF, WEBP, BMP and SVG measured `isEmpty()`).
  Command 27 refuses any other data URL, one that does not decode, and one over 256 MiB (a sanity
  bound: a note is at most 8 MiB, M27, and a PNG redraw of a 24 MP WEBP measured ~57 MiB).
  `createFromDataURL` trusts the label while the engine sniffs the bytes, so a misnamed file's
  paste (JPEG bytes labelled `image/png`) renders and is refused; the renderer then redraws it
  once.
- **The X removes on a plain LEFT press only.** A right press on it deleted the image (measured,
  and autosave wrote the deletion) before any menu could open; macOS's Ctrl+click arrives as a
  button-0 mousedown and is the menu gesture too. The X takes no focus from any press, so closing
  the menu hands focus back to the editor. It is part of the image for the menu.
- **What is measured, and what is not.** `electron-shell/image-copy.test.mjs` (9 tests)
  right-clicks the image, clicks Copy image and pastes the image back through the app's own paste
  handler, compared pixel for pixel (JPEG within 1: the main process and the page decode the same
  lossy bytes); each guard above is mutation-tested. That receipt is Electron's clipboard. On Wayland — the default backend on the Debian
  machine — an offscreen window has no input serial, so neither path's write reaches the desktop
  clipboard (0 `set_selection` in the protocol log). Under `--ozone-platform=x11` the main-process
  write was measured landing in every focus state (`xclip` and `wl-paste`, pixels identical). That a
  real click's Copy image reaches the Wayland desktop is not measured by automation.

### §0.55 — EPUB entries and the reader (E108)

**User ruling (2026-11-15).** An `.epub` file is a fourth entry type beside notes, folders and
secret files. It arrives in the vault two ways, and both are filesystem moves: a plain OS copy
(e.g. `~/Downloads/holes.epub` → `~/notes/active/`), or **`Import EPUB`** in a folder's row menu /
the sidebar's empty-space menu. Import opens the system file picker, then **MOVES** the chosen file
into the folder the menu was opened on (the vault root for empty space) — it does not copy it, and
there is no `New EPUB` editor, no blank book, and no renderer-supplied source path. Collisions are
uniquified (`Holes 1.epub`), never overwritten. The row opens an in-app reader, never an external
application, and remembers its reading position per vault.

**The v1 reader is deliberately small:** continuous vertical scrolling, Mod-F in-book
search, and automatic resume.  There is no reader header at all — no title strip, chapter arrows,
percentage or progress line. **Not in v1:** a Contents strip, a visible Search
button, publisher CSS/fonts (the book renders in Cairn's reading typography), a cover shelf,
font-size or column-width controls, highlights/notes, fixed-layout/comic EPUB rendering, and DRM.
EPUBs are excluded from vault-wide search; in-book search is the reader's own and has no visible
button — the shortcut is the entry point.

- **Tree.** `isEpub` (`core-ts/src/path.ts`) is ASCII case-insensitive (`*.epub`, stem required),
  the scanner admits it as a regular file, and the node's kind `book` and TreeBlob `kind` bit 3
  carry it. A book's blob `name` is its display stem, `.epub` stripped exactly like a note's `.md`;
  `kind` bits 4..7 carry the four letters' case so `extOf`/`pathOf` rebuild the on-disk filename.
  `nNotes` stays notes only. §3.6's skip rules are otherwise unchanged.
- **Read.** Command 28 `read_epub` returns the file's raw bytes. It is NOT the note frame: no
  UTF-8 validation, no BOM/CRLF normalisation. The cap is **256 MiB** (`MAX_BOOK_BYTES`), and only
  a `.epub` path resolves.
- **Import.** Command 29 `import_epub(parent)` is **shell-owned**: the MAIN process opens the
  picker (the renderer never names a source path), then calls the core's `importEpub`. The same
  filesystem is one atomic `rename`. A cross-device source is copied to a dot-temp in the
  destination folder and synced; the temp takes its name with a hard link, which never replaces a
  file that appeared meanwhile (a disk without links claims the name first); the folder is synced,
  and only then is the source unlinked. The 256 MiB cap applies, the source must be a regular
  `.epub`, and a destination name collision is uniquified.
- **Reader.** `src/epub.ts` owns the ZIP central directory (`store` + `deflate` via
  `DecompressionStream`), a lenient XML parser, and OPF/spine/EPUB3-nav/EPUB2-NCX.
  `src/reader.ts` owns the surface and `src/reader-render.ts` the allow-list renderer: scripts, styles,
  forms, frames, SVG wrappers, remote images and every link scheme except `http(s)`/`mailto` and
  resolved spine targets are dropped before DOM insertion. No `innerHTML` anywhere. Spine images
  are preloaded and their intrinsic `width`/`height` reserved from the image header before the
  first render, so a find jump cannot move when an image arrives after it.
- **Find.** Mod-F mounts the note viewer's OWN `src/find.ts` bar and `find.css`, with
  “Find in book” as the label, over the reading surface. Enter/Shift+Enter and Prev/Next step
  through whole-book matches; each current match is centred in the reading surface. A match is
  found across inline text-node boundaries (a converted EPUB may split “lizard” into six spans),
  while block boundaries are kept as separators so a match never spans paragraphs. Esc or outside
  click closes; a closed bar forgets its query. It is an overlay, not a scroller. Ctrl-F always
  opens empty in the reader. **Book text is not selectable** — this bullet's earlier "book text
  remains selectable" is STRUCK by §0.56 E109, where a press on a word picks it for an explanation.
- **Scrollers.** Reader mode replaces the note viewer in the same band: the sidebar scroller plus
  the book scroller is **two rendered scrollers** (§5.12.4); the find bar overlays and adds none.
  The explanation band adds a **third, only while it is open** (§0.56 E109), and a **fourth** only
  while it is split or previews the split (§0.57 E110).
- **A note takes the pane back from the reader, whatever it shows.** `cancelOpen()`, which every
  other surface calls first, gives the pane back at once when an open has taken it with nothing on
  it yet: a first open's blank page, or a replacement between dropping the old book and rendering
  the new one. A rendered book and a finished open's error page stay until `note-tab.ts`'s
  `openNoteAt` has read the note, then close: a reader that holds a book always (the note has been
  applied and holds the tab), and one up with no path (a broken book's error page) unless a newer
  surface was asked for meanwhile and owns it (a book still loading). Measured by
  `electron-shell/explain.test.mjs`'s E108 step: on the code before, a note clicked after a broken
  book's error page stayed hidden under it.
  **A second click on a book still preloading its pictures is a new open**, not the already-open
  shortcut, which needs the book rendered; before, the first open then dropped the book and left a
  blank pane (`reader.test.mjs`).
- **Click-to-explain** is §0.56 E109: the one thing a click on book text does.
- **Progress.** `EpubBookmark { chapter, href, offset, progress }` is stored per vault in
  `state.json` (§7.6), keyed by the vault-relative EPUB path, capped at 500, sanitised on read and
  write. Progress never writes into the vault (gate G8). An in-app rename/move re-keys it.
  **A book opens at its bookmark, never at its top first.** A fresh render is laid out but not
  painted (`.ep-scroller.ep-restoring`: opacity 0 and no pointer events, so it still takes focus)
  until it has been scrolled to its bookmark, two frames after the render; the scroll and the
  reveal happen in one frame. A render hidden meanwhile (a tab switch) is placed when the same book
  is opened again. While a render waits, nothing saves its position, so the stored bookmark stands,
  and a rename re-keys that one. Measured by `electron-shell/explain.test.mjs`'s E108 step (a
  relaunch on a note, then a click on the book's row): on the code before, 2 frames painted the
  book at scrollTop 0 before it jumped to its bookmark; now the first painted frame is at it.
- **Colour.** `--text-book` (`#8fcf9a`, sage green) is a distinct tree-row ink; secrets keep
  `--text-accent` (ice-blue), and attachments draw `--text-attachment` (`#8c8c8c`, §0.59 E112).
  `tree.ts` paints `is-book` from the blob's kind bit.
- **Known gaps, recorded rather than hidden:** a damaged/DRM book gets the reader's error page;
  publisher CSS is ignored, so a book whose only emphasis is a stylesheet class may lose it;
  fixed-layout pages are treated as normal flow; ZIP64 is refused; CRC fields are not verified;
  non-UTF-8 XML is not transcoded; EXIF orientation is not interpreted; the 500-bookmark cap is
  lexicographic, not recency-based.

### §0.56 — Click-to-explain in the EPUB reader (E109)

**User ruling (2026-11-17).** A press on a word in a book explains it. A band docked at the BOTTOM
of the reading area streams a plain-English explanation of the word in the sense the passage uses
it, with Merriam-Webster pronunciation badges, from the local `ai-service` at `127.0.0.1:8770`. A
drag from a word picks a phrase. A press on a word of a finished answer asks about that word next.

**§0.17's method does not apply here, as in §0.46.** Obsidian has nothing like it. The reference is
the user's own **comart** Chrome extension (`~/comart`), read directly: `panel.js` (the request,
the SSE reader, the renderer, the badges, the follow-up), `panel.css` (the badge), `content.js`
(the word, the context window, the drag clamp, the outside click, the reveal, the grip) and
`app-listen.js` (`playBadge`). What follows is design. Each divergence from comart is stated with
its reason. **Not ported:** Ask, its caption card and draggable card, credits (`/api/credits`), the
code block's copy button, and Open Sans. This list also named "comart's split/staging and placement
modes"; that is STRUCK by §0.57 E110, which ports them.

- **The band (rulings 1–3, 9).** `div.ep-explain` is an in-flow flex item under `.ep-scroller` in
  `#reader`'s column, the full width of the reading area (not the file tree). The book's scroller
  gets SHORTER instead of the band floating over it: the book's scrollbar stays whole, the end of
  the book stays reachable, and the line width never changes, so nothing re-wraps. It is `[hidden]`
  (`display: none`) until the first pick. "Its content column is `.ep-content`'s 792px, centred, so
  the answer starts on the book text's left edge" is STRUCK by §0.57 E110: the answer fills the band,
  or its half. **No title and no ×.** It prints nothing unasked except the error line.
- **Height.** Default **320** CSS px, minimum **140**, maximum the reader's height − **24**. A 6px
  grip on the top edge drags it (pointer-captured, `row-resize`, an `--accent` bar on hover, while
  dragging and on keyboard focus: `.sidebar-resize` turned on its side). ArrowUp/ArrowDown on the
  focused grip move it by **24**. A short window clamps the applied height and keeps the chosen
  one, and a grip click or a key that the clamp swallows is not a new choice. When the band opens or
  grows over the picked word, the book scrolls by exactly the overlap plus 12px (comart's
  `revealMarks`). Only a mark in the rows the band now covers is revealed: a mark the reader has
  scrolled far away from stays put when the band is resized.
- **Picking (ruling 7).** A trusted, unmodified primary press on a word picks it. A drag from a word
  extends the pick to a phrase of **up to 8 words** (comart's ±7 clamp) inside one block: never
  across a `\n` (a nested block or a `<br>`), and never through an external or chapter link, whose
  words cannot be picked. The release (window, capture) asks. The click that trails it is swallowed
  for 250 ms (comart's `swallowClick`). The second press of a double-click asks nothing when its
  first press already asked, so one gesture is one request; a quick re-click after a press that
  missed every word still asks. "A second pick in the book REPLACES the answer with a new thread;
  comart's split/staging is not ported" is STRUCK by §0.57 E110: a pick on a band that holds an
  answer is STAGED, and the user places it over the whole band or in a half. Words inside `pre`,
  `code`, `kbd`, `samp` and `var` are not prose and are never lit or picked, as in comart (its
  `SKIP_SEL`).
- **The hit-test.** There are no word spans. A caret hit-test (`caretPositionFromPoint`, falling back
  to `caretRangeFromPoint`) finds the text node. `bookpick.ts`'s `wordAt` finds the word in the
  block's normalized text. The word counts only if the pointer is inside one of its own line boxes
  (±2px); otherwise a margin or a line's blank end would snap to the nearest word. The book's DOM is
  never rewritten: the CSS Highlight API paints `cairn-explain-hover` (the word under the pointer,
  with a pointer cursor through `.ex-over-word` on the word's block, never on `.ep-content`) and
  `cairn-explain-mark` (the pick the band is showing). Where the ±2px falls outside the block (a
  blockquote's or a list's indent, a chapter's padding) the class goes on the element under the
  pointer instead, so the cursor agrees with the pick. `cursor` inherits, so a class on the book's
  root restyles every element of the book at each hover change, and a wheel scroll with a hand on
  the mouse changes the hover many times a second. Measured on Debian at dpr 1.25 and 120 Hz, on a
  novel of 4,041 elements, in one 6 s wheel scroll: on the root, 78 whole-book recalcs of 12–23 ms
  and 103.8 fps; on the block, 1–6 elements at ≤ 0.4 ms and 119.2–119.7 fps. A word is comart's
  `WORD_RE`, extended so combining marks (`\p{M}`) stay inside a
  word and a soft hyphen (U+00AD) does not split one. The soft hyphen is dropped from the word sent.
- **Book text is not selectable.** §0.55's "book text remains selectable" is STRUCK. `.ep-content`
  is `user-select: none`, and a press on a word is `preventDefault`ed. Focus moves to the book's
  scroller, so keyboard scrolling keeps working.
- **Links keep working as links (ruling 8).** A word inside an actionable link (`a[data-ep-external]`,
  `a[data-ep-chapter]`, `a.ep-noteref`) is never picked, and the link keeps its click. A link inside
  an answer (`a.ex-link`) exists only for `http:`/`https:`; any other scheme stays text. Its click
  opens the system browser through command 22 (`open_external`), which since §0.62 E115 opens only
  right after a real click or key press: Enter on a focused link counts, a script's `click()` does
  not. Middle-click and drag are prevented on it.
- **The context rule (`bookpick.ts`).** The passage is the chapter's text walked FRESH from the live
  DOM, because find's marks split text nodes. Footnote markers are blanked out of it, or `lizard¹²`
  reads `lizard12`. It takes the sentences the pick touches plus up to **5** on each side
  (`SENT_WINDOW`). The window crosses paragraphs but never leaves the chapter. The pad shrinks from 5
  to 0 until the passage fits **2,500** characters (`CONTEXT_CAP`). Sentences in one block are
  joined by a space, and blocks by `\n`. A sentence also ends after a closing quote or bracket
  (`.”`, `?"`, `!)`), and a blank block is not a sentence. If the touching sentences alone exceed
  the cap, the passage is a 2,500-character cut CENTRED on the pick, with its edges moved up to 40
  characters to whitespace; comart cut from the start and could lose the word. The prefix
  `"<title> — <author>\n<chapter>\n\n"` (empty parts omitted) goes in front only when the whole
  still fits the cap, and the context is never cut to make room for it. `<chapter>` is the text of
  the last non-empty `h1`–`h6` before the pick in its chapter, if it is 300 characters or fewer
  (comart's `nearestHeadingBefore`). One spine file can hold several chapters, and its title only
  names the first. The spine file's title is used instead when there is no such heading, or when
  the title already contains the heading ("Chapter I. The Ball" says more than a bare "I").
  `Untitled book` and a chapter title that is only a file stem (`index_split_005`) are sent as
  empty.
- **The request.** ai-service's routes are unchanged; Cairn is a second client of `/api/explain`
  and `/api/pron`, after comart. The band sends `POST <base>/api/explain` with
  `content-type: application/json` (ai-service answers 415 without it). The body is
  `{ text, items: [{ phrase, words }], history }`. `text` is the THREAD's passage, which a follow-up
  sends again. `phrase` is the words joined by single spaces. `history` is the last 3 raw answers at
  most, tags included, oldest first. A single-word item is what earns ai-service's Merriam-Webster
  prefetch. The page is `app://cairn` (§0.60 E113), so the request carries `Origin: app://cairn` and
  is preflighted. ai-service sends no CORS headers, so the main process adds them for the three routes
  the page calls and answers the preflight 204. ai-service's `loopbackOnly` admits the non-http Origin.
  Memoir takes the same path.
- **The stream.** The answer is SSE, parsed by hand because `EventSource` cannot POST. `pron-data`
  (`{prons: {word: {hword, variants}}}`, at most once, before any chunk) is cached under `word|`.
  `chunk` (`{text}`) re-renders only the live round. `error` (`{message}`) becomes the error line.
  `done` is always last. Every new request aborts the one in flight in its own half; the other
  half's stream runs on (§0.57 E110). A superseded stream never paints and commits nothing: an
  identity check runs after every read. The live request keeps whatever arrived as a round, with
  the error line under it.
- **Error lines**, the only text the band prints unasked: network failure → *"Can't reach
  ai-service. It isn't answering on 127.0.0.1:8770."*; a non-2xx answer → *"ai-service answered
  HTTP <status>: <its JSON error>"*, or the status alone; an `error` event → its message; a stream
  that ends without `done` → *"The answer was cut off — the backend stopped mid-stream."*; no `done`
  within 180 s → *"ai-service didn't finish within 180 s, so the request was stopped."*
- **One gesture, one billed request.** Nothing is sent on hover, an untrusted event picks nothing,
  and `/api/credits` and `/api/ask` are never called. ai-service forwards the passage, the picked
  words and the history to whichever explain provider its tray picker selected, and that call is
  billed. Cairn shares comart's provider pick, keys, MW cache and bill. Each request logs
  `[explain] "<phrase>" · N chars · K earlier answers` and the passage to the console. By design
  (comart's), the passage has no UI. Since §0.57 E110, a book pick on a band that holds an answer
  is staged and costs nothing until it is placed; the placing click or key is the billed gesture,
  and while a pick is staged a click anywhere in the band below the grip places it.
- **Pronunciation.** A badge with nothing cached sends one `GET <base>/api/pron?word=&pos=`,
  deduplicated while in flight. A 200 is cached. A 404 shows the model's respelling as the violet "≈
  … AI" badge, or the amber "no pron" badge when the model gave none. Anything else shows the red
  "pron unavailable" badge. **The cache belongs to one thread.** A new thread (a book pick) starts
  with it empty, and a lookup that lands after its thread has gone is dropped. comart's cache died
  with its page, but Cairn's renderer lives all day. Over a day, the related-form bridge below would
  lend one thread's clips to another, and a passing MW outage would stay "pron unavailable". A
  failed lookup never replaces data the server's `pron-data` already filed under the same key. **The
  related-form bridge is tighter than comart's** (`prefetchedRealFor`, `lemmaForUserWord`). It takes
  the exact word first, then the entry MW filed under this headword, then a pure inflection of a
  stem of 3+ letters (`-s`, `-es`, `-d`, `-ed`, `-ing`, `'s`). comart took any shared 3-letter
  prefix, so it played *state* for *statement*, and *onerous* for *on* with no length guard at all.
  A learner hears the clip as the word's sound, so a near miss falls to a real lookup instead. A
  real badge plays MW's mp3 with `new Audio`, following comart's `playBadge`: one clip at a time,
  and a new click stops the previous clip and clears its `.is-playing`. **The page never fetches
  MW itself** (§0.61 E114 cancels that request): it plays
  `app://cairn/mw-clip?src=<the MW URL, URI-encoded>` (`clipUrl` in `src/explain.ts`), and main
  judges that URL and fetches the clip (§0.63 E116). comart's straight `new Audio(<MW URL>)` is
  STRUCK by E116. The badge's `data-mp3` and the `deps.audio` test seam still carry the MW URL. A
  mouse click on a badge moves focus to the band. comart blurred the badge to
  `<body>`, which Cairn's Esc (`#reader`'s) never hears.
- **Follow-up (ruling 12).** A press, or a drag of up to 8 words, on a word of a FINISHED answer
  (`span.ex-word`) cuts the thread back to that answer and streams a new round below it. This is
  comart's drill-down. Answer words are wrapped once their round commits; badges, the likelihood
  chip, code blocks, links and the error line are not wrapped. The live round's words cannot be
  picked. The second press of a double-click on the same answer word asks nothing (comart sent it
  twice). There is no question box.
- **Close rules.** A trusted click outside the band closes it (document, capture phase, never
  consumed). Some clicks do not close it: a click inside the band, inside an open menu
  (`.ctx-menu`), the modal (`.nc-modal-back`) or the reader's find bar (`.find-bar`), and the click
  that trails a pick. comart's find bar is the browser's, so the page never sees a click on it.
  Since §0.57 E110, a click whose trusted left press began inside the band, or inside one of those
  layers, does not close it either, wherever it is released. The engine aims a press-drag-release's
  click at the common ancestor, so a press on the band's padding released over the book clicks
  `#reader`, which would otherwise close the band (measured; comart's band is an iframe, which
  keeps the whole gesture inside it), and so does a drag-select in the find field released over
  the book (measured). A
  press on a scrollbar fires no `click`, so grabbing the book's scrollbar leaves the answer up
  (measured). A click on a book link IS an outside click. A press on a word whose hover frame
  was still pending is a pick, not a release (measured: the engine flushes the last hover move
  into the same task as the press). Esc closes the band, after the find bar's own Esc. Since
  §0.57 E110 a staged pick is a layer between the two (find bar → staged pick → band), and a held
  Esc acts on one layer only: every layer ignores `e.repeat`. Leaving the book closes it and
  forgets both threads: a tab switch, another note or book, a vault switch, and the reader's hide,
  close and reset. Closing aborts both streams, drops a staged pick, stops the audio and clears the
  mark. When find paints or clears its marks, the book highlights are dropped (their Ranges would
  point into split text nodes) and the band stays open.
- **Persistence.** `explain_h` is a GLOBAL `state.json` field beside `sidebar_w` (§7.6). It is
  written when the grip is released and on each arrow key. The core (`prefs.ts`) bounds it to
  `[140, 4000]`: a   value outside the band is REFUSED, never clamped, and dropped on load. Only a changed choice is
  written. It reaches the page as
  `window.__CAIRN_EXPLAIN_H__` through `additionalArguments` (`--cairn-explain-h=…`), exactly like
  the sidebar width (§0.7), and never under `--pixeltest`. **`CAIRN_AI_BASE` is the test seam.** The
  main process accepts only an `http:` URL on `127.0.0.1`, `localhost` or `[::1]`, reduces it to its
  origin, and hands it over as `window.__CAIRN_AI_BASE__` (`--cairn-ai-base=…`). Anything else is
  REFUSED and FAILS CLOSED: one console line that does not echo the value, and the page gets
  `http://127.0.0.1:9`. Chromium will not fetch port 9, so the band says it cannot reach
  `127.0.0.1:9`. A mistyped test base can never fall back to the billed default. The seam exists so a
  real-engine test can serve a fake ai-service; no test reaches a billed route, and
  `explain.test.mjs` refuses to drive a page whose base is not the one it expects.
- **The badge is comart's, FROZEN (rulings 4, 5).** The badge's DOM and classes are comart's
  verbatim. `explain.css` carries comart's `panel.css:733-817` with every `var()` replaced by the
  literal comart resolves it to and the freeze block folded in. The font is pinned to `13.95px/1.7
  "Lora", Georgia, "Iowan Old Style", "Times New Roman", serif` with `-webkit-font-smoothing:
  antialiased`. Weight and style still inherit, as comart's `font: inherit` leaves them, so a badge
  the model puts inside `**…**` is bold as it is there. Measured on Debian by
  `electron-shell/explain-badge.test.mjs`: **0 differing pixels** inside the badge box in all
  eleven states (one of them inside bold text), at rest and on `:hover`, at dpr 1, 1.25, 1.5 and 2,
  with the fixture inside §0.57 E110's band (`.ex-slots > .ex-thread`). Its render child writes a
  ~146 KB result line and exits only after the write has finished; before that, 3 of 8 runs died
  mid-line (SIGTRAP) and failed. Since the fix: 8 of 8 runs in a row in the repository (build hash
  `afeda6bf5f5f0334`) and 8 of 8 in a review copy of the tree, each 21 of 21 (KNOWN-ISSUES §5). The reference is a frozen copy
  of comart's sheet (`tests/fixtures/comart-badge/`, pinned by hash) with comart's own two Lora
  files, which the test reads from a comart checkout at run time (`COMART_DIR`, default
  `~/comart`, pinned by hash); the repository carries no copy of them.
  `explain-css.test.mjs` pins the block rule by rule. **Lora is shipped:** Cyreal's unchanged
  Original Version of Lora 3.008 (`Lora[wght].ttf`, `Lora-Italic[wght].ttf`; SIL OFL 1.1 with the
  Reserved Font Name "Lora"; see `THIRD-PARTY-NOTICES.md`), which `build-app.mjs` inlines byte for
  byte as `data:font/ttf` URLs (§6.3). comart's own files are Latin subsets, a Modified Version that
  may not keep the name (OFL-FAQ 2.6), so they are not shipped (decided by the lead at the user's
  request; KNOWN-ISSUES X-15). Each face carries a `unicode-range` of exactly those subsets' 226 code
  points, so the glyphs the subsets lack (ə, ā, ≈ …) still fall back per glyph as in comart; without
  the range the badge's pixels change (measured). **Open Sans is not shipped:** comart's `.ipa` font list is invalid, so its
  IPA renders in Lora too. **The blend is accepted:** over `--bg-secondary` the badge's translucent
  hover, fill and border composite differently than over comart's `#0C130E`. The declared values are
  identical, and there is no `#0C130E` patch. The rest of the band consumes Cairn tokens.
- **The fifth exemption to §5.1 rule 5 (ruling 6).** Two of comart's motions run: the badge's 0.15s
  background/colour fade, and the thinking dots' pulse until the first chunk (frozen dots read as a
  hung panel). Both are scoped to `.ep-explain` by the chevron's specificity mechanism (§0.44 E90).
  Each has a `prefers-reduced-motion` override placed AFTER it, so the preference wins on source
  order (measured). Drill-down words and the grip stay unanimated.
- **The band's scroller (ruling 10).** `.ex-scroll` is a third RENDERED scroller in reader mode,
  and only while the band is open: closed is `display: none`, which generates no box (§5.12.4).
  Code blocks in an answer wrap instead of scrolling sideways, so a half never adds a second
  scroller. "So there is no fourth" is STRUCK by §0.57 E110: the band's second half is a fourth,
  only while the band is split or previews the split. Its gutter and 12px bar are `.ep-scroller`'s.
  `explain-css.test.mjs` pins exactly one scroller declaration in the sheet; each half gets its box
  from that one rule.
- **Status pills are not controls (ruling 10, §9 E4).** The loading, "≈ … AI", "no pron" and "pron
  unavailable" badges are comart's `disabled` buttons with a title. They report a state and offer
  no action, so they are status pills, not E4's inert controls. The likelihood chip (`[[SENSE]]` →
  "N%") is a span with a title.
- **The navigation guard.** `app-main.mjs` denies every new window (`setWindowOpenHandler` → `deny`)
  and cancels every navigation the page raises (`will-navigate` → `preventDefault`). A page loaded
  in THIS window would run the preload and get `window.cairn`. A window the page opens gets no
  preload (measured), but it would be a stray app window on a URL a book chose. A link that slips
  past the band's and the reader's own handlers (a middle click on a book link, a dropped link, a
  `target=_blank` answer link, a script's `window.open` or `location`) therefore does nothing, and a
  link reaches the browser only through command 22, and only right after a real click or key
  press (§0.62 E115). Main also refuses Electron's `openExternal` permission, so a navigation to
  `mailto:` or another OS-handled scheme that got past the guards would launch nothing (measured,
  §0.62). `loadURL` and `webContents.reload()` raise no
  `will-navigate` (measured again under §0.60), so the dev reload and the crash reload still work. The page's own
  `location.reload()` is refused, like Ctrl+R, because it would skip §1.6's flush.
  `electron-shell/explain.test.mjs` drives each escape route.
- **Files and owners.** `src/explain-types.ts` (03, the seam, types only); `src/explain.ts` (03, the
  band). "The band: I/O, thread, badges, audio, grip" is STRUCK by §0.57 E110: `explain.ts` is now
  the controller (layout, staging, gestures, audio, grip), and one half's thread, I/O and badge
  lookups are `src/explain-thread.ts` (03); `src/explain-render.ts` (03, comart's renderer as DOM
  building: no HTML string, and model text only as Text nodes, §6.1); `src/bookpick.ts` (03, pure:
  the word, the sentences, the passage); `src/booktext.ts` (03, the book's text and its offsets,
  shared with find); `src/reader-pick.ts` (03, picking and the close rules; it imports the panel's
  types only); `src/reader.ts` (03, mounts it and orders Esc); `src/main.ts` (01, binds
  `mountExplain` to the base, the height and `open_external`); `src/styles/explain.css` and
  `src/styles/fonts/Lora{,-Italic}[wght].ttf` (03); `core-ts/src/prefs.ts` (02, `explain_h`);
  `src/state.ts`, `src/ipc-types.ts` and `src/globals.d.ts` (`explainH` and the two page globals);
  `electron-shell/window-args.mjs`, `app-main.mjs`, `preload.cjs` and `build-app.mjs` (07). There is no
  new IPC command, no new npm dependency, and no vault write (G8).
- **Tests.** `tests/frontend/explain-render.test.mjs` (34), `explain-panel.test.mjs` (30 for E109;
  56 with §0.57 E110's, 57 with §0.63 E116's; a fake ai-service whose `fetch` returns real
  `ReadableStream` SSE bodies), `explain-css.test.mjs` (17 for E109; 23 with E110's),
  `explain-persist.test.mjs` (6, one of them E117's), `window-args.test.mjs` (7, main's side of the seam),
  `bookpick.test.mjs` (21), the 24 `explain: …` tests in
  `reader.test.mjs` (E110 adds 11 `split: …` tests), and the `explain_h` tests in
  `core-ts/tests/prefs.test.ts`. Each was watched failing under mutation. The renderer was also run
  differentially against comart's own `panel.js` in the pinned engine: 0 mismatches over 6,007
  Markdown cases and 1,728 badge cases. That run came before the bridge was tightened, which is the
  one deliberate difference. The real-engine suites are `electron-shell/explain.test.mjs` (65 with
  §0.57 E110's steps, §0.55 E108's two steps, the resume and a note after a broken book, and the
  hover's two, the restyle count under a wheel and the cursor in the slop; 73 with §0.62 E115's
  8-case link block: a hermetic app on a generated book, a fake ai-service through `CAIRN_AI_BASE`
  that also stands in for Merriam-Webster through `CAIRN_MW_ORIGIN`, stub launchers on `PATH`, and
  CDP's trusted input) and `electron-shell/explain-badge.test.mjs` (21, the badge's pixels). The
  live leg bills one real `/api/explain` and runs only with `CAIRN_EXPLAIN_LIVE=1`. §0.63 E116's
  "Covered by" quotes the latest run.
- **Known gaps, recorded rather than hidden** (KNOWN-ISSUES §5): the badge's pixel match is measured
  on Debian only, and macOS's fallback glyphs are unmeasured; CJK text is not segmented into words,
  and `。！？` do not end sentences; `Mr.` ends a sentence; picked words are not NFC-normalized.

### §0.57 — The explanation band fills its width, and a second pick can split it (E110)

**User ruling (2026-11-17).** Two requests, verbatim: *"the explanation panel should not restrict
the text's width. Let the text fill the whole panel, like comart."* and *"support the split:
clicking another word in the book should let users either replace the current panel or split the
panel into two halves. Look at comart."*

**§0.17's method does not apply, as in §0.56.** The reference is comart's §3h split, read in
`~/comart` at `7ec2379`: `panel.js:503-525` (start or stage), `:2645-2647` (`threadHasContent`),
`:2725-2817` (the overlay, the placement and the halves' listeners), and `panel.css:126-160` and
`:355-419` (the row, the columns, the overlay, the wash and the dividers). It is ported as it is,
except where a divergence below says otherwise, with its reason. This pass STRIKES five sentences
of §0.56, each marked there, and adds one exemption to its close rules (a press that began in the
band), marked there too. The rest of E109 stands, and it applies to each half: what a pick sends,
the stream, the error lines, the badges, the follow-up and the close rules.

- **W — the width.** `.ex-content` has no `max-width` and no auto margin, so the answer fills the
  band, or its half. `.ex-scroll`'s sides are comart's 16px (`padding: 20px 16px 24px`; comart
  `panel.css:355-365`). It keeps E109's `scrollbar-gutter: stable` and `.ep-scroller`'s 12px bar,
  so an answer that starts to overflow while it streams never re-wraps. Three differences from
  comart: its bar shows only on overflow, its bar is 10px wide (`panel.css:419`) where Cairn's is
  12px (`--scrollbar-w-editor`), and its bottom padding is 20px, not E109's 24px.
- **Start or stage** (comart `panel.js:503-525`). A half *has content* when it holds a round, a
  stream (even before its first chunk), an error line or a buffer. When NEITHER half has content,
  a book pick starts the left thread at full width, and `explain()` returns `'started'`. This is
  also true when the band is open but empty (a stream that ended with no text). Any other pick is
  STAGED: nothing is fetched, and `explain()` returns `'staged'`. The mode is fixed when the pick is
  staged: **second** while the band is one panel, **replace** once it is split. A newer pick
  replaces the staged one, and the replaced one never cost a request. It swaps only the waiting
  pick: the overlay, the mode, the preview, the inert columns and focus all stay. The mode cannot
  have changed, because only a placement, a close or a start changes the layout, and each drops
  the stage first. The reason is a book drag released over a half, which re-stages under a still
  pointer: an overlay hidden and shown again in the same task gets no new `mouseenter`, so the
  preview would go blank and stay blank while the pointer moved inside that half (measured on the
  code without this rule).
- **Staging is invisible until hover or focus** (comart). A transparent overlay, `.ex-place`,
  covers both columns. Its two halves carry no text. The cues are the book mark on the staged word
  and a pointer cursor over the band. The halves have comart's aria-labels (`panel.js:2727-2735`):
  second → "Replace the whole panel with the new explanation" / "Split the panel and put the new
  explanation on the right"; replace → "Put the new explanation in the left panel" / "Put the new
  explanation in the right panel".
- **The preview.** `mouseenter` or `focus` on a half sets it; the overlay's `mouseleave` clears it.
  Nothing is fetched. A half that appears under a still pointer gets a `mouseenter` from the
  engine's hover update, so a book drag released over the band shows the preview at once, with no
  move (measured and asserted, for a first stage and for a re-stage: `['place-left']` after the
  release, before any move).
  - second, left: the whole band takes the wash.
  - second, right: the right column appears EMPTY as an equal half, with the wash. The left answer
    reflows to half width at once. The centre line is an inset shadow on the left column.
  - replace: only the target half takes the wash. Nothing moves.
- **Placing** (comart `placePending`, `panel.js:2752-2776`): a trusted click, or a trusted Enter or
  Space on a focused half.
  - second, left: both halves reset (the old stream is aborted), the band is one panel, and the
    left thread starts with the pick.
  - second, right: the band splits and the right thread starts. The left thread is untouched: it
    keeps streaming, and keeps its marks, its drill-down chain and its scroll position.
  - replace, left or right: that half resets and starts over. The other half is untouched.
  - Then the overlay hides, the columns stop being inert, focus goes to the band root, and the band
    calls `hooks.onPlaced()`: the reader's mark now belongs to the placed pick.
- **The split lasts until the band closes, or until both halves have ended empty.** No control
  closes one half. When neither half has content any more (both streams ended with no text), the
  next book pick starts the left thread at full width and the band is one panel again (comart's
  own rule, `panel.js:508-512`), and D6 does the same at the click. The split is a fixed 50/50: no
  draggable divider, and no minimum width per half (comart has none either).
- **One per half** (`src/explain-thread.ts`; comart's `newThread`, `panel.js:160-212`): the
  scroller, the rounds, the drill-down chain, the history (the last 3 answers of THAT half), the
  passage, the stream with its `AbortController` and 180 s deadline, the error line, the drill-down
  marks, the pron-only rows, and the pronunciation cache with its own in-flight set and epoch. Both
  halves can stream at once. A drill-down extends the half it was pressed in, and the other half
  keeps its marks. The double-click guard on answer words is per half. Each request logs E109's
  console line; a request from the right half adds ` · right half`.
- **One per band** (`src/explain.ts`): the height and the grip, `onShown`, the audio (one clip
  across both halves; placing a pick does not stop a playing clip, as in comart), the drill-down
  gesture, the click swallow, and exactly TWO window listeners, however many halves stream.
- **The divergences from comart, each with its reason.**
  - **D1 — the mark after Esc.** When Esc drops a staged pick, the book mark goes back to the word
    of the last PLACED pick. Cairn already does this for a drag that lost its release. comart has
    no single rule: its result depends on where focus happened to be.
  - **D2 — following the stream.** A half that was following its stream (within 48px of the
    bottom) before the band changed its width keeps following after it: the band re-pins it around
    the right preview, its removal and a committed split. comart loses the pin, because the
    engine's scroll anchoring holds the old `scrollTop` while the text re-wraps.
  - **D3 — the pronunciation cache stays per half.** This is E109's rule: the related-form bridge
    scans the whole cache, so one half's clips must never stand in for the other half's words.
    comart shares one cache (`panel.js:223-229`).
  - **D4 — trust, repeats and focus.** A placement is a billed request, so the click AND Enter or
    Space need `isTrusted`; comart checks neither (`panel.js:2792-2803`). Every Esc layer ignores
    `e.repeat`, as comart does (`content.js:3044`, `panel.js:1219`). Every path that hides or
    disables a focused half moves focus to the band root `.ep-explain` (`tabindex=-1`), inside
    `#reader`, where Esc is heard. comart blurs it to `<body>` (`panel.js:2746`). A newer pick is
    not such a path: it hides nothing, so a focused half keeps focus, and Enter places the newer
    pick.
  - **D5 — inert columns.** While a pick is staged, both columns are `inert`. The overlay already
    blocks the pointer; `inert` also stops the keyboard reaching a badge or a link underneath, and
    Tab goes from the grip straight to the halves.
  - **D6 — no blank left half.** If no half has content any more when a half is clicked (the left
    stream ended empty while the pick waited), the pick starts the left thread at full width, not a
    split with a blank left half. comart does not check again (`panel.js:2763-2766`).
  - **Smaller ones, stated in the code.** (a) When a focused half blurs, the preview goes back to
    the half under the pointer, or clears. comart clears it too, but while the pointer is over the
    overlay it keeps the last preview, whichever half that was (`panel.js:2787-2791`). (b) The
    wheel goes to the half under the pointer (the event's target), skips Ctrl+wheel (the zoom) and
    turns line and page deltas into px; comart reads the `place-right` class, which keyboard focus
    can also set, and adds the raw `deltaY` (`panel.js:2811-2817`). (c) The overlay's z-index is 1, below the grip's 2, so the band can be
    resized while a pick waits; comart's 4 had to beat its Ask buttons, which Cairn does not have.
    (d) A focused half's ring is an inset `box-shadow`, not comart's outline, because base.css
    draws rings as box-shadows.
- **The states.** The band is closed, one panel, or split; a staged pick sits on top of one panel
  or of a split.

  | State | A book pick | A click, Enter or Space on a half | Esc | A click outside the band |
  |---|---|---|---|---|
  | closed | starts the left thread at full width → one panel | — | — | — |
  | open, but neither half has content | starts the left thread at full width → one panel | — | closes the band | closes the band |
  | one panel | staged, mode second | — | closes the band | closes the band |
  | split | staged, mode replace | — | closes the band (both halves) | closes the band (both halves) |
  | staged on one panel | replaces the stage | left → one panel, a new thread; right → split | drops the stage → one panel | closes the band |
  | staged on a split | replaces the stage | that half starts over → split | drops the stage → split | closes the band |

  D6 runs first at the click. Leaving the book closes the band from every state (§0.56).
- **Esc, the outside click and focus.** The reader owns both, as in §0.56; the band never
  dismisses itself. Esc on `#reader` acts on ONE layer per press, in this order: the find bar, the
  staged pick (`cancelStaged()`: nothing is spent, and the mark goes back to the last placed word,
  D1), then the band, both halves. Esc never closes one half. A held key's repeats do nothing. The
  mark goes back also when Esc comes during the held second press of a double-click, which asks
  nothing and never painted the mark; only a drag that will ask keeps the mark until its release.
  A trusted click outside the band closes it, as before: both threads, the stage, and back to one
  panel (comart's `panel-hidden`, `panel.js:426-430`). A press on a book word while a pick is
  staged is a new pick, not an outside click: it replaces the stage. A click on a half is a click
  inside the band, so the outside-click rule never sees it. **A press that begins inside the band
  is never an outside click, wherever it is released.** The engine aims a press-drag-release's
  click at the common ancestor of the press and the release: a press on a half released over the
  book clicks `#reader`, and one released on the sidebar clicks `.app` (measured). Without this
  rule, that click closed the band, dropped both answers and the stage, and left focus on `<body>`
  (measured). comart cannot hit it, because its band is an iframe. The reader records whether the
  latest trusted LEFT press began in the band or in a layer (`.find-bar`, `.ctx-menu`,
  `.nc-modal-back`) on `pointerdown` (document, capture), and forgets it at the next trusted click.
  `pointerdown`, because every press makes one, even where a handler suppresses the `mousedown`
  (the sidebar's resize grip does): so a band press whose click never reaches the reader (a
  drill-down, whose click the band swallows) or a right or middle press leaves nothing behind for
  the next click to inherit (measured: a sidebar-grip click after either closes the band). A
  keyboard click (`detail` 0) belongs to no press, and an untrusted press protects nothing. The
  same rule covers a press on the band's padding with nothing staged, and a press in the find
  field slid off over the book (§0.56 Close rules). The grip stays live while a pick is staged. After a placement, focus is on the band root. A cancel moves
  only focus that was inside the overlay to the band root; an Esc pressed with focus on the book
  leaves it on the book. Either way focus stays inside `#reader`, so the next Esc still reaches it.
- **Billing: a new way to spend a request.** While a pick is staged, the overlay covers both
  columns, their scrollbars included. So a click ANYWHERE in the band below the grip places the
  pick and sends a billed request, also a click aimed at an answer word, a badge, a link or a
  column's scrollbar. This is comart's behaviour, ported on purpose. §0.56's "a press on a scrollbar
  fires no `click`" stays true for the book's scrollbar, but a press and release on the band's
  scrollbar while a pick is staged is a click on a half. Only the wheel reaches the answers then: it
  is forwarded to the half under the pointer (in one panel, to the left thread). A drill-down is
  blocked while a pick is staged. A book pick on a band that holds an answer costs nothing until it
  is placed, and a newer pick or Esc drops it for free.
- **The reader's marks** (`src/reader-pick.ts`). It keeps `shown`, the last pick the band started or
  placed, and `staged`, a pick waiting for a half. The mark paints `staged ?? shown`. A drag paints
  its own words until it ends; a drag that lost its release paints `staged ?? shown` again.
  `onPlaced` makes the staged pick the shown one. `onClosed` and find's painting clear both. The
  reveal (§0.56 Height) follows `shown` only, so placing a staged pick does not scroll the book.
  E109's double-click guard stays: a double-click on a closed band sends one request and stages
  nothing.
- **The seam** (`src/explain-types.ts`): `explain(req): ExplainOutcome` (`'started' | 'staged'`),
  `cancelStaged(): boolean`, `isStaged(): boolean` and `ExplainHooks.onPlaced()`. `close()` also
  drops a staged pick and goes back to one panel. Nothing else changed.
- **The DOM contract** (inside `section#reader`; everything inside `.ex-content` is E109's):

  ```
  div.ep-explain[hidden][tabindex=-1][role=region][aria-label=Explanation]
    div.ex-grip[role=separator][tabindex=0]
    div.ex-slots[data-layout=single|split][data-place=second|replace, only while staged]
                (+ class place-left or place-right while a half is previewed)
      div.ex-thread[data-slot=0][inert while staged] > div.ex-scroll > div.ex-content
      div.ex-thread[data-slot=1][inert while staged] > div.ex-scroll > div.ex-content
      div.ex-place[hidden]
        div.ex-place-half.ex-place-left[role=button][tabindex=0][aria-label]
        div.ex-place-half.ex-place-right[role=button][tabindex=0][aria-label]
  ```
- **The CSS** (`src/styles/explain.css`). Every rule stays under `.ep-explain`, and the layout lives
  on `.ex-slots`, never on `.ep-explain`. `.ex-slots` is a flex row and each `.ex-thread` is
  `flex: 1 1 0; min-width: 0`. One panel hides column 1 (`display: none`), except while the right
  half is previewed. A committed split draws `border-left: var(--hairline) solid
  var(--divider-color)` on column 1. The preview's centre line is an inset `box-shadow` of the same
  width and colour on column 0, only in one-panel layout, so the two lines never double. The wash
  is `color-mix(in srgb, var(--accent) 8%, transparent)` on the target COLUMN, under the
  transparent overlay, so the answer stays readable through it. `.ex-place` is `position: absolute;
  inset: 0; z-index: 1`, with its own `[hidden] { display: none }`, because its `display: flex`
  beats the browser's `[hidden]` rule. `.ex-scroll` is still the sheet's ONLY scroller
  declaration. **No new motion:** the wash, the reflow and the lines are instant. comart's
  `.explain-place-half` transition animates a background that no rule sets, so it is not ported,
  and §5.1 rule 5 keeps exactly five exemptions.
- **Scrollers.** Reader mode has a **fourth** rendered scroller, the second `.ex-scroll`, while the
  band is split and while one panel previews the right half. Leaving the preview or closing the
  band takes it away again (`display: none`). All of this is measured in the engine (Tests below).
  The user's "two halves", each scrolling on its own as in comart, is the ruling (§5.12.4). Code
  blocks still wrap, so there is no fifth.
- **Files and owners.** All 03. `src/explain.ts` is the controller of what there is one of: the
  root, the grip and the height, the layout, the staged pick and its overlay, focus, the gestures,
  the audio, the swallow and the two window listeners. NEW `src/explain-thread.ts` is one half: its
  column, its state and its I/O, and no listener. `src/explain-render.ts` is unchanged and holds no
  listener. `src/explain-types.ts` holds the seam, `src/reader-pick.ts` the staged mark and the Esc
  layer, and `src/styles/explain.css` the width and the split. There is no new IPC command (the
  table stays at 29), no new npm dependency, no new `state.json` field (one `explain_h` for both
  halves) and no vault write (G8).
- **Tests.** `tests/frontend/explain-panel.test.mjs` (56: E110 rewrote 3 of E109's 30 and added
  26, one or more for each rule above), `explain-css.test.mjs` (23: the width test replaced
  E109's 792px test, plus 6 `split: …` tests: scoping, the row, the dividers, the wash on the
  column, the overlay under the grip with its ring, and no motion), and `reader.test.mjs`'s 11
  `split: …` tests (the staged mark, placing, Esc and its repeats, the outside click, the lost
  release, a double-click on a closed band, the reveal, find's painting, a press on the band
  released over the book, and Esc during a double-click's second press). Each new test was
  watched failing first, against the code before E110 or under mutation (the band's 24
  mutations: 24 caught; the review fixes' 11: 11 caught). Two later review mutations still
  survive (KNOWN-ISSUES §5). **In the real engine**, `electron-shell/explain.test.mjs` gives
  `ℹ tests 65`, `ℹ pass 65`, `ℹ fail 0`, `ℹ skipped 0` against the fake ai-service, with the live
  leg not run, on build hash `50f8b650e2b0d6b9`. Its wide leg prints
  `dpr 1.25, viewport 1700x900 CSS px`; the 1200×800 session prints no dpr, so its CSS px numbers
  below carry none. Its 21 `E110:` steps walk one band through: staging; both previews; Esc and a
  held Esc; a drag released over the band, with the preview asserted at once; the grip over a
  staged pick; the wheel (40px of wheel scrolls the answer under the overlay by 40, and the book
  not at all); both placements, with focus on `.ep-explain` after each; a split with two live
  streams and D2 against real scroll anchoring; four rendered scrollers while split and during
  the right preview, two after closing and three when it reopens; the replace mode; a drill-down
  per half; the keyboard path past the inert columns; the outside click; a press on a half
  released on the book's margin, a book word or the sidebar; Esc during a double-click's held
  second press; and a newer pick re-staged under a still pointer. An E109 control presses the
  band's padding and releases over the book. A second E109 step checks that a press counts for
  its own click only: after a right press on the band, and after a drill-down, a click on the
  sidebar's resize grip closes the band; a drag-select in the find field released over the book
  keeps it. A 3-test leg at 1700×900 measures the full width, one panel and split. The E109
  steps that pick on a band holding an answer place the pick over the whole panel. On the code
  before the first review fixes the suite (then 60) gave `ℹ pass 56`, `ℹ fail 4`, and each fix's
  tests fail alone on that fix's pre-fix code. On the code before the press was recorded on
  `pointerdown` it gives `ℹ pass 60`, `ℹ fail 1`: the press step, with all three of its legs
  wrong. What the engine does not reach yet is listed in KNOWN-ISSUES §5.

### §0.58 — DELETED (the reader's microphone, E111: removed by user ruling 2026-11-22, because comart's desktop app gives a microphone in the GNOME top bar everywhere).

### §0.59 — Non-markdown files in the tree, and a preview (E112)

**User ruling (2026-12-04).** The tree shows non-markdown files — pictures, clips, PDFs, ZIPs, text,
anything — so the user can confirm a file is in the vault and not hidden; a preview on click is the
bonus, not a viewer. Every regular, non-dot, non-symlink, UTF-8-named file that is not a folder, a
note (`*.md`) or a book (`*.epub`) is an **attachment**, a fifth entry kind. This equals Obsidian with
"Show all file types" ON (`showUnsupportedFiles`) — `[C]`, Obsidian's default is off. Still hidden,
unchanged: dot-names, symlinks, FIFOs/sockets/devices, non-UTF-8 names, vault-root `Memoir.md`, and
anything past §3.3's caps. Attachments **count toward the 50,000-node cap** (accepted; Obsidian has
none). The transport is a new command, **30 `read_file`**, by the same ruling; command 28 and the
reader are untouched.

- **Tree.** The walk (`core-ts/src/scan.ts`) admits any regular file (the symlink, non-UTF-8 and dot
  rules are unchanged). `tree.ts` in the core classifies dir / `isMd` → note / `isEpub` → book /
  else attachment; `nNotes` stays notes only. The blob's `kind` is **exactly `0x80`** for an
  attachment and its `names` entry is the FULL on-disk name (§3.2). The watcher needs nothing new:
  an attachment's arrival, removal or change repairs the tree like any name, while content hits —
  and so `nc://note-external-change` — stay `.md`-only (§1.4).
- **Sort is Obsidian's.** A file compares by its basename (`splitExt`'s stem: the last dot; none when
  there is no dot, or the dot is at index 0 or is the last character), a folder by its name. An exact
  tie (`photo.md` / `photo.png`) falls to the on-disk name in byte order, so the order is
  deterministic. `NameDesc` mirrors the tie-break too; the time modes break ties by name ascending.
- **Row.** Chevron + `span.tr-tag` + the label text node (§5.2). The label is the stem; the tag is
  the lowercased extension drawn upper case — Obsidian's `.nav-file-tag` (`app.css:15832-15855`,
  values `[S]`), floated right because Cairn's row is a padded block, and `[D]`-centred in the row
  (Obsidian's `align-self: center`). An extensionless attachment's tag is empty and `:empty` draws
  nothing. Measured against live Obsidian 1.13.7 at dpr 1, identical settings, sidebar 412: tag box
  28.265625 × 13.5 in both, its centre +0.4375 from the label's in both, its right edge 8px inside
  the fill in both, and a long title ellipsises flush at the tag's left edge in both. The tag's top
  sits 6.6875 into the fill against Obsidian's 5.6875 because the label does (KNOWN-ISSUES UI-8,
  older than this). **Note, book and folder rows are unchanged:** full-window captures with and
  without the empty span are byte-identical at dpr 1 and 1.25, so G9's note-only fixture does not
  move. The hover arm drops Obsidian's `@media (hover: hover)` wrapper, which the app sheets may not
  carry. The single-file "no active fill" ruling (`tree.ts` `fileCount`) counts attachments as files.
- **Colour.** Each entry kind has its own row ink, so the kind reads at a glance: a note
  `--text-muted` (`#a5b1c2`), a secret file `--text-accent` (`#8cbfe6`), a book `--text-book`
  (`#8fcf9a`, §0.55 E108) and an attachment **`--text-attachment` (`#8c8c8c`)** — a neutral grey
  with no blue, darker than note ink. `[C]`, a Cairn choice: Obsidian draws every file row in the
  same ink. `tree.ts` paints `is-attachment` from the blob's kind, like `is-book`;
  `.tr.is-attachment` sits right after `.tr.is-book`, so it survives hover, active and selection
  and the drag inks still win. The tag keeps Obsidian's own inks (`--text-faint`, `--text-muted` on
  hover and on the active row, `--text-normal` while dragged).
- **Rename** edits the stem and keeps the extension in its **ON-DISK case** (`[C]`: Obsidian
  lowercases it). The field shows the stem and appends `.` + the on-disk extension; its fallback
  title is "Rename file", and a failed delete calls it a "file". Command 12 holds the same rule from
  the SOURCE's name, whatever the caller sends: a typed name already ending in the source's
  extension in any case gets the on-disk spelling (`Renamed.PNG` for `photo.png` lands
  `Renamed.png`), and any other typed name gets the extension appended (`x.md` lands `x.md.png`), so
  an attachment with an extension never changes kind. An extensionless attachment has nothing to
  keep: the typed name stands, and `x.md` makes it a note, as in Obsidian. Books keep the typed case.
- **Notes stay notes.** Commands 8 (`read_note`) and 9 (`write_note`) refuse any non-`.md` path with
  `invalidPath` "not a note" — after resolve, so a missing path or a folder keeps its old error (a
  `.epub` sent to command 8 is now `invalidPath`, not `notUtf8`); command 9 refuses on both the
  write and the create branch. The check after a flood of events (§3.5) announces only an open path
  that is a note. `note-tab.ts`'s `openNoteAt` routes every non-`.md`, non-`.epub` path to the
  preview, never the editor. G8 holds.
- **Read.** Command 30 `read_file` (§1.3) returns a 24-byte `CRF1` frame — size, mtime and the first
  `max_bytes` bytes — built in the core. It resolves through the tree like command 28; a note is
  `invalidPath`, a folder `notFound`, and a book is accepted (harmless). It opens with
  `O_NONBLOCK | O_NOFOLLOW` and refuses a non-regular file on the open handle (`notFound`, `ELOOP`
  from a swapped-in symlink included), so a FIFO cannot park the core and a final-component symlink
  cannot escape. `max_bytes` is clamped to 256 MiB (`MAX_FILE_BYTES`), never an error; `0` is a
  stat. The read is bounded by the fstat size: a file that grew cannot grow the allocation, one that
  shrank yields fewer bytes. `ipc.ts` clamps `maxBytes` to an integer in [0, 256 MiB] first,
  because the core refuses any number that is not whole and not negative. A
  successful read claims the open note like a book. A read cannot be called back, so one the page
  abandons (a newer surface won, the whole read or the second flush failed) has claimed all the
  same: `note-tab.ts`'s `reassertOpenDocument` then re-sends the page's own `lastNote` and flushes it
  at once, and `save_ui_state` makes that the open note again — for command 28 too. Not across a
  vault switch (the patch would be filed under the incoming vault); a read that outlives its 120 s
  IPC timeout still claims after the re-send (KNOWN-ISSUES X-16).
- **Search and links are unchanged.** `VaultSnapshot.files` stays notes-only (§4.2), so attachments
  are in neither filename nor content search; `secret_notes` never opens one. `resolveLink` never
  returns an attachment, and an extensionless `Foo` never takes `[[Foo]]` from `Foo.md`; so
  `[[photo.png]]` is "a wikilink to a missing note" and does nothing, and `![[…]]` stays raw source.
- **Menu.** An attachment row takes the book's `entryRows`: Rename… · Copy absolute path ‖ Delete
  (§0.12). No "Copy file content" (command 8 refuses a non-note), no open-with, no reveal (E14/E59,
  §9 E4).
- **Where the preview lives** (`src/preview.ts`, `src/styles/preview.css`): in the note tab, like a
  book. It is restored at launch from `lastNote`, follows rename and move (its own or a folder's),
  and closes when it or its folder is deleted in the app, clearing the tab and `lastNote`. A note or
  a book replaces it; Memoir HIDES it and releases its media and object URLs, keeping the path, and
  the note tab reads the file again on the way back; if that read fails (the file went while
  Memoir was up, where the tree has no active row to report it), the tab empties as for a delete,
  the note tab is the active one, and `lastNote` is cleared. A vault re-applied while Memoir is up
  (Refresh, Re-open) keeps the hidden file, or book, on the note tab. Mod-F does nothing while it
  is up. It takes no
  focus when it opens (`[C]`), so the tree's arrow keys keep working. It writes nothing: no state
  but `lastNote`, nothing in the vault. The tab label is the stem (Obsidian's `getDisplayText` is
  `basename`). **No external-change reload:** a change made outside the app refreshes the tree only;
  a file deleted outside the app vanishes from the tree, the preview gets `lost()` (what is shown
  stays, the next open reads again) and `lastNote` is cleared.
- **What the preview shows.** A 1 MiB head (`HEAD_BYTES`) is read first; a size of 0 is the empty
  banner whatever the kind. Then the lowercased extension decides; only an extension that maps to
  nothing is sniffed, for the PNG, JPEG, GIF, WEBP, PDF and ZIP magic, before the text test:

  | Kind | Extensions | Shown as |
  |---|---|---|
  | image | Obsidian's `bmp png jpg jpeg gif svg webp avif`, + `[C]` `ico` | a blob typed by extension (`image/svg+xml` for SVG) in `<img alt="">`, decoded before it goes up; a decode failure is the unsupported banner |
  | audio | Obsidian's `mp3 wav m4a 3gp flac ogg oga opus`, + `[C]` `aac weba` | `<audio controls controlslist="nodownload">` |
  | video | Obsidian's `mp4 webm ogv mov mkv`, + `[C]` `m4v` | `<video controls preload="metadata">` at `#t=0.001`; one with no picture at `loadedmetadata` (`videoWidth` and `videoHeight` 0) swaps to `<audio>` (Obsidian's `xv`); never gated on `canPlayType` |
  | pdf | `pdf` | a blob typed `application/pdf` in an `<iframe>` at `#toolbar=0` filling the surface — Chromium's own viewer |
  | archive | `zip cbz` | the central directory: "N entries · size", then path, size and a lock mark per entry, 1,000 rows then "… and N more"; ZIP64, a split or damaged archive is the unsupported banner; nothing is extracted |
  | text | everything else | a BOM picks UTF-8 or UTF-16; else a NUL in the first 8 KiB, or a head that is not strict UTF-8 (a split last character trimmed), is the binary banner. Shown in `<pre>` through `textContent` (HTML, SVG and markdown sources stay text), wrapped `[C]` and selectable; a file longer than the head says "Showing the first 1.00 MB of 12.34 MB." |

  Image, audio, video, PDF and ZIP are read WHOLE, up to 256 MiB; a bigger one is the too-large
  banner (text never is: it shows its head). A media or image `error` after it went up turns it into
  the unsupported banner. The four banners, VS Code's wording adapted, over a "‹name› · ‹size›" line
  in Obsidian's size format (`Id`: 1024 steps, `0 B`, two decimals from KB up, `,` between
  thousands): "The file is not displayed because it is either binary or uses an unsupported text
  encoding." / "The file is not displayed because its format is not supported." / "The file is not
  displayed because it is too large to preview." / "The file is empty." No button (§9 E4). A failed
  READ is not a banner: it is reported, and the previous surface stays. Everything a shown file
  holds is released when it stops showing (replace, close, reset or hide): media paused, its `src`
  dropped and `load()` called (Obsidian's `Qv`), the object URL revoked, no bytes kept.
- **Layout** is Obsidian's media views (`app.css` 1.13.7, 6536-6562, `[S]`): one `.pv-scroller`,
  `overflow: auto`, padding 12/12/32, centred, `max-width: 100%` on an unsized image, audio and
  video, the image at the top on no background. Its PDF view is `padding: 0; overflow: hidden`
  (10555). The text, the listing and the banner are `[C]`. `preview.css` declares no custom
  property and animates nothing; it is the last of `CSS_ORDER`'s sheets (§6.3).
- **Measured in the pinned engine** (Electron 45.8.2 / Chrome 156.0.8078.159, Linux, Wayland, an
  Intel graphics chip; macOS not measured). Images: PNG, APNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG
  and JPEG XL decode; TIFF does not (HEIC is unsupported in Chrome per caniuse, not measured). An SVG
  blob decodes only when typed `image/svg+xml`. Media: H.264, AAC and MP3 ship in this build;
  WebM (VP8, VP9, AV1), MP4 (H.264, AV1), MOV (H.264) and MKV (H.264, VP9) play, as do MP3, WAV,
  Ogg Vorbis, Opus, FLAC, M4A (AAC), ADTS AAC and WebA; AVI, WMV, AIFF, CAF, WMA and ALAC fail
  with error 4. **HEVC plays with its picture where the graphics chip decodes it** (8 and 10 bits, in
  MP4, MOV and MKV); with `--disable-gpu` it is sound only, because Chromium has no decoder of its own
  for it. **Theora and ProRes decode sound only** (`videoWidth` 0).
  **`canPlayType` is not a predictor:** it answers `''` for `video/quicktime` files that play,
  which is why the preview tries and falls back. **The PDF
  viewer needs a typed blob:** an untyped one shows the raw `%PDF` source; `plugins` need not be set;
  `#toolbar=0` hides the toolbar and the thumbnails. Through the real `preview.ts`: an HEVC MP4
  stays a `<video>`; a Theora OGV and a ProRes MOV swap to `<audio>`; an AVI renamed `.mkv` and an
  ALAC `.m4a` get the unsupported banner; a TIFF and a JPEG XL get the binary banner (`tiff`, like
  `heic`, `jxl` and `avi`, maps to no kind and has no sniffed magic); a playing video is paused, unsourced (`networkState` 0) and its blob URL dead after
  `hide()`. Bytes cost, measured on Electron 39.8.3: 100 MiB crosses IPC in about 0.3 s and 250 MiB in about 0.75 s, and repeated
  250 MiB reads left the renderer at 954 → 1,104 → 1,290 MiB, which is why nothing is kept.
- **Shell guards for the PDF frame** (`app-main.mjs`). `will-frame-navigate` refuses a subframe
  navigation to anything but `blob:`, `about:blank` or the viewer's
  `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/` origin. Measured with both guards on: the
  PDF still renders through the viewer; pointing the PDF frame at a remote page is refused, and
  without the guard that page loaded inside the app. A link clicked inside a PDF navigates the MAIN
  frame, with or without the new guard, and `will-navigate` already refuses that, so it does
  nothing. The session's `will-download` is cancelled, because the app downloads nothing: an
  `<a download>` of the blob was refused and wrote no file, where without the guard it wrote one.
  Ctrl+S inside the viewer does nothing in this build (measured: the viewer's key handler takes
  no `s`, and no `will-download` and no window followed, focus in the frame or in the page); its
  save path is the toolbar's Download button, which `#toolbar=0` hides, and called directly it
  arrives as a `will-download` of the blob, which the guard refuses, with no dialog. Media carry
  `controlslist="nodownload"`, so there is no download row to be inert (§9 E4).
- **Scrollers** (§5.12.4): preview mode is the sidebar's + `.pv-scroller` = **2**; a PDF's
  `.pv-scroller` is `overflow: hidden` and its viewer scrolls inside its own frame, which the
  rendered-box count does not see = **1**; a hidden preview (Memoir) renders none.
- **Tests.** Core (`core-ts/tests/`): `core.test.ts` (commands 8/9 refuse an attachment, a preview
  becomes the open document, a flood does not announce an open picture or book, a late claim taken
  back by the page), `read.test.ts` (the frame, the clamp, the stat, the shrink/grow, a symlink, a
  FIFO), `entries.test.ts` (the rename rule), `scan.test.ts` (a FIFO, socket or symlink is no entry,
  whatever its name), `tree.test.ts` (kind `0x80`, full names, the sort tie). Frontend:
  `tests/frontend/preview.test.mjs` (36), `tree.test.mjs`, `main-flows.test.mjs` (with the
  abandoned-read re-send, the file gone behind Memoir, the re-apply behind Memoir),
  `vault-restore.test.mjs`, `chrome-ui.test.mjs`. Real engine: `electron-shell/preview.test.mjs`
  (15: rows, ink, every kind and banner, the PDF viewer, the scroller counts, Memoir, the refusals,
  rename, delete, "wrote nothing", restore after a relaunch) and `native.test.mjs`'s command-30 case
  through the real `ipc.ts`.
- **Known gaps, recorded rather than hidden** (KNOWN-ISSUES X-16): an `.svg` previewed in an `<img>`
  is an isolated `SVGImage` page, the §0.50 E98 hazard class, unmeasured; HEVC has sound and no
  picture where no graphics chip decodes it; TIFF, HEIC, JPEG XL and AVI get a banner; an open preview never reloads on an
  outside change; embeds of and links to attachments are out of scope; a vault full of attachments
  can reach the 50,000-node cap sooner; files over 256 MiB get a banner, and text shows only its
  first 1 MiB; a text file is shown in clear; `O_NOFOLLOW` covers only the final path component, for
  every read command (8, 14, 15, 25, 28 and 30); app shortcuts inside the PDF frame are unmeasured;
  a row being renamed shows no tag; renaming a previewed extensionless file to `x.md`/`x.epub`
  leaves the preview up until the row is clicked; a read that outlives its IPC timeout, or a vault
  switch, claims the open note late; a failed open of another row while Memoir is up leaves the
  Memoir tab lit over the note tab's pane (older than E112: a note or a book does the same).

### §0.60 — The renderer reads only its bundle and the vault the user chose (E113)

**User-approved fix (approved in principle 2026-12-04; the design built as written, 2026-12-07).**
Measured on the pinned engine before it, the `file://` page could read any file the user can read:

- `fetch('file:///etc/hostname')` returned 200 with the file's bytes;
- an `<img>`, a seekable `<video>`, a stylesheet and a font loaded from outside the app;
- a blob subframe, a dedicated or shared worker (`fetch`, `importScripts`) and `import()` did the
  same;
- `fetch` read any loopback http service that sends no CORS headers, with no `Origin` sent.

Separately, command 2 `open_vault` took any renderer-supplied path. With command 30 that reads any
non-note under it, and the opened root became the next startup vault and a recents row.

- **The page is `app://cairn/index.html`.**
  - **How it is served.** `app-main.mjs` registers the scheme before `ready` as `standard, secure,
    supportFetchAPI, stream, codeCache` and loads the page with `loadURL`. A main-process
    `protocol.handle('app')` answers a request only when its host is `cairn` and the realpath of
    the decoded path is strictly inside the realpath of `electron-shell/app`
    (`resources/app/electron-shell/app` when packaged), taken once at startup; the query and hash
    are ignored. It serves the realpath'd file through `net.fetch` with
    `bypassCustomProtocolHandlers`, so Chromium's file loader supplies the MIME type. Today that is
    exactly `index.html` and `app.js`. Everything else gets an empty 404, and the first refusal in a
    process is logged ("could not serve": a file missing from the bundle lands there too). `file:`
    is answered by a 404 backstop, never logged. `app://cairn/mw-clip` never reaches this rule: it
    is §0.63 E116's clip route, which `withClips` hands to main's clip fetch first. The rules live in `electron-shell/confine.mjs`,
    which imports nothing from `electron`. A missing bundle stops the app before any window: one
    console line naming `build-app.mjs`, exit 1.
  - **Measured effect.** Every outside read above fails, in workers and blob frames too. The bundle,
    `data:` and `blob:` URLs (`blob:app://cairn/…`), the PDF viewer, DevTools, `crypto.subtle`
    (`isSecureContext` is true) and the reload paths still work (measured in the dev shell; the
    packaged `cairn` passes the same `confinement.test.mjs`).
  - **Rejected:**
    - intercepting `file:` with a realpath allowlist or `webRequest`: a worker's `fetch` and
      `importScripts` bypass both (measured);
    - the `GrantFileProtocolExtraPrivileges` fuse: it blocks the app's own fetches, still loads
      outside images, video, stylesheets and `importScripts`, and applies only to a packaged binary.
  - **No fuse is flipped.**
- **ai-service CORS is answered in the MAIN process, for three routes only.** The page's requests
  now carry `Origin: app://cairn`, and a JSON POST is preflighted. ai-service sends no CORS headers
  and has no OPTIONS route. So `session.defaultSession.webRequest.onHeadersReceived` adds
  `Access-Control-Allow-Origin: *`, `-Headers: content-type` and `-Methods: GET, POST` (dropping any
  `Access-Control-Allow-*` the server sent), and turns a preflight into 204, for exactly
  `/api/pron*`, `/api/explain*` and `/api/memoir/*` on `http://127.0.0.1:8770` and on the reduced
  `CAIRN_AI_BASE` (§0.56 E109). ai-service's other routes (comart's screenshot, ask, transcribe,
  credits) stay unreadable to the page's `fetch` and XHR, and so does every other loopback http
  service, all of which the `file://` page read without CORS (measured); a JSON POST to an unhooked
  route fails its preflight and is never sent. CORS governs only those two: a WebSocket and a
  `<script src>` to a loopback service read its answer from `app://cairn`, exactly as they did from
  `file://` (measured), until §0.61 E114 cancelled both in main. Every pattern writes its port, because a pattern
  without one matches every port (measured). `*` is safe because these fetches carry no
  credentials. ai-service's `loopbackOnly` admits a non-http `Origin`. The preflight still reaches
  ai-service and is logged there as a 404, once per burst. A page's own request for a
  pronunciation clip is no-cors media, and CORS does not touch it; §0.61 E114 cancels it, and the
  badge plays the clip main fetches instead (§0.63 E116).
- **Command 2 opens only a root the user chose.**
  - **The rule.** The shell's `open_vault` wrapper admits a path only if it is the exact string
    (no normalisation, no filesystem call) of:
    - a `pick_vault` result from this process, registered before the page sees it;
    - a `recent_vaults` root, asked of the core at the moment of the check;
    - a root opened in this process (every `nc://vault-opened`: startup, `CAIRN_VAULT` or an
      earlier open; it stays openable after `forget_vault`, which §7.3 case 8's Re-open needs);
    - `CAIRN_VAULT`.

    A variant spelling of a chosen root (a trailing `/`, a `..`, another case) is refused, which
    fails closed; every legitimate caller sends back the string it was given.
  - **A refusal** is `invalidPath` ("Cairn only opens a folder you chose in the folder picker or the
    vault list."). It is raised before the probe injection and before the core is called, so
    nothing is cancelled, stopped or written: a refused path never reaches `state.json`. The first
    refusal in a process logs one line.
  - **Ungated by design:** the core's own `openVault`, the startup reopen, `CAIRN_VAULT` and the
    suites that drive the core directly.
  - **Why the shell:** the gate lives in the shell because only the main process knows what the user
    picked, and the binding layer holds no logic.
- **Command 15 resolves through the scanned tree.** `search_expand` used to join `rel` onto the root and
  follow symlinks. It now resolves like command 8 and opens like command 30: one
  `O_NONBLOCK | O_NOFOLLOW` handle, a regular file on that handle, the secrets check on that handle.
  A path that is not in the tree, or a note swapped for a symlink or a FIFO after the walk, expands
  to `[]`; a folder (`Folder.md/` included) is `invalidPath`.
- **It holds only while the window keeps `sandbox:true`, `contextIsolation:true` and
  `nodeIntegration:false`.** Those are K6's still-undecided product ruling (KNOWN-ISSUES X-12). A
  ruling that puts Node in the page voids this section. `confinement.test.mjs` C1b pins that the page
  has no Node; the page cannot see the sandbox, so `tests/frontend/confine.test.mjs` pins all three
  in the window's `webPreferences` (and that `webSecurity` and the `nodeIntegrationIn*` keys are
  left at Electron's defaults).
- **The `file:` backstop is for browser-initiated navigations.** The page never reaches it (Blink
  refuses first); a debugger's `Page.navigate` or a main-process `loadURL` to a `file:` URL does, and
  without it showed the file (measured).
- **Not changed:**
  - B12: no CSP;
  - the navigation guards (`will-navigate`, `will-frame-navigate`, `will-download`);
  - `open_external`'s allowlist (E85; §0.62 E115 adds a gesture check behind it);
  - no IPC sender check, because the preload exists only in the main frame (command 22's gesture
    check reads the sending frame, §0.62 E115).
- **The two questions it left open:**
  - **G-1, network egress: user ruling (2026-12-07), §0.61 E114.** E113 alone let the page send to
    any http(s) origin, so a compromised page could send what it read in the open vault off the
    machine. E114 cancels everything but ai-service's three routes.
  - **G-2, dialogs the page asks for: kept as designed, no change; not a user ruling.**
    `pick_vault`, `import_epub` and the engine's File System Access pickers need no recent user
    gesture. Each still needs the user's answer to a native dialog, which is this section's
    "chose".

  Both are recorded in KNOWN-ISSUES X-17.
- **Costs, accepted:**
  - +23 ms page load (median of 5 runs, real bundle: 159.4 → 182.0 ms);
  - a zoom level saved before E113 resets once. Chromium keeps zoom per host, so it still persists
    across a relaunch, but under the key `cairn` where it used to be the page's full `file://` URL
    (measured).
- **Not a cost of E113:** the dev binary's "Insecure Content-Security-Policy" console warning is
  B12's. The `file://` page printed the identical `BOOT_CONSOLE` line (measured), and the packaged
  `cairn` prints none (measured).
- **Covered by** `electron-shell/confinement.test.mjs` (24 cases; 40 with §0.61 E114's six and
  launch 5's ten for §0.62 E115 and §0.63 E116; all 40 in the dev shell and against the packaged
  binary with `CAIRN_CONFINE_BIN`; C12c, Memoir's fixed `127.0.0.1:8770` origin, binds that port
  itself and never sends to an 8770 it did not bind: while ai-service holds it, C12c re-runs alone
  in a private network namespace on Linux, whose loopback is its own, and skips elsewhere),
  `tests/frontend/confine.test.mjs` (the rules under plain node, `aiOrigins`, `createPickVault` and
  `createOpenVault`, the gate's `CAIRN_VAULT` and recents wiring, the window's `webPreferences`),
  the core's "a result is only read when the tree holds it, and never through a link"
  (`core.test.ts`) and "a FIFO in the place of an entry blocks no command"
  (`vault-commands.test.ts`), and `electron-shell/explain.test.mjs` (ai-service through the hook,
  against a fake that sends no CORS and answers OPTIONS 404).

### §0.61 — The page sends only to ai-service's three routes (E114)

**User ruling (2026-12-07, G-1): "ai-service only".** §0.60 E113 limits what the page can READ; it
left where the page can SEND open, so a compromised page could send what it read in the open vault
to any http(s) origin. The ruling: main cancels every http, https and WebSocket request from the page
except ai-service's three routes. That closes WebSockets, `<script>` inclusion, blind sends and
sending vault data out. **A future feature that needs the network has to be added to the list.**
The one exception is the pronunciation clip: the page still cannot reach Merriam-Webster, and main
fetches the clip for it (§0.63 E116, user ruling 2026-12-07).

- **The hook.** `app-main.mjs` registers ONE `session.defaultSession.webRequest.onBeforeRequest`
  before the window, with **no URL filter**: a pattern list that omits a scheme lets that scheme
  through unseen, and Electron keeps one listener per event (no other registration exists in the
  repo, `cdp-drive.mjs` and `tools/` included). It cancels every request that `confine.mjs`
  `egressAllowed(url, aiOrigins())` refuses. The first cancel in a process logs one line naming only
  the scheme and the resource type, because a cancelled URL can carry what the page read.
- **The rule** (`egressAllowed`). The URL is the whole input. The method, the resource type and the
  sender are not consulted: a shared worker's request carries no `webContentsId` (measured), so the
  rule applies to every request the session makes, page or not.
  - **Local schemes pass:** `app:`, `blob:`, `data:`, `file:`, `chrome:`, `chrome-extension:` and
    `devtools:` (the bundle and §0.63 E116's clip route, blob media, the PDF viewer, the harness's
    `data:` window, DevTools).
    `file:` is then refused by its own §0.60 handler.
  - **A network request passes only if all of these hold:**
    - the scheme is `http:`, with no userinfo;
    - the path holds no `%`, because ai-service routes on the DECODED path (`/api/pro%6E` is its
      `/api/pron`);
    - the path starts with an `AI_ROUTES` entry minus its `*`: the CORS hook's prefix semantics,
      so `/api/pronX` passes as `/api/pron*` admits it, and `/api/memoirX` does not;
    - the hostname and the port equal those of an `http:` origin in `aiOrigins()`: Memoir's fixed
      `http://127.0.0.1:8770` and the reduced `CAIRN_AI_BASE` (§0.56 E109, loopback http only).
      A default port counts as `:80`. Another name for the host (`localhost` for `127.0.0.1`) is
      another hostname and is cancelled, while `127.1` and `0x7f.0.0.1` are parsed to `127.0.0.1`
      first, as Chromium does; `localhost`, `127.0.0.1` and `[::1]` each work as the base's own
      spelling (measured).
  - **Everything else is cancelled:** https, ws and wss (to the ai port too), every other scheme,
    and a URL that does not parse. A redirect from an allowed route is a new request to its target,
    and it is cancelled (measured).
- **What the hook never sees, and what closes it.** Each lever was measured to let traffic out
  without it (Debian, X11; every number below is from the final code with that one lever removed):
  - **A SharedWorker's WebSocket** never reaches `onBeforeRequest`: with a cancel-all hook, its
    upgrades still reached the servers. The window sets `disableBlinkFeatures: 'SharedWorker'`
    (`EGRESS_BLINK_OFF`), so `typeof SharedWorker` is `undefined` in the page, a dedicated worker,
    a `blob:` frame and a srcdoc frame. `src/` uses none.
  - **FedCM** (`navigator.credentials.get({identity})`) fetches its config and well-known files
    from the BROWSER, so the hook never sees them, and an http config URL on an ai origin is inside
    the proxy bypass: a page-chosen path and query reached ai-service, Memoir's fixed `8770`
    included (2 connections to each; found by review). `--disable-features=FedCm` is appended at
    module top through `withFeaturesOff` (`EGRESS_FEATURES_OFF`), keeping any feature the command
    line already turned off. Adding `FedCm` to `disableBlinkFeatures` instead hides the API and
    still sends (measured).
  - **WebRTC over UDP** (STUN, ICE) ignores the session proxy: 103 packets left without the lever.
    `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` (`WEBRTC_POLICY`), before `loadURL`.
  - **WebRTC over TCP (TURN, ICE), WebTransport and the spellchecker's dictionary download** go
    to a proxy that is not there. `session.setProxy(egressProxy(origins))`, before the window,
    sets `socks5://127.0.0.1:1`. The refused connect ends the request on this machine, and a single
    fixed proxy never falls back to DIRECT (measured: nothing reached the target). The bypass list
    is `<-loopback>`, which drops Chromium's implicit loopback bypass so local services are covered
    too, plus `http://<host>:<port>` for each ai origin. It is http-only because a bare
    `host:port` let https, TURN and WebTransport reach the ai port (3 connections, measured).
    Without the proxy, TURN over TCP reached the ai port (1 connection); traffic to other hosts
    stayed at 0, because the resolver rules below refuse those hosts too.
  - **DNS.** `<link rel=dns-prefetch>` resolves any name the page writes, a `.local` one through the
    system resolver; a WebRTC candidate named `x.local` sends an mDNS query to the LAN; the
    dictionary download resolves `redirector.gvt1.com` (all measured). `--host-resolver-rules` is
    appended at module top from `egressHostRules`: `MAP *.local 127.0.0.1, MAP * ~NOTFOUND,
    EXCLUDE <each ai host>`. The network service reads the switch when it starts, so module top is
    in time (measured). `~NOTFOUND` alone still sent an mDNS query for the literal name
    "~NOTFOUND", hence the `.local` rule. DoH-only DNS with no server missed `.local` and closed
    nothing these rules leave open (both measured), so it is not used. `MAP * ~NOTFOUND` also
    refuses an IP-literal host that is not an ai host (measured by review: with ws let through the
    hook and no proxy, `127.0.0.2` got no upgrade until these rules were removed too), so every host
    but the ai origins sits behind two levers.
- **Measured closed**, by servers counting on their own side (Debian, X11; the dev shell and the
  packaged `cairn`):

  | Channel | Closed by |
  |---|---|
  | `fetch` (cors, no-cors, POST, keepalive), XHR, `sendBeacon`, `fetchLater`, EventSource, `import()`, `importScripts`, `<script>`, `<img>` (`srcset`, `attributionsrc`), a stylesheet, CSS `url()`, `@import`, `@font-face`, `<iframe>`, `<object>`, `<embed>`, `<video>` (also what a video list in a `blob:` names), `<audio>`, a poster, SVG `<image>`, `<a ping>`, a form, `window.open`, `location`, prefetch, preload, modulepreload and speculation rules, from the page, a dedicated worker, a `blob:` frame and a srcdoc frame | the hook; to any host but an ai origin, also the dead proxy and the resolver rules |
  | the same battery aimed at an ai origin, outside its three routes | the hook alone |
  | ws, wss, `WebSocketStream` | the hook (it sees them from the page, a worker and both frames), with the dead proxy behind it, the ai port included |
  | a SharedWorker | the Blink switch |
  | ai-service's other routes, a `%`-path, a WebSocket to its port, a redirect from an allowed route | the hook |
  | WebRTC over UDP | the WebRTC policy |
  | FedCM, to any origin, an ai origin and `8770` included | `--disable-features=FedCm` |
  | WebRTC over TCP, WebTransport; https, TURN or WebTransport to the ai port | the dead proxy and its http-only bypass |
  | dns-prefetch of any name; the dictionary's DNS; a `.local` name to the resolver or to mDNS | the resolver rules |

  A one-off probe, not a suite, tried 23 more kinds, among them `feImage`, `<input type=image>`,
  `<picture><source>`, paint and audio worklets, `image-set()`, `cursor: url()`, a notification's
  icon, image and badge, and a module worker's `import`. None reached its server; on the pre-E114
  shell, 11 did. **Not channels here:** `<link rel=preconnect>` is a no-op in this Electron (no
  connect, no DNS); a service worker cannot register on `app://cairn` ("The URL protocol of the
  current origin ('app://cairn') is not supported"); `PaymentRequest` has no service
  (`UnknownError`, no connection); the PDF viewer is its own webContents, on `chrome-extension:`
  and `chrome:` only.
- **What still sends, or was not measured:**
  - **`open_external` (command 22), only right after a real click or key press (§0.62 E115).**
    Main hands an http, https or mailto URL the page names to `shell.openExternal` only while the
    page holds transient user activation. A key press counts, so page script that waits for the
    user to type can still send data it chose through the system browser or mail client, any
    number of times within about 5 s of each press (by ruling; KNOWN-ISSUES X-17).
  - **Main's clip fetch (§0.63 E116), by ruling.** Merriam-Webster sees the clip's file name, which
    the page chooses within the rule: up to 48 characters of `[a-z0-9_-]` per request (the folder
    follows from the name). That is the accepted leak.
  - **The three routes are a send.** The page can post anything it reads to `/api/explain` or
    `/api/memoir/check`: those are the routes the ruling admits.
  - **Desktop notifications.** Main's permission handler refuses only `openExternal` (§0.62
    E115) and sets no check handler, so the page can still post one (read from the code; the
    `granted` reading was measured before that handler existed). Its icon, image and badge fetches
    are cancelled (measured); nothing else about it was measured.
  - **`webkitSpeechRecognition` exists** (`typeof` is `function`). `start()` was not called,
    because it would open the microphone, so where its audio would go is not measured.
  - **DevTools.** CDP's `Network.loadNetworkResource` (what DevTools uses for source maps) is the
    browser's: it reached ai-service and `8770` at any path, while other hosts failed at the dead
    proxy (measured by review). It needs DevTools open.
  - **The dead proxy is a port anyone could bind on macOS.** Linux keeps ports below 1024 for
    root; macOS lets any user listen on `127.0.0.1:1`, and a process there would receive what the
    proxy carries. Not measured.
  - **macOS: not measured.** C18 skips off Linux, and the packaged check has run on Debian only.
- **What E114 stops that the app used:**
  - **The spellchecker's dictionary.** On a fresh profile Chromium downloads it; under E114 the
    download fails at once and is not retried (measured by review on Debian: `dict-fail en-US`
    22 ms after `dict-begin`, nothing on stderr or the console). Nothing in the app misses it: every
    field has `spellcheck=false`, and the fields for a secret or a name also have `autocorrect=off`
    (`src/plain-field.ts`).
- **The pronunciation clip: user ruling (2026-12-07), §0.63 E116.** ai-service names each clip
  as `https://media.merriam-webster.com/audio/prons/…mp3`. The page's own request to that URL is
  still cancelled here (U8 pins the URL; C22 measures `net::ERR_BLOCKED_BY_CLIENT`), and the badge
  plays `app://cairn/mw-clip?src=<that URL>` instead, which main judges and fetches.
- **It holds only while K6 keeps Node out of the page** (KNOWN-ISSUES X-12), as §0.60 does: Node's
  own sockets in the page would not pass through Chromium's network stack at all (inferred, not
  measured).
- **Not changed:**
  - B12: no CSP. E114 is a main-process hook and five engine settings, not a policy in the page;
  - §0.60 E113's CORS hook, which still answers for the three routes E114 lets through;
  - the navigation guards and `open_external`'s allowlist (E85), with §0.62 E115's gesture check
    behind the allowlist;
  - the IPC table (30): neither E115 nor E116 adds a command.
- **Covered by:**
  - `tests/frontend/confine.test.mjs`:
    - U8, U8b, U8c (`egressAllowed`): host spellings (`localhost`, `LOCALHOST`, `[::1]`,
      `0.0.0.0`, `127.1`, hex) and userinfo; the default port, `:80` and other ports; `%`-escaped
      and `..`-collapsed paths, prefix lookalikes and query strings; ws and wss to the ai host and
      port; accepted and refused `CAIRN_AI_BASE` values through `aiOrigins`;
    - U9 (`egressProxy`), U11 (`egressHostRules`), U10 (the levers' values, and `withFeaturesOff`
      adding `FedCm` to what the command line had);
    - the wiring test: one filterless `onBeforeRequest`, the proxy and the resolver rules built
      from `aiOrigins`, `--disable-features` appended once at module top, the Blink switch and the
      WebRTC policy, all before the window.
  - `electron-shell/confinement.test.mjs`, launches 3 and 4, in the dev shell and against the
    packaged binary with `CAIRN_CONFINE_BIN`:
    - C15: the battery runs from the page, a dedicated worker and a `blob:` frame (at least 40, 14
      and 40 kinds must have run) and reaches none of three servers: two loopback http hosts and a
      TLS counter;
    - C16: no context has a SharedWorker, and the srcdoc frame's battery reaches no server;
    - C17: ai-service gets `GET /api/pron`, `POST /api/explain`, `POST /api/memoir/check` and
      their preflights, and nothing else (not `/api/credits`, `/api/pro%6E`, `/api/memoirX`, an
      `<audio>` of `/audio/glimmer.wav`, a WebSocket to its port, a `<script>`, a no-cors `POST /api/screenshot` or a beacon to
      `/api/credits`); a redirect from `/api/pron` reaches no one, and the three routes on another
      port of the same host reach nothing;
    - C17b: the C15 battery, aimed at the ai origin outside its three routes, from the page, a
      worker, a `blob:` frame and a srcdoc frame, reaches nothing: there the hook is the only lever;
    - C17z: after the frames are removed (an unload sends what was deferred to it) and 6 s, totals
      that no test resets show nothing reached any of launch 3's servers late;
    - C18, Linux only: it re-runs inside `unshare --user --map-root-user --net` with a DNS stub, an
      mDNS listener and its own listener on `127.0.0.1:8770`, and skips elsewhere. STUN, TURN over
      TCP, ICE over UDP and TCP, a `.local` candidate, WebTransport, TURN and WebTransport aimed at
      the ai port, FedCM with an https and an http config on the ai port and an http one on `8770`,
      dns-prefetch of a `.test` and a `.local` name, and preconnect send nothing: `stun 0, quic 0,
      tcp 0, aiPort 0, memoirPort 0`, `dns []`, `mdns 0`. Every attempt must have settled, so a
      page script that never ran fails it.
  - **Fail-first.** On the pre-E114 shell C15–C18 all fail. C15's local server got 21
    connections, and C18 counted `stun 54`, `quic 5`, `tcp` 2 connections and 4,934 B, `aiPort` 3
    connections, `dns [redirector.gvt1.com, cairn-e114-prefetch.test, cairn-e114-prefetch.local]`
    and `mdns 1`. C18's FedCM rows failed on the E114 shell before FedCM was turned off: `aiPort`
    2 connections / 811 B, `memoirPort` 2 / 809 B. On the final code, each change below fails the
    named cases (copied shell with one file changed, `CAIRN_CONFINE_OVERLAY`):
    - no hook, or a hook that allows everything → C17 and C17b (ai-service saw `/api/credits`,
      `/api/pro%6E`, `/api/memoirX`, `/api/screenshot`, `/audio/glimmer.wav` and the battery's
      paths);
    - a hook that lets every POST through → C17 (`POST /api/screenshot`, `POST /api/credits`) and
      C17b;
    - a hook and a proxy bypass that ignore the port → C17 (the local server got the routes);
    - a hook that lets late requests through 8 s later → C17z alone (C17b passes);
    - FedCM left on → C18 (`aiPort` 2, `memoirPort` 2);
    - no dead proxy → C18 (`aiPort` 1 connection, 140 B);
    - no resolver rules → C18 (`dns [cairn-e114-prefetch.test, cairn-e114-prefetch.local]`,
      1 mDNS query for `cairn-e114-candidate.local`);
    - no Blink switch → C16 (`the page can make a SharedWorker`);
    - no WebRTC policy → C18 (`stun 103`).

    A hook that lets ws and wss through fails no engine case: the dead proxy holds them too, the ai
    port included. U8 is that rule's only pin.
  - **Launch 5** (§0.62 E115, §0.63 E116) keeps one E114 pin: C22, the page's own requests to
    Merriam-Webster are still cancelled at the hook. C22 runs only when re-run alone in a private
    network namespace, because it aims the page at the real host.

### §0.62 — `open_external` opens a link only right after a real click or key press (E115)

**User ruling (2026-12-07), on KNOWN-ISSUES X-17's `open_external` item:** *"Require a click: a
link opens only within a few seconds of a real click or key press. Clicking links works as now.
Partial: typing counts too, so a script could wait for you to type."* §0.38 E85's http/https/mailto
allowlist stays. Without this rule, page script could hand any URL that allowlist admits, data
included, to the system browser or mail client with no input at all (measured with a stub launcher:
`open_external({url:'mailto:a@b.example?body=DATA-ipc'})` returned `{ok:true}`, and the stub logged
`xdg-email mailto:a@b.example?body=DATA-ipc`).

- **Command 22's order** (`createOpenExternal` in `commands.mjs`):
  1. the URL parses (`Not a URL.`);
  2. E85's scheme allowlist, unchanged and still first;
  3. the gesture check. A refusal is §1.5 `invalidPath` with the reason *"Cairn opens a link only
     right after a click or a key press."*, and the first refusal in a process logs
     `cairn: open_external refused a link with no click or key press (shown once)`, naming no URL;
  4. `shell.openExternal`.

  There is no new error kind and no dialog: every call site's `onError` sends the refusal to the
  console (`cairn[open-external]: …`, `cairn[explain-link]: …`), and nothing is left stuck.
- **The check** (`hasUserActivation(e)` in `confine.mjs`) is true only when all of these hold:
  - the `webContents` that sent the IPC is still alive;
  - the IPC came from its main frame (the only frame with the preload);
  - `navigator.userActivation.isActive`, read with `executeJavaScriptInIsolatedWorld` in world
    `GESTURE_WORLD = 1009` and without granting a gesture, is exactly `true`.

  Anything else, an error included, is no gesture. World 1009 is neither the page's (0) nor the
  preload's (999), so a page that redefines `Navigator.prototype.userActivation` changes only what
  it reads itself (measured: the page read `true`, main `false`). The read grants nothing (measured:
  `false` before any input).
- **What counts** (measured on Debian, X11, with CDP's trusted input):
  - a real mouse press. A middle click grants it too, but no call site opens on one;
  - a key press, Escape excluded: a typed letter counts, and Enter on a focused link raises a
    trusted click, which opens it;
  - for about 5 s: after a real click, a synchronous call and a 1 s timer were admitted and a 6 s
    timer was refused; a letter's activation had expired 5.2 s later;
  - any number of opens inside that window: an activation is not used up;
  - the window starts at the press, not the release: a mouse press held over about 5 s before its
    release opens nothing (measured: no launcher ran, and the console said
    `cairn[open-external]: Cairn opens a link only right after a click or a key press.`);
  - CDP `Runtime.evaluate` with `userGesture: true`, which only DevTools and the test harness can
    send.
- **What does not count** (measured): no input; dispatched pointer, mouse and key events;
  `element.click()`; `window.focus()` and `input.focus()`; a call from a `blob:` or srcdoc frame
  through `parent.cairn` (the sender is still the main frame, which holds no activation); a worker,
  which has no bridge (`typeof self.cairn` is `'undefined'`), relaying its URL through the page; a
  page-world redefinition of `userActivation`; a timer 6 s after a real click.
- **`cairn:invoke` takes only an own string key** (`createInvoke`). `['open_external']` named
  command 22 by coercion (measured: it reached `xdg-open …/array`), and a prototype name is not a
  command, so anything else throws `unknown command`. The IPC event goes to the command as its
  second argument; only command 22 reads it.
- **Main refuses Electron's `openExternal` permission** (`setPermissionRequestHandler` answers
  `permission !== 'openExternal'`, so every other permission is granted as before). Electron hands a
  navigation to `mailto:` or another OS-handled scheme to the OS under that permission, past
  command 22's allowlist and gesture check. The navigation guards (`will-navigate`,
  `will-frame-navigate`) already stop those navigations: with them, none of 11 attempts reached a
  launcher, a real click on a `mailto:` anchor included. With the guards removed, 9 of 11 reached
  `xdg-open` or `xdg-email` with no gesture (`xdg-open cairnprobe://nav/DATA`, for one); with the
  guards still removed and the permission refused, none did (all measured with stub launchers). So
  either lever alone holds. The ruling does not name this lever; it closes a second route to the
  same launchers and changes nothing that works.
- **The call sites, as measured** (stub launchers on `PATH`, DBus unset; each real case opened
  exactly once):
  - **note links** (`src/main.ts` `linkHost`): a real click on `[site](…)`, a Mod-click on a bare
    url and a click on a `mailto:` link each open once; a plain click on a bare url opens nothing,
    as in Obsidian (§0.38). No keyboard path opens a note link;
  - **the book's external link** (`src/reader.ts`) **and the answer's link** (`src/explain.ts`,
    `a.ex-link`): a real click opens it once, and the band stays open; Enter on the focused link
    opens it once, even when a script moved the focus there; a script's click opens nothing and
    logs `cairn[open-external]` or `cairn[explain-link]`; a middle or right click opens nothing,
    and no window appears;
  - middle and right clicks on note links were not driven, because a middle click in the editor
    pastes the X selection and its menu reads the clipboard. `livepreview.ts` takes a left click
    only, and the editor's menu holds only Copy and Paste (read from the code).
- **What still gets through** is recorded in KNOWN-ISSUES X-17: typing counts, an activation is not
  used up, macOS is not measured, and `reveal_in_os` and the native pickers are outside this rule.
- **Not changed:** E85's allowlist and its place in front; §1.5's error kinds; the IPC table (30);
  `preload.cjs`, so `confinement.test.mjs` C1b still pins `window.cairn` as its three functions;
  B12.
- **Covered by:**
  - `tests/frontend/confine.test.mjs`:
    - U17 (`hasUserActivation`): true only when the main frame says exactly `true`, read in world
      1009;
    - U18 (command 22): the allowlist first, then the gesture, then the OS; a refusal is a quiet,
      typed `invalidPath`;
    - U19 (`cairn:invoke`): only an own string key names a command, and the command gets the IPC
      event;
    - "the clip and the gesture — app-main's wiring": `cairn:invoke` is `createInvoke(COMMANDS)`,
      command 22 is `createOpenExternal`, `shell.openExternal(` appears exactly once in the shipped
      shell files, and the permission handler is installed exactly once, before the window.
  - `electron-shell/confinement.test.mjs`, launch 5, Linux only (off Linux `shell.openExternal`
    ignores `PATH`, so no stub can stand in for the browser, and these cases skip):
    - C23: with no real input, command 22 reaches no launcher: a direct call, a `mailto:`, a
      script's and a dispatched click, a focus change, a `blob:` and a srcdoc frame, a worker's URL,
      an array as the command name and a redefined `userActivation`;
    - C24: a real click opens once and a 1 s timer opens; a 6 s timer is refused; a typed `a`
      opens and Escape does not;
    - C25: a note's links, as listed above;
    - C26: a navigation to `mailto:` or an OS-handled scheme (by `location`, a frame, an anchor, a
      form, `window.open`, a srcdoc frame, and a real click on a `mailto:` anchor) reaches no
      launcher, and the page does not navigate. The scripted ones run while the page holds a typed
      key's activation, which the case asserts first;
    - C27z: over the whole launch, exactly C24's and C25's six opens, after a 4 s wait. Each case
      reads only its own 0.9 s window, so a launcher that ran later would be in no case's count.
  - `electron-shell/explain.test.mjs`'s 8-case block "E85 a link opens only on a real click or key
    press (stub launchers)": the book's and the answer's links, as listed above, and the same
    whole-block count (exactly the four real opens).
  - **Fail-first**, on the code before this rule:
    - `confine.test.mjs`: `ℹ tests 27`, `ℹ pass 18`, `ℹ fail 9` (with §0.63's), among them U17
      `+ undefined - 1009`, U18 `app-main.mjs no longer declares const NO_GESTURE` and U19
      `… no longer defines invokeCommand()`;
    - explain's block alone: `7 / 6 / 1`, `+ ok: true` where `invalidPath` was expected;
    - C23: `a launcher ran with no gesture`, 10 lines, `xdg-open …/array` among them;
    - C24: `+ 'xdg-open https://cairn-e115.example/after-6s'`;
    - C25 passed there by design: it pins that the call sites still open. C26 passed too, because
      the guards already held; with overlays, removing both levers fails it (9 launches), and
      removing either one alone passes.
  - **Mutants**, each caught: the gesture read in the page's world (0) fails C23 (`…/redefined`
    opened); `hasBeenActive` in place of `isActive` fails C24 (`…/after-6s` opened); a refusal that
    opens anyway 3 s later fails C27z (`a launcher ran that no case asked for, or after its case`,
    C23's ten URLs among the extra lines) and explain's whole-block case (`a launcher ran outside
    its own case's window`). Before those two cases it passed C23, C24 and all of explain.
  - **Held by unit tests only**, because no engine case can see them: a sub-frame read (frame calls
    arrive from the main frame), world 999 (the page cannot reach it) and the `openExternal`
    permission (C26 passes on the navigation guards alone).
  - **An independent end-to-end probe** (the verifier's, CDP input only) refused a script's https
    and `mailto:` opens before any input and after the activation expired (no launcher ran) and
    opened a real click on the answer's link, the book's link and a note's `[site](…)` once each.
    The same probe on the shell before this rule reached `xdg-open …?d=DATA` and
    `xdg-email mailto:…?body=DATA` with no input.

### §0.63 — Main fetches the pronunciation clip (E116)

**User ruling (2026-12-07), on §0.61 E114's open conflict:** *"Main fetches the MP3: Cairn's main
process downloads only merriam-webster.com/audio/prons/\*.mp3 and hands it to the page. The page
itself still can't reach the internet. The only leak left: a crafted MP3 address seen by
Merriam-Webster."* It is E114's one exception. E114's hook, rule and levers are unchanged, and the
page's own request to Merriam-Webster is still cancelled. No IPC command is added (the table stays
at 30).

- **The page.** `src/explain.ts` plays `new Audio(clipUrl(url))`, where `clipUrl(mp3)` is
  `'app://cairn/mw-clip?src=' + encodeURIComponent(mp3)`. The badge's `data-mp3` and the
  `deps.audio` test seam keep the MW URL (§0.56 E109).
- **The route.** `protocol.handle('app')` is `withClips(clipHandler(…), appHandler(…))`. A request
  whose URL is `app:`, host `cairn`, path exactly `/mw-clip` goes to `clipHandler`, whatever its
  query; everything else goes to §0.60's bundle handler, unchanged. The page and a worker can both
  load an admitted clip (measured).
- **The rule** (`clipSource`, then `clipPath`, in `confine.mjs`). The request must be a `GET` with
  exactly one query parameter, `src`. Its value, as the URL parser gives it and with nothing decoded
  or normalised after that, must match

  `^https://media\.merriam-webster\.com/audio/prons/en/us/mp3/(bix|gg|number|[a-z])/([a-z0-9_][a-z0-9_-]{0,47})\.mp3$`

  and the folder must be the one MW's own rule gives the name: a name starting `bix` goes in `bix`,
  `gg` in `gg`, a digit or `_` in `number`, anything else in its first letter. So no other host,
  port, userinfo, query, fragment, `%`, `..`, uppercase letter, language (Spanish `es/me` included)
  or format passes, and a name over 48 characters is refused. The shape is ai-service's `audioURL`
  (`internal/mw/mw.go`) with the names MW uses. In a private copy of ai-service's cache, since
  deleted, all 169 distinct clip URLs were `en/us` and `mp3` and followed the folder rule, with names
  of 3 to 13 characters from `[a-z0-9_-]` (measured). The test fixtures use made-up names.
- **Where main fetches** (`clipOrigin`, read once at startup from `CAIRN_MW_ORIGIN`):
  - unset or empty: `https://media.merriam-webster.com`;
  - a loopback http origin (`127.0.0.1`, `localhost`, `[::1]`): that origin, reduced as
    `CAIRN_AI_BASE` is. This is the test seam;
  - anything else: no clip is fetched at all, and main logs `CAIRN_MW_ORIGIN refused: not a loopback
    http origin; no pronunciation clip is fetched`.

  The admitted path is appended to that origin.
- **The fetch** (`fetchClip`). It uses Node's own `http`/`https` client with `agent: false`, never
  the session: the session's dead proxy and resolver rules (§0.61) hold every request the page
  makes, and its cookie jar is not involved.
  - It sends `GET` with `user-agent: Mozilla/5.0` and `accept: audio/mpeg`, and no cookie, origin,
    referer or range (measured, even after the server had set a cookie).
  - It needs status 200. No redirect is followed: a 3xx is a failure, to another server or to a
    clip the rule admits (measured).
  - It needs a `content-type` of `audio/mpeg` or `audio/mp3`, no content encoding (an empty
    `content-encoding` header lists none), at most 1 MiB (checked against the declared length and
    while reading), and 10 s for the whole fetch. Main uses these defaults: `clipFetcher(CLIP_ORIGIN)`
    passes no limits of its own.
  - A failure carries a short reason that never names the URL.
- **The answer** (`clipHandler`):
  - a request the rule refuses is an empty 404, and nothing is fetched;
  - at most 4 fetches run at once; the rest are refused and are not queued;
  - a failed fetch, and a request past the four, is a network error (`Response.error()`), never a
    status. Chromium's media loader takes an `app:` response's status as no error: an empty 502 or
    503 became the clip itself, and every play of that URL failed at once for the next 20–30 s
    without reaching main (measured). It keeps no network error, so the next play fetches again
    (measured, C27). A 404 is the rule's answer and never changes, so it stays a 404;
  - a clip is a 200 with `content-type: audio/mpeg`, `content-length`,
    `x-content-type-options: nosniff` and `cache-control: no-store`. None of the server's headers
    pass through.

  The first refusal and the first failure in a process each log one line,
  `cairn: refused a pronunciation clip outside the Merriam-Webster rule (shown once)` and
  `cairn: a pronunciation clip could not be fetched (<reason>; shown once)`. Neither names the clip,
  because a refused address can carry what the page read.
- **Chromium's media load** (measured): it sends `GET` with `range: bytes=0-` and plays the full
  200 body: `playing` at 39 ms and `ended` at 1341 ms for a 1.2 s clip. A clip that played is
  replayed from the page's own media cache: a second play, 40–70 s later included, reached neither
  main nor the stand-in (measured), whatever `no-store` says. Main reads the whole clip before the
  page gets any of it, so a slow upstream delays `playing` to the last byte (measured: a 1.2 s clip
  sent over 2.5 s played at 2290 ms).
- **Rejected:** an `onBeforeRequest` redirect from the MW URL to the clip route. It plays
  (measured), but it would make the page's own request to MW a fetch by main, and the ruling keeps
  the page off the internet. C22 is its pin.
- **What it sends: the accepted leak.** Merriam-Webster sees a `GET` for a path the page chose
  within the rule: a file name of up to 48 characters of `[a-z0-9_-]`, the folder following from the
  name. A compromised page could spell what it read in such names, 4 requests at a time with no
  other limit (read from the code). The lookup of `media.merriam-webster.com` goes through Node,
  so the system resolver, not §0.61's resolver rules, answers it; the name is fixed (read from the
  code).
- **Not measured** (KNOWN-ISSUES X-17): the real Merriam-Webster, by rule, because every test uses a
  loopback stand-in. Whether it serves Node's client, with `Mozilla/5.0`, a 200 `audio/mpeg` body
  and no redirect is open; if it does not, the badge stays silent and main logs the failure line
  once. macOS: the code is platform-neutral, but it has run only on Debian.
- **Not changed:** E114's hook, rule and five levers (U8 still pins the MW URL as cancelled); §0.60's
  bundle handler; the IPC table (30); `preload.cjs`.
- **Covered by:**
  - `tests/frontend/confine.test.mjs`:
    - U12 (`clipPath`): ai-service's `audioURL` with MW's own names, and nothing a crafted address
      could add;
    - U13 (`clipSource`, `isClipRoute`): the `app:` request names exactly one clip, and nothing
      else reaches the rule;
    - U14 (`clipOrigin`): Merriam-Webster, or a loopback http stand-in; anything else fetches
      nothing;
    - U15 (`clipHandler`): a refused request is a 404 that fetches nothing; a clip is served as
      `audio/mpeg`; at most four at once; a failed fetch and a fifth at once are network errors;
    - U16 (`fetchClip`): no redirect, the size cap, the timeout, an audio type (an empty
      `content-encoding` passes), no cookies, the generic User-Agent. Each fetch races a 3 s
      deadline, so a lost timeout fails the test instead of hanging it;
    - U16b: the limits main uses, `clipFetcher` with no options: 1 MiB passes and one byte more
      does not (declared or chunked), and the timeout is 10 s on a mocked clock (not at 9,999 ms,
      then at 10,000);
    - "the clip and the gesture — app-main's wiring": `CLIP_ORIGIN` is
      `clipOrigin(process.env.CAIRN_MW_ORIGIN)`, and `app:` routes through
      `withClips(clipHandler(clipFetcher(CLIP_ORIGIN)…`.
  - `tests/frontend/explain-panel.test.mjs` (57): "audio: with no seam, a badge plays the app's own
    clip route, never Merriam-Webster itself".
  - `electron-shell/confinement.test.mjs`, launch 5, with a loopback Merriam-Webster stand-in that
    sets a cookie, through `CAIRN_MW_ORIGIN`:
    - C19: a clip the rule admits is fetched by main once and plays to its end; the stand-in sees
      `Mozilla/5.0` and no cookie, origin, referer or range, and no cookie on a second fetch;
    - C20: 12 refused addresses from the page, a POST, 3 `<audio>` elements, 4 from a worker and 2
      from a `blob:` frame all fail (an empty 404, or media error 4), and the stand-in sees nothing; as a
      control, the admitted clip loads once from the page and once from a worker;
    - C21: main follows no redirect, to another server or to a clip the rule admits;
    - C22: the page's own `new Audio`, no-cors `fetch` and `<img>` to MW each fail
      `net::ERR_BLOCKED_BY_CLIENT` at E114's hook, and main fetches nothing for them. It aims the
      page at the real MW host, so it runs only when re-run alone in a private network namespace, as
      C12c does, where that host resolves and routes nowhere; off Linux it skips;
    - C27: a clip whose fetch failed is fetched again on its next play, after an upstream 500 and
      after it was the fifth while four were held open;
    - C27z: over the whole launch, the stand-in saw exactly the fetches the cases made (its log
      is never cleared), and no other server was reached.
  - `electron-shell/explain.test.mjs`'s "a click on a real badge plays its clip and marks it
    playing until the clip ends": the fake ai-service names real MW clip URLs and stands in for MW
    through `CAIRN_MW_ORIGIN`, and it must see exactly `['g/glimme01.mp3']`, fetched with
    `Mozilla/5.0`.
  - **Fail-first**, on the code before this rule:
    - `confine.test.mjs`: `ℹ tests 27`, `ℹ pass 18`, `ℹ fail 9` (with §0.62's), among them U12
      `+ undefined - 'https://media.merriam-webster.com'`, U15
      `TypeError: confine.clipHandler is not a function` and the wiring test's
      `the clip origin is not clipOrigin(CAIRN_MW_ORIGIN)`;
    - `explain-panel.test.mjs`: `57 / 56 / 1`,
      `+ 'https://media.merriam-webster.com/…/m/mate0001.mp3' - 'app://cairn/mw-clip?src=https%3A%2F%2F…'`;
    - explain's badge case: `the clip was never requested, or not once: + [] - ['g/glimme01.mp3']`;
    - C19 `actual: { ev: [ 'error' ], err: 4 }`; C20 `the admitted clip did not load … { page: 404,
      worker: 404 }`; C21 `main did not ask … + []`. C22 passed there by design: it pins that the
      page's own request stays cancelled.
  - **Fail-first for the network-error answer**, on the 502/503 code: C27 `the clip did not play on
    the play after an upstream error`, `actual: { ev: [ 'error' ], err: 4 }`, the stand-in having
    seen one fetch; with an overlay that fixed only the 502, `the refused fifth clip did not play
    once the four had finished`, the stand-in having seen only the four held clips; U15 `an
    upstream failure was a 502, not a network error`. For the empty encoding, U16
    `+ emptyEncoding: 'encoding '`.
  - **Mutants**, each caught: no folder check in `clipPath` fails C20 (`a clip outside the rule was
    fetched`); the hook redirecting MW to the clip route fails C22 (in the namespace: `audio:
    'PLAYING'`); the hook letting MW through fails C22 in the namespace with
    `net::ERR_PROXY_CONNECTION_FAILED` where `net::ERR_BLOCKED_BY_CLIENT` was expected; no timeout
    in `fetchClip` fails U16 in 6 s (`slow: 'NO SETTLE'`; it used to hang the run); the defaults
    widened to `1e9` ms and `Infinity` fail U16b (`the default size cap is not 1 MiB`), and the
    timeout default alone fails it (`the default timeout is not 10 s`).
  - **Held by unit tests only**, because no engine case can see them: `https?` in the rule (main
    always fetches the fixed https origin) and the size cap and timeout (no engine case reaches the
    limits).
  - **An independent end-to-end probe** (the verifier's): a real click on a badge made the page
    request only `app://cairn/mw-clip?src=…verifr01.mp3`; the stand-in saw exactly
    `GET /audio/prons/en/us/mp3/v/verifr01.mp3` with `Mozilla/5.0` and no cookie, origin, referer or
    range; the badge was `.is-playing` until the clip ended. On the shell before this rule the
    stand-in saw nothing and the badge never played.
  - **The latest runs** (Debian, X11, screen unlocked, build hash `708a4b8523ec3c70`):
    `confinement.test.mjs` 40 of 40, none skipped (C12c, C18 and C22 re-run in a network
    namespace: `ok 1` each), and 40 of 40 against the packaged binary (an extracted `.deb`, through
    `CAIRN_CONFINE_BIN`); `explain.test.mjs` `ℹ tests 73`, `ℹ pass 73`, `ℹ fail 0`, the live leg
    not run; `explain-badge.test.mjs` 21 of 21, the dpr 1.25 row included; `npm test`
    `ℹ tests 1068`, `ℹ pass 1068`, `ℹ fail 0`.

### §0.64 — Unsaved text survives a crashed page (E117)

**User ruling (2026-12-23):** fix the bug that a crash loses the text just typed. Before it, a dead
renderer was reloaded and the note reopened from disk: up to 5 s of typing was gone, and everything
typed since a conflict, a detach or a lost vault, because autosave is stopped in those states (§7.2).

- **What is held.** The unsaved text of the open note and of the journal page: path, text, base mtime,
  flags, note state and vault root. The main process holds the newest of each kind
  (`electron-shell/drafts.mjs`). **In memory only:** it is never written to disk and never logged,
  because a secret note's text must not gain a second home. §7.2's "no journal or WAL" stands.
- **Sending** (`src/draft.ts`). The page emits `draft` with `{ kind, draft }`. The first change goes at
  once; later ones at least 200 ms apart, and at least 25 times what the last send cost, so sending
  takes at most 1/25 of the time. A send waits while a scroll is in flight. `draft: null` follows when
  the text is on disk or the user discarded it. The journal clears its draft after the write's
  receipt, not with its dirty flag, which it drops before the write.
- **A save the page never heard back from.** Every `write_note` runs through the store. When it lands,
  text the page sent before that save is dropped, because the save carried the same or newer text;
  text sent after it takes the new base, so it does not conflict with the user's own save. When the page
  says that the text is safe, the store forgets the landed saves of that kind: text typed later on an
  older reading keeps its old base and meets the conflict check. The reload waits up to 2 s for a save
  under way.
- **Restoring.** After `render-process-gone` main reloads the page. Not when the reason is `clean-exit`:
  then the system has stopped the page and nothing replaces it, so a close is not refused and waits no
  longer than the 2 s of §1.6 (KNOWN-ISSUES X-26). `preload.cjs` asks for the drafts
  synchronously (`cairn:drafts`) and publishes `window.__CAIRN_DRAFTS__` when there are any, so they
  are there before the last note is opened. `applyVaultInfo` puts back the drafts of the vault it
  applies, and no other, before the tree loads: the tree's check of the open note then marks one whose
  file has gone. With no vault open, the text waits read-only behind the vault-lost bar. **Nothing is read from disk and nothing is written by the restore:** the text
  comes back unsaved, against the base it was typed on, and in the state it was in. So a file changed
  since still conflicts, a deleted file is not brought back, and a note whose vault is lost comes back
  read-only behind the vault-lost bar. Main keeps the draft until the new page says the text is safe,
  so a second crash loses nothing.
- **Never dropped in silence.** Text that cannot be put back is offered for copying in a dialog, and
  a close is refused until that dialog is answered. A close while the page is down is refused when text
  is held, because a dead page cannot answer §1.6's handshake; a close before the text is back asks
  first.
- **A page that keeps crashing.** The third crash within a minute is not reloaded. A dialog offers
  *Try again* (the default, and what Escape does), *Copy unsaved text* when there is any, and *Quit*.
  After a copy it says to paste first: on a desktop with no clipboard manager the copy goes with the
  app.
- **What it does not cover.** A crash of the main process, a kill of the whole app and a power cut:
  §7.2's figures stand for those. A Properties field still being edited is not in the document yet, so
  it is not held. Undo history and the cursor are not restored.
- **Cost** (Debian, 160 keys at 20 per second): on a 20 KB and a 1 MB note the 95th percentile of
  the page's lateness to a key is unchanged (0.4 to 0.5 ms). On a 7 MB note it goes from 0.3 to
  1.7 ms, with one 50 ms task in the run.
- **Not changed:** the IPC table (30): `draft` is an event and `cairn:drafts` a load-time question,
  like the injected widths.
- **Covered by:** `electron-shell/crash-draft.test.mjs` (a real renderer killed under a typed, a
  conflicted, a deleted, a vault-lost, a secret and a saved note and the journal; under a save and
  under a quit; the crash loop; no copy on disk), `tests/frontend/main-flows.test.mjs` (the order, the
  prompts), `tests/frontend/drafts.test.mjs` (the store, the crash loop, the dialog, the
  sender), `tests/frontend/draft-store.test.mjs` (the landed saves),
  `electron-shell/system-quit.test.mjs` (a quit while text is held) and
  `tests/frontend/explain-persist.test.mjs` (the preload).

## 1. The IPC contract

### 1.1 Conventions (normative)

- **Wire casing rule (X13), one rule, no exceptions: every struct or enum that crosses the boundary
  — command results, event payloads, search messages and `VaultError` — is camelCase**. Command
  *arguments* are what `src/ipc.ts` passes to `native.mjs`: snake_case, but for `write_note`'s
  `baseMtimeMs`. `state.json` (§7.6) is **not** a wire type and keeps the schema printed there.
- **Every command result crosses as a value envelope: `{ ok: true, value }` or
  `{ ok: false, error }`** (E29). A §1.5 `VaultError` is the `error`; anything else — a wrong
  argument type, an unknown command — THROWS, so a programming error can never be mistaken for a
  §1.5 condition. The core prefixes the serialised error with `cairn.VaultError:` and `native.mjs`
  splits on it.
- All paths in and out are **vault-relative, `/`-separated, no leading slash, `.md` retained for
  notes, `.epub` retained for books, an attachment's full on-disk name (§0.59 E112), `""` for the
  vault root**. Never a node number.
- Timestamps crossing the boundary are whole **milliseconds** since the Unix epoch.
- Every command answers its value or a `VaultError` (§1.5). No command answers a string as its error.
- **`src/ipc.ts` is the only frontend module that talks to the core.** Owner: 02. The core is
  `core-ts/`, on its own thread behind `core-ts/src/client.ts`; `electron-shell/native.mjs` is the
  binding layer and it **holds no logic** — every entry is an argument conversion and one call.
  `core-ts/src/worker.ts` checks every argument that comes from the page. The bytes come from the
  core's `tree.ts`, `note-frame.ts` and `read.ts` (a book's bytes, command 30's frame).
- **Raw bytes cross as a `Uint8Array` / `ArrayBuffer`** (note content, `TreeBlob`, a book, command
  30's frame), never as a JSON
  number array — the frontend's `decodeNote` refuses one rather than accepting it (a transport that
  degrades to JSON is the 4×-slower editor §2.2 guards against).
- The write path takes typed arguments (`baseMtimeMs: number | null`, `create: boolean`), and
  `worker.ts` refuses a `baseMtimeMs` that is `undefined`, which is what a dropped field arrives as:
  a conflict check that turns itself off when a number gets lost is no check.

### 1.2 Transport rules

| Payload | Transport |
|---|---|
| note content, both directions | **raw bytes** — a `Uint8Array` in, an `ArrayBuffer` out, with §2's 24-byte frame carrying mtime and flags |
| `TreeBlob` | **raw bytes** — one `ArrayBuffer`, adopted with typed-array views |
| `read_epub`, `read_file` | **raw bytes** out — a book's whole `ArrayBuffer`; command 30's 24-byte `CRF1` frame (size, mtime, then the head), decoded in `ipc.ts` as a view, no copy (§0.59 E112) |
| everything else | JSON |
| search results | ordered per-call messages; the subscription outlives the call and ends on `complete` or `error` (E31) |

**Binary payloads never travel as JSON number arrays** — measured at ~4× the bytes and requiring a
full parse — and the frontend refuses one if it ever arrives. Search never uses the global event
bus; it uses the per-call subscription `searchStart` registers and tears down itself.

### 1.3 The command table

**THE TABLE IS CLOSED AT THIRTY.** Ten commands were added after the original twenty — **21
`forget_vault`** (§0.30 E70), **22 `open_external`** (§0.38 E85, shell-implemented), **23
`copy_text`** (§0.46 E94, shell-implemented), **24 `move_entry`** (drag-to-move), **25
`secret_notes`** (secret files, user ruling), **26 `read_text`** (note/memoir context menu,
shell-implemented), **27 `copy_image`** (§0.54 E107, shell-implemented), **28 `read_epub`** (§0.55
E108, core), **29 `import_epub`** (§0.55 E108, shell-implemented) and **30 `read_file`** (§0.59
E112, core). Every *"§1.3 stays closed at twenty"* and *"the table stays at 29"* in this document is
a dated record of a ruling that added none.

| # | Command | TypeScript signature | Transport |
|---|---|---|---|
| 1 | `pick_vault` | `pickVault(): Promise<string \| null>` | shell: `dialog.showOpenDialog`, MAIN process; the result is registered with the `open_vault` gate before it is returned (§0.60 E113) |
| 2 | `open_vault` | `openVault(path: string): Promise<VaultInfo>` | JSON; **shell-gated**: a path the user did not choose (picked, recent, opened this run, or `CAIRN_VAULT`) is `invalidPath` (§0.60 E113) |
| 3 | `current_vault` | `currentVault(): Promise<VaultState>` | JSON |
| 4 | `recent_vaults` | `recentVaults(): Promise<RecentVault[]>` | JSON |
| 5 | `rescan_all` | `rescanAll(): Promise<VaultInfo>` | JSON |
| 6 | `tree_snapshot` | `treeSnapshot(): Promise<ArrayBuffer>` | **raw out** |
| 7 | `set_sort` | `setSort(sort: SortMode \| number): Promise<number>` → new epoch | JSON |
| 8 | `read_note` | `readNote(path: VaultPath, claimOpen?: boolean): Promise<NoteRead>` | **raw out**, §2 frame; `claimOpen: false` reads without making the note the §1.4 open-note filter's subject; a non-`.md` path is `invalidPath` (§0.59 E112) |
| 9 | `write_note` | `writeNote(path, text, flags, baseMtimeMs: number \| null, create: boolean): Promise<WriteReceipt>` | **raw in**, typed args; a non-`.md` path is `invalidPath` (§0.59 E112) |
| 10 | `create_note` | `createNote(parent: VaultPath, name?: string, text?: string): Promise<CreateResult>` | JSON; with `text` the file never exists without it (§7.3 case 18) |
| 11 | `create_folder` | `createFolder(parent: VaultPath, name?: string): Promise<CreateResult>` | JSON |
| 12 | `rename_entry` | `renameEntry(path: VaultPath, newName: string): Promise<RenameResult>` | JSON |
| 13 | `delete_entry` | `deleteEntry(path: VaultPath, permanent: boolean): Promise<DeleteResult>` | JSON |
| 14 | `search_start` | `searchStart(query: string, generation: number, onMsg: (m: SearchMsg) => void): Promise<void>` | JSON + subscription |
| 15 | `search_expand` | `searchExpand(query: string, rel: VaultPath): Promise<Snippet[]>` | JSON; resolves through the scanned tree, so a note it does not hold expands to `[]`; a folder, a file that is not a note and a malformed path (`..`, a leading `/`) are `invalidPath` (§0.60 E113) |
| 16 | `search_cancel` | `searchCancel(generation: number): Promise<void>` | JSON |
| 17 | `save_ui_state` | `saveUiState(patch: UiPatch): Promise<void>` | JSON |
| 18 | `confirm_close` | `confirmClose(ok: boolean, reason?: string): Promise<void>` | JSON |
| 19 | **Removed** — `debug_mem`; the number stays taken | — | — |
| 20 | `reveal_in_os` | `revealInOs(path: VaultPath): Promise<void>` | JSON, **macOS-only permanently** (E59; §1.5 `io` elsewhere) |
| 21 | `forget_vault` | `forgetVault(root: string): Promise<void>` | JSON; `invalidPath` for the open vault (§0.30 E70) |
| 22 | `open_external` | `openExternal(url: string): Promise<void>` | **shell** (`shell.openExternal`), allowlist in the MAIN process (§0.38 E85); then only while the page holds a real click's or key press's activation, else `invalidPath` (§0.62 E115) |
| 23 | `copy_text` | `copyText(text: string): Promise<void>` | **shell** (main-process `clipboard`); no allowlist, a 4,096-char sanity cap (§0.46 E94) |
| 24 | `move_entry` | `moveEntry(path: VaultPath, destParent: VaultPath): Promise<RenameResult>` | JSON; drag-to-move |
| 25 | `secret_notes` | `secretNotes(): Promise<string[]>` | JSON; `[]` with no vault open, never an error; other commands run while it looks (§8.5) |
| 26 | `read_text` | `readText(): Promise<string>` | **shell** (main-process `clipboard`); the note/memoir context menu's Paste probe — the renderer is never granted `clipboard-read`, so `navigator.clipboard.readText()` rejects there; `''` when the clipboard has not answered within 1 s, and the menu then has no Paste |
| 27 | `copy_image` | `copyImage(dataUrl: string): Promise<void>` | **shell** (main-process `clipboard.write`); a base64 PNG or JPEG data URL, refused when it does not decode or is over 256 MiB (§0.54 E107) |
| 28 | `read_epub` | `readEpub(path: VaultPath): Promise<ArrayBuffer>` | **raw out**; an EPUB's bytes, no frame; 256 MiB cap, `.epub` paths only (§0.55 E108) |
| 29 | `import_epub` | `importEpub(parent: VaultPath): Promise<CreateResult \| null>` | **shell** (main-process file picker, then the core's `importEpub`); MOVES the chosen EPUB into `parent`, `null` on cancel (§0.55 E108) |
| 30 | `read_file` | `readFile(path: VaultPath, maxBytes: number): Promise<FileRead>` | **raw out**; the `CRF1` frame of any file that is not a note: magic u32, header length u32 (24), size u64, mtime_ms i64, then the first `max_bytes` bytes, clamped to 256 MiB (`0` is a stat); a note is `invalidPath`, a folder `notFound` (§0.59 E112) |

**There are no others.** `list_tree`, `set_expanded`, `reveal`, `tree_load`, `fs_create_note`,
`fs_create_folder`, `fs_rename`, `fs_delete`, `fs_reveal`, `vault_pick`, `vault_recents`,
`tree_set_sort` and `scan_vault` do not exist — including `fs_reveal`, whose *function* is
`reveal_in_os` under a different name.

**One more name reaches `cairn:invoke` and is not a command: `show_main_window`.** It is the
shell's window-show hook (`app-main.mjs`; `ipc.ts`'s `showMainWindow`, which `main.ts` calls once
at boot beside `emitFrontendReady`): no arguments, no vault data, no wire type, a no-op under
`CAIRN_HEADLESS`, and a caller without a shell swallows its failure. It stands outside the numbered
table and its count.

**`cairn:invoke` names a command only by an own string key of the shell's table** (§0.62 E115).
Anything else — an array such as `['open_external']`, which a plain property lookup coerces to the
key, or a prototype name — throws `unknown command`. The handler passes the IPC event to the command as a
second argument; only command 22 reads it.

**Command 20 is the restored "Reveal in Finder" affordance (X11).** It resolves the path through the
scanned tree exactly as `read_note` does (so §7.3 case 13's traversal guarantee is unchanged) and
spawns `/usr/bin/open -R`; a non-existent path is `notFound` before anything is spawned. Its only
caller is **§7.3 case 3's delete-failure dialog** — `entry-flows.ts`'s `[ Show in Finder ]` — which
is the one moment the affordance is worth having.

**Command 24 is Obsidian's file-explorer drop, transcribed** (user feature): a drop
moves via rename with `getAvailablePath` uniquification, so it never refuses on collision and the
returned `path` is the FINAL one (`Foo 1.md`), adopted and never recomputed. The core enforces
containment (a folder into itself or a descendant is `invalidPath`) and the already-there no-op.

**Command 25 lists a vault's secret-note paths** — files carrying `cairn-type: secrets` (user
feature) — for the tree's secret mark and the credentials viewer. Content search skips their bytes
(§4.1).

**Command 28 reads an EPUB whole** and **command 29 imports one** (§0.55 E108). There is
deliberately no create/write EPUB command and no `New EPUB` row: a book arrives by a filesystem
copy or the Import picker, and is mutated through command 12 (rename), 24 (move) and 13 (delete)
like any other file.

**Command 30 reads the head, or the whole, of an attachment** for the preview (§0.59 E112). It is
not the note frame and validates nothing; it opens with `O_NONBLOCK | O_NOFOLLOW` and refuses a
non-regular file on the open handle. Commands 8, 14 (its workers), 15, 25 (its head read) and 28
open a walked entry the same way, through `openRegular` (`core-ts/src/read.ts`): an entry swapped
for a symlink or a FIFO after the walk is `notFound` for 8, 28 and 30, a skipped file for 14, `[]`
for 15 and no secret mark for 25. `ipc.ts` clamps `maxBytes` to an integer in [0, 256 MiB] before
the call, because the core refuses a number that is negative or not whole (a larger one it cuts to
256 MiB), and gives it command 28's 120 s timeout rather than the 30 s default. A successful read claims
the core's open note; an open the page abandons re-sends its `lastNote` to take the claim back (§0.59
E112, `reassertOpenDocument`). While the journal is in front, the note behind it is read with
`claimOpen: false`, so that `Memoir.md` stays the open note.

Mutating commands (10–13, 24, 29) return `{ path, epoch }`-shaped results and **never** a blob; the
frontend follows with `tree_snapshot()`, which keeps every binary payload on one code path.

### 1.4 The event table

One namespace: **`nc://`**. `vault://`, `note://` and `tree:` are STRUCK everywhere. The core's open
note, below, is the one file the page shows: the note, book or attachment of the note tab, or `Memoir.md`
while the journal is in front. Beside it the core keeps the note that is in the editor, with the time of
the text the page has, for the look of §3.5.

| Event | Payload | When | Consumer |
|---|---|---|---|
| `nc://vault-opened` | `VaultInfo` | after any successful `open_vault`, including the startup one, and after a successful `rescan_all` | chrome, tree, search |
| `nc://tree-changed` | `{ epoch: number }` | one per watcher flush, ≥150 ms apart, ≤750 ms of accumulation; and one for each command that changes the tree (9 with `create: true`, 10–13, 24, 29), for `set_sort` and for `rescan_all`, before that command answers | tree, search |
| `nc://vault-lost` | `{ path: string }` | the vault root was deleted, renamed or unmounted, its disk does not answer, or the core's thread ended by itself (§8.5); in the last two cases it can also be a vault that was only being opened | chrome — §7.3 case 8 |
| `nc://watch-degraded` | `{ reason: "watch-limit" \| "watch-error", hint: string }` | at most once per watcher; the opening of a vault and each `rescan_all` start a new one | chrome — draws the `.watch-degraded` banner (§0.12 E14) |
| `nc://note-external-change` | `{ path, mtimeMs, size }` | only for the open note, and only when it is a note: content hits are `.md`-only and so is the check after a flood, so an open book or attachment never gets one (§0.59 E112) | editor |
| `nc://flush-and-close` | `{ deadlineMs: 2000 }` | a close/quit was intercepted; the frontend must flush | editor |
| `nc://flush-for-reload` | `{}` | **dev shell only:** a rebuilt bundle was detected; flush before the window reloads | editor / memoir / state |
| `reload-ready` | `{ ok: boolean, detail?: string }` | the page's answer to `nc://flush-for-reload` | `electron-shell/app-main.mjs` |
| `draft` | `{ kind: "note" \| "memoir", draft: Draft \| null }` | unsaved text, for main to hold in memory; `null` once it is safe (§0.64 E117). Never logged, `CAIRN_DIAG` included | `electron-shell/app-main.mjs` |
| `unsaved` | `{ kind: "note" \| "memoir", unsaved: boolean }` | at once when the note or the journal becomes unsaved or saved, for the close (§1.6) | `electron-shell/app-main.mjs` |
| `nc://window-state` | `{ maximized: boolean }` | the WM maximizes/unmaximizes, or the app toggles it | chrome (§0.5 E7) |
| `frontend-ready` | none | the page listens and its first frame is due: main shows the window, sends the first `nc://window-state`, and counts a crashed page as back (§0.64) | `electron-shell/app-main.mjs` |
| `window-control` | `{ action: "minimize" \| "toggle-maximize" \| "close" }` | a click on one of the three window buttons; any other action is ignored | `electron-shell/app-main.mjs` (§0.5 E7) |
| `geometry-report` | the probe result object | `--pixeltest` only | `electron-shell/harness/pixeltest.mjs` — §5.11 |

`nc://tree-changed` carries **the epoch and nothing else**. `dirs` and `total` are STRUCK: the
frontend rebuilds wholesale, so a changed-directory list has no consumer. `epoch` is a
monotonic whole number (it cannot reach 2^53) and is the **same counter** as
the blob header's `epoch` and every mutating command's returned `epoch`. There is exactly one such
counter in the process.

**`geometry-report`, `frontend-ready`, `window-control`, `reload-ready`, `draft` and `unsaved` are
deliberately outside the `nc://` namespace.** `nc://` is the bus from the core and the shell to the page;
these six go the other way, from the page to the shell, and none is a command. `geometry-report` exists
under a harness only.

Search never uses the global event bus; it uses the per-call subscription (§1.3 command 14).

### 1.5 Shared types — `src/ipc-types.ts` (normative, owner 02, must match the core exactly)

```ts
/** Vault-relative, '/'-separated, no leading slash. "" is the vault root. Notes keep ".md". */
export type VaultPath = string;

/** Wire value is the u8. The named members exist for readability only; sorting is pinned to
    file name A-Z in the UI (§0.12 E14) and the frontend only ever sends 0. */
export declare const enum SortMode { NameAsc = 0, NameDesc = 1, MtimeDesc = 2, MtimeAsc = 3 }

/* CASING: every type in this file is camelCase on the wire (§1.1). There is no snake_case field
   anywhere below. */

export interface VaultInfo {
  root: string;              // absolute, for the vault-switcher button. ALSO the state.json key (§7.6)
  name: string;              // final path component
  nNotes: number;            // markdown notes only; EPUBs and attachments are tree entries, not search files
  nDirs: number;
  sort: SortMode;            // 0..3
  epoch: number;             // matches the blob header
  lastNote: VaultPath | null;
  /** §7.6, Z2. The persisted expansion set for THIS vault, folders only, already truncated to
   *  2000 and already sanitised by the core. `[]` when nothing was persisted.
   *  THIS IS THE READ PATH for what `UiPatch.expanded` writes. */
  expanded: VaultPath[];
  /** §7.6, Z2. The persisted sidebar scroll offset for THIS vault. Finite and >= 0;
   *  `0` when nothing was persisted. THE READ PATH for what `UiPatch.scrollTop` writes. */
  scrollTop: number;
  /** §0.55 E108. Per-book reading positions, keyed by the vault-relative `.epub` path.
   *  Already sanitised by the core. THE READ PATH for what `UiPatch.bookmarks` writes. */
  bookmarks: Record<VaultPath, EpubBookmark>;
  watching: boolean;         // false => the watcher-degraded banner is drawn (§0.12 E14)
  truncated: boolean;        // the 50,000-node cap was hit (nodes only; depth is banner-only, §3.3)
  truncatedDepth: boolean;   // the 255-depth cap was hit — drives the second §3.3 banner
}

/** The first run is a distinct state, not a null VaultInfo. `none` renders the shell and nothing
 *  else (§0.44 E89 deleted the first-run panel); `loading` waits for `nc://vault-opened`. */
export type VaultState =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'open'; info: VaultInfo };

export interface RecentVault { root: string; name: string; exists: boolean }

export interface NoteRead { mtimeMs: number; flags: number; text: string }   // from decodeNote()
export interface WriteReceipt { mtimeMs: number; size: number }              // camelCase, X13
export interface CreateResult { path: VaultPath; epoch: number }
export interface RenameResult { path: VaultPath; epoch: number }
export interface DeleteResult { epoch: number }
/** §0.59 E112, command 30. `bytes` is a VIEW over the transported buffer. */
export interface FileRead { size: number; mtimeMs: number; bytes: Uint8Array }

/** §0.55 E108. One book's last position. `chapter` is the 0-based spine index,
 *  `href` the spine document's path inside the ZIP, `offset` the fraction through
 *  that chapter, `progress` the whole book's fraction. */
export interface EpubBookmark {
  chapter: number;
  href: string;
  offset: number;            // 0..1, clamped
  progress: number;          // 0..1, clamped
}

export interface UiPatch {
  win?: { w: number; h: number; x: number; y: number; max: boolean };
  /** §0.7 E9. The sidebar width in px, GLOBAL and not per-vault. Written on release of the
   *  resize drag. The core refuses a value outside [120, 4000] and drops one on load, so a
   *  hand-edited state.json cannot ship a 0px or a 90,000px sidebar. */
  sidebarW?: number;
  /** §0.56 E109. The reader's explanation band height in px, GLOBAL like `sidebarW`. Written on
   *  release of the band's grip and on each arrow-key step. The core refuses a value outside
   *  [140, 4000] and drops one on load. */
  explainH?: number;
  /** The note tab's document: a note, a book or an attachment (§0.59 E112). A present `null`
   *  CLEARS it; an absent field leaves it. */
  lastNote?: VaultPath | null;
  sort?: SortMode;
  expanded?: VaultPath[];    // folders only; capped at 2000, see §7.6
  scrollTop?: number;
  /** §0.55 E108. The whole per-vault map; last writer wins. `{}` clears it. */
  bookmarks?: Record<VaultPath, EpubBookmark>;
}

/* ── search ───────────────────────────────────────────────────────────────── */

export interface Snippet {
  line: number;              // 1-based
  text: string;              // EOL-trimmed, <= 262 chars
  ranges: [number, number][];// UTF-16 code units, ascending, non-overlapping
  col: number;               // UTF-16 column of the first match in the ORIGINAL line
  len: number;               // UTF-16 length of that match
}

export interface FileGroup {
  /** Index into `VaultSnapshot.files` (§4.2) — the FILES-ONLY index space, which is NOT the
   *  TreeBlob node index space (the blob also contains directories). Valid only for the
   *  `gen` it arrived on, and usable only as a DOM key. Anything that has to find the tree row
   *  for a result resolves it BY PATH (`rel`), never by this number. (X14) */
  id: number;
  rel: VaultPath;
  name: string;              // basename without ".md"
  nameRanges: [number, number][];
  snippets: Snippet[];       // <= 2 here; the rest via search_expand
  matchCount: number;
  more: boolean;
  rank: [number, number, number];
}

export type SearchMsg =
  | { kind: 'files';    gen: number; groups: FileGroup[] }
  | { kind: 'batch';    gen: number; groups: FileGroup[] }
  | { kind: 'complete'; gen: number; order: number[]; totalMatches: number; totalFiles: number;
      scanned: number; skipped: number; truncated: boolean; smartCase: boolean;
      cancelled: boolean; elapsedMs: number }
  | { kind: 'error';    gen: number; message: string };

/* ── errors ───────────────────────────────────────────────────────────────── */

export type VaultError =
  | { kind: 'noVault' }
  | { kind: 'notFound';         path: string }
  | { kind: 'alreadyExists';    path: string }
  | { kind: 'notADirectory';    path: string }
  | { kind: 'notUtf8';          path: string }
  | { kind: 'tooLarge';         path: string; bytes: number; limit: number }
  | { kind: 'invalidName';      name: string; reason: string }
  | { kind: 'invalidPath';      path: string; reason: string }
  | { kind: 'conflict';         path: string; diskMtimeMs: number }
  | { kind: 'trashUnavailable'; path: string; message: string }
  /** A delete that ended halfway: a full copy is in the Trash, and the original is still in the
   *  vault, a folder perhaps only in part. `message` says why. */
  | { kind: 'originalLeft';     path: string; message: string }
  | { kind: 'io';               path: string; code: number; message: string }
  | { kind: 'cancelled' };
```

The core makes them in **`core-ts/src/error.ts`**. A file-system error is never
returned raw: ENOENT is `notFound`, EEXIST is `alreadyExists`, and anything else is `io` with its
errno in `code`. **The frontend switches on `kind` and MUST NOT parse `message`**, which is
OS-localised. The core never raises `noVault` or `cancelled` (with no vault open a command that needs
one is `notFound`), and it ignores `UiPatch.win`, which nothing sends.

`SearchHit` and `SearchEvent` are STRUCK.

### 1.6 The flush-on-quit handshake (B11, B18, M55)

```
user hits ⌘Q / clicks the ✕
  ├ shell  win.on('close') and app.quit() both reach the core's beginClose; the close is prevented
  ├ core   arm the watchdog, send nc://flush-and-close { deadlineMs: 2000 }
  ├ JS     cancel both autosave timers; await flushNow("close")
  │          ├ resolved -> confirm_close(true)
  │          └ REJECTED -> confirm_close(false, "<VaultError.kind>") and show the modal
  ├ core   confirm_close(true), nothing being written  -> flush state.json, then close for real
  ├ core   confirm_close(true), a change still running -> wait for it, at most 15 s, then ask the page again
  ├ core   confirm_close(false) -> DISARM the watchdog, cancel the close, the window stays open
  └ core   watchdog: no answer, nothing written and no unsaved text known for 2000 ms, or 15 s in all
           -> flush state.json, close anyway
```

**The watchdog exists for a hung disk, not for a refused write.** A flush that *rejects* —
`conflict`, `io` with `EACCES`, `ENOSPC` — MUST cancel the close and surface a modal:

> **This note could not be saved.**
> `<one line naming the reason>`
> `[ Keep editing ]  [ Discard changes and quit ]`

`Keep editing` is the default and is focused on open. `Discard changes and quit` re-invokes
`confirm_close(true)`; it is a yes that nobody asked for, so the page is not asked again after it.
Only a flush that has not *returned at all* may fall through to the watchdog, and that path logs what
it is discarding. **The 2,000 ms count from the last change that began or ended**, because a slow save
is not a hung one; 15 s is the end in any case. **While the main process knows of unsaved text in a page
that is there, the 2,000 ms do not end the close.** It knows of it in three ways:

- it holds a copy (§0.64);
- the page has said so. `unsaved` with `{ kind, unsaved }` goes out at once when the note or the journal
  becomes unsaved or saved, where the copy of a large note can come seconds later;
- a key that types went to the page, and the page has said nothing since. A busy page has not looked at
  that key yet. Text from an input method that sends no key is not noticed in this way.

So a page that is only slow gets the 15 s, and a page that hangs with text unsaved is closed after 15 s. With
nothing typed, or with the page gone, the limit stays 2 s. **Time in which the app did not run counts
for neither limit**, so a computer that stood still does not throw the text away. **Only the newest
counts:** a later click on the ✕ or a later answer takes the place of the one before. **The last write of
`state.json` has 2 s, and on a disk that answers what is left of the 15 s.** When it took more than 2 s
and there is new text in the window by then, the page is asked once more, but not after *Discard changes
and quit*. Sequencing is fixed: **editor buffer first, `state.json` second.**

**A name that is still being typed in the sidebar is taken first**, as when the window loses the focus.

**The page looks twice.** What is typed while the last save runs is saved too: the note in up to 10
rounds, the journal in up to 4, and right before its yes the page looks at both again, three times in
all; then it refuses like a refused write. When everything is saved and a credential was typed and not
sent, it refuses once more and asks *"A credential is not saved."*, with the name of its note and the same
two buttons. A `SIGTERM` and a shutdown that the system announces take this same way, each time.

**When a program that owns the clipboard has still not answered command 26,** the app ends itself with
`SIGKILL` after the save, as for a held disk: an orderly exit would wait for that answer.

**On Linux the app holds logind's shutdown lock** (type `delay`), through `powerMonitor`, so the system
waits some seconds for this handshake. Electron asks for the lock only when `shutdown` is not the
first listener, so an empty `suspend` listener comes first. macOS has no such listener: a shutdown there
is a quit already, and one that was held back would switch off ⌘Q after *Keep editing* (read in
Electron's source, not tried).

**The measured facts behind that drawing** (E32, E33), all of them exercised by
`electron-shell/close-handshake.test.mjs` in four separate child processes: a rejecting flush is
run PAST the deadline (2,400 ms) and **nothing quits**; the deadline is a real TIMER (2,001 ms
measured, not just the constant); `state.json` is written by the flush on the way out, not by the
1,000 ms debounce; answering **disarms** the watchdog; and a confirmed quit **latches**, so the ✕
after it goes straight through instead of re-arming. A separate process per scenario is
load-bearing: the latch is process-wide, with no reset.

`close` is always `win.close()`, NEVER `win.destroy()` — `destroy()` would skip the handshake, and
the source-level assertion that no `destroy()` path exists stays as the cheap half of the test.

**Single-instance is Obsidian's own**, read rather than derived: `app.requestSingleInstanceLock()`,
and the process gives up if it does not get it. The hazard it closes is §7.6's — two instances on
one vault are two writers of one `state.json`, last-flush-wins. **A hermetic run gets its own
`userData`**, which is three things at once: the profile stops landing beside the real one,
`state.json` goes with it, and — the load-bearing one — **Electron keys the instance lock on
`userData`**, so the lock cannot make a test suite fail depending on whether the user has Cairn
open. The ✕ and `app.quit()` go through the same function: `electron-shell/window-control.test.mjs`
executes the first and `electron-shell/lifecycle.test.mjs` the second.

#### 1.6.1 The modal primitive — `src/modal.ts`, owner 01

**`src/modal.ts` is THE ONLY MODAL IN THE APP**, and that is a file-ownership rule rather than a
style opinion: `main.ts`'s table line is *"entry: boot sequence, wires modules, owns nothing else"*,
so the primitive lives here and *a second implementation cannot appear without appearing in
somebody's diff as a new file.* It has **nine call sites**, nearly all of them standing between a
user and something destructive:

| Caller | The question |
|---|---|
| §1.6 | `This note could not be saved.` — Keep editing / Discard changes and quit |
| §7.3 case 3 | the dirty-delete prompt (Cancel / Save and delete / Delete without saving) |
| §7.3 case 5/6 | the delete confirm, transcribed from Obsidian (Delete file) |
| §7.3 case 3/5/6 | the delete-failure report (Could not delete…) |
| secrets | the secret entry's delete confirm (Delete secret) |
| §7.3 case 7 | `The other version could not be kept.` (Cancel / Overwrite it), for the note and for the journal |
| §0.55 E108 | `EPUB import failed`, with one OK button |
| editor | `This picture is too big for the note.`, with one OK button |
| §0.64 E117 | unsaved text that could not be put back after a crash (Copy the text / Discard it) |

```ts
// src/modal.ts — owner 01.
export interface ModalButton {
  id: string                 // returned by openModal(); stable, not the label
  label: string
  destructive?: boolean      // renders in --text-error; never the default
  cta?: boolean              // with destructive: the SOLID red fill (Obsidian mod-cta)
}

export interface ModalSpec {
  title: string
  detail: string | string[]  // one paragraph, or several
  warnings?: string[]        // amber rows
  buttons: ModalButton[]     // rendered left to right, 2 or 3
  defaultId: string          // MUST match one button's id; focused on open; what Escape picks
  focusId?: string           // if set, THIS button takes focus instead (see the fork below)
}

/** Resolves with the picked button's id. Never rejects. */
export function openModal(spec: ModalSpec): Promise<string>
```

**Normative behaviour.** All eight are requirements, and the last two exist only because this
dialog stands between a user and their unsaved text:

1. **The default is focused on open and Escape picks it** — with one measured FORK: the delete
   confirm passes `focusId` so the ACCEPT button takes focus, which is what Obsidian does. Every
   guard around it is kept: `defaultId` stays the SAFE button (Escape, the no-stack refusal
   answer), the Trash is recoverable, and each file of a multi-delete is confirmed on its own. A
   caller that passes no `focusId` gets the plain behaviour.
2. **A click on the backdrop does nothing.** A stray click must not answer a data-loss question.
3. Focus is restored to the previously focused element when the dialog closes.
4. `role="dialog"`, `aria-modal="true"`, and Tab cycles within the dialog while it is open.
5. **One modal at a time.** A call made while one is open is refused: the returned promise resolves
   with the REFUSED call's own `defaultId`, never the open dialog's, and it logs. Two stacked data-loss
   prompts is a bug, never a state to render.
6. **No element in the dialog may declare `overflow: auto | scroll | overlay`** (§5.12.4.3). The
   detail text wraps; it never scrolls. That is why the box has a `max-width` and no `max-height`.
7. It is built from `createElement` / `textContent` with inline `style`. **Never `innerHTML`** — the
   detail carries user-controlled note names, and `<img src=x onerror=…>.md` is a legal filename.
8. It consumes only `tokens.css` custom properties and adds no rule to any owner's sheet. Sizes and
   colours are tokens (plus a handful of `[S]` literals transcribed from Obsidian's own sheet for
   things Cairn has no token for, each cited where it stands).

## 2. The note read/write byte framing (B2)

This is the vault-corruption path. Critic B2 is **confirmed and quantified**: with a bare 16-byte
header decoded from offset 0, `new TextDecoder('utf-8', {fatal:true})` silently accepts **3.581%**
of realistic 2020–2030 mtimes (7,162 of 200,000), and the default non-fatal `TextDecoder` accepts
**100%** of them. The demonstrated consequence is a file that grows by exactly 16 bytes of binary
garbage at its head, on every save, forever.

The header cannot simply be dropped — the read path returns one body and a second JSON call would
open a TOCTOU window — so the fix is to make the header **self-describing**, which is free: measured
identical to a bare header at every payload size.

### 2.1 The frame

| Offset | Type | Field |
|---:|---|---|
| 0 | `u32` LE | `magic` = `0x4E4F5445` (`"NOTE"`) |
| 4 | `u32` LE | `version` = `1` |
| 8 | `i64` LE | `mtime_ms` |
| 16 | `u32` LE | `size` — byte length of the content that follows |
| 20 | `u32` LE | `flags` — bit 0 = source had CRLF, bit 1 = source had a UTF-8 BOM |
| 24 | `u8[size]` | UTF-8 content, LF-normalised, BOM stripped |

### 2.2 The two files, printed adjacent so they cannot drift

**These are the only two places this layout exists.**

```ts
// core-ts/src/note-frame.ts  — THE ONLY PLACE THIS LAYOUT EXISTS IN THE CORE
const NOTE_MAGIC = 0x4e4f_5445 // "NOTE"
const NOTE_VERSION = 1
export const NOTE_HEADER = 24
export const FLAG_CRLF = 1
export const FLAG_BOM = 2

export function encodeNote(mtimeMs: number, flags: number, content: Uint8Array): Uint8Array // §2.1, in order

/** Inverse of the read normalisation. Applied by the CORE, never by the page (M51): the BOM goes
 *  back when FLAG_BOM is set, and every LF becomes CRLF when FLAG_CRLF is. */
export function denormalise(text: Uint8Array, flags: number): Uint8Array
```

```js
// src/note_frame.js  — THE ONLY PLACE THIS LAYOUT EXISTS IN THE PAGE
export const NOTE_MAGIC = 0x4E4F5445, NOTE_VERSION = 1, NOTE_HEADER = 24;
export const FLAG_CRLF = 1, FLAG_BOM = 2;

export function decodeNote(buf) {
  if (!(buf instanceof ArrayBuffer)) throw new Error('read_note did not return an ArrayBuffer …');
  if (buf.byteLength < NOTE_HEADER) throw new Error('note frame too short: ' + buf.byteLength);
  const dv = new DataView(buf);
  const magic = dv.getUint32(0, true);
  if (magic !== NOTE_MAGIC) throw new Error('note frame magic 0x' + magic.toString(16) + ' != 0x4e4f5445');
  const version = dv.getUint32(4, true);
  if (version !== NOTE_VERSION) throw new Error('note frame version ' + version);
  const size = dv.getUint32(16, true);
  if (buf.byteLength !== NOTE_HEADER + size)
    throw new Error('note frame size ' + size + ' != body ' + (buf.byteLength - NOTE_HEADER));
  return {
    mtimeMs: Number(dv.getBigInt64(8, true)),
    flags:   dv.getUint32(20, true),
    text:    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
               .decode(new Uint8Array(buf, NOTE_HEADER, size)),
  };
}
```

Four guards, each converting one class of drift into an immediate throw: transport degradation,
wrong offset, version skew, truncation. `new Uint8Array(buf, 24, size)` is a **view** — the decode
stays zero-copy, which is why the header costs nothing.

**The `instanceof ArrayBuffer` guard is not optional.** It is the only thing standing between a
degraded transport and a silently 4×-slower editor: if the payload ever arrives as a JS `Array` of
numbers, `new Uint8Array(thatArray)` *works*.

### 2.3 `write_note` — the exact call

```ts
// src/ipc.ts
export function writeNote(
  path: VaultPath, text: string, flags: number,
  baseMtimeMs: number | null, create: boolean
): Promise<WriteReceipt> {
  return call<WriteReceipt>('write_note', {
    path,
    text: new TextEncoder().encode(text),
    flags,                                        // echoed verbatim from decodeNote()
    baseMtimeMs,                                  // missing is refused, never "overwrite"
    create,                                       // B17 — autosave ALWAYS sends false
  })
}
```

**`baseMtimeMs: null` means force-overwrite; `create` is `true` in EXACTLY ONE PLACE in the whole
app**, the `[ Save as… ]` button on §7.3 case 5's bar. `write_note` NEVER CREATES on its own (§7.1
rule 1). `eol: "lf" | "crlf"` is STRUCK: it cannot represent a BOM, and the round trip below is
byte-exact only because `flags` carries one.

### 2.4 The round-trip invariant (normative)

> **Bytes read from a file whose line endings are UNIFORM, and written back unmodified, MUST be
> byte-identical, BOM and CRLF included.** No save may add, remove or rewrite a byte the user did
> not type. **A file that mixes bare `\n` with `\r\n` is the one exception, is unified on CRLF by
> the first save, and is specified in §2.4.1.**

The core owns both halves. `read_note` strips the BOM and rewrites `\r\n` → `\n`, recording both in
`flags`; `write_note` calls `denormalise(text, flags)` before the atomic write. The frontend never
touches EOLs and never sees a BOM.

Verified end to end across seven cases — LF, CRLF, BOM+LF, BOM+CRLF, BOM+CRLF+CJK+emoji, 200 KiB
CJK, 1 MiB ASCII — all **byte-exact**, with no BOM and no CR leaking into the editor text, and
re-verified since with BOM-only, empty, no-trailing-newline, lone-CR and multi-byte UTF-8 files
("reading and saving with no edit is byte-identical" in `core-ts/tests/dataloss.test.ts`).

**Tests that prove it** (all mandatory, `core-ts/tests/` + `tests/frontend/`):

| # | Test | Assertion |
|---|---|---|
| T2.1 | Read then save with **no edit**, for each of the seven cases above | the file's bytes are identical, `cmp` exits 0 |
| T2.2 | Feed `decodeNote` a bare-bytes buffer | throws `magic 0x… != 0x4e4f5445` |
| T2.3 | Feed `decodeNote` a JS `Array` of numbers | throws `did not return an ArrayBuffer` |
| T2.4 | Feed `decodeNote` a frame whose `size` disagrees with the body | throws |
| T2.5 | 200,000 realistic mtimes through `encodeNote` → `decodeNote` | 0 silent acceptances of a wrong offset |
| T2.6 | Non-UTF-8 note | `notUtf8`, and the file is byte-identical afterwards |
| T2.7 | The mixed-EOL note of §2.4.1, read then saved | exactly the bytes §2.4.1 prints; idempotent on a second round trip; no `\r` deleted; and an unedited open performs **zero** writes |

#### 2.4.1 Mixed line endings — unify on CRLF (Z3)

**Measured**, and this is the whole defect:

```
on disk   b"crlf\r\nbare\nboth\r\n\nend"          21 bytes
read back b"crlf\r\nbare\r\nboth\r\n\r\nend"    23 bytes   (+1 per previously-bare \n)
```

`normalise` sets `FLAG_CRLF` if the file contains **any** `\r\n`; `denormalise` then writes
**every** line ending as `\r\n`. Any vault touched by both a Windows and a Unix editor has such
files, and the user sees `git` report every line changed after editing one word.

**Ruling: unify on CRLF; do not attempt byte-exact preservation.** Preserving a mixed file
byte-exactly means knowing, for every line ending in the *saved* text, whether it was originally
bare — after an edit there is no such fact, so the scheme is not harder, it is undefined. The only
well-defined alternative (keep the `\r`s in the buffer) is strictly worse: CodeMirror takes `\r\n`, a
lone `\r` and `\n` for the same line ending and gives back `\n`, so the next save would **delete every
one of them**, turning the file uniformly LF
— a larger unrequested change, in the direction of losing bytes. Unification adds one byte per
previously-bare `\n`, deletes nothing, and is idempotent.

**What keeps this honest, and it is normative: Cairn never writes a note whose buffer is not
dirty.** Merely *opening* a mixed-EOL note must never rewrite it. Unification therefore only ever
happens to a file the user has already edited — the difference between "the app reformatted my
vault" and "my editor normalised the file I was editing". This is a limitation, and it is recorded
here; `write_note` emits no warning and shows no bar.

**Test (mandatory), T2.7:** "mixed line endings are unified on CRLF by the first save, and stay
so" (`dataloss.test.ts`) — the exact byte strings above; a second round trip is
byte-identical; **no `\r\n` on the disk is ever absent afterwards**. That a note which is opened but
never edited is **not written at all** is the page's half: "onFlushAndClose returns {ok:true} for a clean
buffer, writing nothing" (`tests/frontend/editor.test.mjs`).

**A lone `\r` is a line ending in the editor**, as in Obsidian, so the first save of such a note writes
the note's own line ending there (`note-frame-edges.test.mjs`). The core alone keeps it.

## 3. The tree transport (B1, B19, M49, M38)

### 3.1 Ruling

**One design: `TreeBlob v1`, the whole tree, once, as raw bytes.**

It is the design the virtualiser can consume without a rewrite: one `ArrayBuffer`, adopted with
typed-array views, no per-node allocation, no payload on the wire on a scroll tick. A JSON page
puts a payload on the wire on every tick, and columnar chunks over a channel buy a progressive
paint the tree does not need — the tree paints long before first paint.

### 3.2 `TreeBlob v1` — the layout

Little-endian throughout. Nodes are emitted in **preorder DFS, already sorted by the active
`SortMode`, excluding the vault root**.

> **Invariant P.** A node at index `i` owns the contiguous range `[i+1, i+subtree[i]]`. Its parent
> always has a lower index. A folder's parent is always a folder.

Invariant P is what makes flattening O(visible), "collapse a folder" a single integer add, and the
expanded-state restore pass touch only folders. Every consumer may rely on it.

```
off        size        field
  0        u32         magic       0x3142544E   ("NTB1" LE)
  4        u32         version     1
  8        u32         node_count  N
 12        u32         names_len   M            (bytes)
 16        u32         sort_order  0..3         (echo of the active SortMode)
 20        u32         flags       bit0 = TRUNCATED_NODES, bit1 = TRUNCATED_DEPTH
 24        u64         epoch                    (the one process-wide counter, §1.4)
 32        u32[N]      subtree     descendant count, excluding self
 32+4N     i32[N]      parent      index of parent, -1 for a top-level node
 32+8N     u32[N+1]    name_off    byte offsets into `names`; name_off[N] == M
 32+12N+4  u8[N]       depth       0 = top level; hard cap 255
 32+13N+4  u8[N]       kind        bit0 = is_directory; bits 1..2 = note extension case;
                                  bit3 = an EPUB book; bits 4..7 = book extension case
                                  (zero for notes and folders); exactly 0x80 = an
                                  attachment (§0.59 E112)
 32+14N+4  u8[M]       names       concatenated UTF-8 DISPLAY names, no separators
```

`total = 36 + 14N + M`. Measured: **191,975 B** at N=5,620, M=113,259.

`names` holds **display** names: a note's trailing `.md` and a book's trailing `.epub` are
stripped by the core; a folder's and an attachment's names are untouched. The real filename is
`display` plus the extension in its on-disk case for notes and books, and `display` for folders and
attachments. A note's case is `kind` bits 1..2; a book's is bits 4..7, one bit per letter of `.epub`
(`E/P/U/B`).

**Decode order:** bit 0 → folder; else bit 3 → book (bits 4..7 its case); else `kind == 0x80` →
attachment; else a note (bits 1..2 its case, bits 3..7 zero — `0x10`, `0x90`, `0xC0`, `0x80|M` and
the like stay "reserved bit" corruption, and `0x81` "marks a folder as a file"). There is no
version bump, on E108's precedent.

**`subtree[i]` says how many entries lie below a folder, but the CHEVRON is not keyed off it: EVERY folder
draws a chevron, empty or not** (§0.17 E19 — Obsidian's `setCollapsible(true)` is unconditional, and
M61 is struck).

The frontend adopts the blob with typed-array **views** — no copy, no parse, no per-node allocation
— and MUST validate `magic` and `version` before creating any view.

### 3.3 Caps (M38)

| Cap | Value | Signal | Behaviour |
|---|---|---|---|
| nodes | **50,000** | header `flags` bit 0 | the walk stops descending; the UI shows one line above the tree: `This vault is very large; only the first 50,000 items are shown.` |
| depth | **255** | header `flags` bit 1 | the subtree is not descended into; the UI shows `Some folders are nested too deeply to display.` |

Both caps live in `core-ts/src/scan.ts`. Every node counts toward the 50,000 — folders, notes, books
and attachments alike (§0.59 E112, accepted) — so a vault with many attachments reaches the cap
sooner, and what the walk would have reached after the cut, notes included, is not shown. Depth
truncation gets its own bit; overloading `nc://watch-degraded` for it is STRUCK. Both bits are
surfaced on `VaultInfo` as `truncated` and `truncatedDepth` (§1.5) so the banner's owner can read
them without parsing the blob.

**The banners have an owner and a geometry (X9).** Owner **01**, in `src/chrome.ts` / `chrome.css`,
as SIBLINGS of the live scroller inside the sidebar — never inside it, so they do not scroll away
and do not enter the tree's coordinate system.

- One cap banner: box `y 40..63`, **height 24px** (`box-sizing: border-box`, 1px
  `--bg-modifier-border` bottom rule), full sidebar width, `--bg-secondary`, `--fs-ui-smaller` in
  `--text-faint`, `padding: 0 12px`, single line, `text-overflow: ellipsis`, no icon, no dismiss
  control. Both caps can be present at once, stacked in that order, for 48px.
- The live scroller — `.tree-scroller` or `.search-scroller` — starts immediately below and is
  **881 − 24·(banners shown)** tall: **881 with none, 857 with one, 833 with both.** The vault bar
  does not move. §0.12 E14 adds a THIRD banner in this slot — §7.3 case 16's 48px
  `.watch-degraded` — ABOVE the cap banners and BELOW `.vault-lost`: `gone > stale > truncated`.
- **The row pool is sized from the scroller's LIVE `clientHeight`, never from the constant 881.**
  A banner appearing or disappearing is an ordinary resize. The formula is
  **`ceil(clientHeight / --row-h) + 2·OVERSCAN + 1` with `OVERSCAN = 8`** (a named constant in
  `tree.ts`), which is 50 rows at 881px, 49 at 857, 48 at 833. (`--row-h` is itself a MEASURED value
  re-seated at runtime by `chrome.ts`'s `applyRowH`, §0.22 E44.)
- **The banners belong to the sidebar, not to the tree.** The search panel REPLACES the tree, so
  the two views share a box and the banners stay visible in both: `VaultSnapshot` (§4.2) is built
  from the same capped walk, so results are truncated by the same cap, and hiding the warning on
  the view where the user is *hunting for a missing note* is the worst possible moment to hide it.
  Toggling views never reflows the sidebar.
- The geometry gate (§5.11) runs on a fixture that trips **neither** cap and whose watcher is
  healthy: it asserts the 881px band and that **zero** `.cap-banner` AND **zero** `.watch-degraded`
  elements exist. A capped vault is not a gate configuration.

### 3.4 Where expansion state lives

**Expansion is frontend-owned: a `Set<string>` of vault-relative folder paths, persisted per vault
in `state.json` (§7.6).** The core carries no expansion; `set_expanded` and `reveal` do not exist.

The key is the **vault-relative path**, which is stable across rescans, restarts, a `git checkout`
and a node's changing index. A folder **created** externally has never been expanded by the user, so
opening it collapsed is correct; a folder **deleted and recreated** externally restores the user's
expansion because the path survived even though the node did not. Dead entries are **not pruned on
every refresh** — only after a successful full scan at `open_vault` / `rescan_all`, where any entry
that no longer resolves to a directory in the fresh blob is dropped. In-app folder renames re-key
their own prefix, so the common case never produces a dead entry.

`reveal` is three lines of frontend: add every ancestor of the target path to the `Set`, re-flatten,
return the visible index. No IPC.

### 3.5 Refresh, echo suppression and self-inflicted events (M26, M39)

```js
listen('nc://tree-changed', async () => {              // whatever the epoch: the last answer is the newest tree
  const blob = await treeSnapshot();
  const st = treeEl.scrollTop;
  adopt(blob); restore(); flatten();
  treeEl.scrollTop = Math.min(st, Math.max(0, visibleCount * rowH - treeEl.clientHeight));
  repaintRange(curFirst, curLast);
});
```

**Full rebuild, always. No deltas.** A warm rescan is milliseconds and the frontend side is <3 ms;
delta application against a virtualised list is where tree bugs live.

**Echo suppression is by exact fingerprint, never by a time window** (M26). spec-04's "500 ms TTL
touched-paths set" is STRUCK: 500 ms is simultaneously too long (it swallows a genuine external
edit made in that window) and too short (a busy machine delivers later).

```ts
// core-ts/src/self-writes.ts
interface SelfWrite { abs: string; left: { mtimeNs: bigint; size: bigint } | undefined; deadline: number }
```

Recorded from the metadata of **what we made ourselves**: a save, a rename and a move read it just
BEFORE their rename, so that what another program writes right after is not taken for ours; a create, and
an import from another disk, read it afterwards. Capped at 64 entries, matched exactly on
`(abs, mtime_ns, len)`. **An entry stays after a match**, because one save raises several events, all
with the same fingerprint. **Only the version that is on the disk is ours.** When a path is seen in
another state than an entry says, that entry goes: a note moved out of the vault and back, or an
older save that a backup or a sync client brings back, has its old time and size, and would pass for
our own save.
`deadline` (now + 5 s) is garbage collection only, and only for an entry the disk has moved on from;
it is **never** the reason an event is dropped. Per-operation rules, all normative:

| Operation | Fingerprint(s) recorded |
|---|---|
| `write_note` | `(abs, post_mtime_ns, post_len)` |
| `create_note` / `create_folder` | `(abs, post_mtime_ns, post_len)`; a folder's `len` is whatever `lstat` reports |
| `delete_entry` | `(abs, gone)`; matches only when the path no longer exists |
| `rename_entry` | **two** entries — `(old_abs, gone)` with the delete rule, **and** `(new_abs, post_mtime_ns, post_len)` |
| `move_entry` | the same two-entry rule as `rename_entry` (a cross-directory rename) |
| `import_epub` | the same two entries, for the source and for the book in the vault |

The watcher's unit of repair is the **whole tree**, never a file: rename events are the least reliable
part of every notification API. Every flush walks the vault again, about 20 ms for 5,000 notes on the
core's own thread, and that is correct for every event kind including ones nobody has seen.

**The open note is also looked at without an event.** After every flush that does not name it, and once
more 400 ms after a rename or a move, the core compares it with the disk, because what another program
writes just before a moved folder is watched again raises no event. That second look does not ask
whether the change is our own: the fingerprint of a move holds what was written just before it. One
change is announced once.
`lastNote` in `save_ui_state` makes a note the open one only when it is a file in the tree: the page says
it a second late, and the note may have another path by then.

**A node's mtime is updated on every content hit, unconditionally** (M69). Updating it only when the
sort is time-based is STRUCK: the stat is already being done for the fingerprint check, so it is
free, and without it switching to "Modified (new to old)" after a day of external editing orders the
tree by walk-time mtimes.

### 3.6 What the tree contains

Directories and every regular file (§0.59 E112): notes (`.md`), books (`.epub`, both ASCII
case-insensitive, stem required) and attachments (everything else). Excluded by the scanner: any
name starting `.` (covers `.obsidian`, `.git`, `.trash`, `.DS_Store`, and our own temp files),
symlinks (not followed, not shown), FIFOs, sockets and devices, and non-UTF-8 names. Empty folders
**are** shown.

**The filter is a ruling, not a transcription.** Admitting every regular file is Obsidian with
"Show all file types" ON (`showUnsupportedFiles`) — `[C]`, Obsidian's default is off (§0.59 E112).
It replaces the old notes-and-books filter, which was the deliberate divergence here. **Four
recorded additions:** **vault-root `Memoir.md` is hidden from the sidebar** (the fixed Memoir tab's
note — `notes/Memoir.md` is an ordinary note); **secret files carry a tree mark** (`is-secret`,
resolved from the `cairn-type: secrets` frontmatter, command 25); **EPUB books are tree entries**
with their own `is-book` mark, command 28 read path and reader (§0.55 E108); and **attachments are
tree entries** with an extension tag, their own `is-attachment` mark, command 30 and a preview
(§0.59 E112). Books and attachments are excluded from `VaultSnapshot.files` (§4.2), so vault-wide
search remains markdown-only. Every node counts toward §3.3's 50,000-node cap.

## 4. The search engine (B4, B20, B5, M47, M48)

### 4.1 Ruling: the engine is the core's own

The engine reads the notes line by line and matches with its own regular expressions
(`core-ts/src/regex*.ts`), whose time grows with the text and never with what a pattern could try.
JavaScript's own engine backtracks, so one pattern could stop a search for ever. The syntax and the
smart case are ripgrep's. It must express multi-word AND, smart case, and **case-insensitivity for
non-ASCII letters**: for a notes app used in any non-English language, the lack of the last is a
product defect, not a limitation. What it costs is §6.5's G4.

Two amendments, both normative:

1. **Threads: 4, not 8, and none for ever** (M40). 8 threads regressed **31%** against 4 on an
   8-core machine. The four are started 1 s after a vault is opened, or by a search that comes
   sooner. 30 s after the last search a new thread takes the place of each one that has worked:
   starting them takes about 65 ms in Electron's node, more than a search, so not once per query; and
   lines of the notes stay in the memory of a thread, so not for the whole session. **The bytes of a
   note are wiped as soon as it has been looked at**, and a credentials note is known by its bytes,
   before any of it becomes a string (one exception: KNOWN-ISSUES X-22). One more thread opens a
   result, so that this never waits for a search; the same 30 s hold for it. A search that is over
   stops its threads; one that has not stopped after 500 ms waits for a disk, and is left behind. The
   next search does not wait for it. A save of a note that is there does, until 5 s after the end of that
   search: no program may start meanwhile, and without `cp` the note would lose its tags and rights.
2. **A pattern has a size limit, and so has what is remembered about it.** A query over 65,536
   characters, or a pattern that compiles to more than 32,768 steps, is refused with an error. A thread
   remembers at most 262,144 table cells for one pattern and then starts again. So an odd pattern is
   refused or slow, and never takes the memory or the core's thread.

The engine has no dependency. Its tables of Unicode properties come from the JavaScript engine
itself, so the Unicode version is V8's.

**Content search skips secret notes' bytes**: a `cairn-type: secrets` file is listed by name but its
content is not scanned.

### 4.2 The vault-path seam — `VaultSnapshot`, lazily built (B5, M48)

Neither extreme is right: rebuilding the snapshot on **every** mutation pays for every path in the
vault on a 150 ms watcher debounce, for a feature that may never be used in a session, and having
**no** paths ever forces search to reconstruct 5,000 of them on every query.

**Ruling: publish a `VaultSnapshot` that is built lazily on first request, cached, and
invalidated by the epoch.**

```ts
// core-ts/src/tree.ts — the seam. Owner: 02. `Vault.snapshot()` (vault.ts) builds and keeps it.
export interface VaultSnapshot {
  root: string        // absolute, no trailing separator
  /** Every .md in the vault, in the SAME preorder DFS traversal the blob is emitted from, with
   *  directories OMITTED. This is a FILES-ONLY index space and it is NOT the blob's node index
   *  space: the blob contains directories, this does not, so index i here and node i there are
   *  different objects. Nothing may convert between them by arithmetic. (X14) */
  files: NoteEntry[]
  epoch: number       // the epoch this snapshot was built from
}

export interface NoteEntry {
  rel: string         // vault-relative, '/'-separated, always ends ".md" in some case
  mtimeMs: number
}
```

**Lifetime rule, normative:** a snapshot is IMMUTABLE; a mutation does NOT rebuild it and does NOT
invalidate it eagerly — it only bumps `epoch`; the next call whose `epoch` differs makes a new one,
and the old one stays as it was for the search that holds it, so an in-flight search's paths can
never change under it. Cost at rest if search was never used: ZERO. Dropped with the vault on switch.

Consequences, all normative:

- **`files` holds notes only.** Books (§0.55 E108) and attachments (§0.59 E112) are tree nodes but
  are skipped by name (`isMd`, the same rule as command 8), so neither filename nor content
  search ever sees one.
- "Paths are reconstructed, never stored" **stands at rest** and for every non-search code path.
- **A search job keeps the snapshot it started with for its whole life.** Files deleted mid-scan surface
  as `skipped += 1`, never as an error; files created mid-scan appear on the next search.
- **`FileGroup.id` is an index into `files`** — a files-only space, meaningless outside the snapshot
  it came from (§1.5). The frontend uses it as a DOM key and for `search_expand`'s bookkeeping only;
  "show this result in the tree" resolves `FileGroup.rel` against the blob **by path**, exactly as
  expansion does (§3.4). Adding an offset to a `FileGroup.id` to reach a tree node is wrong by
  however many directories precede it.

### 4.3 Vault switch ordering (M30)

Fixed, and the order is load-bearing on both sides.

**Frontend, before anything is torn down:**

```
1. await flushNow("switch")     -> on REJECT, ABORT the switch and show the error. Never discard.
2. persist state.json for the OUTGOING vault (expanded set, last note, scroll)
3. view.setState(EditorState.create({ doc: '', extensions }))   <- NOT view.destroy()  (M70)
4. searchCancel(gen); clear the panel
5. drop the blob, the views, the ui/visible arrays, the name cache
6. invoke open_vault(newRoot)
```

Step 3 is normative: **there is exactly one `EditorView` for the process lifetime.** `setState`
drops the rope, the history and the block index just as effectively, and §5.3's numbers assume a
single view. Destroying the editor before the flush is STRUCK.

**Core, inside `open_vault`:**

```
1. write state.json if it is waiting         what the page just said about the old vault
2. resolve the new root                      not there -> an error, and the old vault STAYS OPEN
3. leave the old vault                       no vault, no open note, no fingerprints; cancelAll();
                                             close its watcher
4. walk the new vault, start its watcher     currentVault() answers "loading" meanwhile
5. make it the last vault in state.json; send nc://vault-opened
```

**The search generation has exactly one writer (X15).** Normative:

- **The frontend owns the number.** `generation` is a frontend-side counter starting at 1
  **per process**, incremented on every `search_start`, never reused, and passed back verbatim to
  `search_cancel`. The core never invents, bumps or reorders it; it stores the newest value it has
  been given and echoes it on every `SearchMsg`.
- The frontend **discards any `SearchMsg` whose `gen` is not the generation of its current query.**
  This is the only staleness test that exists.
- **A vault switch does not touch the counter.** It cancels every in-flight search through
  `cancelAll()` — generation-independent, so it cannot collide with a number the frontend
  is about to issue. A cancelled job's last message is `{kind:'complete', cancelled:true}` on its
  own generation, which the frontend drops on the rule above.
- A counter owned by the core is STRUCK; the core's field is the last-seen-generation record
  described here.

Step 3 asks nothing of the old vault's disk, which may be dead. It comes before step 4 as a whole, so
no event, save or result of the old vault can reach the new one. There is no lock: one thread runs one
command at a time (§8.5), so no command ever sees half a switch.

### 4.4 Search policy (M29, M64)

| Rule | Verdict |
|---|---|
| "one per keystroke-debounce (250 ms), ≤ 50 results" | **STRUCK.** Normative: filenames at **0 ms** (they touch no disk), content at **90 ms**, `MAX_FILES = 200` groups, `MAX_TOTAL_MATCHES = 1,000`. |
| "results carry no content — return triples" | **STRUCK.** Normative: ≤2 snippets inline per group, the rest via `search_expand`. **All offsets are UTF-16 code units**, which is an acceptance criterion, not a preference. |
| "search postings 2 MB — a cap to design within" | **STRUCK.** There are no postings and no index. |
| "a filename/heading index in RAM plus a streaming content scan" | **STRUCK.** No index at all: measured, an index costs 13.6–46.3 MB and 190–500 ms of build. |
| a DOM gate of "≤ 400 nodes" for `idle` only | Per-scenario ceilings: **idle ≤ 400, search ≤ 800**. |

**Batching:** flush every **16 ms**, ≤8 groups or ≤6,000 serialised bytes per message, whichever
comes first, snippets truncated to 2. With `MAX_FILES = 200` the whole result set costs ~25
messages. `complete` carries `order`, a list of group ids, and the frontend applies it with **one** DOM
reorder — do not build an insertion-sorted live list.

### 4.5 Search constants (normative)

The core's constants are in `search.ts`, `search-job.ts`, `search-file.ts` and `query.ts`
(`core-ts/src/`), and two of the pattern engine in the files named beside them. `search.test.ts`
compares all but `MAX_LENGTH`, `MAX_STEPS` and `MAX_SIZE` with this list. The two `RERUN_` ones are the
page's (`src/search.ts`). There is no constant for the filenames' 0 ms: nothing waits.

```ts
SEARCH_THREADS          = 4        // §4.1: replaced 30 s after the last search
MAX_TOKENS              = 8
MAX_FILES               = 200
MAX_TOTAL_MATCHES       = 1000
MAX_FILENAME_HITS       = 20
MAX_SNIPPETS_PER_FILE   = 8
MAX_SNIPPETS_IPC        = 2
MAX_RANGES_PER_LINE     = 8
SNIPPET_WINDOW_CHARS    = 260
CHUNK                   = 32
MAX_LINE_BYTES          = 1 << 16  // a note with a line this long is skipped
MAX_LENGTH              = 1 << 16  // of a query
MAX_STEPS               = 1 << 15  // of a compiled pattern (regex-program.ts)
MAX_SIZE                = 1 << 18  // cells of the table of a pattern (regex-table.ts)
BATCH_FLUSH_MS          = 16
BATCH_MAX_GROUPS        = 8
BATCH_MAX_BYTES         = 6000
MIN_CONTENT_QUERY_CHARS = 2
CONTENT_DEBOUNCE_MS     = 90
MAX_SCAN_BYTES          = 8 * 1024 * 1024  // == MAX_NOTE_BYTES; larger => name-only
RERUN_QUIET_MS          = 400      // after watcher quiet, silently re-run
RERUN_MIN_INTERVAL_MS   = 2000
```

The search panel **replaces** the file tree in the sidebar; the two do not stack. **`Mod-Shift-F`
is the only route in** (§0.6 E8 deleted the title-bar button). Row metrics are inherited from §5.2's
tree tokens by reference — the panel MUST consume `--tx0`, `--cx0`, `--gx0`, `--chev-w`,
`--row-indent`, `--row-h` and `--tree-fs`, never restate them, so the two views stay aligned when
toggled. Its group-header chevron is the tree row's: the same 16px glyph (`icons.ts`'s `chevron()`)
at the same `--cx0`, in the same `--text-faint`, compared with it in the engine by
`electron-shell/sidebar.test.mjs`.

## 5. Visual tokens, box models, window geometry, chrome

Coordinate convention throughout: **content coords**, `content = screenshot − (0, 31)`. (The x
offset is 0, not 1: the reference's edge is a wash over content, not a frame — §0.22 E41.) A
screenshot value is written `sx`/`sy`.

### 5.1 `tokens.css` is the only declaration site (M32, M36)

Owner 01. **No other CSS file may declare a custom property.** The current values, read from
`tokens.css` (Oceanic color system, user ruling 2026-09-30; `[S]` tags below are the
Obsidian provenance, retained for reference):

| Concept | Token | Value |
|---|---|---|
| accent | `--accent` | `#6ba8d9` |
| sidebar ground | `--bg-secondary` | `#252f3a` |
| editor ground | `--bg-primary` | `#182028` |
| code-block fill | `--bg-primary-alt` | `#212a34` |
| menu ground | `--bg-menu` | `#252f3a` |
| form field | `--bg-form-field` | `#303a47` |
| row hover / row active | `--bg-modifier-hover`, `--bg-modifier-active` | `rgba(170,205,240,.08)` — **one value, declared as one** (§0.22 E44) |
| tree ink | `--text-muted` | `#a5b1c2` |
| book row ink | `--text-book` | `#8fcf9a` (§0.55 E108; sage green, distinct from the secret row's `--text-accent`) |
| attachment row ink | `--text-attachment` | `#8c8c8c` (§0.59 E112, `[C]`; a neutral grey, darker than the note ink) |
| caret | `--caret-color` | `#d7dfe9` |
| selection | `--text-selection` | `color-mix(in oklch, var(--accent) 33%, transparent)` |
| search match | `--text-highlight` | `rgba(255,208,0,.30)` |
| error / destructive | `--text-error` | `#f26d6d` |
| indent guide | `--indent-guide` | `rgba(170,205,240,.14)` |
| menu border | `--menu-border-color` | `var(--bg-modifier-border-hover)` = `#43536a` (§0.27 E67) |
| menu shadow | `--menu-shadow` | `var(--shadow-s)`, three layers |
| the one popover shadow | `--shadow-popover` | `0 2px 8px rgba(0,0,0,.35)` — the name dialog, the inline name message and the find bar |
| sidebar gutter | `--scrollbar-gutter-w` | `8px` |
| editor gutter | `--scrollbar-w-editor` | `12px` (§0.37 E84) |
| scrollbar thumb | `--scrollbar-thumb` | `#6e7d90` on macOS (Oceanic; Obsidian `#808080`), `rgba(255,255,255,.1)` on Linux |
| close-button hover | `--bg-close-hover` | `#f26d6d` (Oceanic; Obsidian `#fb464c`) |

**The row hover and active values are the SAME, and that is Obsidian's own rule** (§0.22 E44):
Obsidian declares `--nav-item-background-active = var(--background-modifier-hover)`. The old `.15`
was Obsidian's LIGHT-theme hover.

**`--lh-code` is the integer `21px`, never `1.5` (X4).** `14 × 1.5` must not be re-derived at render
time and drift sub-pixel; the number is measured, so it is written as a number.

**Rule 5 — `*, *::before, *::after { transition: none !important; animation: none !important }` —
is upheld everywhere (M59) with FIVE exemptions**, each carrying `!important` because a stylesheet
`!important` outranks a normal inline style. The fold slide is an inline `!important`; the other
four are stylesheet `!important`s that win on specificity over `*`:

1. the Properties fold slide and 2. the fold arrow's rotation (§0.24.5 E53), Obsidian's own numbers;
3. the tree chevron's 100ms turn (§0.44 E90), Obsidian's own number;
4. the Memoir page's checking animation (ink ring, ink dot, shimmer lines; `memoir.css`, scoped to
   `#memoir`), exempted after the user reported it frozen. Memoir is a standing user feature with
   no E-number of its own (§9), and its numbers are its own design;
5. the explanation band's badge fade and thinking dots (§0.56 E109), comart's numbers, scoped to
   `.ep-explain`.

The rule's original rationale was a WebKitGTK async-scrolling engine that was deleted, but whether
a blanket ban still earns its keep is a user ruling and it has not been taken. Until it is, each new
motion is its own ruling. The task checkbox's dead `box-shadow` transition is still dead and named
(§0.24.5). The fourth and fifth exemptions each have a `prefers-reduced-motion` override placed
AFTER the exemption, so the preference wins on source order (measured; KNOWN-ISSUES UI-14, closed).

### 5.2 The file-tree box model (B9)

```css
:root{
  --row-h:      27px;             /* a DOM-shim FALLBACK — the live pitch is MEASURED at runtime
                                     by chrome.ts's applyRowH (§0.22 E44) */
  --row-indent: calc(16px + var(--hairline));  /* §0.49 E97: Obsidian's 12 + border 1 + padding 4,
                                     of which only the border term snaps */
  --chev-w:     16px;             /* a free parameter; 16 matches every other icon */
  --cx0:        16px;             /* §0.48 E96 */
  --gut:         4px;
  --tx0:        36px;             /* §0.48 E96 */
  --gx0:        24px;             /* §0.48 E96 */
  --tree-fs:    13px;
  --hairline:    1px;             /* written by chrome.ts as floor(dpr)/dpr (§0.48 E96) */
}
```

The row is ONE pooled element: the chevron as an inline `<svg class="chev">` child (§0.50 E98 — it
was a `::before` mask), then a `<span class="tr-tag" aria-hidden="true">` holding one text node (the
extension tag, floated right; empty, and so box-less, on every row but an attachment with an
extension — §0.59 E112), then the label's one text node, the guides as a
`repeating-linear-gradient` on the row
itself, and the active fill as an inset rounded rect on `.tr::before`:

- `padding-left: calc(var(--tx0) + var(--d) * var(--row-indent))`, so a file and a folder at the
  same depth share a text origin.
- guides: `background-size: max(0px, calc((var(--d) − 0.5) * var(--row-indent))) 100%`,
  `background-position: var(--gx0) 0`. The half-unit is what removes the boundary-column bleed
  (§0.48 E96); any edge strictly between stripes would do, and the half needs no reference to dpr.
- **EVERY folder draws a chevron, empty or not** (§0.17 E19): `.tr.d` is keyed off `kind` alone.
- **The active fill is Obsidian's inset rounded rect** (`--bg-modifier-active` on `.tr::before`,
  `border-radius: 4px`, `corner-shape: var(--tree-corner-shape)` platform-scoped, `bottom: 2px` so
  it stops short of the pitch without a margin) — §0.22 E44. While a shift-selection is live the
  active fill is WITHHELD everywhere and `.tr.s::before`'s selection tint is the only fill.
- `padding-right` is spelled in the same terms as the `::before` inset, so the two cannot drift.

**The sidebar scroller's gutter (X6).** `--scrollbar-gutter-w: 8px` applies to `.tree-scroller` and
`.search-scroller` — `overflow-y: scroll` plus `scrollbar-gutter: stable`, so the gutter is reserved
ALWAYS and row ellipsis does not move when the vault grows past one screen. The rule is declared
exactly once, in **`src/styles/tree.css`** (owner 01); `search.css` (owner 05) consumes it and MUST
NOT restate it.

Horizontal geometry as CSS edges: sidebar `[0, 412)`, scroller `[0, 409)` — **409, not 408** — rows
`[0, 401)`, gutter `[401, 409)`, sidebar padding-right `[409, 412)`. The tree and the search panel
share these numbers because they share the box (§4.5).

### 5.3 The code block and the editor surface (B8, M33, M34)

Ownership: `editor.css`, owner 03. The insets are **32px** (`--editor-inset-x` / `-y`, Obsidian's
`--file-margins-x/y`), the editor's reserved gutter is **12px** (§0.37 E84), and the line box is
**1432** = 1508 − 12 − 32 − 32. The body text origin is content x **444**; the code box's text
origin is `444 + 16`.

```css
.cm-scroller{
  padding: var(--editor-inset-y) var(--editor-inset-x) 0 var(--editor-inset-x);  /* 32px 32px 0 */
  overflow-y: scroll;             /* reserve the gutter ALWAYS — never auto */
  scrollbar-gutter: stable;
}
.cm-scroller::-webkit-scrollbar       { width: var(--scrollbar-w-editor) }   /* 12px */
.cm-scroller::-webkit-scrollbar-track { background: transparent }
.cm-scroller::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb);
                                        border: 3px solid transparent; border-width: 3px 3px 3px 2px;
                                        background-clip: padding-box }
.cm-content, .cm-line { padding: 0; margin: 0 }

/* one class on every line of the block, opening fence to closing fence INCLUSIVE */
.nc-cb{
  background-color: var(--bg-primary-alt);   /* #212a34 */
  margin: 0;                                 /* NOT 0 -16px — a wider line box is a phantom scroll */
  padding: 0 16px;                           /* horizontal only; vertical is 0 */
  font-family: var(--font-mono);
  font-size:   var(--fs-code);               /* 14px */
  line-height: var(--lh-code);               /* 21px */
  color:       var(--text-normal);           /* #d7dfe9 — fences included */
  border: 0;
}
.nc-cb-first{ border-radius: var(--radius-s) var(--radius-s) 0 0 }   /* 4px */
.nc-cb-last { border-radius: 0 0 var(--radius-s) var(--radius-s) }
.nc-cb-only { border-radius: var(--radius-s) }
```

**The `::-webkit-scrollbar` selector MUST name `.cm-scroller`**, never an ancestor: a rule on the
ancestor does not reach CodeMirror's real scroller, which then inherits the **17px** legacy
scrollbar — and the pane is then measuring its own mistake.

**Fence lines are ordinary code lines** — same fill, same 14px mono, same 21px pitch, same
`--text-normal`, *inside* the tinted box. The only thing distinguishing them is the border radius,
because they happen to be first and last. Peak ink is 213 on the backticks, on the `sh` and on the
body alike. **No syntax highlighting anywhere in a code block** (§9 E4).

**The bottom of the scroller is padded with HALF the scroller's height**, recomputed as the editor
resizes (§0.43 E88) — not a static `30vh` in a stylesheet. That is what lets the last line scroll to
mid-pane.

**The gutter is reserved unconditionally.** Left to `overflow-y: auto`, the content column is one
width in a short note and another in a long one: body text re-wraps and the code box changes width
the moment a note grows past one screen.

### 5.4 Headings (M35)

Sizes and weights are declared in `tokens.css` (owner 01); the rules live in `editor.css` (owner 03).

| | size | weight | line-height | letter-spacing |
|---|---|---|---|---|
| H1 | `1.618em` = **25.888px** | **700** | 1.2 | −0.015em |
| H2 | `1.462em` = **23.392px** | **680** | 1.2 | −0.011em |
| H3 | `1.318em` = **21.088px** | **660** | 1.3 | −0.008em |
| H4 | `1.188em` = **19.008px** | **640** | 1.4 | −0.005em |
| H5 | `1.076em` = **17.216px** | **620** | 1.5 | −0.002em |
| H6 | `1em` = **16px** | **600** | 1.5 | 0em |

The `em` is deliberate and is the only form right at more than one base: the property is
unregistered, so it is substituted as a token stream and evaluated at the using element, whose parent
`.cm-content` is 16px. Registering it would freeze it at `body`'s base.

**A heading line takes `padding-top: var(--p-spacing)` = 16px** (§0.30 E73), and a heading exactly
ONE blank line below another takes NONE — the blank line is already a full line of space. **A heading
has NO space below it** (§0.30 E74): Obsidian's base is `.cm-line { padding: 0 }` and no rule adds a
`padding-bottom` to a heading, so the gap under one is the next line box touching. **PADDING, NEVER
MARGIN** — a margin on a `.cm-line` is invisible to CM6's height map and walks the caret away from
the pointer (§0.26 E62). `livepreview.ts` writes a shared `nc-h` beside `nc-hN` (Obsidian's own
`HyperMD-header`).

**Obsidian's rule 2 is NOT transcribed, and that is a known divergence** (KNOWN-ISSUES LP-18):
`padding-top: var(--p-spacing-empty)` (= 0) outranks the list padding on the first list line after a
heading in Obsidian, so that line is **25.19px** tall there and **26.38** in Cairn, and every line
below it sits **+1.19px** low. It needs a ruling or a fix.

#### 5.4.1 Heading markers — reveal on the caret line (X17)

Normative, owner 03:

1. Every ATX heading line carries a `Decoration.replace` over its marker run — the `#`×N **and the
   single following space** — so the text starts at the content inset like a body line.
2. A heading line **reveals** its marker when the primary selection **intersects that line**, as a
   `.nc-md-marker` mark at `--text-faint`, the heading's own size and weight, no background and no
   transition (§5.1 rule 5).
3. Reveal **occupies layout**: the text shifts right by the marker's advance while the caret is on
   it. Every measured heading band in the reference is a caret-elsewhere band, and the geometry
   fixture parks the caret in the body for that reason.
4. Only the marker run is affected; nothing else about the line changes on caret entry.
5. The full reveal rule is §5.4.4's — three scopes, focus-gated (§0.23 E47/E48).

#### 5.4.2 The inline title (X18)

**The note's filename is rendered as an inline title above the content, at the H1 tokens, and
clicking it renames the note.** It is a CodeMirror block widget decorated at document position 0
(`Decoration.widget({ block: true, side: -1 })`, class `.nc-title`) — **not part of the document**:
never in `state.doc`, never typed into, never saved, never sent to `write_note`.

**Exact vertical geometry**, content coords: editor pane top 40, `+ --editor-inset-y 32` →
`.nc-title` box top **72**; box `72 .. 103.0656` (`25.888 × --h1-lh 1.2`);
`+ --inline-title-space-after 12.944` → **first body line box top 116.0096** (§0.22.4 E42,
§0.24.5 E52). It consumes `--h1-size` 25.888px, `--h1-weight` 700, `--h1-lh` 1.2, `--h1-ls`
−0.015em and `--text-normal`. Horizontally it sits in the same line box as body text, origin
content x **444**.

**A document that genuinely begins with an H1** shows the title "Misc" from the *filename* and then
an H1 "Misc" below it, unchanged — nothing is hidden, stripped or promoted. Nothing edits the user's
bytes to make the screen tidier (§2.4). The geometry fixture's open note MUST NOT begin with a
heading, or the measured first-line band is an H1 box and the gate row is meaningless.

**Clicking it renames.** One click — not a double-click, and §0.17 E20: a click places the caret and
only a programmatic open selects all — swaps the widget's contents for an
`<input class="nc-title-edit">` of the same metrics, pre-filled with the basename without `.md`:

- keystrokes are filtered by the same `beforeinput` handler as the tree's rename editor (§7.3 case
  11); a rejected character never lands and the field flashes `.bad` in `--text-error`;
- `Enter` or `Tab` commits via `rename_entry(activePath, name + ".md")`; `Escape` cancels; blur commits;
- on success the frontend takes `RenameResult.path` and updates `activePath`, the tab label and the
  title from it;
- on `invalidName` / `alreadyExists` **the editor stays open** with the message inline;
- while the editor is open the buffer keeps autosaving to the *old* path; a rename never flushes and
  a flush never renames.

With no note open there is no title, and the widget is not created.

#### 5.4.3 — DELETED (the v2 cost model for a `@lezer/markdown` build that never shipped; live preview is §5.4.4).

#### 5.4.4 The construct set

`src/livepreview.ts` finds and decorates, and this is the whole list:

| | |
|---|---|
| block | ATX heading · fenced code block · thematic break · blockquote (nested) · bullet list · ordered list · table · `totp` block |
| inline | bold · italic · bold-italic · strikethrough · `==highlight==` · inline code · `[text](url)` · `<url>` autolink · `[[wikilink]]` · bare url · backslash escape · task checkbox · pasted image (`data:` URL) |

`![[embed]]`, `#tag`, `[^footnote]`, callouts, math, mermaid, non-pasted images and inline HTML are absent, each
because it needs something Cairn does not have — a resolver, a second renderer — not because the
shape cannot hold it. `docs/KNOWN-ISSUES.md` LP-2 is the live list.

**THE TOKENISER IS OBSIDIAN'S OWN**, transcribed from the CodeMirror 5 `markdown` stream mode and
its `hypermd` wrapper in `app.js` — **not `@lezer/markdown`**, which Obsidian never uses (§0.23.1
E46). Finding and decorating are separated by the `ConstructSource` / `buildDecorations` seam: a
`Construct` carries positions, a kind and marker `role`s, and no class, widget or hide flag.

**THE REVEAL RULE IS THREE RULES**, and flattening them to one is the most likely future regression:

| scope | applies to |
|---|---|
| **line** | heading, blockquote marker, backslash escape |
| **construct** | bold, italic, strikethrough, highlight, inline code, link |
| **marker** | list bullet, ordered marker, task box, thematic break |
| **never** | pasted image — Cairn `[C]`, not Obsidian: the paste leaves the caret touching the run, so the image renders from the keystroke until Backspace/Delete or the X takes it |

So a caret anywhere on a heading line reveals its `## ` but **not** the bold on the same line, and
only a caret exactly on a bullet turns the dot back into a `-`. **AND THE REVEAL IS GATED ON
FOCUS**: `hasFocus ? selection.ranges : []` — an unfocused editor reveals nothing whatever the
selection says, which is what makes a note render clean while the file tree has the focus (§0.23.3
E48).

**Two deviations remain named**: list depth is not tracked, because `.cm-list-1/2/3` style nothing in
Obsidian's own theme; and the `<hr>` widget is inline rather than block, because CM6 refuses block
decorations from a `ViewPlugin`.

#### 5.4.5 YAML frontmatter and the Properties block

**NORMATIVE.** A note whose **first line is exactly `---`**, with a later line that is **exactly
`---`**, has frontmatter. Nothing between those two lines is markdown: the scanner reports no
construct there, so the delimiters are not thematic breaks and the body is not tokenised. `--- `,
`----` and ` ---` are not frontmatter.

1. **Frontmatter that PARSES is replaced** by one `Decoration.replace({ block: true, widget })` over
   `[0, end]`, from a `StateField` — `block: true` may not come from a `ViewPlugin`. The widget is
   the **Properties block**: a fold heading, then one row per key in the file's own order, each row
   an icon, the key and the value.
2. **Frontmatter that does NOT parse is NOT hidden.** It stays in the document, marked
   `nc-fm-invalid`. This is Obsidian's own rule and it is the important one: a note whose
   frontmatter you cannot see is worse than one that shows it broken.
3. **The parser bails rather than guesses.** Its subset and its ten refusals are §0.24.2's list
   (block scalars, anchors, aliases, tags, flow maps, tabs, 2-level maps, sequences of maps, nested
   flow, non-key lines); a refusal is case 2.
   What stands behind ` #` is a comment and not a part of the value, as in Obsidian 1.13.7 (asked of
   the running app): `title: Fix issue #12 today` shows *Fix issue*, `color: #ff0000` shows nothing. An
   edit leaves the comment where it is.
4. **The type of a value is INFERRED, per note.** `inferType(key, null)` returns `text`, not
   `unknown`: Obsidian never reaches its `unknown` branch for a real empty property because its
   `metadataTypeManager` remembers a type per key vault-wide, and Cairn has no such cache — so a
   literal transcription would make every empty `key:` both orange and uneditable. The rest of
   Obsidian's table and inference is transcribed, with `aliases`, `tags` and `cssclasses` fixed by
   key. A known difference, not a defect to be found later.
5. **The block EDITS, and every write is ONE LINE and never a re-serialisation.** Rename replaces
   the KEY TEXT only (so a sequence under the key is not orphaned), set replaces what follows the
   colon on that one line, add inserts one line before the closing `---`. The tests assert the WHOLE
   DOCUMENT after each edit. Absent and named: DELETE, list editing (a one-line write cannot reach a
   block value), the type picker, drag reorder and vault-wide name autocomplete.
6. **The selection is kept out of the hidden run** by a `transactionFilter`, because a caret inside
   a block replacement is invisible.
7. **THE FOLD IS ANIMATED, AND ITS NUMBERS ARE OBSIDIAN'S**: 100ms on
   `cubic-bezier(.02, .01, .47, 1)` over the non-zero px lengths among `height`, `padding-top`,
   `padding-bottom`, `margin-top` and `margin-bottom`, with `overflow-y: clip` for the duration.
   Collapse animates to 0 and THEN hides; expand shows first and animates from 0. It lives on a
   `.metadata-content` wrapper and takes an inline `!important` to survive §5.1 rule 5's blanket.
8. **The heading toggles on `click`, not `mousedown`** (app.js), so a press the user drags away from
   does not fold it, and the caret is never placed into the editor behind the block.

### 5.5 Window geometry

- **The gate window is 1920 × 964**, entered only with `CAIRN_PIXELTEST=1` in the environment (§0.22
  E41). This document writes that as `--pixeltest`; there is no such switch on the command line, and a
  start with one is a normal start, with the user's own vault. It is a GATE size,
  not a default: nothing else in the app hardcodes it. If the gate window cannot be created at that
  size, the probe's first row fails with the actual size — a clamped window silently producing green
  geometry rows is the worst outcome.
- **A normal launch opens at 1000 × 700 and is then MAXIMIZED** (user ruling, §0.26 E65), never
  under `--pixeltest` (G9 asserts `inner=1920x964`) and never headless. The 1000 × 700 is the
  RESTORE size; neither the size nor the position of the window is remembered. **No minimum size is
  set.**
- **The sidebar does not scale; it RESIZES by drag** (§0.7 E9). Its default is 412px, and the drag
  sets `--sidebar-w` and persists it globally.

### 5.6 macOS chrome (B10, M42)

The window is built **`frame: false` + `titleBarStyle: 'hidden'` + `trafficLightPosition: { x: 19,
y: 12 }`** — the values read out of Obsidian's own `main.js` (§0.17 E21,
`electron-shell/app-main.mjs`). **`--macos-tl-inset: 88px`** on macOS reserves the traffic-light
strip; it is **8px on Linux** (§0.5 E7), where the cluster is Cairn's own. Only in FULLSCREEN do the
traffic lights leave the strip, which renders a 74px hole at its left; fullscreen is not in the
feature list, but ⌃⌘F and the green button still reach it — accepted, §9 E4.

**On Linux three options are added: `transparent: true`, `hasShadow: false` and `roundedCorners:
false`.** Without them Electron gives a window without a frame a shadow, round corners and a band of
10 px around it that takes the clicks meant for what lies beside the window; only `transparent` takes
the band away (measured). Such a window has no background of its own, so a page that crashed would let
the desktop be seen: `win.contentView` gets the window's colour, `#182028`
(`electron-shell/crashed-window.test.mjs`).

**macOS makes no full stop of two spaces in the app** (`NSAutomaticPeriodSubstitutionEnabled` is off for
Cairn alone): with quick keys it put it over another letter, in a note and in a field for a secret.

### 5.7 The drag region

`.titlebar` carries **`-webkit-app-region: drag`**, and every interactive descendant takes
**`no-drag`**, in `electron-shell/app-chrome.css`. That is Electron's own mechanism: the OS
hit-tests the region itself, so it does not depend on which element the pointer happens to hit.
**`no-drag` must cover the tab, the window controls and every button**, or a click that should reach
the app starts a window drag instead.

### §5.8 — DELETED (Tauri/tao/GTK Linux chrome design notes; the live rule is the 39px strip and its right-flush control cluster — §0.5 E7, §9 E7).

### §5.9 — DELETED (the nav toolbar and the reference measurements taken from it; the element is gone — §0.12 E14).

### 5.10 The vault bar (R2, resolved)

The bar is **43px border-box**: a 1px `border-top` rule at content **y 921**, 8px padding, a 26px
content row and 8px padding, so its bottom is flush with 964. **`box-sizing: border-box` is
normative** — with content-box, `height` plus the border makes the sidebar column sum past the
window. Ground `--bg-secondary` (Oceanic `#252f3a`); the rule is `--bg-modifier-border`
(Oceanic `#334052`; Obsidian's `#333333`).

The 16px chevron box sits at content x **16..32** (8px bar padding + 8px switcher padding), and the
label box's left is **40** (8 + 8 + 16 + 8, Obsidian's `--size-4-2` gap). **The measured ink band's
vertical position is NOT asserted**: no model derives its centre, and it is dropped from the gate
rather than encoded as a number nobody can derive.

### 5.11 The verification harness — `tools/verify-geometry.js`

**G9 is `report.ok`, and `ok` is `fail === 0 && skip === 0`.** A SKIP fails the run by default — a
green run that measured nothing is worse than a red one — and the report's skip field is **`skip`**
(singular). `pass`, `fail`, `skip`, `rowsSkipped`, `rows`, `checks`, `dpr`, `inner`, `gate` and
`results` are reported for humans and read by no gate. **No row or check count appears in this
section deliberately**: the counts rise on every pass that adds a row, and the count is not a gate.

The probe reads box edges and computed styles in CSS px and **never measures raster or glyph ink**.
**Nothing in it consults `devicePixelRatio` to decide an expected value** — `dpr` is REPORTED, and
`tests/frontend/geometry-probe.test.mjs` allows the token on exactly two lines of the file after
stripping comments. A check records which of three rules admitted it: **`exact`**
(`|got − want| ≤ EPS`), **`snap`** (`got` is `want` snapped to the device grid, within EPS) and
**`device-px`** (`≤ 1 device px + EPS`, fractional scales only, and counted). At an integer scale
`snap` degenerates to `exact` and `device-px` is unreachable (§0.19.2 E27). The report carries
`dpr`, `tolerance`, `integerScale` and `viaDevicePx`, so a green run at a fractional scale can never
be quoted as a green run at 1.

**How a run is launched on this shell.** `./tools/run-g9-electron.sh` builds the core and the
bundle, writes the fixture vault into a temp folder and starts the shell with `CAIRN_PIXELTEST=1`; the
shell makes a hermetic temp `userData`, forces the window to **1920 × 964** (the gate size, not the app's
default — §5.5), does NOT maximize it, runs the probe in gate mode and prints the report as one JSON
line, exiting 0 iff `ok`. **The persisted sidebar width is NEVER injected under `--pixeltest`** (§0.7
E9), because every x the gate asserts is a function of `--sidebar-w`.

**Fixture required:** a folder at depth 0 expanded; a folder AND a file both visible at depth 1; a
folder at depth 2; a file at depth 3; the open note containing a fenced `sh` block of at least 3
lines, long enough to overflow vertically so the scrollbar gutter is real; its **first line is body
text, never a heading**, with at least one `## ` heading below the fold; and it trips **neither
§3.3 cap** and has a healthy watcher. The caret is parked in the BODY before the probe runs.

**The caret hook (Y2).** `heading.marker.shown` asserts the marker *revealed*, which §5.4.1 makes
conditional on the caret being on that heading line — and the fixture parks the caret in the body.
So the probe produces the state itself, through ONE harness-only seam:
**`window.__CM_VIEW__`**, the editor's own view (owner 03, `installPixeltestSeams` in `editor.ts`,
installed only for the probe and for a harness that sets `__HARNESS__`). The probe focuses that view and
puts the caret on the first `## ` line. **Order is normative:** every other row is measured in the body
state; `heading.marker.shown` alone is measured with the caret on the heading, and the selection and the
focus go back where they were before the next row, so a run cannot leave the app in a state no other row
was written against. **If the view is missing or the caret cannot be put there, the row FAILS** — it
never SKIPs.

**The row values that matter** (the full table lives in the file):

| Row | Asserts |
|---|---|
| `title` | `.nc-title` box top **72**, height **31.0656**, computed `font-size` **25.888px**, weight 700, `margin-bottom` **12.944px**, left edge **444**; `.cm-content`'s first line box top **116.0096** |
| `heading.marker.hidden` | with the caret in the body: zero `.nc-md-marker` in the viewport, and the heading line's text box left equals a body line's |
| `heading.marker.shown` | with the caret on that heading line: exactly one `.nc-md-marker`, `color: rgb(98,109,126)` (Oceanic `--text-faint`; Obsidian's was `rgb(102,102,102)`), and the line's text box left GREATER than a body line's (the shift is by design; its magnitude is font-dependent and is not asserted) |
| `sidebar.gutter` | `.tree-scroller` computed `overflow-y: scroll`; gutter width **8**; scroller border box right edge **409** |
| `banner.absent` | zero `.cap-banner` elements, **zero `.watch-degraded` elements**, `.tree-scroller` height **881** |
| `vault.bar` | box `y 921`, height **43**, `border-top: 1px`, rule `rgb(51,64,82)` (Oceanic `--bg-modifier-border`; Obsidian's was `rgb(51,51,51)`), chevron box `x 16..32`, label box left **40** |
| `layers.scrollers` | §5.12.4's rendered-box rule: exactly two RENDERED scrollable boxes in note mode (the gate never opens Memoir or a book), and `document.scrollingElement.scrollHeight === clientHeight` |

**`verify()` re-seats `K.hairline`, `K.step` and `K.rowH` from the page's own computed values before
the table is built** (§0.49 E97), and one row asserts `step == 16 + a snapped border` as a
**BOOLEAN**, which takes no numeric tolerance: the magnitude rows cannot separate a flat `17px` from
`16 + 0.8` at any depth the gate probes, and a mutation test proved it. A row also ties `--hairline`
to the USED `border-bottom-width` of `.titlebar` — a real 1px border in the same document —
because comparing it to a constant would only compare Cairn to Cairn (§0.37 E84's trap).

#### 5.11.1 Harness-only surfaces, ruled

- **`CAIRN_ELECTRON_GEOM` overrides the window size for a development run**, and
  **`CAIRN_PIXELTEST_GATE=0`** (what `./tools/run-g9-electron.sh --small` sets) turns gate mode off
  entirely. Neither is a gate path: a gate run is a plain `--pixeltest` run at 1920 × 964 with
  neither set, and a report from one is never quoted as a verdict — `gate` in the report is what
  keeps that distinction alive. A malformed value is IGNORED, not defaulted — silently substituting
  a geometry is how a measurement ends up describing a window nobody opened.
- **The capture seams** are `CAIRN_CAPTURE` (the picture's path), `CAIRN_CAPTURE_DPR`,
  `CAIRN_CAPTURE_EVAL` and `CAIRN_CAPTURE_SETTLE` (how long to wait before the picture, in ms).
- **Window etiquette is void.** Launching a window is allowed; the only validity rule left is that a
  LOCKED SCREEN invalidates graphics and memory numbers: **refuse the run, do not disable the
  check.**

### 5.12 The layer architecture — what survives (E3)

The WebKit flag architecture this section ruled (`AsyncOverflowScrollingEnabled = NO`, set through
private SPI) was deleted with the Tauri/WebKit engine (§0.20.6 E35). **Three rules survive**, and
they survive because they are about the DOM and the layout rather than about the engine:
**§5.12.4** (two rendered scrollers in note mode, and a table of the other modes' counts), **§5.12.5** (the main frame never scrolls) and
**§5.12.6** (the scroll-critical-path obligations). The rest — the flag route, its promotion rules,
the fallback and the memory numbers — is deleted below.

#### §5.12.1 — DELETED (the flag route; the WebKit preference was deleted with the engine).

#### §5.12.2 — DELETED (the WebKit compositing-promotion sweep; the engine is gone).

#### §5.12.3 — DELETED (`webkit_flags.rs` and the private SPI; deleted with the engine).

#### 5.12.4 The DOM and CSS that result

In note mode, the document has **exactly two RENDERED scrollable boxes**, and the main frame is not
one of them:

```
html, body                               overflow: hidden; height: 100%      (§5.12.5 — normative)
  .sidebar                412px
    .vault-lost / .watch-degraded / .cap-banner*   siblings of the scroller, never inside it
    .tree-scroller | .search-scroller     overflow-y: scroll; scrollbar-gutter: stable   §5.2, §4.5
      .sz                                 the sizer; rows absolutely positioned inside it
  .editor
    .cm-scroller                          overflow-y: scroll; scrollbar-gutter: stable   §5.3
      .cm-content / .cm-line
```

`.tree-scroller` and `.search-scroller` are never live at the same time — the search panel REPLACES
the tree (§4.5) — so the ceiling is two scrollers, not three.

**The other modes replace `.cm-scroller`, and their counts are these** (the rendered-box test
below; every row but the secret file's was measured in the app, the two band rows by
`electron-shell/explain.test.mjs`, the split's both while split and while one panel previews the right
half; the main frame never scrolls in any of them):

| Mode | Rendered scrollers | Status |
|---|---|---|
| note | `.tree-scroller` or `.search-scroller`, `.cm-scroller` — **2** | ruled; G9's `layers.scrollers` |
| reader (§0.55 E108) | the sidebar's, `.ep-scroller` — **2**; the find bar adds none | ruled |
| reader, explanation band open | the sidebar's, `.ep-scroller`, `.ex-scroll` — **3** | ruled (§0.56 E109): only while open; closed is `display: none` |
| reader, explanation band split | the sidebar's, `.ep-scroller`, two `.ex-scroll` — **4** | ruled (§0.57 E110): only while split, and while one panel previews the right half; otherwise the right column is `display: none` |
| secret file (§7.3 case 18) | the sidebar's, `.nc-secrets` — **2**, and one more for the `textarea.nc-secrets-area` of each open form for a text secret; `.cm-scroller`'s host is `display: none` | **read in `editor.css` and `credential-form.ts`, not measured** |
| Memoir tab | the sidebar's, `textarea#mm-editor`, the check drawer's `.mm-scroll` — **3**, drawer open or closed | **measured, never ruled** (KNOWN-ISSUES X-14) |
| preview (§0.59 E112) | the sidebar's, `.pv-scroller` — **2**, for every kind but a PDF (image, text, ZIP listing, audio, video, banner) | ruled (§0.59 E112); measured by `electron-shell/preview.test.mjs` |
| preview, PDF | the sidebar's — **1**; `.pv-scroller` is `overflow: hidden` and Chromium's viewer scrolls inside its own out-of-process frame, which the page's rendered-box count cannot see | **measured** (§0.59 E112), `electron-shell/preview.test.mjs`; a hidden preview (Memoir) renders none |

The Memoir drawer counts while it is closed because closed is `transform: translateX(100%)`, not
`display: none`: the box is clipped by `.editor`'s paint containment (§0.52 E100) but still has
client rects. No gate sees any of these third or fourth scrollers, because G9 runs in note mode
only.

1. **§5.2's scroller block and §5.3's `.cm-scroller` block stand exactly as written.** The 8px
   sidebar gutter, the 12px editor gutter, the 401px row width and the 1432px line box are not
   amended by anything here.
2. **The `::-webkit-scrollbar` rules must be on `.cm-scroller`**, never on an ancestor: a rule on
   the ancestor does not reach CodeMirror's real scroller, which then inherits the **17px** legacy
   scrollbar and measures its own mistake.
3. **No third scroller in note mode, and chrome never scrolls.** A third or fourth rendered
   scroller exists only where the table above rules it. Menus, popovers, the tab strip, the vault bar and all three
   banners must **fit or clip** — single-line with `text-overflow: ellipsis`, or `overflow: hidden`,
   never a scrollbar. **"Scroller" here means a RENDERED box, and that qualifier is normative (Z6):** an
   element inside a `display: none` subtree generates no box, so it cannot scroll and cannot cost
   anything — but `getComputedStyle()` still returns its `overflow-y` as `auto`. **Computed style
   alone therefore over-counts, and it over-counts the shipping app**, whose sidebar holds both
   `.tree-scroller` and `.search-scroller` in the DOM with exactly one of them rendered. The test is
   `SCROLLABLE.test(cs.overflowX) || SCROLLABLE.test(cs.overflowY)` **AND**
   `el.getClientRects().length > 0`. **The ceiling is on rendered scrollable boxes, not on
   overflowing ones**: a third rendered scroller whose content happens to fit today still fails the
   row, because it is one note away from overflowing.

#### 5.12.5 The main frame must never scroll

Normative: **`html, body { overflow: hidden; height: 100% }`**, and no layout may make the document
scrollable. It is also what keeps the two panes independently scrollable: with `.cm-scroller`
unbounded, paging the editor moves `window.scrollY` and the document becomes the scroller.

#### 5.12.6 What each owner does differently

**Owner 04 — the tree virtualiser.** No structural change: the tree stays a real
`overflow-y: scroll` scroller with §5.2's box model, and its `scroll` handler is on the critical path
of every frame of every scroll. It MUST:

- **(a)** read `scrollTop` and nothing else — no `getBoundingClientRect`, `offsetHeight` or
  `clientHeight` inside the handler, because a layout-forcing read there costs a frame;
- **(b)** write only `transform: translateY()` and text on pooled rows;
- **(c)** never allocate a row during a scroll — the pool is sized once from live `clientHeight`
  (§3.3) and re-sized only on a resize or a banner appearing;
- **(d)** hold a budget of **≤ 2 ms per scroll event at the 50,000-node cap**, measured by
  `tools/scroll-bench.mjs` from the compositor's own trace events.

**Owner 03 — the editor.** No structural change; `.cm-scroller` stays a real scroller, so CM6's
`scrollIntoView`, viewport virtualisation, selection autoscroll, keyboard paging and smooth-scroll
easing are the platform's and are untouched. Two obligations: put `::-webkit-scrollbar` on
`.cm-scroller` (§5.12.4.2); and treat every synchronous main-thread task as a scrolling cost —
decoration rebuilds, the caret-line marker reveal and the autosave serialise must not run
synchronously on a frame in which a scroll is in flight.

**Owner 01 — chrome.** §5.12.4.3's no-third-scroller rule applies to the vault bar and to all three
banners — §7.3 case 8's `.vault-lost`, §7.3 case 16's `.watch-degraded` and §3.3's `.cap-banner`.
Nothing else changes.

#### §5.12.7 — DELETED (the JS-scroller fallback; the engine that needed it is gone).

#### §5.12.8 — DELETED (the WebKit memory numbers).

#### §5.12.9 — DELETED (the two unverified lists).

## 6. One configuration, one manifest, one build

### 6.1 The no-innerHTML rule

**No `innerHTML` assignment anywhere except from `icons.ts` string literals, and note content never
reaches the DOM as markup.** That is the app's one historical sink, the rule that keeps it closed,
and the whole of what §6.1 still rules.

**The Electron shell ships NO Content-Security-Policy at all** — there is no CSP meta tag and no
session header in `src/` or `electron-shell/`, and gate G-CSP has no subject on this shell.
**Whether Electron should get a CSP is an open question for the user/security team, not something to
invent here.**

**This shell does confine what the page can READ, and that is not a CSP.** The page is served from
`app://cairn` and `file:` is refused (§0.60 E113). That is an origin and a protocol handler, not a
policy. Where the page may send is not a policy either: a main-process request hook and five engine
settings limit it to ai-service's three routes (§0.61 E114, user ruling 2026-12-07); main itself
fetches the pronunciation clip (§0.63 E116), and command 22 opens a link only right after a real
click or key press (§0.62 E115). With no CSP,
the dev binary logs Electron's "Insecure Content-Security-Policy" warning once per load, as the
`file://` page did before §0.60. It is expected, and it is not a test failure.

#### §6.1.1 — DELETED (the Tauri CSP/nonce machinery; this shell ships no CSP — §6.1).

### 6.2 The core's build, and its errors

**The core has no manifest and no dependency of its own.** `core-ts/src/` imports Node's own modules
and nothing else (the wire types come from `src/ipc-types.ts`, types only). `core-ts/tsconfig.json`
is its type check: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and
`erasableSyntaxOnly`, so node runs the sources and the tests as they stand, with no build.

**`electron-shell/build-core.mjs`** bundles it with esbuild into `electron-shell/core/` (git-ignored):
`client.mjs` for the main process, `worker.mjs` for the core's thread and `search-worker.mjs` for a
search thread — one file per thread, because each thread starts from its own file. New files are
renamed into place, so a Cairn that runs from the checkout never finds one missing or half written
(`core-rebuild.test.mjs`).

**An error in the core never costs the page its text, and that is a data-loss argument.** A command
that throws rejects its own promise, and the next command runs. An error outside a command, in a timer
or a watcher's callback, is logged and the thread goes on ("a fault in a timer of the core is logged,
and the core goes on", `client.test.ts`). A thread that ends is followed by another one, at most three
times a minute (§8.5): the page hears `nc://vault-lost` first, a call that needed that vault gets an error
instead of waiting for ever, and one that needs no vault is asked again ("when the thread ends the page
is told first, and another one takes its place", "a core that keeps ending is started three times a
minute", same file). In all three the window stays up, and the user's unsaved text, which lives in the
page, is still there.

### 6.3 The frontend build (M22, M23)

One builder: **`electron-shell/build-app.mjs`**, owner 07.

| Decision | Ruling |
|---|---|
| bundler | **esbuild 0.28.2** directly. No Vite, no Rollup, no PostCSS, no framework. |
| output format | **`iife`**, one `app.js` + a plain `<script>` |
| target | **`chrome156`** — the pinned Electron's Chrome |
| CSS | esbuild the CSS in **`CSS_ORDER`**, eleven sheets (`tokens.css, base.css, chrome.css, tree.css, editor.css, search.css, find.css, memoir.css, reader.css, explain.css, preview.css`), then `electron-shell/app-chrome.css` (the Electron-only drag region, §5.7) LAST, in one pass, and **string-substitute it into the page as a `<style>` block**. `.ttf` is a **`dataurl`** loader (`data:font/ttf`), so `explain.css`'s two Lora faces (§0.56 E109) are inlined too, their bytes unchanged, and the page stays one self-contained file (E34) |
| importable | `build-app.mjs` exports `CSS_ORDER` and `bundleCss()` (the real stylesheet pass, returning the CSS without writing anything) and builds only when it is run as a script, so a unit test can check the real pass without rewriting `electron-shell/app/` |
| size gates | **BOTH RETIRED** — CSS by §0.19 E26, JS by §0.47 E95. `build-app.mjs` still PRINTS `js=` and `css=`; neither fails the build |
| pins | `electron` 45.8.2, `esbuild` 0.28.2, `typescript` 5.9.3; `@codemirror/state` 6.7.2, `@codemirror/view` 6.43.10, `@codemirror/commands` 6.11.0 |

**M23 is a SOURCE RULE, restated:** no file in `src/` may import from `@codemirror/language`,
`@lezer/common` or `@lezer/highlight`, and none does. They are in the bundle transitively through
`@codemirror/commands` — ≈39.5 KB of parser and highlighting machinery, unavoidable because
`history`, `historyKeymap` and `standardKeymap` sit in the same module as the syntax-aware commands
— and that is a measured fact about the bundle, not a licence to import them.

`@codemirror/commands` is kept: it is ⌘Z. Dropping it is not on the table.

#### §6.3.1 — DELETED (the JS size gate `360,000 = 340,876 + 19,124`; RETIRED by §0.47 E95. The measured ~15 B of `phys_footprint` per byte of minified JS stands; do not restore the number).

### 6.4 The file table

Owners: **01** chrome and tokens, **02** the core's own modules and the IPC seam, **03** the editor
and its widgets, **04** the tree, **05** search, **06** the measurement tools, **07** the shell,
build and packaging.

```
src/index.html           01  the only page: its markup, and the place where the build puts the stylesheet (§6.3)
src/globals.d.ts         07  the names that the preload and the probe put on `window`, types only
src/main.ts              01  entry: boot sequence, wires modules, owns nothing else
src/ipc.ts               02  the ONLY module that talks to the core (§1.1)
src/ipc-types.ts         02  the wire types of §1.5, one copy for the page and the core
src/note_frame.js        02  §2's decoder — THE ONLY JS COPY OF THE FRAME
src/modal.ts             01  openModal() — THE ONLY MODAL IN THE APP (§1.6.1)
src/chrome.ts            01  the title bar, the vault bar, all three banners, the probe kick-off
src/tabstrip.ts          03  the two fixed tabs (§7.4)
src/tree.ts              04  the virtualiser
src/treeblob.ts          04  §3's decoder of the tree
src/editor.ts            03  CM6, autosave, the flush paths
src/livepreview.ts       03  the construct scanner and its decorations (§5.4.4)
src/properties.ts        03  the Properties block (§5.4.5)
src/tables.ts            03  the table widget
src/totp.ts              03  the totp block (§0.46)
src/secrets.ts           03  secret notes
src/credential-form.ts   03  the form that writes one credential, for the totp block and secret notes
src/plain-field.ts       03  the attributes of a field for a secret or a name: the system leaves its text alone
src/memoir.ts            03  the Memoir tab
src/conflict-copy.ts     03  the copy of the other version before Keep mine, for a note and for the journal; the reasons on the bars
src/draft.ts             03  E117: sends the unsaved text to main, spaced by what a send costs
src/clip.ts              03  the clipboard's text: Copy tries the browser, then command 23; Paste asks command 26
src/epub.ts              02  the EPUB container, OPF/spine/TOC and image headers
src/reader.ts            03  the EPUB reader surface: open and close, the bookmark, pictures, find's scrolling, keys
src/reader-render.ts     03  the EPUB reader's sanitising renderer: the allow-list, ids and pictures
src/reader-pick.ts       03  E109/E110's picking: hit-test, drag, marks, the staged pick, the close rules
src/reader-marks.ts      03  find in the book: its searchable text and the marks painted on it
src/booktext.ts          03  a rendered chapter as one string and the way back to the DOM; read by find and the word pick
src/find.ts              03  the find bar, shared by the note viewer and the reader
src/preview.ts           03  E112's preview of an attachment: kind, sniff, banners, ZIP listing, release
src/bookpick.ts          03  E109's word, sentences and passage — pure, no DOM
src/explain.ts           03  E109's explanation band, E110's controller: layout, staging, gestures, audio, grip
src/explain-thread.ts    03  E110's one half of the band: its column, rounds, stream and ai-service I/O; no listener
src/explain-render.ts    03  E109's DOM builders — comart's renderer, no HTML strings
src/explain-types.ts     03  the reader/band seam, types only
src/menu.ts              01  the one menu primitive
src/vaultbar.ts          01  the switcher and its recents popover
src/search.ts            05  the search panel
src/inline-edit.ts       04  the shared inline editor; the vault-path helpers and the error texts
src/name-prompt.ts       01  the centred name dialog, for a name with no tree row to host its field
src/state.ts             02  the frontend's state.json mirror
src/session.ts           01  which vault is open and whether it is lost; only main.ts writes it
src/bookmarks.ts         01  the open vault's book positions, by path (E108)
src/note-tab.ts          01  which document is open, and every switch between the editor, the reader, the preview and Memoir
src/entry-flows.ts       01  what a user can do to one entry of the vault, and the row menu that offers it
src/icons.ts             --  the inline SVG literals; the ONE innerHTML-adjacent sink (§6.1)
src/styles/tokens.css    01  the only declaration site (§5.1)
src/styles/tree.css      01  declares the grouped .tree-scroller/.search-scroller rule; search.css consumes it
src/styles/reader.css    03  the EPUB reader's one-band surface (E108)
src/styles/explain.css   03  the explanation band, its two halves and comart's frozen badge (E109, E110)
src/styles/preview.css   03  the preview's one scroller, its PDF frame and banner (E112)
src/styles/fonts/*.ttf   03  Lora, regular and italic, Cyreal's unchanged files — the only font files shipped (E109)
src/styles/*             05  search.css; the rest are 01/03/04 by module
core-ts/src/client.ts    02  the core's half in the main process: the calls, the close handshake, dead disks (§8.5)
core-ts/src/core-thread.ts 02 that thread as the main process sees it: what it has not answered yet, and whether a disk holds it
core-ts/src/worker.ts    02  the core's thread: checks every argument, runs one command at a time
core-ts/src/core.ts      02  the commands; owns the open vault, the watcher, the open note and the epoch
core-ts/src/note-frame.ts 02 §2's frame and the CRLF/BOM round trip — THE ONLY COPY IN THE CORE
core-ts/src/*            02  the rest of the core; docs/spec-02-backend.md says what each file does
core-ts/tests/*          02  the core's tests, run by node with no build
electron-shell/app-main.mjs   07  the shell: window, IPC bridge, navigation, frame and download guards (E112)
electron-shell/harness/*.mjs   07  the test probes, loaded only when a CAIRN_* harness variable asks; index.mjs is the table
electron-shell/confine.mjs    07  E113's app:// handler, CORS hook and open_vault gate; the loopback rule and the ai-service origins; E114's egress rule and levers; E116's clip route and fetch; E115's gesture check; no electron import
electron-shell/commands.mjs   07  the shell's own commands that hold a rule (1, 2's gate, 22, 23, 26, 27, 29) and the cairn:invoke handler; no electron import
electron-shell/drafts.mjs     07  E117's in-memory hold of unsaved text, the crash-loop count and its dialog; no electron import
electron-shell/menu.mjs       07  the application menu as data, for both systems (no reload roles); no electron import
electron-shell/window-args.mjs 07  the window's size and the values main hands the preload; no electron import
electron-shell/preload.cjs    07  the page bridge
electron-shell/native.mjs     07  the binding layer: the core loader, the command map, the value envelope — no logic
electron-shell/shell-files.mjs 07  the one list of shell files the package ships
electron-shell/build-app.mjs  07  the frontend build (§6.3)
electron-shell/build-core.mjs 07  bundles core-ts/ into electron-shell/core/ (§6.2)
electron-shell/app-chrome.css 07  the drag region (§5.7)
electron-shell/run-probe.mjs  07  one launch of the app for a suite that reads a probe
electron-shell/cdp-drive.mjs  07  one launch for a suite that drives the page over DevTools
electron-shell/close-handshake-child.mjs 07 one scenario of §1.6 in a process of its own, for close-handshake.test.mjs
electron-shell/hidden-desktop.mjs 07 a GNOME session without a screen, for a suite that needs a real window's scale or picture
electron-shell/have-display.mjs 07 the display predicate (§0.22.2)
electron-shell/have-inotify.mjs 07 the reason to skip a suite when no inotify instance is free
electron-shell/*.test.mjs     07  the real-engine suites; `ls electron-shell/*.test.mjs` is the
                                  list, so this table cannot fall behind it
tools/verify-geometry.js      01  the G9 probe (§5.11)
tools/run-g9-electron.sh      01  one G9 run (§5.11)
tools/pixel-gate.mjs          06  two builds of Cairn, the same screens: zero different pixels, every line in the same place
tools/png.mjs                 06  a PNG reader for the pixel gate and the suites that look at a picture
tools/gen-vault.sh            06  the fixture vaults: G3's 5,000 notes, G4's 10 MB
tools/scroll-bench.mjs        06  the scroll bench (§5.12.6(d))
tools/package-electron.mjs    07  the .deb / macOS package, no electron-builder
tools/keep-package.mjs        07  the .deb before the new one stays, under the time it was built
tools/sign-macos.sh           07  the four-step ad-hoc signing order
tools/cairn.entitlements      07  what lets the signed app launch at all (§0.22.1)
tools/verify-electron-pin.mjs 07  gate G-PIN (§6.5)
tools/launcher.sh             07  /usr/bin/cairn: the window flags, no slow cores, a large table of open files
tools/verify-launcher.mjs     07  the flags of that launcher, and that it is the one packaged
tools/obsidian-live.mjs       06  the live-Obsidian instrument (§0.41)
tools/newest-asar.mjs         06  which of Obsidian's asars is the newest; no side effect on import
tests/frontend/*              --  the tests of the page, and of the shell's and the tools' rules that need no window
tests/fixtures/comart-badge/* --  comart's frozen badge, for explain-badge.test.mjs (E109)
.github/workflows/*.yml       07  ci.yml, the checks; release.yml, the 1.0.0 release (§9 E5)
THIRD-PARTY-NOTICES.md        07  dependency notices
```

The core performs **no Unicode normalisation** of a path (`core-ts/src/path.ts`) — recorded as a
limitation, not an oversight.

**Signing (NORMATIVE, and the permanent answer).** `codesign -s -` is the FINAL signature, not a
stopgap: Cairn is publicly developed, so there is no Apple Developer account, no Developer ID, no
`notarytool` and no stapling — deleted, not deferred. What the packager emits is only
*linker*-signed and fails `codesign --verify --strict`; `hardenedRuntime` is inert without
`tools/sign-macos.sh`, and **`tools/cairn.entitlements` is what lets the signed app launch at all**
(§0.22.1 E39). **The order is the correction:** sign the `.app`, build the `.dmg` from the SIGNED
`.app`, sign the `.dmg`, then verify BOTH — including the `.app` INSIDE the `.dmg`, because a
linker-signed CodeDirectory inside the `.dmg` is a release blocker and verifying the `.app` on disk
does not see it. A locally built app carries no `com.apple.quarantine` xattr, so it launches with no
Gatekeeper dialog; `spctl`'s `rejected` verdict is expected forever. **The build is not
reproducible** — the ad-hoc designated requirement is a bare `cdhash` — so every rebuild is a new
code identity and **TCC Files-and-Folders grants are re-prompted after every rebuild**: a permanent,
accepted property of the app, not a defect awaiting a certificate. **Packaging ships through the
1.0.0 release** (`.github/workflows/release.yml`, on every push to `main`, after the checks of
`ci.yml` and the tests on a Mac, the signed app's among them, have passed, §9 E5); day-to-day dev still
runs from the checkout with `npm run electron:app`.

### 6.5 Acceptance gates (consolidated)

**A timed gate is a median, and its first run does not count:** G3 then takes 5 runs, and G4 takes 9 for
each query. The other gates are one run each. Wall-clock timings move **up to ±17% run to run**.

| # | Gate | Threshold |
|---|---|---|
| G3 | Cold walk of the fixture | ≤ 50 ms (**measured 20 ms**, node and Electron's node; `core-ts/tests/scan.test.ts`). On a CI runner, whose speed nobody knows, the test refuses only 500 ms |
| G4 | Full-text scan, 4 threads, 10 MB corpus | ≤ 65 ms (**slowest query measured: 26 ms in node, 34 ms in Electron's node**); the gate corpus is the 10 MB one, the 25 MB one is informational. `core-ts/tests/search.test.ts`, only when `CAIRN_VAULT_10MB` names a vault made by `tools/gen-vault.sh` |
| G8 | The vault holds only what the user put there: a whole session — create, write, rename, delete, a `state.json` flush, an external edit under a live watcher — leaves exactly the user's notes and folders; command 9 writes notes only; the preview writes nothing | 0 stray files and 0 temps, `state.json` outside the vault (§7.3 case 1; `dataloss.test.ts` "a whole session leaves exactly the user's notes"); command 9 refuses a non-note on both branches (`core.test.ts` "a file that is no note is neither read nor written as one", `native.test.mjs` command 30); the preview writes nothing (`electron-shell/preview.test.mjs` "the preview wrote nothing into the vault") |
| G9 | `./tools/run-g9-electron.sh` → `report.ok` | **0 failures, 0 skips**, both folded into `ok` (§5.11); evaluated only on a plain `--pixeltest` run at 1920 × 964, and quote it with its dpr |
| G-RT | The §2.4 round-trip invariant, all 7 cases | byte-identical |
| G-PIN | `npm run verify:electron-pin`: the declared version, the lockfile's, its hash and the installed binary | `electron` 45.8.2 with `Chrome/156.0.8078.159`, of the same major line as Obsidian's newest installer (45.3.4) |

**`npm run typecheck` is clean**, for the page and for the core, **and the core's tests pass both in
node and in Electron's node** (`ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test
core-ts/tests/*.test.ts`), which is the engine that ships.

**Deleted gates, listed once so the numbers are not reassembled:** G1 and G2 (the size of a tree
node and of all of them) and G7 (calls that could end the process), which were about the language of
an earlier core; G5a / G5a′ / G5b / G5c / G5d / G5e (the memory position and the WebKit compositing
census — G5a retired by user ruling, the rest deleted or unevaluable with the engine), both
build-size gates (§0.19 E26, §0.47 E95), G-CSP (this shell has no CSP, §6.1) and G6 (cold start,
measured on Tauri and **never re-measured on Electron**, so it is not enforced). **G10** —
pixel-identity against a live Obsidian — was removed with its tooling. **G9 is not macOS-only any
more**: it runs on Debian and on macOS.

## 7. Data-loss rules

### 7.1 The three structural rules everything below rests on

1. **`write_note` never creates a file unless explicitly told to.** `create` is `false` on every
   autosave, every idle flush, every blur flush and every close flush. It is `true` in exactly
   **one** place in the whole app: the **`[ Save as… ]` button on §7.3 case 5's bar**. (X16.)
   With `create: false`, a missing destination is `NotFound`, not a create. With `create: true`, an
   **existing** destination is `AlreadyExists`, not an overwrite (step 1c) — so neither value can
   silently destroy a file. This is what makes B17's resurrection bug impossible **by
   construction**: a missing file must not pass the conflict check only to be recreated by the
   rename in step 8.
2. **The atomic write sequence is fixed:**
   ```
   1  conflict check: if baseMtimeMs is a number and the disk holds another version -> Conflict{diskMtimeMs}
   1b if create == false and the destination does not exist         -> NotFound       [B17]
   1c if create == true  and the destination DOES exist             -> AlreadyExists  [X16]
   2  denormalise(text, flags) in the CORE; more than 8 MiB of it   -> TooLarge       [M51]
   3  tmp = dir/".<name>.tmp-<pid>-<counter>"      (leading '.', same directory)
      — the ONE temp-name helper, `tempPath`; every temp file in the app comes from it, §7.3 case 1
        (the `.rn-` name of case 10 is the note itself, and has a helper of its own)
   4  open tmp: write, create, exclusive, mode 0o600
   4b copy the old note's extended attributes and ACL to tmp; a failure is logged and ends nothing
      (macOS: an ACL that was given to the note itself is lost, KNOWN-ISSUES X-18)
   5  write all of it
   6  fdatasync
   7  restore the destination's prior group and mode if it existed, else 0o644        [M68]
   7b lstat(tmp) -> mtimeMs, len, for the answer
   7c look at the destination AGAIN: gone -> NotFound; there after all, with create -> AlreadyExists;
      not the same file as in step 1, or changed -> Conflict{diskMtimeMs}
   7d record the SelfWrite fingerprint                                                [§3.5]
   8  rename(tmp, abs)
   8b Linux: fsync the folder; the save has landed, so a failure here is not an error [M66]
   11 on any error between step 4 and step 8: delete tmp
   ```
   `baseMtimeMs` is `number | null` on the wire, and the core's thread refuses `undefined`, which is
   what a dropped field arrives as. Another version in step 1 is another time in whole milliseconds,
   which is all that the page knows. For the last 16 notes that the core has read to the page or
   saved it also compares the microseconds and the size, because a program that formats a note as
   soon as it is saved writes within the same millisecond. Step 7 uses `0o644` for a new note — what
   most editors do — and `0o600` when the first text of a new or empty note is a credentials note. A
   note that has text keeps the rights that somebody gave it. When the old group cannot be kept, the
   other one gets no right that not everybody has. A file named `<stem>.conflict-<digits>.md`, or
   with `-<n>` behind the digits, is the copy that *Keep mine* makes (case 7): nobody may read it
   who may not read `<stem>.md` in the same folder, and it gets `0o644` at most. Step 7b looks at
   tmp and not at the note: after the rename that could be another program's file, and the editor
   would take its time as its own base and overwrite it. Step 7c is there because steps 4 to 7 take
   milliseconds, in which another program can save, delete or create the note; with `baseMtimeMs:
   null` ("Overwrite it", case 7) only its absence counts. Step 7d is before the rename because the
   event for that can arrive at once. Step 8b closes M66: without it the flush in step 6 is half a
   durability guarantee, because on ext4 the rename is durable only when the journal commits.
3. **Nothing is ever silently overwritten and nothing is ever silently discarded.** Every path below
   resolves to one of: write, refuse-and-tell, or prompt. There is no fourth outcome.

### 7.2 Autosave contract (normative, frontend obligation)

800 ms of typing idle, **or** 5 s since the first unsaved keystroke, whichever comes first; and
unconditionally on note switch, window blur, `visibilitychange` to hidden, and the close handshake.
The journal page does the same, with 700 ms. `Mod-s` flushes and returns `true` to suppress the
engine's own save dialog. The core does no autosave timing and holds no dirty buffer. Maximum loss on a
hard power cut: **800 ms idle-triggered, 5 s under sustained typing.** There is deliberately no journal
or WAL. A crash of the page alone loses far less: the main process holds the unsaved text in memory and
the reloaded page puts it back (§0.64 E117). A difference between two times is taken from
`performance.now()`, never from the clock, which can be set back. A scroll puts a save that is due off
in steps of 120 ms, for as long as it lasts.

**A save that the app starts by itself** has the known base time and `create: false`, runs on the one
write chain, and looks at the vault and the note again after each wait. So it cannot overwrite another
program's text, bring back a note that is gone, or write into another vault. Discard, another note, a
delete and a lost vault stop every timer.

**A refused save is told, and tried again.** The buffer stays dirty and editable:

- `conflict`: **autosave stops for that note**, and a non-blocking bar offers *Keep mine* (case 7) or
  *Reload from disk*. Nothing is tried by itself.
- `notFound` for the note itself: tried again after 1 s, with no bar, because some programs save by
  deleting the file first. Refused again 2 s after the first time, the note is gone (case 5).
- `vaultLost`: case 8.
- anything else: the bar `This note is not saved. <reason>  [ Try again ]` at once, and another try every
  5 s while the note is dirty; after `tooLarge` only when the text has changed. The first good save
  takes the bar away.

The journal has the same bar with its own words, drawn while its page is in front.

### 7.3 The enumerated paths

Each row states the **invariant** and the **test that proves it**. Every test listed is mandatory.

**1 — Killed mid-save.** *Invariant:* the note on disk is always either the complete old content or
the complete new content, never truncated, never torn, never a temp file left behind. *Mechanism:*
temp + `fdatasync` + rename in the same directory, so the rename is atomic with respect to readers
**and** to power loss. *Test:* write in a loop while `SIGKILL`ing the process; after each kill
assert the file hashes to either the old or the new content, and that the next vault open leaves
**zero** `.tmp-` files. *Temp sweep, amended (M67):* the sweep unlinks a candidate on sight when the
PID embedded in its name is not a live process (`kill(pid, 0)` → `ESRCH`); the one-hour mtime rule
applies only to temps whose PID **is** live (another instance may be mid-write). The hour-only rule
is STRUCK, because crash debris created minutes before the next launch survived it — and in a synced
vault it would already have been replicated to every other device. A temp that was last written more
than 60 s before the computer was started goes whatever its PID, because after a power cut that number
can belong to any program. A `.rn-` file is never deleted: it is a note in the middle of a rename (case
10). A temp of our own that could not be deleted after a save is tried again after the next save and at
the next opening of the vault, because it can hold the text of a credentials note.

**2 — Quit / window close with a dirty buffer.** *Invariant:* no quit discards unsaved text without
either writing it or telling the user exactly what would be lost. *Mechanism:* §1.6's handshake. A
**rejecting** flush cancels the close and shows the modal; only a flush that does not return falls
through to the watchdog, and that path logs what it discarded. *Test:* (a) type, ⌘Q, assert the file
contains the typed text before the process exits; (b) make the destination unwritable (`chmod 000`
the parent), type, ⌘Q, assert the window is **still open** and the modal is showing; (c) withhold
the page's answer, ⌘Q, assert the app exits at ~2 s and logs the discard, and with typed text only
at the hard cap; (d) hang a write, ⌘Q, assert the app exits at the hard cap and not before.

**3 — Delete the open note while dirty (B17).**
*Invariant:* the trashed file is never resurrected, and the buffer is never dropped without a prompt.
*Mechanism — the order is normative and is the whole fix:*
```
1  cancel BOTH autosave timers
2  if dirty:  modal — "<name> has unsaved changes."
              [ Cancel ]  [ Save and delete ]  [ Delete without saving ]
              (Cancel is the default and is focused)
3  if "Save and delete": await flushNow(); on reject, ABORT the delete and show the error
4  clear dirty; clear the frontend's activePath
5  invoke delete_entry(path)      -> the core clears its open note in the same command (M54)
6  view.setState(EditorState.create({ doc: '', extensions }))   -> the pane is EMPTY
```
Step 1 before step 5 is what makes the race unwinnable; `create: false` (§7.1 rule 1) is what makes
it unwinnable even if step 1 were skipped. The editor closes to an empty state — a `(deleted)` tab
marker is STRUCK, because two divergent copies of a note the user believes deleted is the worst
outcome in this document. *Test:* type into `Misc.md`, delete it, wait 6 s (past both timers);
assert the file does **not** reappear, assert the user was prompted before the buffer was dropped,
assert the Trash holds the pre-edit copy and nothing holds a post-edit copy. On Linux the core's
tests give it a Trash of its own (`XDG_DATA_HOME` in the temp folder) and read what is in it, on all
three branches ("what goes to the trash is what the button said"). A **refused** trash leaves the
note in the vault ("a refused trash keeps the note, and an accepted one holds it").

**Two normative additions the original spec did not name** (Z5), both in `editor.ts`'s
`guardDeleteOfOpenNote()`: a **resolved flush is not proof of a write** (the write path resolves
early when the note is not 'live', so a conflicted note would otherwise walk past the abort check
having saved nothing), and `settleWrites()` is awaited **twice** — once at step 1 and once after the
modal answers — because §7.2 flushes on blur, and the user can blur while the modal is up. **F3's
window closes with the second await:** a write already past step 1b when the delete lands would
otherwise resurrect the note via step 8's rename, and cancelling the timers cannot stop a write
already running. One residual, stated rather than solved: if a blur flush lands while the modal is
open and the user picks *Delete without saving*, the Trash copy holds the **post-edit** content —
a labelling imprecision that errs toward keeping the user's text. Owners: the modal is **01**
(`src/modal.ts`); steps 1–4 are **03** (`src/editor.ts`, one exported async function); steps 5–6 are
**01** (`src/entry-flows.ts`'s `deleteFlow()`, which performs no delete on `'abort'`).

**4 — The open note is renamed (in-app).** *Invariant:* external-change detection keeps working, and
the editor's `baseMtimeMs` stays valid. *Mechanism:* `rename_entry` updates the core's open note in
the same command when the renamed node **is, or is an ancestor of,** the open note (M54); the
frontend updates its `activePath` and the tab label from `RenameResult.path`. Without it, the open
note is a path that no longer exists, `nc://note-external-change` never fires again, and the editor
shows stale text forever. *Test:* rename the open note, edit the file from a shell, assert **exactly
one** `nc://note-external-change`.

**5 — The open note is renamed or moved externally.** *Invariant:* the buffer is never written to a
path the user did not mean. *Mechanism:* the watcher reads the tree again and emits
`nc://tree-changed`; the frontend's `activePath` no longer resolves. This is asked after every new tree,
also with the journal, a book or a file in front. Two more ways say the same: the note cannot be opened
again (`notFound`), and a save of it is still refused with `notFound` 2 s after the first time (§7.2).
The editor **stops autosave**, marks the buffer read-only, and shows the bar `This note was renamed or removed outside the app. [
Save as… ] [ Discard ]`. It does **not** silently follow the rename — rename pairing is unreliable
and following a mis-paired rename writes the buffer into the wrong file. *Save as…, specified
(X16):* this button **is** the app's Save-As and the only producer of `create: true`. It opens the
same inline name editor as a rename, defaulted to the note's old basename, rooted at the old parent
folder. On commit it calls `writeNote(newPath, text, flags, baseMtimeMs: null, create: true)`; an
existing destination comes back `alreadyExists` and the editor stays open. On success the frontend
adopts `newPath` as `activePath`, updates the tab label and the inline title, clears the bar, and
resumes autosave against the new path with the receipt's `mtimeMs` as the new base. `[ Discard ]`
drops the buffer to the empty state and writes nothing, ever. *The way back:* when the path is in a new
tree again, or `nc://note-external-change` names it, the note is an ordinary one again and the bar goes:
a clean buffer is read again, and a dirty one is saved **with its old base time**, so a file that changed
meanwhile answers with case 7's bar. The user need not do anything. *Test:* `mv Misc.md Other.md` from a
shell with a dirty buffer; assert no write to either path and that the bar appears. Then `Save as…`
into a fresh name and assert exactly one write, with `create: true`, to that name; repeat into an
existing name and assert `alreadyExists` and **zero** writes.

**6 — A folder is deleted while a note inside it is open.** *Invariant:* identical to case 5 — the
containing folder's disappearance is a coarser version of the note disappearing. `delete_entry` on a
folder clears the core's open note if that note is a descendant. *Test:* open `A/B/n.md`, delete `A`
in-app with a dirty buffer; assert the prompt from case 3 fires and nothing under `A` is recreated.

**7 — Concurrent edit from another application.**
*Invariant:* an edit made elsewhere is never silently clobbered. *Mechanism:* the `baseMtimeMs`
conflict guard. If the disk mtime differs from the base the editor read, the write is refused with
`Conflict { diskMtimeMs }`, autosave stops for that note, and the bar offers *Keep mine* / *Reload
from disk*. *Keep mine* first puts the other version beside the note, as `<name>.conflict-<seconds>.md`
(`src/conflict-copy.ts`), and then saves **with the time of the version it copied**; if a newer one came
meanwhile, the bar is back. When no copy can be made (not UTF-8, more than 8 MB, the disk refuses),
nothing is written before the user has answered `Overwrite it` to *"The other version could not be
kept."*; Cancel is the default, and only this answer sends `baseMtimeMs: null`. *Reload from disk* drops
the text that was unsaved at the click; when words were typed, or *Keep mine* or *Save as…* clicked, while it
still reads, it does nothing. If the buffer is **clean** when `nc://note-external-change` arrives, the editor silently
reloads; the caret, the selection and the line at the top stay with the text around them. While the
title is being edited or a word is being composed, the reload waits for the end of that. *Test:* open a note, edit it from a shell, type in the app; assert exactly one `conflict`,
assert the disk file still holds the shell's content, assert no write occurred.

**8 — The vault root is deleted, renamed or unmounted (M57).** *Invariant:* the app never autosaves
into a path whose root is gone, and never draws a vault that no longer exists. *Mechanism:* the core
emits `nc://vault-lost { path }`, drops the vault, and does **not** rescan. It does the same when
the vault's disk does not answer and the user turns to another vault (§8.5); a save that waits for
that disk is then refused, so the page keeps its text. The frontend MUST: stop autosave, mark the
buffer read-only with a banner, freeze the tree, and offer `[ Re-open ] [ Switch vault… ]`. After
Re-open the note that is on the screen comes first: the core is told its path, and it is read again or
saved with its old base time; `lastNote` is opened only when no note is held. *Test:*
open a vault on a removable volume, eject it; assert the banner, assert zero writes afterwards.

**9 — The vault lives on iCloud Drive / Dropbox / Syncthing.** *Invariant:* the app's own writes
never produce a sync conflict of the app's making, and a sync client's writes are treated exactly
like another app's. *Mechanism:* temp+rename inside the same directory (never a cross-directory
move, which some clients handle as delete+create); the `.`-prefixed temp name, which every client
ignores; and the PID-aware sweep from case 1 so debris is not replicated. Sync clients that rewrite
mtimes are handled by the conflict guard as case 7. **iCloud Drive is OUT OF SCOPE by user ruling
(E60)** — the evicted-placeholder path was never measured and is out of scope; Dropbox and OneDrive
are unmeasured too and are not claimed (**DATA-LOSS gap G-d is CLOSED**, E60). What case 9 claims is what was measured: two real Syncthing
daemons, a real divergent edit, `electron-shell/sync-client.test.mjs`. That run was made with the core
before this one and is still to be repeated (KNOWN-ISSUES X-23, DATA-LOSS gap G-i). **Network
filesystems (NFS, SMB) emit no watcher events at all.** The vault still works, the watcher STARTS
(`watching: true`, so the degraded banner is never drawn), and **there is no refresh affordance and
there will not be one** (§0.12.2). Such a vault picks up external changes on the next RE-OPEN:
switch to another vault and back, or restart (on macOS also by the look of §0.22.7). *Test:* run the write-loop from case 1 inside a
directory that a second process is concurrently `rsync`ing; assert no `.tmp-` file survives and no
note is truncated.

**10 — Case-insensitive APFS vs case-sensitive Linux.** *Invariant:* a case-only rename never
destroys the file, and a name that collides only by case is refused rather than silently merged.
*Mechanism:* on rename, if the destination exists **and** they are the same file (compare
`dev`+`ino`), it is a case-only rename: perform it as `old → dir/".<name>.rn-<pid>-<counter>" →
new` in the same directory, restoring `old` if the second step fails. **The intermediate name has a
mark of its own, `.rn-` and not `.tmp-`, because it is the user's note and no debris:** the crash sweep
never deletes it, and the next open of the vault gives it back a name (`temp-names.ts`). Like a temp it
is invisible to the scanner (§3.6 skips dotfiles) and legal for G8. Otherwise `AlreadyExists`.
Collision detection is **case-insensitive on macOS, byte-exact on Linux**, matching the filesystem
the write will actually hit. **The frontend never auto-renames a user-typed name** — silently
turning `Ideas` into `Ideas 1` is how people lose track of notes; auto-numbering happens only for
the system-generated `Untitled`. *Test:* on APFS, `notes.md` → `Notes.md` succeeds and the file
still exists with its content intact; a second file `NOTES.md` created from a shell then renamed to
`Notes.md` is refused.

**11 — Filename characters legal on one OS and not the other.**
*Invariant:* this app never creates a file that another machine holding the same vault cannot check
out. *Mechanism (M52) — two different functions, because they answer two different questions:*

| Function | Applied to | Rule |
|---|---|---|
| `validateName` | **creation and rename targets only** | rejects `\ / : * ? " < > \|` and U+0000–U+001F; empty or whitespace-only; `.` or `..`; leading/trailing space; trailing `.`; the Windows device names `CON PRN AUX NUL COM1..9 LPT1..9` with or without an extension; longer than 255 UTF-8 bytes. Deliberately stricter than either OS's minimum, because vaults get synced onto Windows. |
| `validateRelForLookup` | **every path arriving over IPC for resolution** | rejects **only**: NUL, a leading or trailing `/`, any empty component, any `.` or `..` component, more than 255 components. |

A single function requiring every component of a *lookup* path to pass `validateName` is
STRUCK: it made legitimate notes **visible but permanently unopenable** — a directory named
`Archive ` or `v1.` is legal on ext4 and reachable through a sync client, and every
`read_note`/`rename_entry`/`delete_entry` through it would be rejected before resolution ran. The
traversal guarantee comes from `resolve()` walking the scanned tree, not from character rules.
Live enforcement in the rename/create editor is a `beforeinput` handler that drops rejected
characters before they land, flashing `.bad` for 200 ms; the name-level rules run at commit and the
editor **stays open** on failure. Nothing is silently accepted-then-rejected.
*Test:* create `Archive ` and `v1.` from a shell inside the vault, then open, rename and delete a
note inside each through the app; all three succeed.

**12 — Symlink loops.** *Invariant:* the walk terminates, and no path in the tree escapes the vault
root. *Mechanism:* the walk looks at each entry with `lstat`, which does **not** follow, so a
symlinked directory is a symlink and no folder, and is skipped at walk time. Loops are structurally
impossible, and every absolute path the core touches is the root plus a chain of names read from
folders inside the vault, none of which is `..` and none of which is a symlink. `realpath` is
deliberately **not** used as a check — it is a system call per validation and a race between the
check and the use; the tree is the check. (A name that is swapped for a link after the walk is
KNOWN-ISSUES X-16.) *Accepted limitation:* symlinks are skipped **entirely**, so a vault that
stitches in an external folder shows it as absent with no error. *Test:* `ln -s .. loop` inside the
vault; assert the walk completes, the tree has no `loop` row, and
`read_note("loop/../../etc/passwd")` returns `invalidPath` with nothing outside the root opened
(verified at the syscall level).

**13 — Traversal.**
*Invariant:* nothing outside the vault root is ever opened. *Test:* `read_note("../../etc/passwd")`,
`read_note("/etc/passwd")`, `rename_entry("a.md", "../b.md")`, `create_note("", "../x")` → all
`invalidPath` / `invalidName`, verified at the syscall level.

**14 — A note that is not valid UTF-8.** *Invariant:* the file's bytes are never destroyed by a
lossy round trip. *Mechanism:* `read_note` validates the bytes (`isUtf8`) and returns `notUtf8` —
**never** a lossy decode, because a lossy decode followed by an autosave permanently rewrites the
file. A read-only lossy-preview fallback is STRUCK: it is one bug away from exactly that outcome,
and the banner it proposes protects nothing that refusing does not. *Test:* T2.6.

**15 — A note larger than the cap (M27).** *Invariant:* the memory position is not blown by one
pathological file. **`MAX_NOTE_BYTES = 8 MiB`**, and `read_note` returns `tooLarge { path, bytes,
limit }`. A 32 MB guard is STRUCK — with the measured headroom of the day, a 32 MB rope plus a
height map is exactly where the position dies, and a 32 MB note is ~35 MB of JS heap. The UI copy:
`This note is 47 MB — too large to open (the limit is 8 MB).` There is no truncated preview and no
read-only fallback — a truncated view the user might edit is a data-loss path, not a feature.

**16 — Watcher exhaustion / degradation.** *Invariant:* the user is never left believing the tree is
live when it is not. *Mechanism (§0.12 E14):* `ENOSPC` or `EMFILE` from a watch →
`nc://watch-degraded { reason: "watch-limit" }`, any other error → `"watch-error"`, but for a folder
below the root that nobody may read or that has just gone: the tree shows nothing of what is in it,
so nothing there can be old, and it is watched once it can be read. Either reason draws the
**`.watch-degraded` banner** — a 48px two-line bar in the §3.3 slot, `role="alert"`, ranked below
`.vault-lost` and above `.cap-banner`, carrying one `.chrome-btn` labelled **`Refresh`** bound to
`rescan_all()`. It is cleared from `applyVaultInfo` when `VaultInfo.watching` comes back true; a
rescan that failed to restart the watcher leaves the bar up. There is no polling fallback — polling
5,000 files every 30 s is exactly the background cost this product exists to avoid. (The look at the
folders' times on macOS, §0.22.7, stands beside a watch that works, and reads no file.) **The button's
LABEL is normative, not cosmetic.** Both hint strings of the core (`degradeHint` in
`core-ts/src/watcher.ts`) end *"Use Refresh to pick up changes."*, and that sentence is shown in
this bar's own tooltip. Rename the button and the copy becomes a lie. *Test (via injection on both
platforms):* a test seam in `watcher.ts` makes a watch fail with `ENOSPC`; open the fixture vault
and assert exactly one `nc://watch-degraded`, a `.watch-degraded` bar whose line names the reason,
whose tooltip carries the core's hint and whose only `.chrome-btn` reads `Refresh`, a tree that
still paints, and that `rescan_all()` from **that button** still refreshes it.

**17 — Drag-to-move (command 24, user feature).** *Invariant:* a drop moves the entry and never
refuses on collision, and it cannot move a folder into itself. *Mechanism:* Obsidian's file-explorer
drop, transcribed — a move is a rename with `getAvailablePath` uniquification, so the returned path
is the FINAL one (`Foo 1.md`), adopted never recomputed, exactly like `rename_entry`'s. The core
refuses a folder into itself or a descendant with `invalidPath`, and a move onto the existing parent
is a no-op. Moving the **open note**, or an ancestor of it, updates the core's open note and the
frontend's `activePath` exactly as case 4 does. *Test:* drop a note onto a folder with a name
collision; assert one write, the final uniquified path, and that the original is gone. Drop a folder
onto its own child; assert `invalidPath` and nothing moved.

**18 — Secret notes and secret-entry deletion (user feature).**
*Invariant:* a secret file's bytes never surface as content search hits, and a secret entry's delete
is confirmed and does not touch the Trash. *Mechanism:* a `cairn-type: secrets` note is marked in the
tree from command 25 and its bytes are skipped by content search (§4.1); its entries are deleted
through the modal-confirmed **Delete secret** dialog, which has NO Trash and therefore no `focusId`
(Return lands on Cancel). *Test:* a vault holding a secret file and a plain note with the same text;
assert a content search hits only the plain note, and that a secret-entry delete writes the block
away only after the confirm.
*Creating one:* an empty file is an ordinary note, and a credential typed into it would be visible and
searched. So `create_note` gets the template as its `text`: the core writes and flushes it beside the
name, `0o600`, and then gives it the name with a hard link, which replaces nothing. On a disk without
hard links the name is claimed first, by an empty file that a rename replaces at once; when that rename
fails, the empty file is deleted again, so no ordinary note keeps the name (an app that is killed between
the two can leave one, KNOWN-ISSUES X-21). *Test:* close
the app while the name of a new secret file is still being typed; the file has its template.

**19 — The delete confirm, and a multi-delete.**
*Invariant:* a non-dirty delete is still confirmed, and a shift-selection of N entries asks N times.
*Mechanism:* the confirm is Obsidian's own dialog, transcribed — title `Delete file` / `Delete
folder`, the full name WITH extension, `It will be moved to your system trash.`, a non-empty
folder's two amber rows, Cancel + solid-red Delete with Delete focused and an X that answers Cancel;
Obsidian's "Don't ask again" checkbox is deliberately not transcribed. Delete applies to a whole
shift-selection, and Obsidian's shape is transcribed: **N files mean N sequential confirms**, each
with its own name, and a Cancel stops the sequence rather than skipping to the next file. A folder
swallows its selected descendants (deleting it deletes them; a second confirm for a note already
gone would read as a bug). *Test:* shift-select three notes and one of their folders; assert the
folder's confirm swallows its children and that Cancel stops the sequence with the remaining files
untouched.

#### 7.3.1 The trash backend — `shell.trashItem` on macOS, never Finder (Z8)

**Normative.** On macOS, `delete_entry` with `permanent: false` MUST trash through Electron's
`shell.trashItem` in the main process, which calls `-[NSFileManager
trashItemAtURL:resultingItemURL:error:]`. It MUST NOT go through Finder: that is an Apple Event to
another application, with a TCC Automation prompt that would come back on every rebuild (the ad-hoc
requirement is a bare `cdhash`), and a Deny there turns every later delete into `trashUnavailable`.
It MUST NOT start a program either.

**Put Back survives, and that is a measurement rather than an argument.** `trashItemAtURL:` was
observed on macOS (arm64) to write the same `ptbL`/`ptbN` records Finder does, keyed by the new name on
a collision while `ptbN` keeps the original. The probe used a throwaway disk image, so it never wrote
to the user's real Trash, and ran to completion **with the screen locked and raised no TCC prompt**,
which an Apple Event could not have done.

**`NSAppleEventsUsageDescription` is correctly ABSENT** from the app's Info.plist rather than missing
from it: the app sends no Apple Event, so the key it lacks is a key it must not need.

**Regression guard, normative:** a refused trash MUST leave the note in the vault, byte-unchanged,
and answer `trashUnavailable`; the core waits for the answer, so a save cannot come between. Tests:
"a delete that the real trash refuses keeps the note, byte for byte" (`trash-refused.test.mjs`, the
real trash of either system), "on macOS too, a refused trash keeps the note and a late save does not
bring it back" (`dataloss.test.ts`) and "on macOS the main process moves the entry to the trash"
(`client.test.ts`). `mac-app.test.mjs` does it with the signed app: the note lies in the real Trash with
the same bytes, and the Finder's own Put Back brings it back; it runs on GitHub's Mac only, before
anything is published (§9 E5). A way back through Finder is invisible in all of them, so it is this
paragraph that forbids it. On Linux the core has a trash of its own (`core-ts/src/trash.ts`, the freedesktop
Trash specification 1.0): the home trash, or `.Trash/<uid>` or `.Trash-<uid>` at the top of the disk
the note is on, with the record written first. That record (`.trashinfo`) MUST name the place the entry
came from and its `DeletionDate`: without them a Linux file manager cannot put a deleted note back. The
trash starts no program. Its refusals are tested ("a
refused trash leaves nothing in the trash either", `dataloss.test.ts`; `trash.test.ts`).

### 7.4 The tab strip (M56)

**Owner: 03**, in `src/tabstrip.ts`. **Two FIXED tabs (user ruling): the note tab
and a second `Memoir` tab, neither closable** — *"Two tabs will be always on this app. Fixed. Can't
close!"* There is no close button anywhere in the strip, so the old dirty-close table is void: there
is no control left that discards anything, and the dirty-close guard lives on the paths that still
tear down (quit, vault switch, delete).

| Situation | Required behaviour |
|---|---|
| no document open | the note tab is **NOT RENDERED**, and the pane is **EMPTY** (§0.45 E91 deleted the `No note open` line; §0.30 E71 deleted the `+`). The Memoir tab shows whenever a vault is open |
| the empty state | **does not exist** — the element is deleted at the user's request. spec-03 §7.2's rejection of the CM6 `placeholder` extension is unaffected and still right: nothing replaces this, a placeholder least of all |
| the caret, with no note open | **there is none** (§0.45 E92). `open === null` reconfigures to `EditorView.editable.of(false)`, not merely `readOnly`: readOnly is a transaction filter and leaves `contenteditable="true"`, so Chromium kept blinking a caret in a pane with no document. `detached` and `vault-lost` deliberately KEEP theirs — their text stays selectable for `Save as…` |
| switching | click, or **Mod-1 / Mod-2** for the note / Memoir tab. Exactly one carries `.is-active`; the inactive style is Obsidian's own (transparent, no ring, no curves) with an inset hover pill on `.tab-inner` |
| `(deleted)` tab marker | **does not exist** — struck with the old `(deleted)` row |

### 7.5 Startup

`current_vault()` returns `VaultState` (§1.5), which distinguishes **`none`** from **`loading`** and
is the difference between "no vault configured" and "a walk is in flight". **`{state:'none'}` renders
the shell and nothing else** — §0.44 E89 deleted the first-run `Open folder as vault…` panel, and
the route to open one is the vault bar's own switcher, which is drawn in every state.

**A normal launch reopens the last vault `state.json` recorded**, through the core's
`startupOpen()` — not a §1.3 command. A hermetic run with a fresh state directory has no `last_note`
or `vault`, so nothing is open at boot and the shell renders.

**The window is built hidden, MAXIMIZED, then shown** (§0.26 E65): `win.once('ready-to-show')`
maximizes the hidden window and then calls `show()` / `focus()` / `webContents.focus()` — all three
measured necessary, because the live-preview reveal is gated on focus and an unfocused window
renders its markdown (§0.23.3 E48). Never under `--pixeltest` and never headless. The start MUST NOT
wait for the vault walk: `startupOpen()` returns when the open has begun.

### 7.6 `state.json` — one file, one schema (M25)

Location: `<appData>/com.cairn.app/state.json` — `~/Library/Application Support/com.cairn.app/` on
macOS, `~/.config/com.cairn.app/` on Linux. Never inside the vault, and nothing in the code
hardcodes either path (the shell resolves it from the identifier, §9 E1). There is no second file.

The schema is **per-vault keyed**, because a flat one holds exactly one vault's
`expanded`/`last_note` and switching A→B→A would lose A's expansion:

```jsonc
{
  "v": 1,
  "vault": "/Users/me/Notes",                    // the last-open vault, or absent
  "recents": ["/Users/me/Notes", "/Users/me/Work"],   // max 8, MRU, deduplicated by canonical path
  "sidebar_w": 412,                              // GLOBAL, not per-vault; absent = never resized
  "explain_h": 320,                              // §0.56 E109; GLOBAL; absent = never resized; 140..4000
  "vaults": {
    "/Users/me/Notes": {
      "sort": 0,                                 // u8 0..3
      "expanded": ["Projects", "Projects/2026"], // folders only, max 2000, silently truncated
      "last_note": "Misc.md",
      "scroll_top": 0,
      "bookmarks": {                             // §0.55 E108; max 500, sanitised
        "Books/Holes.epub": { "chapter": 3, "href": "OEBPS/ch4.xhtml", "offset": 0.42, "progress": 0.37 }
      }
    }
  }
}
```

`expanded` is capped at **2,000** — 500 is too small for a real vault (it silently loses expansion a
heavy user notices) and 4,096 is a 250 KB prefs file; 2,000 paths is ~60 KB. **Missing vaults are
pruned on launch** (`pruneMissingVaults` in `core.ts`): a recents entry whose folder is certainly
gone does not survive the next start (one on a disk that does not answer is kept), so the popover's
`(missing)` row describes a folder that went while the app was running, or one whose disk does not
answer in time (KNOWN-ISSUES X-19).

`sidebar_w` is **GLOBAL, not per-vault** — it is a property of the window the user
arranged, not of the notes in it, which is also why it is applied ABOVE the per-vault early return:
a resize with no vault open still persists. It is optional, and absence means **"never resized"**,
so a fresh install serialises no width and the page keeps the 412 default. The core bounds a stored
value to `[120, 4000]` on both apply and load — a hand-edited file cannot ship a 0px sidebar — and
deliberately does **not** clamp against the window, which only the page knows the width of.

`explain_h` (§0.56 E109, the reader's explanation band height) follows `sidebar_w` in every
respect: GLOBAL, applied above the per-vault early return, optional, and its absence means "never
resized" (the band opens at 320), and never clamped against the window. Its band is `[140, 4000]`:
a value outside it is refused on apply, so the stored height stays, and dropped on load.
`window-args.mjs` repeats that band when it reads the raw file for `additionalArguments`, and a test
pins the two copies together.

`bookmarks` is keyed by the vault-relative `.epub` path (§0.55 E108), capped at **500**, and
omitted when empty so a fresh file keeps its old bytes. The core clamps `offset`/`progress` to `0..1`,
drops a malformed entry alone, and never lets a hand-edited file carry a path or href past its
sanity bound. An in-app rename/move re-keys the frontend's map in the same transaction.

Written with the same atomic routine as note writes (§7.1 rule 2, minus the conflict check),
debounced 1,000 ms, and flushed unconditionally in the `confirm_close` path **after** the editor
buffer. At the start the file is read up to 3 times, 50 ms apart, before it counts as unreadable. A file
whose content cannot be used gives the defaults — never an error dialog,
never a startup failure — **and is kept**: before the first write that would replace it, it is copied
to `state.json.bad-<seconds>` beside it (a file that cannot even be read is renamed to that), and if
that fails the write does not happen. One value of the wrong type costs that value only. The `vaults` map is pruned to the 8 entries in `recents`.

**The identifier is settled: `com.cairn.app`** (§9 E1), and it decides this path. It is **stable
because churning it is pointless, not because change is dangerous**: there is no installed base to
strand (the repo is public, §9 E5), and a change would cost one `mv` of one directory before
the next launch.

#### 7.6.1 The read path — `expanded` and `scroll_top` (Z2)

**Folder expansion and sidebar scroll position must survive a restart, and they do.** The write half
was fully wired while `VaultInfo` carried neither field, so `main.ts`'s `applyVault()` reset both on
every vault open.

**Ruling: `VaultInfo` carries them. There is no separate command for it.** Every consumer of this
data already awaits a `VaultInfo` (from `open_vault`, `current_vault`, `rescan_all`, and again off
`nc://vault-opened`), so a separate `get_ui_state` call would be one more round trip, one more await
on the boot path, and a second chance for the two answers to disagree.

- `core-ts/src/vault.ts`: `vaultInfo(…)` takes `expanded` (folders only, already truncated to 2,000)
  and `scrollTop` (finite, ≥ 0) as parameters — they come from `prefs.ts`, not the tree, exactly as
  `lastNote` does.
- `core-ts/src/prefs.ts`: one reader, `PrefsStore.viewState(root)`, which gives an empty list and 0 for
  an unknown vault, already sanitised.
- `src/ipc-types.ts` and `src/main.ts`: the fields, and `applyVaultInfo()` passes them to
  `setExpanded` / `setScrollTop` instead of the empty defaults.

**The key must be one spelling.** `viewState`'s `root` is the same string as `VaultInfo.root` and
the same string `save_ui_state` writes under; a key differing by one character makes the whole read
path silently inert. **Tests (mandatory):** core — `viewState` returns the defaults for an unknown
vault, exactly what `save_ui_state` wrote for a known one, `expanded` truncated at 2,000 and
`scroll_top` 0 for a persisted `NaN`/negative; frontend — both are applied **only when
`switched` is true** (never on a rescan of the vault already applied, which would stomp every folder
the user has expanded since), in the order `setExpanded` → `await drawTree()` → `setScrollTop`,
because `setScrollTop` clamps to live content. **Then the last note is asked for, and `secret_notes`
right behind it.** The opening does not wait for the marks, and they are asked for on every path: also
when there is no last note, or it cannot be read. Until they come, a credentials note has an ordinary
row in the tree; the viewer and the search look at the note's own text and need no mark.

## 8. The memory position — retired

**THE MEMORY POSITION IS NOT GATED.** G5a and the whole memory thesis were retired by user ruling
(*"Fuck memory efficiency. We'll optimize later."*), and §8.1–§8.4's numbers were five-process
Tauri/WKWebView measurements of a stack that no longer exists. **The measurements are not
withdrawn** — the measured **~15 B of `phys_footprint` per byte of minified JS** stands as a
measurement — but nothing enforces them. **Optimisation is deferred, not abandoned:
re-measure on Electron before designing around any number that stood here.** The section numbers
below are kept as tombstones because code cites them.

#### §8.1 — DELETED (the `phys_footprint` metric and process attribution. The one rule that survives: **a locked screen invalidates graphics and memory numbers — refuse the run, do not disable the check**.)

#### §8.2 — DELETED (the 86.9 MB composition and the marginal-cost ladder).

#### §8.3 — DELETED (the per-platform verdicts and the 2× projection).

#### §8.4 — DELETED (the Tauri cold start; G6 is not enforced until Electron is measured — §6.5).

### 8.5 Threads (M40)

| Thread | Count | Lifetime |
|---|---:|---|
| Electron's main thread, with `client.ts` | 1 | process |
| `cairn-core` | 1 | process; every command, the watcher and `state.json`, one command at a time |
| `cairn-search` | 4 + 1 | from 1 s after a vault is opened; one that has worked is replaced 30 s after the last search (§4.1) |
| `/bin/sh`, a child process that asks `df` and `test -d` | ≤ 1 | from the start of the core, before any vault is open |

**A program that the core starts is named by its full path**, so nothing on `PATH` can take its place:
this shell and its `/bin/df`, `cp` for what is attached to a note (§7.1 step 4b), and `/usr/bin/open` for
command 20.

**There are no locks.** One command runs to its end before the next one starts, which is what keeps a
save and a delete of one note apart. **The one exception is `secret_notes`:** it opens every note once,
which on a slow disk takes longer than a close waits for a save (§1.6), and by then the last note is
open and can be typed in. So it lets the waiting commands run after every 20 ms. It changes nothing on
disk, and its answer is right for the tree of the moment it is given, whatever ran in between. What the
main process keeps itself is only what must work while
the core is busy: "loading", and the close handshake (§1.6).

**A disk that does not answer must not take the app with it.** A thread in a system call to a dead
disk cannot be stopped. When a call that needs nothing of the open vault (opening another one, the
list of vaults) has waited 2 s, the main process asks `df` whether the disk is alive. It has 2 s to
answer, 8 s while a change is at work, and 30 s during an import, because a disk that has a flush to do
answers late. If it does not, the main process gives the held thread up, sends `nc://vault-lost`,
refuses the calls that were meant for that vault, and starts a new thread for the rest. The epoch goes
on from where it was (§1.4). Quitting works the same way: a thread that does not end in 500 ms is not
waited for. The shell that asks has 2 s to start; a question about a folder has 300 ms from the moment
it is ready, and the vault that the app starts with is asked for once more, with 1 s.

**A thread that ends by itself is replaced too** — there was no memory left, or a fault in a program.
Without that, nothing could be saved until the app is started again. The page gets `nc://vault-lost` first,
then every waiting call that needs the vault is refused and not sent a second time, and one that needs
none goes to the new thread; *Re-open* goes on from there (§7.3 case 8). It is not replaced when it
never answered, or for the fourth time within a minute. Then every call is refused with `io`, and the
bar of §7.2 says that the note is not saved. The text of both kinds of thread is read once, at the
start, because a package that is installed over an open Cairn replaces the files.

## 9. Escalations — the user's decisions, now recorded

**Every ruling in this section is settled. Nothing here is open.** E1–E4 are the four escalations
this document raised; E4a is this document ruling on a control E4's principle covers; E5 is a
standing user constraint; E6 and E7 are user decisions about Debian.

### E1 — Product name and bundle identifier

**`productName: "Cairn"`, `identifier: "com.cairn.app"`.** The bundle identifier decides the config
directory (§7.6) and the ad-hoc signature's `Identifier`. Every earlier placeholder is dead.

**The identifier that stood here before named the user's EMPLOYER** — inferred by an agent from a
home-directory account name and frozen into a reverse-DNS name as though it were the vendor. Nobody
chose it; the user struck it on sight. **The caution generalises: do not infer identity, ownership or
affiliation from a filesystem path, a hostname, a git config, an email domain or a login name, and
never freeze such an inference into a name that outlives the guess.** The home-directory paths in
the tooling are correct and must not be rewritten. **The identifier is stable because churn is
pointless, not because change is dangerous**: Cairn has no installed base (§9 E5), and a change
would cost one `mv` of one directory before the next launch. Do not churn it; do not write it up as
a hazard either.

### E2 — Linux — DELETED (macOS-only for v1; the deferral was lifted by E6 and its Tauri-era mechanism is gone).

### E3 — The Retina position — DELETED (the single-surface lever was a WebKit preference; deleted with that engine — §5.12).

### E4 — Pixel-identity vs. dead controls — **SETTLED: all four omitted**

**No inert decoration.** The user's ruling omits the two title-bar icons (the tab-list chevron and
the right-sidebar toggle), the vault bar's help `?` and settings gear, and syntax highlighting inside
code blocks. The fullscreen traffic-light hole is accepted: fullscreen is not in the feature list,
but ⌃⌘F and the green button reach it, and only there do the lights leave the strip (§5.6). No
section may draw any of them, reserve space for them, or gate on them. **E4 forbids controls that do
nothing, not features** — the Memoir page, secret notes and drag-to-move are deliberate additions
(see the last subsection here). The explanation band's disabled pronunciation badges are status
pills that report a state, not controls (§0.56 E109).

### E4a — the `panel-left` title-bar button — **RULED HERE: omitted**

The reference draws it and nothing in this document binds it, so it would ship as dead pixels or as
an invented feature. **Omitted**, and omission moves nothing: `.titlebar-left` is width-fixed at
`--sidebar-w`. `[C]`

### E5 — Distribution — **SETTLED: public repo; releases to own machines only. NORMATIVE**

The user builds Cairn, packages it, and installs it on devices they own. The only artifacts are
the GitHub releases of the single version 1.0.0, built from latest main by
`.github/workflows/release.yml` (the repo is public, so those releases are public too).
**Permanent, not a v1 simplification**, and every consequence below is engineering rather than wording.

1. **Notarization is deleted, not deferred.** No Apple Developer Program membership, no Developer ID
   certificate, no `notarytool`, no stapling. No section, spec or tool script may describe
   notarization — or acquiring a signing certificate — as future work or as the thing that would fix
   a problem.
2. **Ad-hoc `codesign -s -` is the permanent, correct signature**, as `tools/sign-macos.sh` runs it.
   §6.4's four-step order and its "rebundling by any route destroys the signature" rule are
   mandatory.
3. **Gatekeeper's first-launch story is mostly not this app's story.** `com.apple.quarantine` is set by the
   **downloader**, and a locally built `.app` carries no such xattr, so it launches with **no dialog
   at all**. A copy pulled from the release travels through a browser and DOES carry the
   xattr — clear it as README describes. `spctl`'s `rejected` verdict is expected forever either way.
4. **The `.dmg` is a copy convenience for the author's own Macs**, shipped only through the
   1.0.0 release — never a store download. §6.4's signing order applies to it unchanged.
5. **What survives, and it is the one real cost:** the ad-hoc designated requirement is a bare
   `cdhash` and the build is not reproducible, so **every rebuild is a new code identity and TCC
   Files-and-Folders grants are re-prompted after every rebuild.** A Developer ID is the only thing
   that would stop it and Cairn will never have one: **a permanent, accepted property of the app,
   not a defect awaiting a certificate.**
6. **One version: 1.0.0, from latest main.** No semver, no incrementing, no changelog automation.
   Every push to `main` rebuilds both artifacts and, only when `ci.yml` and the tests on GitHub's Mac
   have passed (the core's, the engine suites that need no window, `trash-refused`, and the signed app in
   `electron-shell/mac-app.test.mjs`), republishes the `v1.0.0` tag (upload with `--clobber`); the
   workflow can also be dispatched by hand.

### E6 — Debian/Linux is a supported dev and usage platform — **SETTLED**

Cairn is developed and used on a Debian 13 (trixie) box (GNOME on Wayland). A locally built `.deb`
installed on the user's own machine is E5's *"installs it on devices they own"* verbatim, not
distribution: `npm run package:deb` builds it with no electron-builder. **There is no Linux memory,
graphics or geometry number anywhere in this document, and none may be quoted until one is
measured — but G9 DOES run on Debian and its verdict is taken there.** The Linux trash and its
refusals are tested (§7.3.1).

### E7 — The Linux title bar — **SETTLED, and it is measured**

On Linux the 39px strip IS the title bar, and three **44 × 39** controls — minimize,
maximize/restore, close — sit flush to its right edge under `html[data-os="linux"]`; the geometry
and all four glyphs come from Obsidian's own bundle. `--macos-tl-inset` is **8px on Linux** and 88px
on macOS. **The ✕ still runs §1.6's flush handshake**: it is `win.close()`, never `destroy()`, so a
rejecting flush still cancels the quit. §0.5 E7 is the ruling;
`electron-shell/window-control.test.mjs` and `tests/frontend/window-controls.test.mjs` are its
coverage.

#### Standing user features

Each is a deliberate user feature with no E-number of its own, and each is specified where it lives:
**the Memoir page** — a fixed second tab over `ai-service` at `127.0.0.1:8770` (§0.6, §7.4);
**secret notes** — `cairn-type: secrets` files with a credentials viewer, command 25, a tree mark and
a content-search exclusion (§1.3, §3.6, §4.1, §7.3 case 18); **drag-to-move** — command 24,
Obsidian's drop with uniquification (§1.3, §7.3 case 17); **two fixed tabs** — the note tab and
Memoir, neither closable, switched by click or Mod-1 / Mod-2 (§0.6, §7.4); and **click-to-copy in a
TOTP row** — there is no `Copy` button (§0.46.6).

## 10. What an implementation agent does with this document

1. **Read §1 and §2 before writing any IPC code.** `core-ts/src/note-frame.ts` and `src/note_frame.js`
   are the only two copies of the byte layout, and nothing else may restate it.
2. **Treat any `spec-NN §X` cross-reference as void.** Every spec's cross-references were written
   against a different numbering and point at the wrong documents. Cite this contract.
3. **Where a spec section is named STRUCK in §0 or in the body, delete it** on the next editing pass
   over that spec rather than annotating it. An annotated contradiction is still a contradiction.
4. **Do not re-open a settled ruling** because a spec or an inference argues the other way. Where a
   measurement beats an assertion, the measurement wins; where this document chose, the choice names
   its loser and its reason. §9 is the set of standing user decisions, and **do not infer a vendor or
   an organisation from a path, a hostname or an account name** (§9 E1).
5. **Read §5.12 before adding any scrolling box, any `overflow` declaration or any
   `::-webkit-scrollbar` rule.** Three rules carry it: note mode has exactly **two** rendered
   scrollable boxes, every other mode's count is in §5.12.4's table (Memoir's is measured, not
   ruled), and the main frame is never one of them; the editor's `::-webkit-scrollbar` must be on
   `.cm-scroller` itself; and the tree's `scroll` handler must not force layout. G9's
   `layers.scrollers` row catches all three. **Do not write `src/vscroll.ts`** — it belonged to a
   fallback that is deleted with its engine.
