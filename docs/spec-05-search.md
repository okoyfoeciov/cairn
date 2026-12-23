# Spec 05 — Search

> **Conformed to `docs/CONTRACT.md`.** CONTRACT.md is normative and overrides this document wherever
> the two disagree. Where a ruling there replaced something written here, the text is deleted and
> replaced by a one-line pointer — never paraphrased. Where a measurement refuted a number asserted
> here, the number and the reasoning that produced it are both gone.

**This document is normative for** the internal design an implementer builds from: the no-index
decision and the measurements behind it (§2), query parsing and smart case (§5.1–5.3), the per-file
matching and snippet construction (§5.4–5.6), the worker loop (§5.7), the coordinator's phases
(§5.8), the streaming/batching mechanism (§6), the filename path (§7), the search panel's own DOM,
CSS and behaviour (§8), result opening (§9), cancellation mechanics (§10), on-disk-change handling
(§11), edge cases (§13) and the rejected alternatives (§15).

**It defers to CONTRACT.md for:**

| Subject | Contract section |
|---|---|
| Command signatures, error type, transport; `SearchMsg` / `FileGroup` / `Snippet` wire shapes | §1.1, §1.2, §1.3, §1.5 |
| Event names and payloads (`nc://tree-changed`, `nc://vault-opened`) | §1.4 |
| The engine ruling and the threads | §4.1 |
| The `VaultSnapshot` seam and its lifetime rule | §4.2 |
| Vault-switch ordering | §4.3 |
| Search policy: debounces, caps, snippets inline, UTF-16 offsets, batching, the DOM ceiling | §4.4 |
| Every search constant | §4.5 |
| Design tokens (`tokens.css` is the only declaration site) and the tree box model the panel inherits | §5.1, §5.2 |
| The sidebar scroller's reserved gutter and its CSS | §5.2 |
| The CSS build order and the pinned npm set | §6.3 |
| Acceptance gates (G4, the search budget) | §6.5 |
| The process/thread inventory | §8.5 |

Numbers marked *(measured)* are from §2.1, and are there because they decided the design. What the
shipped engine costs is gate G4 (CONTRACT.md §6.5).

Owner boundary: this document owns the search files of `core-ts/src/` (§3.1), `src/search.ts` and
`src/styles/search.css`. It **consumes** the vault file list from the tree backend (owner 02)
through CONTRACT.md §4.2, and **calls into** the editor (owner 03) to open a note at a position. It
does not own file watching (owner 02); it subscribes to `nc://tree-changed` through the shell's
event door.

A bare `§N` means a section of **this** document; everything normative is cited as
`CONTRACT.md §N`.

---

## 1. The decision, in one paragraph

**No index. Ever.** Search is an on-demand, cancellable, streamed parallel line scan over the notes,
on **four threads** (CONTRACT.md §4.1, §4.5), driven by the `VaultSnapshot` path list that the core
builds on the first search (CONTRACT.md §4.2). Filename matching is a separate, purely in-memory code
path that answers in **a few milliseconds** and therefore runs with no debounce at all; content
matching is debounced 90 ms and streams its results. A full content scan of a 5,000-note vault of
10 MB takes **about 30 ms** (gate G4). The alternative — a persistent in-memory inverted index —
costs **13.6–46.3 MB** of RSS and **190–500 ms** of cold-start CPU *(measured)* to make an operation
faster that nobody waits for.

---

## 2. The core decision, with real numbers

### 2.1 Method

* These numbers compare the designs with each other. They were taken with a native program on
  ripgrep's own libraries, not with the engine that ships; for that one, see gate G4.
* Machine: Apple Silicon, 8 cores, 16 GB RAM, macOS, APFS/NVMe.
* Two synthetic vaults, each **5,000 `.md` files** in a nested tree (12 top-level folders × 9
  sub-folders), filled with real prose sampled from 1,388 markdown documents found on this machine:
  * **Corpus A** — 10.27 MB total, mean 2,054 B/file. Models a typical personal vault.
  * **Corpus B** — 25.53 MB total, mean 5,107 B/file. Models a heavy vault.
* Reference corpus statistics (1,388 real `.md` files, 6.6 MB), used for the extrapolations below:
  mean 4,784 B/file, median 2,037 B, p90 10,446 B, max 150 KB; mean 122 lines/file; 694 token
  occurrences/file; **211 unique terms/file**; vocabulary 33,081 over 963,763 occurrences.
* All timings are warm-page-cache, wall clock, including the work-distribution overhead. RSS is the
  process `maximum resident set size` reported by `/usr/bin/time -l`.

### 2.2 Option A — persistent in-memory inverted index

A hash map from each lowercased alphanumeric token of length ≥ 2 to its places, single-threaded
build, measured end to end.

| Index shape | Corpus A (10 MB) | Corpus B (25 MB) |
|---|---|---|
| `term -> [doc]` build time | 330 ms | 500 ms |
| `term -> [doc]` **peak RSS** | **13.65 MB** | **18.56 MB** |
| `term -> [(doc, line)]` build time | 189 ms | 333 ms |
| `term -> [(doc, line)]` **peak RSS** | **23.13 MB** | **46.25 MB** |
| vocabulary | 26,686 | 27,786 |
| postings (doc-level / line-level) | 667,496 / 1,377,561 | 1,332,136 / 3,438,846 |

Three corrections that make Option A *worse* than the table:

1. **Vocabulary is understated.** The synthetic corpora repeat text, so their vocabulary saturates at
   ~27 K. Heaps' law fitted to the real corpus (V = 33.7·N^0.5, from V=33,081 at N=963,763) predicts
   **≈ 63,000 distinct terms** for 5,000 real notes at 694 tokens each. That adds ~35 K hash slots,
   keys and list headers: **+4 to 6 MB**. Realistic figure for the line-level index on a
   25 MB vault: **≈ 51 MB**.
2. **It cannot answer the query the user actually types.** A term index matches whole tokens. Typing
   `obsi` must show `obsidian` hits *while you are still typing*, or the panel blinks empty on every
   third keystroke. Supporting that needs a prefix structure (sorted vocabulary or an FST) for
   prefixes only, and a **trigram** index for true substring. A trigram index over Corpus B is
   ~5,000 docs × ~2,000 distinct trigrams/doc ≈ 10 M postings ≈ **40 MB of postings alone**, on top
   of everything above.
