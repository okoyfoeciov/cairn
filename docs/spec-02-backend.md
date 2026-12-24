# spec-02 — The vault core: `core-ts/`

**Status: subordinate to `docs/CONTRACT.md`.** The contract holds the rules: the commands (§1), the
note frame (§2), the tree blob, the watcher and the echo rule (§3), search (§4), and every data-loss
rule (§7). This file says how the core is built, for the person who changes it next. When the two
disagree, the contract is right.

A bare `§N` here is a section of this file.

---

## 1. What it is

The core is TypeScript that uses Node's own modules and nothing else. It owns everything that touches
the vault: the walk, the watcher, reads, saves, renames, deletes, search, and `state.json`. The shell
(`electron-shell/native.mjs`) maps the commands of CONTRACT §1.3 onto it, and holds no rule of its
own. The page never sees it.

- **Types** come from `src/ipc-types.ts`, which the page uses too, so there is one copy of the wire.
- **Check:** `npx tsc -p core-ts/tsconfig.json`. Strict, with `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`. `erasableSyntaxOnly` lets node run the sources with no build.
- **Test:** `node --test core-ts/tests/*.test.ts`. The same under Electron's own node:
  `ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --test core-ts/tests/*.test.ts`.
- **Build:** `node electron-shell/build-core.mjs` bundles it into `electron-shell/core/`, one file for
  each kind of thread (CONTRACT §6.2).

## 2. Threads

| Thread | File | What it does |
|---|---|---|
| Electron's main thread | `client.ts`, `core-thread.ts` | Sends each command on and hands back the answer. It owns what must work while the core is busy or stuck: the close (CONTRACT §1.6), "loading", and dead disks (§7). |
| `cairn-core`, one | `worker.ts`, `core.ts` | Checks the arguments of a command, runs it to its end, answers. Then the next one. (One exception, below.) |
| Search, four | `search-worker.ts` | Read and match notes. They never write and never change the tree. |
| Search, one more | `search-worker.ts` | Reads the lines of one result when it is opened. |
| `/bin/sh`, one child process | `disk-probe.ts` | Asks `df` and `test` about disks that may not answer. It starts before the first thread does. |

**One command at a time is the design.** `core.ts` has no locks, because nothing else can run between
two of its lines. A save and a delete of the same note cannot overlap, and a save is written without
an `await`, so a second one cannot pass its conflict check in the middle of the first. The price is in
KNOWN-ISSUES X-20. `Vault.secretNotes` alone gives the thread back every 20 ms (CONTRACT §8.5), so
whatever it reads is kept in the same step, and a verdict that a save threw away is made again before
it answers.

**Every thread is `unref`ed,** so a process that is done can exit. An error that no command caught is
logged and the core's thread goes on: the page's text must stay savable.

**What crosses:** plain objects, and bytes as an `ArrayBuffer` that is handed over and not copied. So
every function that returns bytes returns a buffer that owns all of its memory. A condition of
CONTRACT §1.5 crosses as the message of an `Error`, marked with `cairn.VaultError:`, and `native.mjs`
takes it apart.

## 3. The files

| File | What is in it |
|---|---|
| `client.ts` | the main process's half: every call, the close, dead disks |
| `core-thread.ts` | the core's thread as the main process sees it: the calls it has not answered yet |
| `thread-source.ts` | the text of the threads' programs, read once at the start |
| `worker.ts`, `protocol.ts` | the thread's own end, and what goes between the two |
| `core.ts` | every command, the open note, the epoch, and what an outside change means to the page |
| `vault.ts` | an open vault: its tree, the list of notes for search, the secret notes |
| `tree.ts` | the tree, its order, and the encoder of the blob (CONTRACT §3.2) |
| `scan.ts` | the walk |
| `path.ts` | names and paths: the two validators, `.md` and `.epub` |
| `stat.ts` | what the disk says about one path |
| `read.ts`, `note-frame.ts` | reading a note, a book or a file, and the frames they travel in |
| `atomic-write.ts` | saving |
| `handed-out.ts` | the exact time and size of the notes that the page has, for the conflict check |
| `entries.ts` | create, rename, move, import, delete, reveal |
| `trash.ts` | the Linux trash |
| `make-folder.ts` | the folders for the trash and for `state.json`, when their parents are missing too |
| `remove-tree.ts` | the permanent delete |
| `copy-file.ts` | a copy that is whole and on the disk before anything relies on it |
| `temp-names.ts` | the names of our temporary files, the sweep, and the repair of an interrupted rename |
| `self-writes.ts` | which changes on disk are our own |
| `watcher.ts` | changes that other programs make |
| `disk-probe.ts` | questions to a disk that may never answer |
| `search.ts`, `search-thread.ts`, `search-worker.ts`, `search-job.ts` | one search: the names, the threads, the batches |
| `search-file.ts`, `secret-head.ts` | one note searched, and which notes are never searched |
| `query.ts`, `regex*.ts` | what was typed, and the pattern engine (§8) |
| `prefs.ts`, `state-json.ts` | `state.json`: its rules, and its strict reader and printer |
| `error.ts`, `log.ts` | the error every command answers with, and the line on the terminal |

