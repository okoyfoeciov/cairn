# DATA-LOSS-VERIFICATION.md

**What this is.** CONTRACT.md §7.3 lists nineteen ways to lose a note, each with an invariant and a
mandated test. This file maps each of them to the tests that prove it. A test is quoted by its exact
name, so it can be searched for. What cannot be tested has a row in §2 that says why.

The files are in `core-ts/tests/` (`*.test.ts`), `tests/frontend/` and `electron-shell/`
(`*.test.mjs`).

## 0. How it is run

| Suite | Command | What it covers |
|---|---|---|
| The core | `node --test core-ts/tests/*.test.ts` | the cases end to end through the core's own thread, as `native.mjs` calls it (`dataloss`, `vault-commands`, `client`), and each part alone (`atomic-write`, `entries`, `temp-names`, `scan`, `trash`, `watcher`, `stuck-disk`, …) |
| The core in Electron's node | `ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test core-ts/tests/*.test.ts` | the same tests in the engine that ships |
| The page | `node --test tests/frontend/*.test.mjs` | `tree`, `modal`, `dirty-delete`, `open-atomic`, `editor-recovery`, `main-flows`, `conflict-bars`, `vault-restore`, `editor-saves`, `save-wiring`, `conflict-copy`, `memoir-page`, `memoir-saves`, `memoir-wiring`, `drafts`, `draft-store`, `ipc-timeout`, `ipc-write`, `secrets-writers` |
| The app, headless | `node --test electron-shell/note-frame-edges.test.mjs electron-shell/secret-parity.test.mjs electron-shell/note-extension-case.test.mjs electron-shell/native.test.mjs electron-shell/close-handshake.test.mjs` | the frame, secret notes and names through the real bridge, and the quit |
| The app with a window | `node --test electron-shell/crash-draft.test.mjs electron-shell/preview.test.mjs electron-shell/secrets.test.mjs electron-shell/folder-rename.test.mjs electron-shell/system-quit.test.mjs electron-shell/trash-refused.test.mjs electron-shell/sync-client.test.mjs electron-shell/shipped-binary.test.mjs` | a page that crashes, the preview, a renamed folder, a system that ends the app, a trash that refuses, a real sync client, the packaged app |

### 0.1 The containment rule

Every vault of a test is a folder made in the system's temp folder. `Fixture` in `dataloss.test.ts`
refuses to work anywhere else (`the fixtures are refused anywhere but in the temp folder`), and the
Trash of a test is a temp folder too, through `XDG_DATA_HOME` (`nothing goes to the trash while the
trash is not ours`). Where the claim is about a crash or about two programs, the test uses a real
second process.

## 1. The nineteen cases of §7.3

A PASS is a run on Debian. `release.yml` runs the core's tests on a Mac too (§2, G-j).