3. **It still cannot render the result panel.** The panel shows *matching lines with the query
   highlighted*. Doc-level postings give you a file list and nothing else, so you must re-open and
   re-scan every candidate file anyway to produce snippets. The index buys you a candidate filter in
   front of an I/O step you were going to do regardless — and the scan of 200 candidate files is
   ~2 ms.

Plus the two structural problems: a 190–500 ms single-threaded build would sit directly on top of the
cold start, and the index goes stale the moment Obsidian (or `git`, or a sync client) writes to the
same vault — which the storage decision explicitly permits.

### 2.3 Option B — streamed parallel scan (chosen)

Case-insensitive literal, a cap on the matches, ordinary reads.

| Measurement | Corpus A (10 MB) | Corpus B (25 MB) |
|---|---|---|
| Directory walk only | 8.4 / 9.8 / 12.2 ms | 9.3 / 6.5 ms |
| Full **uncapped** content scan (literal) | 46.5 / 48.9 ms | 44.9 / 60.4 ms |
| Same, single thread | 115.6 ms | — |
| Full uncapped scan, **regex** `conf[a-z]+ion` | 46.9 / 49.1 / 53.6 ms | — |
| Scan with **early stop at 50 matching files** | 2.2 / 3.1 / 3.2 ms (55–58 files opened) | 1.6 ms (52 files opened) |
| **Peak process RSS during a scan** | **4.44–4.57 MB** | **4.44 MB** |
| 200 back-to-back searches over a cached path list | mean **4.61 ms**, worst 10.72 ms | mean **2.74 ms**, worst 15.47 ms |
| Process RSS: before first search → after 200 searches | 5.89 MB → **7.14 MB** (incl. 795 KB of path strings) | 5.76 MB → 6.94 MB |
| 5,000 relative paths held as strings | **243 KB** | 243 KB |

The RSS line is the important one: **200 consecutive searches grow resident memory by ~1.2 MB and
then plateau.** There is no accumulation, because there is nothing to accumulate.

The harness ran 8 threads; **the engine ships 4** (CONTRACT.md §4.1, §4.5), because four measured
faster than eight. Gate **G4 (≤ 65 ms on the 10 MB corpus)** is for the 4-thread configuration
(CONTRACT.md §6.5). The 25 MB corpus is informational only.

### 2.4 Option C — the middle grounds, evaluated

* **Early termination.** Adopted, and it is the single largest win: capping the result set takes the
  common case from ~48 ms to **1.6–3.2 ms** because only 52–58 files are ever opened. The shipping
  cap is `MAX_FILES = 200` (CONTRACT.md §4.5). See §5.4.
* **Filename-only as a separate faster path.** Adopted, and it is the reason the panel feels instant.
  Substring-matching 5,000 relative paths needs no I/O and takes a few milliseconds. It runs at
  once, with no debounce, so the panel is never empty while the content scan is still running. See §7.
* **A cached path list instead of walking the filesystem per search.** Adopted, and it is **not
  free**. The tree stores no path per node, so the list is a separate `VaultSnapshot`, built on the
  first search, kept, and built again when the epoch has moved. **Normative: see CONTRACT.md §4.2.**
  It removes the walk of 6–12 ms from every query, and costs nothing if the panel is never opened.

### 2.5 Recommendation

**Option B + the two Option-C refinements (early termination, separate filename path), with the
`VaultSnapshot` path cache.** Concretely:

> A search is: take the immutable path snapshot, let **`SEARCH_THREADS = 4` threads** take notes from
> one shared counter in chunks of 32, have each thread keep at most 8 lines per file and stop at 200
> files in all, stream file groups to the page in ≤ 6 KB batches every 16 ms, and stop the whole thing
> the instant a newer generation arrives.

### 2.6 Cold cache — the one honest caveat

All content-scan timings above are warm. This machine does not allow purging the page cache without
`sudo`, so the cold number is *estimated*: the first run immediately after writing each corpus
measured 123–136 ms versus 46–50 ms warm. **Budget 150–400 ms for the first full-content search after
launch** *(estimated)*.

This is designed around, not ignored:
* filename results land in a few milliseconds and are rendered first, so the panel is never blank;
* content results stream, so the first file-group appears long before the scan finishes;
* the early stop means most real queries never touch 5,000 files;
* the count line says `Searching…` once 120 ms have passed with nothing to show (§8.7), which covers
  the gap honestly and without an animation.

It is explicitly **not** designed around by pre-warming the cache at launch. Reading 25 MB at startup
to make a later search faster would spend the cold-start budget and the RSS budget to buy latency in
a feature the user may not open. Do not do it.

---

## 3. Dependencies

### 3.1 The core

None. The search is `search.ts`, `search-thread.ts`, `search-worker.ts`, `search-job.ts`,
`search-file.ts`, `query.ts` and the pattern engine `regex*.ts`, all in `core-ts/src/`.
spec-02 §8 says how they fit together and why the pattern engine is our own.

### 3.2 npm

No new packages. The panel is hand-written HTML/CSS/TS. The pinned frontend set is normative in
CONTRACT.md §6.3; search needs the bridge wrappers for commands 14–16, and `EditorSelection` /
`EditorView.scrollIntoView` from the editor's already-present `@codemirror/state` and
`@codemirror/view` for §9.

`src/ipc.ts` (owner 02) is the only frontend module permitted to cross the bridge, so every call in
this document goes through its typed wrappers: `searchStart`, `searchExpand`, `searchCancel`.

---

## 4. Data structures

### 4.1 The vault snapshot

**Normative: see CONTRACT.md §4.2.** `VaultSnapshot`, `NoteEntry`, when it is built and when it is
built again all live there.

What search relies on, and nothing more:

* the snapshot is immutable, and a job keeps the one it started with, so paths cannot change under a
  running scan;
* `files` is in the snapshot's own index order, which is preorder DFS under the active sort — the
  same order the tree is showing. That is what makes `FileGroup.id` a stable DOM key for one
  generation, and it is the third component of the §5.5 rank key;
* `NoteEntry` has no size: a thread tests `MAX_SCAN_BYTES` against the file it has open.

### 4.2 The engine