## 4. The tree

`VaultTree` is made of plain objects, one `TreeNode` for each folder and file: its name as it is on
the disk, its kind, its parent, its children in display order. The walk is breadth first, looks at
each entry with `lstat`, and leaves out links, special files, names with a leading dot and names that
are not UTF-8.

- **The tree is also the guard.** A command names a path inside the vault, and `resolve()` walks the
  tree to find it. What the walk did not list cannot be named, so no path leads out of the vault.
- **Nobody patches the tree.** After a command or an outside change the whole vault is read again. It
  takes about 20 ms for 5,000 notes. A save is the one exception: it only sets the time of its note.
- **The epoch** counts the trees the page was told about. It goes up with every change and never
  starts again, also not when a stuck thread was replaced.
- **The snapshot** for search is a list of the notes in display order, made when a search first needs
  it. A new tree gets a new list, and a running search keeps the one it started with.
- **Text is never kept.** Reading a note takes less than a millisecond, and a cache would be one more
  copy that can be wrong.

## 5. Changing the vault

Each function takes a path the tree already resolved, and records what it did in `SelfWrites`, so
that the watcher does not report it as somebody else's change.

**A save** (`atomic-write.ts`) looks at the note, refuses what must be refused, writes the new text
beside it, flushes it to the disk, looks at the note again, and renames. The rename is the only moment
the note changes. CONTRACT §7.1 has the order and the reasons. The note's attributes and access list
are copied by `cp`, because Node cannot read them; a failed copy never stops a save, and after one that
hung `cp` is left alone for 5 minutes.

**Nothing is replaced** by a create, a rename, a move or an import: a name that is taken is refused, or
the next free one is used. An imported book gets its name through a hard link where the disk has them,
because a link fails when the name is taken and a rename does not.

**A rename that only changes the case** goes through a hidden name in the same folder. A crash in the
middle leaves the only copy under that name, so it is never swept, and the next open puts it in place.

**A delete** goes to the trash. On Linux that is `trash.ts`, by the freedesktop specification: the
record first, then a rename; to another disk, a copy that is flushed before the original goes. On
macOS the main process asks Electron, and the core's thread sleeps until the answer is there. A
permanent delete holds every folder open and works through that handle.

**The sweep.** Our temporary files carry the id of the process that made them. An open deletes those of
a dead process at once, those of a living one after an hour, and those that are older than the start of
the computer whatever their id is.

## 6. The watcher

An event is only a hint. `watcher.ts` looks at the disk after each one and compares it with what it
knew, collects for 150 ms (750 ms at most), and then says two things: which notes have new text, and
"read the tree again". It never pairs the two halves of a rename.

- **Linux** has one watch for each folder. **macOS** has one for the whole tree, and that one can miss
  changes without a word. So there the watcher also looks at the open note every 500 ms, at the times of
  the folders once a second, and at every file soon after the start and when the window gets the focus
  (CONTRACT §0.22.7).
- **A flood** (1,024 events in one turn) ends all watches on Linux, so that the thread can go on, and the
  flush sets them up again and compares everything.
- **The vault folder** is looked at every 500 ms. When it is another folder or none, the vault is lost
  (CONTRACT §7.3 case 8).