| # | Case | Proof | Result |
|---|---|---|---|
| 1 | Killed mid-save | `dataloss`: `killed at any moment, the note is whole and the next open cleans up` (a second process saves in a loop and is killed with `SIGKILL`), `opening a vault deletes what a dead process left, and nothing else`. `atomic-write`: `killed between the write and the rename: the old text, and debris the sweep takes`, `killed at any moment: the note is the old text or the new, never torn`, `the new text is on the disk before it takes the place of the old one`, `a concurrent reader never sees a partial note`. `temp-names`: `the sweep takes dead-pid debris on sight and spares live ones`, `the sweep takes what is older than the start of the computer, whatever its pid`. `core`: `a temporary file that could not be deleted goes at the next save or opening` | **PASS** |
| 1b | Only notes land in the vault (G8) | `dataloss`: `a whole session leaves exactly the user's notes`. `preview`: `the preview wrote nothing into the vault`. `shipped-binary`: `dl_23: the crash sweep runs in the SHIPPED startup path, and it is EXACT (M67)` | **PASS** |
| 1c | The page crashes with unsaved text (§0.64 E117) | `crash-draft`: a real page is killed under a typed, a conflicted, a deleted, a vault-lost and a secret note and under the journal, and the text comes back; `the unsaved text is held in memory only`. `main-flows`: the `E117` tests. `save-wiring`: `text that could not be put back holds a quit until its dialog is answered`. `draft-store`: `text typed on an old reading keeps its old base, so it meets the conflict check` | **PASS** |
| 2 | Quit or close with a dirty buffer | `dataloss`: `text saved on quit is on the disk when the app is gone`, `a save that cannot reach the disk is refused, and leaves everything as it was`, `a refused save on quit keeps the app open, and the text can still be saved`, `every way to close the window goes through the flush, and the page answers both ways`. `client`: `a yes waits for the saves that nobody waited for, and for state.json`, `a later no counts, also when an earlier yes still waits for a save`, `a page that does not answer is given up at the deadline`, `a write that never ends is given up at the hard cap`. `close-handshake`: `G-b/1` to `G-b/6`, in a process of its own, with the built core and no window. `main-flows`: ``the quit prompt answered with anything but `quit` keeps the window open``. `memoir-wiring`: `F26 wiring: the quit handshake flushes the journal after the editor`, `F26 wiring: a refused journal write refuses the close and asks`. `editor-saves`: `a quit saves what is typed while it saves, and gives up only on a refusal`. `save-wiring`: `what is typed while a quit saves is saved too, or the quit is refused`, `a credential that was typed and not sent is asked about, after the saves`. `client`: `while the main process holds unsaved text, the page gets more time`, `time in which the app itself stood still is not counted at the close`, `the last change of state.json is kept on a disk that is only slow`, `what is typed during such a slow write is asked for, but once`. `drafts`: `a close waits for text that the page has only announced`. `system-quit`: `a page that is only slow gets the time to save what is typed`, `nor are words lost of which the app has no copy yet`, `nor keys that a busy page has not looked at yet`, `a name still being typed in the sidebar is taken`, `SIGTERM saves, also the second one after "Keep editing"`, `a shutdown waits until the text is saved` | **PASS** |
| 3 | Delete the open note while dirty | `dataloss`: `a late autosave never brings a deleted note back`, `a note another program deleted does not come back, before or after that is noticed`, `the page asks for a new file in exactly one place: Save As`, `a delete during a save waits for it, and the note stays deleted`, `what goes to the trash is what the button said` (one part for each button, and one for a refused save), `a refused trash keeps the note, and an accepted one holds it`, `a refused trash leaves nothing in the trash either`, `on macOS too, a refused trash keeps the note and a late save does not bring it back`. `trash-refused`: `a delete that the real trash refuses keeps the note, byte for byte`. `modal`: the `§7.3 case 3` tests. `dirty-delete`: all. `editor-recovery`: `the dirty-delete guard, refused while another dialog is up, aborts and keeps the buffer`. `main-flows`: `a Delete confirmed after a vault switch under the dialog deletes nothing`, `a failed delete says where the entry is now: in the vault, or in the Trash as well` | **PASS** |
| 4 | The open note is renamed in the app | `dataloss`: `a renamed or moved open note still hears of outside edits, once each`, `a rename during a save waits for it, and takes the newest text along`. `core`: `the open note is followed when it, or a folder above it, is renamed`, `the open note is followed when it, or a folder above it, is moved`, `the page can take the open note back from a late preview`. `editor-recovery`: `a write issued DURING a rename waits for it and lands on the new path`, `a folder rename re-bases the open note under it; an unrelated prefix does not`. `main-flows`: `a tree rename runs on the write chain and hands the editor the rename itself`. `tree`: `§7.3 case 4 an open note that an in-app rename moved is not reported before the new tree is here`. `folder-rename`: `an open folder is renamed`, `an open folder is dragged into another one`. A read that outlives its timeout or a vault switch still claims the open note late (KNOWN-ISSUES X-16) | **PASS** |
| 5 | Renamed or moved by another program | `dataloss`: `after an outside rename neither name is written, and Save As is the way out`. `main-flows`: `Save as… writes a NEW note in the old folder, and says so when that folder is gone`, `a vanished row detaches the open note only when it IS the open note`. `conflict-bars`: `F66 wiring: the bar buttons reach keepMine / reload / Save as / discard`. `editor-saves`: `a file that is away for a moment is no lost note: nothing is shown, and the text is saved`, `a file that is still away two seconds later is gone: the note is locked and never made again`, `back again with unsaved text: it is saved by itself, or the conflict bar comes`. `save-wiring`: `every new tree says whether the open note still has its file, also behind the journal` | **PASS** |
| 6 | A folder is deleted with a note inside it open | `dataloss`: `with the folder of the open note deleted, nothing under it comes back`. `core`: `deleting the open note, or a folder above it, leaves none open`. `entries`: `no late save brings back a deleted note, or the folder it was in` | **PASS** |
| 7 | Edited by another program at the same time | `dataloss`: `an outside edit is never overwritten without asking`, `an outside edit or delete in the middle of a save is not undone by it`, `of two saves with the same base sent at once, only one lands`, `our own saves are not reported as outside edits, and a real one is`. `atomic-write`: `a rename over the note during the save is a conflict even with equal time and size`. `ipc-timeout`: `F91: write_note waits past the 30 s timeout; other commands reject`. `editor-recovery`: `vault restored: a note CHANGED while the vault was away comes back as a conflict, not an overwrite`, `a conflict persists through manual re-saves; Keep mine overwrites and keeps the loser`. `conflict-bars`: `F66 wiring: conflict and detached draw the bar, live removes it`. `editor-saves`: `Keep mine overwrites only the version it has copied: a newer one brings the bar back`, `Keep mine without a copy overwrites nothing before the user has said so`, `what is typed while a changed note is read again stays`, `words typed while Keep mine saves are saved without another key`. `save-wiring`: `a note that is read again behind the journal does not take its place in the core`. `memoir-saves`: `after a conflict nothing is written by itself, and typing goes on`, `Keep mine without a copy asks first; only a yes overwrites`. `core`: `a change within the millisecond that the page knows is not overwritten`, `a note that another program changes while a save waits is not overwritten`. `conflict-copy`: `no copy is an error, never a silence` | **PASS** |
| 8 | The vault folder is deleted, renamed or unmounted | `dataloss`: `a vault that vanished is reported, and nothing is written where it was`, `a vault opened through a symlink hears of outside edits and not of its own`. `vault-commands`: `a renamed parent folder surfaces as a lost vault, and no save lands anywhere`. `watcher`: `the root’s identity detects loss, but not the same folder`. A disk that stops answering: `stuck-disk`: `a save that never ends does not keep another vault from opening`, `while a note is saved a disk that is only slow is not called lost`, `the close waits no longer than before for a core that a dead disk holds`. `chrome-ui`: `§7.3 case 8 — the vault-lost bar sits ABOVE the cap banners and never duplicates`. `editor-recovery`: `vault restored: a dirty note that went read-only autosaves again, to the same path`. `main-flows`: `Re-open of the SAME vault resumes a note that went read-only with it, after the refresh`. `save-wiring`: `the note of a vault that is back is taken up again, and no other is opened over it`. `client`: `when the thread ends the page is told first, and another one takes its place`, `a core that keeps ending is started three times a minute` | **PASS** |
| 9 | The vault is in Syncthing | `sync-client`, against two real Syncthing daemons on `127.0.0.1`: the note arrives byte for byte with no conflict copy, no temporary file leaves the machine, and a real divergent edit keeps both versions. iCloud Drive is out of scope by user ruling (CONTRACT §0.25.2 E60) | **GAP** with this core (§2, G-i) |
| 10 | A disk that ignores case | `dataloss`: `a rename that only changes the case keeps the note, and never merges two`. `entries`: `a case-only rename keeps the file and its content`, `a case-only rename that fails halfway gives the old name back`, `on a case-insensitive disk a case collision with another file is refused`. `temp-names`: `a rename intermediate is never swept and recovers into place`, `rename recovery never overwrites an existing destination`. `note-extension-case`: `a delete from the Dup.MD row removes Dup.MD and leaves Dup.md alone` | **PASS** on a disk that tells case apart; the other half skips there (G-j) |
| 11 | Names legal on one system and not on the other | `dataloss`: `a name the app would never make still opens, saves, renames and deletes`, `the app never makes a name that Windows cannot hold`. `path`: `the two validators disagree and that is the ruling` | **PASS** |
| 12 | Symlink loops | `dataloss`: `links are not followed, and no command reaches a file outside the vault`. `scan`: `a symlink never leads out of the vault, and a loop ends the walk`, `a FIFO, socket or symlink is not a tree entry, whatever its name`. `vault-commands`: `a linked folder is neither listed nor watched, and no command goes through it` | **PASS** |
| 13 | Paths that lead out of the vault | `path`: `case 13: traversal inputs are all refused`. `core`: `no command follows a path out of the vault`, `a result is only read when the tree holds it, and never through a link`. `vault-commands`: `no command reaches a file outside the vault, whatever path it is given`, `a new name cannot carry an entry out of its folder`, `no read follows a link that took an entry’s place, or makes it the open note`, `a search has no line from a note that a link replaced`, `a note that a link replaced is not marked as secret`, `a save over a link asks first, and Keep mine replaces the link and not its target`. `remove-tree`: a folder that becomes a link in the middle of a permanent delete. `native`: `command 30: read_file frames any non-note, decoded by the REAL ipc.ts, and the blob carries it as an attachment` | **PASS**, with G-e and G-h |
| 14 | A note that is not valid UTF-8 | `dataloss`: `a note that is not UTF-8 is not opened, and its bytes are not touched`, `reading and saving with no edit is byte-identical`, `mixed line endings are unified on CRLF by the first save, and stay so`. `vault-commands`: `a FIFO in the place of an entry blocks no command`. `note-frame-edges`: `note frame: a U+FEFF after the stripped BOM is content, and survives a save` | **PASS** |
| 15 | A note over the 8 MiB limit | `dataloss`: `the 8 MiB limit holds for reading and for what a save would put on the disk`. `read`: `a note never gives more than the limit while a writer grows it` | **PASS** |
| 16 | The watcher runs out of handles or stops | `dataloss`: `a vault that cannot be watched says so, still works, and Refresh catches up`. `watcher`: `running out of handles degrades instead of failing the vault`, `a watch that fails while running is reported once`, `a flood is cut off, and its flush renews the watches and finds what was missed`, `a folder nobody may read stops nothing, and is watched once it can be read`. On macOS, where events can be missing: `where events can be lost, the tree is right within two seconds` and the tests after it. `client`: `a new text that no event told of is found when the window gets the focus`. `chrome-ui`: `§7.3 case 16 — the degraded bar names the reason and carries [ Refresh ]` | **PASS** |
| 17 | Drag to move | `entries`: `a move into a folder lands inside it`, `a move takes the next free name instead of refusing`. `core`: `a move that goes nowhere does nothing, and an impossible one is refused` (a folder into itself and into its own subfolder). `tree`: `drag: SA — a folder cannot go into itself or a descendant, a file can go anywhere but home`. `main-flows`: `a drag-move runs on the write chain, one entry at a time` | **PASS** |
| 18 | Secret notes, and deleting a secret | `search`: `a credentials note is found by its name and never by its text`. `search-file`: `a credentials note is never searched`. `secret-head`: `the verdict sees the text the viewer sees`. `search-memory`: `a search and an opened result leave no text of a credentials note in memory`. `start-order`: `a credentials note is never an ordinary one while the core still looks for the marks`. `vault`: `the secret notes follow edits, renames and deletes`. `secret-parity`: `search: a masked note reaches no snippet, and an ordinary note still does`. `secrets`: `Delete asks first: Cancel keeps, the modal Delete removes`. `secrets-writers`: `delete: the note reloads during the confirm -> nothing is deleted, and it is reported`, `delete: another note opens during the confirm -> its bytes are not touched`. `secret-head`: `a note that another app saved as UTF-16 is recognised as well`. `atomic-write`: `the first text of a credentials note is for its owner only`. `entries`: `a conflict copy can be read by nobody who may not read the note`, `a secret file has its text from the moment it has its name`, `a secret file never takes a name that something has, also not at the last moment`. `system-quit`: `the name of a new secret file is taken with its template` | **PASS** |
| 19 | The delete confirm, and several entries | `modal`: `the delete confirm focuses Delete, Escape still answers Cancel, and the X answers Cancel too`. `vault-restore`: `Delete applies to the whole shift-selection: one confirm PER file, in order`, `Delete stops the sequence at the first Cancel, and a row outside the selection goes alone`, `a selected folder swallows its selected descendants (no second confirm for a gone note)` | **PASS** |