A `Search` (`search.ts`) has the threads, the set of live jobs and the newest generation. A `Job` is
one search: its number, its query, its snapshot, the hits that wait for the next batch, the rank of
every hit that was sent, and one block of shared counters (`search-job.ts`): the next note that nobody
has taken, and how many notes and lines were found, scanned and skipped.

**The generation has exactly one writer, and it is the frontend** (CONTRACT.md §4.3). The core notes
the newest number it was handed and puts it on every `SearchMsg`. It never makes one up, and a vault
switch does not touch it. That is why there is a second way to stop: `cancelAll()` cancels every live
job whatever its number.

A job that is over sets one shared cell for each thread that works on it. The thread looks at that
cell before every note, and every few milliseconds inside one. A thread that has not stopped after
500 ms waits for a disk; it is left behind, and the next search gets a new one (spec-02 §7).

### 4.3 Results

**The wire shapes are normative in CONTRACT.md §1.5** — `FileGroup`, `Snippet`, `SearchMsg` and
`VaultError`, as declared in `src/ipc-types.ts`, which the core and the page both import.

**Offsets are UTF-16 code units, not bytes and not chars.** JavaScript strings and CodeMirror 6
document positions are both indexed that way. The scan itself works on UTF-8 bytes; a line that is
shown is decoded first and then matched again as a string, so no offset is ever converted.
CONTRACT.md §4.4 makes this an acceptance criterion rather than a preference.

### 4.4 Constants

**Normative: see CONTRACT.md §4.5**, which also says which file has which constant.

Two of them change behaviour and not merely a number:

* **`MAX_LINE_BYTES` = 64 KiB.** A note with a line that long is *skipped* rather than scanned. §5.4,
  §13.
* **`MAX_SCAN_BYTES` = 8 MiB.** A larger note is reachable by filename but is never content-scanned.
  §5.7, §13.

---

## 5. The search algorithm

### 5.1 Query parsing

`parseQuery` (`query.ts`) is the whole query language. There is no configuration, no toggle, and no
settings screen anywhere in the product.

* White space at both ends goes. It is Unicode's White_Space, which is not quite what `trim` removes.
* Nothing left → empty.
* `/pattern/` with at least one character between the slashes → a regular expression.
* Anything else → at most `MAX_TOKENS` words: AND across the file, OR on a line.

A malformed regex is not a parse failure here: it is compiled before the filename phase runs, and its
message goes out as `SearchMsg`'s `error` (§5.8).

### 5.2 Case sensitivity — **smart case, always**

The query is matched case-insensitively **iff it contains no uppercase letter**. This is ripgrep's
`-S` behaviour, and `query.test.ts` holds it to these four:

| query | matches in `"The Patient lab … patient id … config.toml and CONFIG."` |
|---|---|
| `patient` | `Patient`, `patient` — 2 |
| `Patient` | `Patient` — 1 |
| `config`  | `config`, `CONFIG` — 2 |
| `CONFIG`  | `CONFIG` — 1 |

One word with a capital makes the whole search exact, but whether the *other* words are on a line is
still asked with each word's own smart case.

Rationale: it is the only case policy that needs zero UI, is right ~99 % of the time, and is
recoverable when wrong (add a capital, or use the regex form). Because it can surprise, the panel's
count line appends ` · case-sensitive` whenever smart case engaged (§8.5).

### 5.3 Matcher construction — exact

`compileQuery` (`query.ts`) makes one pattern for the whole query, and one more for each word when
there are several. The first finds the lines and what to mark on them; the others say which words are
on a line that already matched. Both come from the same engine, so the AND check and the highlight
can never disagree about a letter such as `ß`.

Patterns are safe by their structure: the engine goes over a text once and has no backtracking, so
there is no pattern that takes for ever. What limits a pattern is its size (CONTRACT.md §4.5).

### 5.4 One note

`searchNote` (`search-file.ts`) goes from one matching line to the next. It counts them, notes which
words it has seen, and keeps the first `MAX_SNIPPETS_PER_FILE` lines.

It stops only when it can learn nothing more: every word has been seen somewhere **and** it has all
the lines that are ever shown. Stopping simply after 8 lines would be wrong: a later one may have the
last word, and without it the note would be lost from the results.

A note counts as a result only when every word was seen.

A line of 64 KiB or more ends the search of its note, and then nothing of that note counts, unless
enough lines before it had already matched. Such lines are rare in prose but real in machine-made
markdown (a table on one line, an embedded picture). The count line's ` · N skipped` is the only
trace. See §13.

### 5.5 Ranking

There is no sort control in the panel, so the ordering must be self-evident. `FileGroup.rank` is a
three-part key, ascending:

1. 0 when the query matched the file **name**, 1 for content only;
2. `MAX_U32 - matchCount`: more matching lines first;
3. `id`, the snapshot's order, which is the order the tree is showing (CONTRACT.md §4.2).

A group the filename phase already emitted keeps its filename row; a content group that the filename
phase also hit takes 0 and sorts above a content-only group.

That is the entire relevance model. No TF-IDF, no tunable weights, no per-field boosts. Justification:
a weighted model that nobody can inspect or configure produces orderings the user cannot predict.
"Name matches first, then whichever file mentions it most, then in tree order" is explainable in one
sentence.

Within a group, the lines with more of the query's words come first, then document order.

### 5.6 Snippet construction

`makeSnippet` (`search-file.ts`):

1. The line is decoded **first**, then matched as a string (§4.3). Broken bytes become U+FFFD.
2. `col` and `len` are the first match in the **full** line, for CodeMirror.
3. A line of more than `SNIPPET_WINDOW_CHARS` characters is cut to that many, with the match about a
   third of the way in, never in the middle of a character, and `…` where something was cut.
4. The ranges that are wholly inside the window move with it; the others are dropped.

So a snippet is never longer than 262 characters, which caps both the message and the DOM text node.

### 5.7 The worker loop

Each of the four threads (`search-worker.ts`) takes `CHUNK` notes at a time from the shared counter
until there are none, or a cap is reached, or it is told to stop. A hit is posted as it is found. The
threads are plain readers, so any of them may be ended at any moment.

`loadNote` (`search-file.ts`) decides what is not searched, and all of it is counted as skipped:

* what is not a regular file any more: deleted, or replaced by a pipe or a symlink since the snapshot;
* a file larger than `MAX_SCAN_BYTES`, by the size of the **open** file;
* a secret note.

`i` is the group id, and it is an index into *this generation's* snapshot: the frontend must not carry
an id across a `complete`.

**Secret notes** (`cairn-type: secrets` in the frontmatter) are never content-scanned: the search
panel is the worst place in the app for a seed or an API key to surface. They stay
filename-reachable — a name match opens the file in the secrets viewer — and `search_expand` on one
returns an empty list (§11.3). The detector (`secret-head.ts`) is shared with the tree's secret-note
set, so the two always agree on what a secret is.

### 5.8 Off the UI thread, and what the coordinator does

The coordinator is `Search.#run` on the core's thread, and it reads no file. `search_start` answers
before the first message, and never waits for the scan.

**The debounce is the coordinator's, not the frontend's.** CONTRACT.md §1.3 has one entry point
(`search_start`), so the wait for the next key can only live behind it. The frontend therefore calls
`searchStart` once per keystroke and owns no timer (§10.2). The coordinator:

```
0. note the generation; cancel every job with another number
1. cancelled already                      -> complete { cancelled: true }
2. an empty query                         -> files [], complete
3. compile the patterns                   -> on failure send error, and nothing else (terminal)
4. filename phase (§7), send files        [nothing waits]
5. a query under MIN_CONTENT_QUERY_CHARS  -> complete, with nothing scanned
6. wait CONTENT_DEBOUNCE_MS; the threads start meanwhile
       -> superseded: complete { cancelled: true }, no file opened
7. ask the four threads, send a batch every BATCH_FLUSH_MS
8. sort by rank, send complete { order, .. }
```

The patterns are compiled before the filename phase so an invalid regex is **one `error` and nothing
else**. This is the one place where "`files` is always first" yields: §8.6 makes an invalid regex a
panel state that replaces the result list, so sending filename hits and then an error would put
results behind an error banner. `error` is terminal for its generation, and no `complete` follows.

### 5.9 Nothing in search is fatal

A malformed query is an `error` message. A file that cannot be read, or has a line that is too long,
is one more skipped. A vault that disappeared mid-scan is 5,000 skips and an honest count line. A
thread that dies is an `error` message too, and the next search gets a new thread.

---

## 6. Streaming results to the UI

### 6.1 IPC surface

**Normative: see CONTRACT.md §1.3** (the three signatures, commands 14–16) **and §1.5** (the
`SearchMsg` union). The error type is **`VaultError`, never a string**.

The message *sequencing* is this document's, and CONTRACT.md §1.5 does not restate it:

* **`files`** — sent before any I/O, always first, may be empty. Filename hits only (§7).
* **`batch`** — zero or more, in arrival order, never final order (§6.3).
* **`complete`** — exactly one, always last, **including for a generation that was superseded**
  (with `cancelled: true`).
* **`error`** — terminal for its generation: a bad regex or a thread that died. No `complete` follows.

`expand` searches one file again and answers with up to `MAX_SNIPPETS_PER_FILE` snippets. It has a
thread of its own, so it never waits for a search, and it shows the file as it is now (§11.3).

The frontend keeps **one** generation counter. Every message carries `gen`; the frontend drops
anything whose `gen` is not its current one.

### 6.2 Batching policy

Every `BATCH_FLUSH_MS` (16) the hits that came in are sent, in messages of at most `BATCH_MAX_GROUPS`
(8) groups or about `BATCH_MAX_BYTES` (6,000) bytes, whichever comes first. A group carries at most
`MAX_SNIPPETS_IPC` (2) snippets. A single group over the size is still sent.

A group is ≈ 90 B of header plus 2 × ≈ 300 B of snippet ≈ 690 B, so 8 groups ≈ 5.5 KB. A full result
set of 200 groups is ~25 messages. Per-message overhead is what forbids per-hit streaming: 5,000
unbatched hits would be tens of milliseconds of main-thread work.

### 6.3 Why results arrive out of order, and what fixes it

Workers claim chunks independently, so `batch` groups arrive in completion order, which is
nondeterministic. Two mechanisms keep the panel from visibly reshuffling:

* The `files` message (filename matches) is sent **before any I/O starts** and is pinned to the top of
  the list. On a big vault this is what the user sees first.
* Content groups are appended in arrival order. The single `complete` message carries `order:
  number[]` — the authoritative `rank`-sorted sequence of group ids — and the frontend applies it
  with **one** DOM reorder (`node.append(...)` in order, which moves existing nodes without
  recreating them). Because the whole scan takes a few tens of milliseconds when warm, that reorder
  happens before the eye registers the interim order. On a cold vault the reorder is visible, which
  is honest: it marks the moment the search finished.

Do **not** attempt an insertion-sorted live list. It costs O(n) DOM moves per batch and makes the list
squirm while the user is reading it.

---

## 7. The filename path

### 7.1 Why it is separate

It touches no disk, so it is 100–500× faster than the content path and can run on every keystroke.
That is what makes the panel feel instant on a 5,000-note vault, and it is the mitigation for the
cold-cache estimate in §2.6.

### 7.2 Algorithm

**The match is a case-insensitive SUBSTRING, ranked by occurrence count.** There is no fuzzy
matcher: fuzzy subsequence is Obsidian's quick switcher, and Cairn has no quick switcher — its search
panel matches substrings, as Obsidian's does. `filenameHits` and `nameSpans` are in `search.ts`.

Five rules that are not optional:

* **Most occurrences first, then tree order.** A count is the honest ranking signal for a substring
  match: there is no "how well does it match", only "how often".
* **The basename is the haystack unless the query contains `/`.** Matching the whole path always
  makes deep vaults noisy — a query for a common word would hit every file under a folder whose name
  contains it.
* **ALL occurrences are highlighted**, not just the first: a name that contains the query twice is a
  better hit than one that contains it once, and showing only the first would misreport why the row
  is there. A `/`-query highlights nothing, because path offsets are not rendered in the row.
* **Lowercasing is ASCII-only by design.** Full lowercasing can change a string's LENGTH (`İ` → `i̇`,
  one unit to two), which would put every span after it at the wrong offset. The cost is that a query
  for `STRASSE` does not match `straße` — Obsidian's search does not either.