- **No watcher at all** is not an error. The vault opens, `VaultInfo.watching` is false, and the page
  draws the bar with `Refresh`, which is a full re-read with a new watcher.

## 7. A disk that stops answering

A file call to a dead network disk does not come back and cannot be ended. `client.ts` handles that,
because the core's thread is the one that hangs. When a call that leads to another vault has waited
2 s, the main process has the disk asked by the child process, which has 2 s for it, 8 s while a change
is at work and 30 s during an import. No answer means the thread is given up: `nc://vault-lost` goes to
the page, the waiting calls are refused, and a new thread starts with the epoch of the old one. A thread
that ended by itself is replaced in the same way. `core.ts` and `worker.ts` know nothing of it, except
that they may not start programs until the old thread has ended. The last write of `state.json` at a
quit asks the same question (CONTRACT §1.6). KNOWN-ISSUES X-19 has what a person notices.

## 8. Search

`search.ts` answers in steps: names at once, notes after a short pause for the next key, in batches,
and a closing message with the order and the counts (CONTRACT §4). The four threads take notes from
one shared counter, so none waits for another. A thread whose search was ended can still wait for one
slow answer of a disk. The next search does not wait for it, but a save does, for 5 s at most from the
end of that search: no program may start meanwhile, and without `cp` the note loses its tags. The save
sleeps, so no other command runs in between.

**The pattern engine** (`regex*.ts`) is our own, for two reasons. JavaScript's can need exponential
time for a pattern like `/(a*)*b/`, and nothing can stop it on the thread it runs on. And it does not
take the syntax people know from ripgrep. Ours goes over a text once, so its time is the length of the
text times the size of the pattern at most.

1. `regex.ts` reads the pattern into a tree, and `regex-program.ts` writes that as steps.
2. `regex-table.ts` answers "is there a match on this line", which is all that most of a vault is
   asked. It remembers each state it has been in, so a character costs one look into a table.
3. `regex-machine.ts` finds where the matches are, on the few lines that are shown.
4. `regex-chars.ts` asks V8 what a character is, so there are no Unicode tables here.

Words go through the same engine, so there is one way to match.

**What must not be built again:** an index. It would cost memory and a file that can be out of date,
to speed up something that takes 30 ms (CONTRACT §4.4).

## 9. `state.json`

`prefs.ts` holds the settings in memory, applies the limits of CONTRACT §7.6, and writes the file 1
s after the last change, and at once on quit and before a vault opens. One value that makes no sense
costs only that value. A file that makes no sense at all is copied aside as `state.json.bad-…`
before it is replaced, and one that cannot be read is renamed to that. `state-json.ts` reads and
prints it: `JSON.parse` would accept half-damaged files, and `JSON.stringify` would change bytes
that nobody edited.

A vault's key is the real path of its folder. Two spellings would be two vaults, and the second one
would look as if it had lost its settings.

## 10. Errors

A command answers with a kind of CONTRACT §1.5 or it is a fault in a program. `VaultError` in
`error.ts` makes them: ENOENT is `notFound`, EEXIST is `alreadyExists`, every other system error is
`io` with its number and the system's own words. An argument of the wrong type is a mistake in the
page, and is thrown and not answered.

## 11. Struck

These two numbers stay because tests and comments cite them.

### 11.2 A 16-byte note header

Struck: it had no magic number, so a reader that took the whole frame for text went unnoticed in 3.6%
of cases, and the note grew by 16 bytes at every save. The header is 24 bytes (CONTRACT §2.2).

### 11.6 `SearchHit` and `SearchEvent`

Struck: the messages are `FileGroup` and `SearchMsg` (CONTRACT §1.5).

## 12. Before you change it

- Watch a new test fail first. The tests run in 20 s.
- `seams` objects let a test step in at one moment, for example between the write and the rename. They
  are empty in the app. Prefer one to a sleep.
- A test that needs the trash sets `XDG_DATA_HOME` to a temp folder first.
- Say what macOS does as well. Nothing here has run there yet (KNOWN-ISSUES X-18).
- Measure search under Electron's node, not only under yours: plain node hides what an allocation
  costs there.
