# Cairn

A pixel-identical Obsidian clone the author runs daily on **Debian and macOS** for real notes,
including a credentials note and a journal. Public software, developed in the open: GitHub
releases for the author's own machines only — never in a store,
no notarization — ad-hoc `codesign -s -` is the permanent signature and `tools/cairn.entitlements`
is load-bearing on macOS.

**Stack:** Electron 45.8.2 (`Chrome/156.0.8078.159`), the same main version as Obsidian's newest
installer, and TypeScript everywhere: the vault core on Node's own modules, the page on CodeMirror 6,
both bundled with esbuild. No framework, no bundler config, no electron-builder, no Rust, no Tauri.

**Gates that do not exist, so nobody rebuilds them:** the memory position (G5a and its build-size
children, retired by user ruling), the WebKit compositing census (G5d/G5e, engine deleted), the
CSS/JS byte gates (retired), G-CSP (this shell ships no CSP), G6 (cold start, measured on the
deleted engine, never re-derived), and G10 (live-Obsidian pixel diff — deleted with its tooling;
there is NO pixel gate against Obsidian, only G9's box edges). `tools/pixel-gate.mjs` is another
thing: it compares two builds of Cairn.

---

## 1. Where things are

**Shell** (`electron-shell/`)
- `app-main.mjs` — the main process: window creation (it loads `app://cairn/index.html`), the
  shell-owned commands that only pass something on, the wiring of the §1.6 close handshake, the dev
  reload.
- `commands.mjs` — the `cairn:invoke` handler and the shell-owned commands that hold a rule.
  `drafts.mjs` — the unsaved text that main holds for a crashed page (E117). `menu.mjs` — the
  application menu (no reload roles). `window-args.mjs` — the window's size and what the preload gets.
- `harness/` — the `CAIRN_*` test probes; `harness/index.mjs` is the table of them.
- `confine.mjs` — §0.60 E113: the `app://cairn` handler, the ai-service CORS hook and the
  `open_vault` gate; §0.61 E114: the egress rule and its levers; §0.63 E116: the clip route and
  fetch; §0.62 E115: `open_external`'s gesture check. It has no `electron` import, so
  `tests/frontend/confine.test.mjs` runs its rules under plain node.
- `preload.cjs` — the `window.cairn` bridge. `native.mjs` — loads the core and maps the commands to it.
- `build-core.mjs` / `build-app.mjs` — the two builds, into `electron-shell/core/` and
  `electron-shell/app/` (both git-ignored); both are also the gates for "does it build".
- `*.test.mjs` — real-engine suites. They need both builds, and a display (headless offscreen is what
  local runs use; CI runs only the few that need no display,
  and `release.yml` runs `mac-app.test.mjs` with the signed app on a Mac).

**Core** (`core-ts/`) — TypeScript on Node's own modules, no dependency. It runs on one worker thread,
one command at a time, so there are no locks; search has threads of its own. `src/client.ts` is its
half in the main process (the calls, the close handshake, dead disks), `src/worker.ts` the thread,
`src/core.ts` the commands. The data-loss rules are in `src/atomic-write.ts` (the save),
`src/entries.ts` (create, rename, move, delete, import), `src/trash.ts` and `src/temp-names.ts`.
`src/tree.ts` and `src/scan.ts` (the tree and its blob), `src/watcher.ts` and `src/self-writes.ts`,
`src/search*.ts`, `src/query.ts` and `src/regex*.ts` (our own pattern engine), `src/prefs.ts`
(`state.json`), `src/note-frame.ts` (§2 encoder), `src/path.ts`, `src/error.ts`. Its tests are
`tests/*.test.ts` and run with no build. `docs/spec-02-backend.md` says how it all fits together.

**Frontend** (`src/`) — `ipc.ts` is the ONLY shell seam, and `ipc-types.ts` holds the types that the
page and the core share. `main.ts` is entry: boot and wiring, owns nothing else; which document is open
is `note-tab.ts`'s, what a user does to an entry is `entry-flows.ts`'s, which vault is open is
`session.ts`'s. `draft.ts` sends the unsaved text to main (E117). `editor.ts`, `livepreview.ts`,
`properties.ts`, `tables.ts`,
`totp.ts`, `secrets.ts` (both with `credential-form.ts`), `memoir.ts` are the editor surface; `epub.ts`
is the EPUB container and `reader.ts` its surface, with `reader-render.ts`, `reader-pick.ts`,
`reader-marks.ts`, `booktext.ts` and `bookmarks.ts`; `explain.ts` is the reader's click-to-explain band,
with `explain-thread.ts` (one half of the band), `explain-render.ts` (its DOM) and `bookpick.ts` (the
word and the passage). `find.ts` is Mod-F's bar, shared by the notes and the books.
`preview.ts` (with `styles/preview.css`) is the simple preview of a non-markdown file (E112).
`tree.ts` / `treeblob.ts`, `search.ts`, `chrome.ts`, `tabstrip.ts`, `vaultbar.ts`, `menu.ts`,
`modal.ts`, `inline-edit.ts`, `name-prompt.ts`, `clip.ts`, `icons.ts`, `state.ts`, `note_frame.js` (the
§2 decoder).

`src/styles/tokens.css` is the only file that declares custom properties. `src/icons.ts` is the
only innerHTML sink. `src/main.ts` boots; if you are adding behaviour there, it probably belongs
elsewhere.

**Docs** (`docs/`) — `CONTRACT.md` is NORMATIVE and `§0` is the ruling index. The `spec-0N-*.md`
files are design detail only. `KNOWN-ISSUES.md` is the live register of what is wrong or missing —
read it before "fixing" anything that looks broken. `DATA-LOSS-VERIFICATION.md` maps §7.3's cases to
their tests.

---

## 2. Authority, and how to report a conflict

1. **A live measurement** beats everything.
2. **`docs/CONTRACT.md`** beats the specs.
3. **`docs/spec-0N-*.md`** are design detail; a section the contract marks deleted is void.

A measurement that contradicts the contract has happened repeatedly. **Follow the measurement and
report the conflict loudly** — do not quietly work around it, and do not silently rewrite the
contract. Ask before rewriting a rule.

---

## 3. Working against Obsidian

**Pixel-identity is the default for anything Obsidian has.** Where Cairn diverges, the divergence is
a user ruling, tagged `[C]` in CSS with Obsidian's own value written beside it, and pinned by a test
so nobody silently "corrects" it back. The token tags: `[M]` measured, `[S]` transcribed from
Obsidian's own source, `[D]` derived, `[O]` an Obsidian default, `[C]` a Cairn choice.

**When the question is "what does Obsidian do", read Obsidian rather than deriving it.** It is an
Electron app, so `main.js`, `app.js` and `app.css` are readable text — **in the asar the running app
actually loads**: `~/.config/obsidian/obsidian-1.13.7.asar`, NOT `/opt/Obsidian/resources/obsidian.asar`
(the stale 1.12.7 installer payload). When the question is what DOM it builds, read the constructor
in `app.js`, not only the stylesheet. Live preview's grammar is split between
`lib/codemirror/markdown.js` and Obsidian's own `hypermd` mode in `app.js` — when the transcribed
file does not carry a rule, the wrapper does.

**`tools/obsidian-live.mjs` is the Debian instrument** for asking the live app. It runs on an
isolated profile and copies the newest asar. `--config-from VAULT` and `--sidebar N` are NOT optional
for a comparison: a fresh profile is Obsidian's defaults (readable-line-length ON, sidebar 300) and
answers for a configuration nobody runs. Point it at a temp vault. Compare at an identical
`sidebar_w` and identical settings, both windows maximized, capturing from `x=0` — a clip at a
fractional CSS x resets the rasteriser's sub-phase and hides the thing being asked about.

**Never assume a dpr.** Monitors get swapped; quote every geometry number with its dpr. CDP
emulation is not a rasterisation scale.

---

## 4. Standing user decisions

| Decision | Status |
|---|---|
| Publicly developed | Open repo. No store, no notarization; ad-hoc signing only. The only artifacts are 1.0.0 releases for the author's own machines. Open the app after signing; TCC re-prompts after every rebuild are accepted. |
| Identifier `com.cairn.app` | Single source: `package.json` `identifier`. State: `<appData>/com.cairn.app/state.json`; Chromium userData is separate at `<appData>/Cairn/`. |
| Do not infer identity | Never infer identity, ownership or affiliation from a path, hostname, git config or login name. |
| Mouse, never a trackpad | Trackpad scroll feel is out of scope. |
| No memory or size goals | Retired by user ruling; optimise later. |
| IPC table closed at 30 | Command 30 is `read_file` (E112), a command of the core. The six shell-owned commands are `pick_vault`, `open_external`, `copy_text`, `read_text`, `copy_image`, `import_epub`. `open_external`'s http/https/mailto allowlist is enforced in the MAIN process and is a ruling, not an accident. |
| Renderer confinement (E113) | The page is `app://cairn/index.html`, served only from `electron-shell/app`'s realpath; `file:` is refused; `open_vault` takes only a picked, recent, already-opened or `CAIRN_VAULT` root; main adds CORS headers for ai-service's three page routes only. Not a CSP: B12 stands. Void if K6 ever puts Node in the page. |
| Egress: ai-service only (E114) | Main cancels every request from the page except http to ai-service's three routes; a SharedWorker switch, FedCM turned off (`--disable-features=FedCm`), a WebRTC UDP policy, a dead proxy and host-resolver rules close what that hook cannot see. A feature that needs the network must be added to the list. One exception: main itself fetches Merriam-Webster's pronunciation clips (E116). `open_external` still sends, only right after a real click or key press (E115). |
| No inert controls | §9 E4. The one recorded exception: `Show in Finder` on Linux errors by ruling, because the fix was cancelled. |
| Deliberate behaviours | Fixed non-closable tabs (Mod-1/Mod-2); maximized launch except under `--pixeltest`/headless; global transition ban with named exemptions; collapse-all removed; a network vault has no refresh (never draw its banner while `watching` is true); a clicked bare url does not navigate; a wikilink to a missing note does nothing. |
| User features that are NOT Obsidian's | The `totp` block, secret files (`cairn-type: secrets`), the Memoir journal page over the local ai-service at `127.0.0.1:8770`, EPUB entries with the in-house reader / Import EPUB move (`docs/CONTRACT.md §0.55 E108`), and the reader's click-to-explain band over the same ai-service, whose pronunciation badge is comart's, pixel for pixel (`§0.56 E109`). These are design, not transcription. |

---

## 5. Running things safely

- The INSTALLED Cairn (from `/usr/lib/cairn`) is in daily use: its profile is `~/.config/Cairn` and
  its state is `~/.config/com.cairn.app/state.json`. **Never touch either, and never open the real
  vault.** A launch with `CAIRN_VAULT` set is hermetic (its own temp state dir); so is anything with
  `CAIRN_STATE_DIR`. Every Electron launch invented for a test gets
  `CAIRN_STATE_DIR=$(mktemp -d)` and a temp vault.
- **Never kill processes by name** (`pkill -f cairn`, `killall electron`, …). Kill only PIDs you
  started, on the error path too.
- Automate everything — launching windows for gates and benches is allowed.
- A LOCKED SCREEN invalidates graphics and memory numbers: report them as not taken, never disable
  the check to produce a figure.
- Never `git add -A` / `git add .`: `.claude-session-active` and `.claude/` stay out of the repo.
- When a change is done and its tests pass, commit it and push it to `main`, as usual. Every push to
  `main` rebuilds and republishes the public `v1.0.0` release (§9 E5), so push finished, tested work.

---

## 6. Commands

```bash
npm run electron:app                 # build core + bundle, then launch (dev)
CAIRN_STATE_DIR=$(mktemp -d) CAIRN_VAULT=/tmp/vault CAIRN_HEADLESS=1 \
  npx electron electron-shell/app-main.mjs        # hermetic launch
npm run build                        # both builds, below
node electron-shell/build-core.mjs   # core-ts -> electron-shell/core/ (gitignored)
node electron-shell/build-app.mjs    # esbuild bundle + inlined CSS (prints js=/css=)
npm run typecheck                    # types of the page, then of the core
npm test                             # pretest (fixtures + bench self-test) + core + frontend globs
node --test core-ts/tests/*.test.ts  # the core, headless, no build
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test core-ts/tests/*.test.ts   # the same in the engine that ships
node --test tests/frontend/*.test.mjs   # THE GLOB, never the directory: node 24 breaks it
node --test electron-shell/<suite>.test.mjs   # real-engine (needs a display; ls electron-shell/*.test.mjs lists them)
npm run test:engine                  # all of them, one after the other
npm run selftest:geometry            # 50 identities
./tools/run-g9-electron.sh           # gate G9 (box edges) at 1920x964 — OPENS A WINDOW
node tools/scroll-bench.mjs --self-test
node tools/scroll-bench.mjs --expect-hz N   # scroll baseline; refuses on a locked screen
node tools/obsidian-live.mjs --vault DIR --config-from VAULT --sidebar N --open NAME --eval 'JS'
npm run verify:electron-pin          # G-PIN
npm run package:deb                  # out/cairn_1.0.0_amd64.deb, then sudo dpkg -i
npm run package:mac                  # then: bash tools/sign-macos.sh out/darwin-<arch>
```

Every Electron test suite: give it its own `CAIRN_STATE_DIR` and temp vault, as in §5.

---

## 7. Gates

`docs/CONTRACT.md §6.5` is the full table. What is enforced: **G3** cold walk ≤ 50 ms; **G4** 4-thread
scan of the 10 MB corpus ≤ 65 ms (only when `CAIRN_VAULT_10MB` names the vault that
`tools/gen-vault.sh` makes); **G8** the vault is written to only for notes; **G9**
`run-g9-electron.sh` → `report.ok` (0 failures and 0 skips; quote it with its dpr); **G-RT** the §2.4
round-trip, byte-identical; **G-PIN** the declared, locked and installed Electron are all the
45.8.2 build. Everything else is retired or deleted — see the header.

---

## 8. How to work here

- **Report exact command output, never intent.** "Tests pass" is not a result; the runner's own
  `pass` / `fail` / `skipped` counts are, and a skipped test did not run.
- **Write real tests, and watch a new test fail before the fix.** A test that cannot fail is not a
  test.
- **`npm run typecheck` must stay clean**, for the page and for the core.
- **One owner per file.** Report what you need changed elsewhere; do not reach into another file.
- Keep comments short and about *why*. No history, no dates, no user quotes.
- `docs/` describes the app as it is now. When code and a doc disagree, fix the doc or ask — never
  leave a rule quietly contradicted.