* **Spans are UTF-16 code units** (§4.3), found on the lowered name and therefore valid in the
  original.

`MAX_FILENAME_HITS = 20` is the hard cap.

### 7.3 Surfacing — no separate modal

Filename results are rendered as a **`Files` section pinned to the top of the same search panel**,
above the content results, capped at 20 and always fully visible (no collapse). There is **no Quick
Switcher modal and no command palette** — the scope forbids one, and a second overlay would be a
second visual surface to keep pixel-identical for no functional gain.

One keyboard entry point: **`Cmd/Ctrl+Shift+F`** reveals the search panel and focuses the input,
selecting any existing text. The panel is left with its back control (`.sr-back`). That is the whole
binding surface.

### 7.4 The MPL-2.0 fallback — deleted

**§7.4. (DELETED — there is no fuzzy matcher, so there is no licence to fall back from.)**

---

## 8. The panel

### 8.1 Placement and geometry

**Normative: see CONTRACT.md §4.4** — the panel **replaces** the file tree in the sidebar (the two do
not stack) — **and §5.2** for the row box model.

The panel **declares no row geometry and no colour of its own** — its own chrome (the input row, the
count line, the section label, the back control) is all it sizes. It consumes, by name:

| Token | Used for |
|---|---|
| `--row-h` | every result row's pitch |
| `--tree-fs` | result-row font-size |
| `--cx0`, `--chev-w` | the group-header chevron box |
| `--tx0` | result-row text edge, and the snippet block's left inset |
| `--row-indent`, `--gx0` | reserved — the result list is flat, so it draws no indent guides. **`--ind` does not exist** (CONTRACT.md §5.1, §5.2): `--row-indent` is the one name for the step, there is no alias, and the panel must not invent one |
| `--text-highlight`, `--text-error`, `--bg-form-field`, `--bg-modifier-border`, `--border-focus` | the match highlight, the error box, the input's ground/border/focus ring |
| `--font-ui`, `--fs-ui-small`, `--fs-ui-smaller` | the panel's type |

The sidebar column, the tab strip and the vault bar are unchanged and belong to their owners.

**Two consequences of CONTRACT.md §3.3's cap banners that the panel must not get wrong.** The banners
belong to owner 01 and sit *between* the toolbar band and the scroller, as siblings of it — not
inside it, so they neither scroll away nor enter the panel's coordinate system. They are present or
absent regardless of which sidebar view is showing, because they describe the *vault*, not the tree.
(a) The panel's flex column starts **below** them and its available height is whatever the live box
gives it — so §8.2 states no absolute y coordinate; and (b) the panel must never assume a constant
height or draw a banner of its own.

### 8.2 Vertical stack

Expressed as a flex column inside the sidebar body, because the absolute y coordinates belong to
CONTRACT.md §5 and this panel must not restate them:

```
[ .cap-banner ]  0–2 × 24px          owner 01 — a SIBLING of the scroller, not inside it
┌ .search-panel   flex column, fills the sidebar body ─────────────────────┐
│ .sr-input-row   40px    30px field + 5px above and below                 │
│ .sr-count       --row-h (27px), hidden while the query is empty          │
│ .sr-list        flex: 1 — this element IS `.search-scroller` (§8.3)      │
│    ├─ "Files" section   0…20 rows at --row-h, never collapsible          │
│    └─ content groups    header at --row-h + an expanded snippet block    │
└──────────────────────────────────────────────────────────────────────────┘
[ vault bar ]                        owner 01 — below the panel, unchanged
```

There is no progress bar band: the count line is the affordance (§8.7).

**The panel contributes exactly one scrollable box to the document, and it is `.sr-list`**
(CONTRACT.md §5.2). `.search-panel` is `overflow: hidden` and every other band is fixed-height,
single-line and ellipsised, so nothing else in this file may take `overflow: auto | scroll | overlay`.
`.tree-scroller` and `.search-scroller` are never live at the same time, because the panel *replaces*
the tree (CONTRACT.md §4.4), which is what keeps the document's ceiling at two.

### 8.3 CSS — token-consuming only

**`tokens.css` (owner 01) is the only declaration site for a custom property** (CONTRACT.md §5.1).
`search.css` declares none. Three prose rules survive from the full sheet this section used to print,
and `search.css` is the source of truth for the rest:

* **Every row consumes the tree's tokens by name** — `--row-h`, `--tree-fs`, `--tx0`, `--cx0`,
  `--chev-w` — so the panel and the tree cannot drift apart. The scrolling rules for `.search-scroller`
  are declared once, in the sheet that carries CONTRACT §5.2's box model; `search.css` MUST NOT
  restate them. A rule that misses its real scroller leaves it on the engine's default scrollbar.
* **A row is a block with padding, not a flex container.** `text-overflow: ellipsis` does not apply
  to an anonymous flex item, so a flex row would hard-clip long filenames instead of ellipsing them.
  The badge floats; the chevron is the tree's inline `<svg>` (`icons.ts`'s `chevron()`), absolutely
  placed; snippets are clamped to two lines.
* **No transitions and no animations anywhere in this file** (CONTRACT.md §5.1). The group chevron's
  rotation is instant.

The search-match highlight is `--text-highlight`, a yellow, deliberately not the accent hue: at the
accent's alpha a match is indistinguishable from `--text-selection` the moment its row is selected,
which is exactly when the user is reading it. The error box consumes `--text-error`.

### 8.4 Highlight rendering

Never use `innerHTML` on snippet text — a note can contain `<script>`. Build the row from the
`ranges` array with `document.createTextNode` and `<span class="sr-hit">`:

```ts
function renderHighlighted(text: string, ranges: [number, number][]): DocumentFragment {
  const frag = document.createDocumentFragment();
  let cursor = 0;
  for (const [a, b] of ranges) {
    if (a > cursor) frag.append(document.createTextNode(text.slice(cursor, a)));
    const hit = document.createElement("span");
    hit.className = "sr-hit";
    hit.textContent = text.slice(a, b);
    frag.append(hit);
    cursor = b;
  }
  if (cursor < text.length) frag.append(document.createTextNode(text.slice(cursor)));
  return frag;
}
```

`ranges` are UTF-16 offsets, which is exactly what `String.prototype.slice` indexes by (§4.3).

