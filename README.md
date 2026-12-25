# Cairn

A pixel-identical Obsidian clone the author runs daily on **Debian and macOS** for real notes,
including a credentials note and a journal. Three layers:

| Layer | Where |
|---|---|
| Electron 45.8.2 shell (`Chrome/156.0.8078.159`), the major line of Obsidian's newest installer | `electron-shell/` |
| Vault core, TypeScript on worker threads with Node only — vault scan, watcher, file ops, search, `state.json` | `core-ts/` → `electron-shell/core/` |
| TypeScript + CodeMirror 6 frontend — no framework, esbuild only | `src/` |

**Memory is not a goal.** The old `< 100 MB` budget and its gates are retired; the measurements
remain in `docs/CONTRACT.md`, but nothing designs around them. Correctness and pixel-identity are
the goals.

**Cairn is publicly developed** — no store, no notarization, ever. The only artifacts are
the GitHub releases of the single version 1.0.0, built from latest main for the author's
own Debian and macOS machines. Ad-hoc `codesign -s -` is the
permanent signature, not a stopgap; `tools/cairn.entitlements` is load-bearing on macOS (library
validation demands it). A locally built app has no quarantine xattr and launches with no dialog; if
a copy ever travelled through a quarantining route, `xattr -dr com.apple.quarantine <app>` clears it.
TCC Files-and-Folders grants are re-prompted after every rebuild, because the ad-hoc cdhash moves.

---

## Status

It works end to end: tree, editor with live preview, Properties, the Memoir journal page, the
secrets viewer with live TOTP codes, the EPUB reader (import or copy an `.epub` into the vault;
continuous read, Mod-F in-book search and per-book resume; a click on a word explains it in a band
under the book, through the local ai-service, and a click on a second word can replace the answer
or split the band into two halves), search, vault switching, and autosave to disk.

Verified numbers move. **Re-run rather than trusting a count quoted here.** The current ones:

```
npm run typecheck                           clean (the page and the core)
npm test                                    2293 tests: 2285 pass, 0 fail, 8 skipped
npm run test:engine                         403 tests: 396 pass, 0 fail, 7 skipped
npm run build                               BUILD-CORE result=PASS files=3, BUILD-APP result=PASS modules=52
npm run selftest:geometry                   50 identities, 50 pass
./tools/run-g9-electron.sh                  137/137, ok=True, 1920x964, dpr=1
node tools/scroll-bench.mjs --self-test     70 passed, 0 failed
```

A skipped test names what it needs: a disk that ignores case (macOS), a large corpus, `syncthing`, a
live ai-service, or a window that can lose the focus. A Linux desktop allows 128 inotify instances for
each user: when other programs hold nearly all of them, tests that watch a vault fail with
`nc://watch-degraded` in their report. `npm test` uses **globs**
(`core-ts/tests/*.test.ts`, `tests/frontend/*.test.mjs`), not directories — the directory form dies
on node 24 and is a CLI failure wearing a test failure's clothes. `test:engine` needs a display and
takes a few minutes; two of its suites and G9 open a real window.

**`npm run electron:app` is the dev command.** `npm run package:deb` and `npm run package:mac`
ship the 1.0.0 release (`.github/workflows/release.yml`, rebuilt on every push to `main` once its
checks have passed) and are not run as part of development; on macOS a packaged `.app` additionally
needs `bash tools/sign-macos.sh out/darwin-<arch>`.

State lives at `<appData>/com.cairn.app/state.json` — `~/.config/` on Debian,
`~/Library/Application Support/` on macOS. Every harness run sets `CAIRN_STATE_DIR` and a temp vault,
so it never touches the real one.

---

## Where things live

- `electron-shell/` — `app-main.mjs` (the shell), `native.mjs` (the core's commands), `preload.cjs`,
  the build scripts, `icons/`, and `harness/` (the probes the real-engine suites read).
  `npm run electron:app` ends in `electron app-main.mjs`.
- `core-ts/` — the vault core. `core-ts/src/client.ts` is what the shell loads, `worker.ts` and
  `search-worker.ts` are its threads, and `core-ts/tests/` holds the data-loss and vault suites.
- `src/` — the frontend. `main.ts` boots and wires; every other file owns one subject. The EPUB
  container is `src/epub.ts`, its reader `src/reader.ts`, and its sheet `src/styles/reader.css`.
  Click-to-explain is `src/bookpick.ts` (the word and the passage), `src/explain.ts` (the band),
  `src/explain-thread.ts` (one half of the band), `src/explain-render.ts` (its DOM) and
  `src/styles/explain.css`; `src/styles/fonts/` holds the only font files shipped (Lora, for the
  pronunciation badge — see `THIRD-PARTY-NOTICES.md`).
- `docs/CONTRACT.md` — **normative**; `§0` is the ruling index.
- `docs/KNOWN-ISSUES.md` — the register of what is wrong or missing in the code. Read it before
  "fixing" anything that looks broken.
- `docs/DATA-LOSS-VERIFICATION.md` — the map from the contract's §7.3 data-loss cases to the tests
  that prove them.

**Authority: a measurement beats `docs/CONTRACT.md`, which beats the specs.** The specs under
`docs/spec-0*.md` are design detail only; a section the contract marks deleted is void.

One owner per file; `src/styles/tokens.css` is the only file that declares custom properties;
`src/icons.ts` is the only markup sink; the note frame lives in exactly two files
(`core-ts/src/note-frame.ts` and `src/note_frame.js`).

---

## Working on it

Node 24 is what the machines run. No global installs, no bundler config.

```bash
npm ci                                  # one time; it also downloads Electron and checks its hash
npm run electron:app                    # build core + bundle, then launch
```

Testing conventions, gates and traps: `CLAUDE.md`'s Commands section and `docs/CONTRACT.md §6.5`.
The short version: report exact counts rather than "tests pass"; watch a new test fail before the
fix; keep `npm run typecheck` clean.