`shipped-binary` packs the app the way `npm run package:deb` does, starts it headless on a seeded
vault, and checks what no other test can see: that the startup of the PACKAGED app still sweeps and
still starts the watcher. It skips on macOS.

Comments in the code cite some of these tests by a short id:

| Id | Test |
|---|---|
| `F1` | case 3: a delete of the open note asks about unsaved text first. `modal`: `§7.3 case 3 — the prompt is §7.3's, verbatim, and only when DIRTY` |
| `F3` | case 3: a write that is under way when the delete is asked for. `modal`: `F3 — the guard does not return while a write is IN FLIGHT (settleWrites)` |
| `dl_03` | `text saved on quit is on the disk when the app is gone` |
| `dl_04` | `a save that cannot reach the disk is refused, and leaves everything as it was` |
| `dl_05` | `a late autosave never brings a deleted note back` |
| `dl_06` | `the page asks for a new file in exactly one place: Save As` |
| `dl_23` | `shipped-binary.test.mjs` |
| `dl_25` | `what goes to the trash is what the button said` |
| `dl_26` | `nothing goes to the trash while the trash is not ours` |
| `dl_27` | `a refused trash keeps the note, and an accepted one holds it` |
| `dl_28` | `every way to close the window goes through the flush, and the page answers both ways` |