### 8.5 The result-count line

Rendered only when the query is non-empty. Exact copy:

| Situation | Text |
|---|---|
| in flight, nothing yet, > 120 ms elapsed | `Searching…` |
| in flight, partial | `47 matches in 12 files · searching…` |
| done | `312 matches in 74 files` |
| done, one of each | `1 match in 1 file` |
| smart case engaged | append ` · case-sensitive` |
| file/match cap hit | `1000+ matches in 200+ files · stopped` |
| regex mode | prepend `regex · ` |
| files skipped | append ` · 2 skipped` |

Numbers use `toLocaleString()` so 5,000 renders as `5,000`. `1000+` / `200+` are
`MAX_TOTAL_MATCHES` and `MAX_FILES` (CONTRACT.md §4.5); do not hardcode either literal — render them
from the constants so the copy cannot drift from the caps. **The `+` is attached per cap actually
reached**, so the real cap row reads `526 matches in 200+ files · stopped` rather than claiming
1,000+ matches it did not find; both caps hit renders the exact string in the table. Below 120 ms of
a content search the line stays empty rather than flashing `Searching…` (§8.7).

The ` · N skipped` suffix has three causes: a file that vanished between the snapshot and the scan, a
file whose single longest line exceeds `HEAP_LIMIT_BYTES`, and a file above `MAX_SCAN_BYTES`. It is
deliberately one bucket — the user's question is "did anything get missed", not "why".

### 8.6 Empty and error states

| Condition | Primary (`.sr-state-primary`) | Secondary (`.sr-state-secondary`) |
|---|---|---|
| query empty | `Search this vault` | `Wrap the query in /slashes/ for a regular expression.` |
| query is 1 char, no filename hit | `Type 2 characters to search note contents` | — |
| ≥ 2 chars, complete, 0 results | `No results` | `Searched 5,000 notes in 48 ms` |
| invalid regex | rendered in `.sr-error`, verbatim first line from `RegexMatcher::build` | — |
| vault has no notes | `This vault has no notes` | — |

The regex hint in the empty state is the *only* place the escape hatch is documented: it is
discoverable to anyone who opens search, and it costs no settings UI. The "Searched 5,000 notes in
48 ms" line appears only on the zero-result state, where the user's real question is "did it actually
look?".

### 8.7 Progress affordance — text, not an animation

There is no progress bar and no `@keyframes`. CONTRACT.md §5.1 upholds "no transitions, no
animations" everywhere, and the reason is not stylistic: an animating element is promoted to its own
compositing surface for the duration of the animation, and a surface that appears every time the
user pauses mid-word is the worst possible place to spend one.

What replaces it: **the count line** (§8.5) reads `Searching…` once a content search has been in
flight for **> 120 ms** with no `batch` yet received, and switches to the partial-count form on the
first `batch`. Below 120 ms nothing appears at all, so a warm search shows no chrome whatsoever.
No bar, no spinner, no skeleton rows.

### 8.8 Expansion policy and the DOM budget

* Filename rows are leaves: no chevron behaviour, no snippets.
* Content groups **1–10 render expanded**; **11 and beyond render collapsed**.
* A collapsed group renders **no** snippet DOM at all. Expanding it calls `searchExpand` and builds
  the children then.
* Collapse state is keyed by `rel` and **discarded whenever the query changes**; it survives streaming
  updates within one query.

Worst-case DOM: 20 filename rows + 200 group headers + 10 × 8 snippets = **300 elements**, against
the **≤ 800** ceiling CONTRACT.md §4.4 sets for the `search` scenario (the `idle` ceiling of 400 is a
different scenario and does not apply while the panel is open). Without this policy it would be
1,820, which fails that gate outright.

**The panel has no scroll handler at all** — the list is a plain scrolling box of at most ~300 real
elements, not a virtualiser. Two obligations follow: never attach a `scroll` listener to `.sr-list`
(a re-run on scroll, a "load more", or a sticky-header recompute would put work on every frame of
every fling), and never let the DOM grow past the ceiling, because the paint cost of a long list is
a scrolling cost.

### 8.9 Keyboard

| Key | Action |
|---|---|
| `Cmd/Ctrl+Shift+F` | reveal the panel, focus the input, select existing text |
| `Esc` (input non-empty) | clear the input, cancel the search, keep focus |
| `Esc` (input empty) | return focus to the editor |
| `↓` / `↑` | move the row cursor over the flattened visible rows (filename rows, group headers, visible snippets) |
| `Enter` | open the row under the cursor (§9) |
| `←` on a group header | collapse |
| `→` on a group header | expand (triggers `searchExpand`) |
| `Cmd/Ctrl+Enter` | open and keep focus in the search input |

No other bindings. There is no command palette.

---

## 9. Opening a result

`click` on a filename row, a group header, or a snippet — or `Enter` on the row cursor — calls:

```ts
await openSearchResult(rel: string, line: number, col: number, len: number);
```

`line` is 1-based; `col` and `len` are UTF-16 code units within that line, taken straight from the
`Snippet` (§4.3). A group header passes the `line`/`col`/`len` of its **first** snippet; a filename-only
row passes `line = 1, col = 0, len = 0`.

```ts
async function openSearchResult(rel, line, col, len) {
  await openNote(rel);                       // owner 03: loads the doc into the single tab
  const doc = view.state.doc;
  const ln  = doc.line(Math.min(Math.max(line, 1), doc.lines));   // clamp: the file may have changed
  const from = Math.min(ln.from + col, ln.to);
  const to   = Math.min(from + len, ln.to);
  view.dispatch({
    selection: EditorSelection.single(from, to),
    effects: EditorView.scrollIntoView(from, { y: "center" }),
  });
  view.focus();
}
```

Clamping is required, not optional: the file may have been edited (by us or by Obsidian) between the
scan and the click, so `line` may exceed `doc.lines` and `col` may exceed the line length. A stale
position must scroll to the nearest valid spot, never throw.

The match is shown by **selecting** it — no flash animation, no temporary decoration. The editor's
existing selection styling is the whole affordance.

`view` is **the** `EditorView` — there is exactly one for the process lifetime (CONTRACT.md §4.3), so
this function never constructs or destroys an editor; it dispatches into the one that is already
mounted.