## 2. The gaps — what is not proved, and why

| Gap | What is not proved | Why not | What covers it instead |
|---|---|---|---|
| G-a: the macOS trash | A note in `~/.Trash`, byte for byte, through Electron's `shell.trashItem` | It would write into the user's own Trash | `client.test.ts` `on macOS the main process moves the entry to the trash`, with a stand-in for the trash. On Linux the real trash is tested, and `trash-refused` tests a refusal of the real one on both systems |
| G-d: Dropbox and OneDrive | Case 9 with those clients | Never measured, and not claimed | How a save works: the temporary file is hidden, in the same folder, and swept |
| G-e: system calls | That no call ever opens a file outside the vault, seen from the kernel | No test runs under `strace` | The tests of cases 12 and 13 compare the files outside the vault before and after |
| G-g: the packaged app on macOS | `shipped-binary` | Its checks know the layout of the Linux package only | The same sweep and watcher tests at the core |
| G-h: a PARENT folder swapped for a link after the walk | That a read or a save then refuses | `O_NOFOLLOW` covers the last part of a path only (KNOWN-ISSUES X-16) | The walk never lets a link in, and the watcher reads the tree again a moment later |
| G-i: Syncthing | Case 9 with this core | `syncthing` is not installed on the development machine, so the five tests skip (KNOWN-ISSUES X-23) | Case 7 with another process as the other side; the hidden temporary file; the sweep |
| G-j: macOS | What `release.yml` does not run on its Mac: an accepted trash, a Finder tag in the signed app, a disk other than APFS | Those need the app on a real desktop, or another disk (KNOWN-ISSUES X-18) | The core's tests and `trash-refused` run on that Mac, on a disk that ignores case |