Focus moves to the editor, and the search panel keeps its results and its scroll position, so the user
can `Cmd/Ctrl+Shift+F` back and continue down the list.

---

## 10. Cancellation

### 10.1 The rule

**One content search at a time, identified by a generation number that only grows.** Anything with
another generation than the newest is garbage and is discarded at the earliest opportunity by whoever
notices first. That number is distinct from the tree's `epoch` — the two are never compared.

### 10.2 The frontend side

```
on input event:
  gen = ++localGen
  if query.trim() === "":
    searchCancel(gen); clear the panel; return
  searchStart(query, gen)             // one call per keystroke; the frontend owns no timer
```

**The frontend has no debounce timer at all.** The coordinator owns the wait (§5.8).

* **Filename path: 0 ms.** It needs no I/O; debouncing it would only make the panel feel slower.
* **Content path: `CONTENT_DEBOUNCE_MS` = 90 ms**, spent inside the coordinator before any file is
  opened. Debouncing saves little on a warm search; but a cold one is 150–400 ms *(estimated)*, and
  ten keystrokes without a debounce would queue several seconds of I/O. 90 ms is below the ~100 ms
  threshold at which a response stops feeling immediate, and above a fast typist's ~60 ms inter-key
  interval.
* Every arriving `SearchMsg` with `msg.gen !== localGen` is **dropped without touching the DOM**.
  This is defence in depth; the core already stops sending.

One `search_start` per keystroke is deliberate: a superseded call costs one filename pass and a
`complete` — no file is opened.

### 10.3 The backend side

`search_start` **notes** the generation it was handed **first thing**, and cancels every job with
another number. From that instant:

| Where the old job is | How soon it ends |
|---|---|
| in the wait for the next key | at once, and no I/O has started |
| between two notes | before the next note |
| inside a note | within a few milliseconds, also in the middle of a line |
| in a read from a disk that does not answer | its thread is left behind after 500 ms (§4.2) |

The first is the one that matters in normal typing: a superseded query is almost always still inside
its 90 ms debounce, so it dies having opened no file at all.

`complete` is still sent for a cancelled generation, with `cancelled: true`. The frontend ignores it
(wrong `gen`).

---

## 11. Vault switch and on-disk changes

### 11.1 Vault switch

**Normative: see CONTRACT.md §4.3** for the ordering on both sides. Search's obligations inside it
are two: the frontend's step 4 is `searchCancel(gen)` plus clearing the panel, and the core calls
**`cancelAll()`** when it leaves the outgoing vault.

**It is a cancellation, not a generation bump.** A vault switch must not hand the frontend a number
it never issued. A cancelled job's last message is `{kind:'complete', cancelled:true}` on **its own**
generation, which the frontend drops by the ordinary staleness rule.

The old job keeps its own snapshot until it has ended, so no path in it ever belongs to the new vault.
The next search asks the new vault for a fresh one (CONTRACT.md §4.2).

The panel is cleared by the frontend as part of that sequence — input emptied, results dropped,
collapse map cleared, count line hidden — not in reaction to an event.

### 11.2 A file changes on disk

The vault is a plain directory that Obsidian, `git`, and sync clients may write at any time. Three
distinct cases:

**During a search.** The job holds an immutable snapshot, so the path list cannot change underneath
it. Per file:
* **Deleted, or swapped for a FIFO or a symlink** → the open (`openRegular` in `read.ts`: `O_NONBLOCK |
  O_NOFOLLOW`, a regular file on the handle) fails → one more skipped, move on. No error surfaces to
  the user; the count line's ` · N skipped` suffix is the only trace.
* **Modified** → the worst outcome is a snippet that is a few milliseconds stale.
* **Created** → not in this snapshot; it will appear on the next search.

**With results on screen.** The panel subscribes to **`nc://tree-changed { epoch }`** (CONTRACT.md
§1.4) and schedules a **silent re-run of the identical query after `RERUN_QUIET_MS` = 400 ms of
quiet**, replacing the results in place and preserving the scroll position and the collapse map.
Deleted files' groups therefore vanish on their own; edited files' snippets refresh. Re-runs are
rate-limited to `RERUN_MIN_INTERVAL_MS` = 2 s (CONTRACT.md §4.5), so a `git checkout` or a sync burst
cannot thrash the scan. A re-run takes a **new** generation, exactly like a keystroke, so a re-run
and a keystroke can never interleave.

The panel also listens for `nc://vault-opened` and clears itself, which is the same teardown as
§11.1 for the case where the vault changed underneath it.

**On the currently-open note.** No special case. It is re-scanned from disk like any other file. This
does mean unsaved in-editor changes are not searchable; given the editor autosaves (owner 03), the
window is small. Do not attempt to splice the live `EditorState` into the scan — that would put the
document text on both sides of the bridge and duplicate its memory.

### 11.3 `search_expand` against a changed file

`searchExpand` searches the single file again at call time. If the file changed since the scan, the
user gets the *current* snippets — which is right — and if it was deleted, it answers `[]` and the
frontend removes the group. A deleted file is **not** a `notFound` `VaultError`: an empty list is
the honest answer to "what does this file match now", and it keeps a routine race off the error path.
A secrets note also answers `[]` — the content scan never saw it, so there is nothing to expand. This
is why expansion searches again rather than reading from a cache: correctness for free, and no
per-search snippet cache to hold in memory.

---

## 12. Memory budget

**§12. (DELETED — there is no memory budget.)**

---

## 13. Edge cases

| Case | Behaviour |
|---|---|
| Note is not valid UTF-8 | A broken byte matches nothing, not even `.`; U+FFFD appears in the snippet. Never an error. |
| Note has a UTF-8/UTF-16 BOM | The BOM is no part of the first line. UTF-16 is converted before the search, although the editor cannot open such a note. |
| CRLF line endings | The snippet has no `\r`. A pattern does see it, so `/foo$/` finds nothing in a CRLF note. |
| A line of **64 KiB** or more | The note is one more skipped and has no content results, unless enough lines before that one had matched (§5.4). It is still reachable by filename. Surfaced only in the count line. |
| A note larger than `MAX_SCAN_BYTES` (8 MiB) | Never read by the scan: one more skipped. It is the same 8 MiB cap the editor refuses to open, so a note search cannot reach is also a note the app cannot show. |
| A secret note | Filename-reachable, never content-scanned, `expand` returns empty (§5.7, §11.3). |
| A note that is actually binary | The search stops at the 64 KiB block that holds the first NUL byte; lines in the blocks before it count. |
| Symlinked notes / cycles | The scanner does not follow symlinks and does not list them (CONTRACT.md §3.6), so they never enter the snapshot. Search never walks, so it cannot loop. |
| Query is only whitespace | Empty state, no search. |
| Query is `/` or `//` | Length < 3 → treated as a literal, not a regex. |
| Query contains > 8 tokens | Tokens beyond 8 are ignored. The count line is unaffected; this is a silent, documented cap. |
| Query is 1 character | Filename path only. Content search does not run. |
| Vault has 0 notes | `This vault has no notes`. |
| Two searches at the same `generation` | Impossible: the frontend increments before every call. |
| Panel closed mid-search | `searchCancel` on unmount (§10.3). |
| A search running when the vault root disappears | Every open fails: 5,000 skips, an empty result set, one `complete`. The `nc://vault-lost` handler (owner 01) owns what the user sees; search surfaces nothing of its own. |
| The tree is truncated at the 50,000-node cap | Search sees exactly what the tree sees — the snapshot is built from the same walk — so results are truncated identically and silently. The banner the tree shows is the only signal. |

---

## 14. Acceptance criteria

Measurable, on a 5,000-note / 10–25 MB vault:

1. Typing a character updates the **Files** section within **16 ms** (one frame) of the keystroke.
2. A warm full-content search meets **gate G4: ≤ 65 ms on 4 threads over the 10 MB corpus**
   (CONTRACT.md §6.5, with the 25 MB corpus informational only); the first `batch` arrives in
   **< 30 ms** p95.
3. Ten keystrokes typed at 60 ms intervals result in **at most 1** content search reaching the scan
   threads. With the debounce inside the coordinator, every superseded query dies during its sleep,
   having opened no file.
4. Process resident memory after 500 consecutive distinct searches is bounded and plateaued: no
   steady growth with search count.
5. Switching vaults during an active search stops the old query in the middle of a note, and lets
   the old snapshot go.
6. Deleting a file that is in the visible result set removes its group within **2.5 s** with no error
   toast and no console error. (150 ms watcher debounce + 400 ms `RERUN_QUIET_MS` + the re-run.)
7. Clicking a snippet in a note containing emoji and CJK selects **exactly** the matched text — this is
   the UTF-16 offset regression test and it must be automated.
8. `/[/` renders an inline error, not a crash and not an empty result list.
9. `MD` (uppercase) returns strictly fewer results than `md` on a vault containing both cases, and the
   count line says `case-sensitive`.
10. (DELETED — there is no memory budget.)
11. The panel's DOM stays **≤ 800 nodes** with 200 groups on screen (CONTRACT.md §4.4, §8.8).
12. (DELETED — it was about the compiler of an earlier core.)

---

## 15. Rejected alternatives

| Alternative | Verdict |
|---|---|
| `tantivy` | **Rejected.** Creates an on-disk index directory beside the `.md` files — a second source of truth, violating the "storage format identical to Obsidian" decision. Its writer alone defaults to tens of MB. Doc-level postings *measured* at 13.6–18.6 MB before any of tantivy's own overhead. |
| SQLite FTS5 | **Rejected.** Same on-disk-index objection, plus ~1.5 MB of library, plus the same staleness problem when Obsidian writes the vault. |
| Trigram substring index | **Rejected.** ~10 M postings ≈ 40 MB of postings alone for a 25 MB vault, on top of the term index it would supplement. |
| Persisting the index and `mmap`-ing it at startup | **Rejected.** Fixes cold start but not staleness, and touched pages still count toward RSS. Adds an invalidation protocol against an external writer we do not control. |
| JavaScript's own `RegExp` for the scan | **Rejected.** A pattern such as `/(a*)*b/` can take exponential time, and nothing can stop it on the thread it runs on. It also has another syntax than ripgrep's. |
| **Threads that are never ended** | **Rejected.** The text of the notes stays in the memory of a thread, for a feature used for seconds per session. They are kept for the next search and end 30 s after the last one; the one that opens results stays 10 minutes, because a list can be read for long. |
| Walking the vault per search | **Rejected.** It costs a *measured* 6–12 ms for information the `VaultSnapshot` already has (CONTRACT.md §4.2). |
| Shelling out to `rg` | **Rejected.** Not a shippable dependency, no cancellation, no structured streaming, and a process spawn per keystroke. |
| Per-file IPC messages instead of batches | **Rejected.** Each send crosses a thread and a process; 200 of them is 200 main-thread interruptions. Batching at 16 ms costs nothing perceptible. |
| A whole-word toggle | **Rejected.** It is configuration UI, and substring matching is required for incremental typing (`obsi` must find `obsidian` mid-word). The regex form `/\bword\b/` covers the need. *Verified working.* |
| A case-sensitivity toggle | **Rejected** in favour of smart case, for the same reason. |
| Insertion-sorted live result list | **Rejected.** O(n) DOM moves per batch and the list visibly squirms. One reorder on `complete` instead. |
| Quick Switcher modal | **Rejected.** The scope forbids a command palette, and a second overlay is a second surface to keep pixel-identical. Filename matching lives in the same panel as a pinned section. |
| Searching the live `EditorState` for the open note | **Rejected.** Puts the document on both sides of the bridge and duplicates its memory for one file's worth of freshness. |
| An animated indeterminate progress bar | **Rejected** (CONTRACT.md §5.1). It is an animation, and an animating element takes its own compositing surface. The count line's `Searching…` costs a text node. §8.7. |
| A `--sr-*` token set for the panel | **Rejected** (CONTRACT.md §5.1). Most of its names were the token set under different spellings, and three of its values silently disagreed (hover alpha, field ground, match highlight). `tokens.css` is the only declaration site; `search.css` consumes. §8.3. |

---

## 16. Appendix — reproducing the measurements

**§16. (DELETED — the benchmark harnesses were scratch binaries against two generated corpora; the
measurements they produced are §2's and the generator that produces the corpora is
`tools/gen-vault.sh`.)**