A network vault (NFS, SMB) sends no watcher events. The watcher still starts, so no bar is drawn, and
such a vault picks up outside changes at its next open; on macOS a look at its folders finds most of
them before that (CONTRACT §0.22.7). That is a user decision, not a gap.

## 3. More tests that protect notes, outside the nineteen

- **A refused save is told and tried again (§7.2)** — `editor-saves` `a save that the disk refuses is
  told, and tried again every five seconds until it works`, `no try comes after Discard, in a conflict,
  in a lost vault or for another note`; `memoir-saves` `a save that failed is said at once and tried
  again every 5 s, on the same base`; `chrome-ui` `the bar over the journal has its own words, and its
  buttons go to the journal alone`.
- **Opening is all or nothing** — `open-atomic.test.mjs`: an exception while a note is opened keeps
  the note before it, and a failed reload keeps the old base, so the next save is a conflict and not
  an overwrite.
- **Adding and editing a secret** — `secrets-writers.test.mjs`: a text that would not read back as it
  was typed is refused.
- **Notes stay notes (E112)** — every file is a row of the tree now, so the write path asks for the
  kind. `core.test.ts` `a file that is no note is neither read nor written as one`, `after a flood an
  open picture or book is not announced`; `main-flows` `E112 — a path that is neither a note nor a
  book opens in the preview and never reaches the editor`; `preview` `read_note refuses an attachment,
  and write_note does not write one`.
- **Importing a book** — `entries.test.ts`: the source is deleted only after the copy is on the disk,
  and an import that fails keeps the source and leaves nothing in the vault.
- **The settings file** — `prefs.test.ts` `an unusable state file is kept aside before the first flush
  replaces it`, `a state file that cannot be read is moved aside, not replaced`, `one wrong-typed value
  costs only that value`.
- **A note's own rights and attributes** — `atomic-write.test.ts` `an extended attribute survives a
  save and the time still moves`, `a POSIX ACL survives a save`, `an overwrite keeps the mode and a
  new note gets 0644`; `core.test.ts` `a save waits for a slow disk that still holds two ended
  searches`, `a dead disk that holds ended searches costs one save, and not for ever`.
- **The journal** — `memoir-page.test.mjs` and `memoir-wiring.test.mjs`: it is saved on quit, read
  again when it changed outside, and keeps its text when it is dirty.
- **A build while the app runs** — `core-rebuild.test.mjs`: the core's files are renamed into place,
  so a running Cairn can still start its threads.
- **Input** — `ime-enter.test.mjs` and `electron-shell/ime-composition.test.mjs`: the Return that
  ends a composition is not a commit. `long-line-cost.test.mjs`: a long line costs linear time.

## 4. Running it

```bash
node --test core-ts/tests/*.test.ts
node --test tests/frontend/*.test.mjs

# the app: build it first, and give it a display
npm run build
node --test --test-concurrency=2 electron-shell/close-handshake.test.mjs \
  electron-shell/crash-draft.test.mjs electron-shell/system-quit.test.mjs electron-shell/preview.test.mjs \
  electron-shell/secrets.test.mjs electron-shell/folder-rename.test.mjs \
  electron-shell/trash-refused.test.mjs electron-shell/native.test.mjs \
  electron-shell/note-frame-edges.test.mjs electron-shell/secret-parity.test.mjs \
  electron-shell/note-extension-case.test.mjs
node --test electron-shell/sync-client.test.mjs      # needs `syncthing`
node --test electron-shell/shipped-binary.test.mjs   # Linux; packs the app first
```
