# Known issues and leftovers

> **What this file is.** One place to look before asking *"is this a bug or was it left out on
> purpose?"* — every gap in the tree that somebody could reasonably mistake for a defect, and every
> defect that is real and unfixed. It is THE register: items carry stable IDs so they can be cited
> and closed by name.
>
> **What it is not.** It is not a ruling index and it does not override anything: `docs/CONTRACT.md
> §0` is the ruling index, and a measurement beats both. Nothing here is normative. Where an item
> was already recorded somewhere else, this file **points** at it and does not restate it, so that
> there is still only one copy of every fact.

---

## 1. The note viewer — live preview (§5.4.4, CONTRACT §0.23)

### LP-8 · An unresolved wikilink does nothing, where Obsidian creates the note 🟡

**Opened 2026-09-12 with CONTRACT §0.38 E85.** `[[a note that does not exist]]` is a no-op on click.
Obsidian creates the file (`getFirstLinkpathDest` misses → `fileManager.createNewFile`) and opens it.

Deliberate, on two grounds. It is a **write to the vault from a single click**, and LP-7 means Cairn
cannot draw the difference yet: every wikilink renders resolved, so the click that would create a file
looks exactly like the click that opens one. A write nobody can see coming is worse than a click that
does nothing.

*Closed by:* LP-7 first (so an unresolved link is visibly unresolved), then a decision about creating
files from a click — including where the new note goes when the link names no folder.

### LP-7 · Every wikilink renders RESOLVED, because nothing asks whether the note exists 🟡

**Opened 2026-09-12 with CONTRACT §0.36 E83.** `[[a note that does not exist]]` renders exactly like
one that does: `--link-color`, underlined, no distinction. Obsidian dims an unresolved link — its
decorator adds `is-unresolved`, and the sheet (`app.css:13495`) gives it `--link-unresolved-color`,
`--link-unresolved-opacity: 0.7` and a `--link-unresolved-decoration-color` that is 30% of the
accent — so a broken link is visibly broken there and is not here.

**THIS is the part that needs the metadata cache**, and it is worth being exact about, because the
header of `livepreview.ts` used to name the cache as the reason the whole construct was absent: the
cache decides RESOLVED vs UNRESOLVED. Rendering never needed it. The decorator would need one lookup
per wikilink per rebuild — a name→path map the core can answer from the tree it already holds — and
a decision about what "resolved" means when two notes share a basename.

*Closed by:* a name→path index the decorator can ask synchronously, plus the four `--link-unresolved-*`
tokens and the `is-unresolved` rule. **§0.38 E85 built half of it** — `TreeBlob.resolveLink` answers
exactly this question, in one pass over bytes — but on a CLICK, once. Running it per wikilink per
decoration rebuild is a different cost and needs its own measurement.

### LP-2 · Seven markdown constructs are absent, by decision

The header of `src/livepreview.ts` names them: `![[embed]]`, `#tag`, `[^footnote]`, callouts, math, mermaid,
non-pasted images, inline HTML. Each needs something the app does not have — a second parser or a renderer — so
the absence is scope, not oversight. `ConstructKind` is a union and §4 is a switch, so none of them is
structurally blocked.

*Pasted clipboard images are the exception (2026-09-24, user ruling):* Ctrl/Cmd-V writes
`![pasted image](data:image/…)` into the note and it renders as an inline widget — an `<img>` is a
renderer the engine has always had, so no second parser was owed. One atomic replace: Backspace/Delete
takes the whole run, and a Cairn `[C]` X (Obsidian draws none) removes it by mouse. A right-click on
one offers **Copy image**, which puts the image on the clipboard (CONTRACT §0.54 E107). File, remote and
reference images stay raw source.

### LP-11 · The task tick is the sheets' one remaining SVG image, and it can poison a strike 🟡

**Opened 2026-09-12 by §0.50 E98.** `.nc-task input[type=checkbox]:checked::after` is Obsidian's own
rule (app.css:14046 in 1.13.7): a `-webkit-mask-image` whose source is a 12×10 SVG data URL. It is
the same mechanism as the tree chevron's mask (CONTRACT §0.50 E98), and it was measured to poison — a bold strike populated right
after a tick's first paint came out unhacked, 3 of 3. It stays because Chromium snaps a CSS image's
destination rectangle to device pixels and the tick both apps draw is that snapped raster: an exact
vector `clip-path` missed it by 143 channels (max 95 of 255) and one that modelled the snap by 136
(max 68). **Exposure is narrow**: a checked task's FIRST paint in a process must be followed by a
style-time strike population (a `ch`-sized cell whose font description is new to the process) before
any main-document layout; with the chevron gone nothing paints an SVG image before the note, and a
note that carries both a tick and a table populates the table's strikes in the style pass BEFORE the
tick's paint. It is not nothing, and it is Obsidian's hazard too. The sheets' only one: an `.svg`
FILE shown by the preview is another `SVGImage` page, recorded in X-16.

*Closes when:* the tick renders identically without an SVG image — either a `clip-path` whose
coordinates chrome.ts derives from the snapped device rectangle at the live dpr (the snap is
`round(origin)`, `round(far edge)`, then a stretch into that integer box; two static attempts got to
136 channels and no further), or a pre-warm that paints the tick once at boot and forces a layout
before the vault opens. `tests/frontend/no-svg-images.test.mjs` allowlists exactly this one rule and
says why.

### LP-12 · A doubly-mixed indent run is 0.05px narrower than Obsidian's 🟡

**Opened 2026-09-12 with CONTRACT §0.51 E99.** A list line whose leading indent mixes spaces and a
tab **more than once** — `"  \t  \t  "` — renders its run 95.05px wide against Obsidian's 95.10.
Every singly-mixed run (`"  \t  "`, `"\t  "`, `" \t"`) is identical, and so is every run of spaces
or tabs alone.

**Why.** Obsidian's splitting loop drops the tab that ends a partial group, and gets away with it
because the tab is still inside a `.cm-hmd-list-indent` wrapper whose `inline-block` re-origins its
tab stop at the start of the whole run. Cairn emits no wrapper, so it keeps that tab inside the group
it ended — which re-origins the stop at the start of **that group**. The two agree whenever every
group before the tab is 36-aligned, which a `.cm-indent` always is; they differ by the width of a
partial group once a *second* mixed group follows a first.

**Deliberate.** Closing it means reproducing the wrapper — a mark nesting a mark, whose CM6 ordering
is its own question — for an indent spelling that occurs zero times in the user's vault and that
Obsidian itself does not classify consistently (see LP-13). The residual is 0.05 CSS px, which is
1/20 of a device pixel at dpr 1.25 and cannot be rendered differently.

*Closed by:* a `.nc-li-indent` wrapper mark around the whole run, with the group marks nested inside
it, if some other rule ever needs the wrapper for its own reasons.

### LP-13 · Cairn calls `" \t- x"` a list line and Obsidian does not 🟡

**Opened 2026-09-12 with CONTRACT §0.51 E99**, found while measuring that pass and **not caused by
it**. A line indented by a space THEN a tab, carrying a bullet, is `cm-line nc-li` in Cairn and plain
`cm-line` in the live Obsidian 1.13.7 — its own list parser declines the line. Cairn's marker then
lands at 48 where Obsidian's text lands at 14.087, and Obsidian's number is what a line that is *not*
a list line gets: CM6's default `tab-size: 4` instead of `--list-indent`.

**It is a list-OPENER grammar difference, not an indent one**, which is why it is filed separately:
every number on both sides follows correctly from its own classification. Cairn's `LIST_OPENER_RE`
(`/^[ \t]*([*+-] |\d+[.)] )/`) accepts any mix of leading whitespace; what Obsidian's stream mode
requires there has not been read.

*Closed by:* reading Obsidian's own list-opening rule out of `lib/codemirror/markdown.js` and the
`hypermd` wrapper, and deciding whether to transcribe it — which is a bigger question than this shape,
because it also governs `LIST_PREFIX_RE` and §0.31 E75's hanging indent.

### LP-9 · A rendered table is read-only, where Obsidian's is editable 🟡

**Opened 2026-09-12 with CONTRACT §0.40 E87.** Obsidian's live-preview table is editable **in place**:
each cell is its own nested CodeMirror, which its own `.cm-table-widget .cm-scroller` rule gives away
— a scroller inside a table cell. Cairn's is a read-only widget.

It is not inert. The table reveals its markdown when the selection reaches it, which is §5.4.1's rule
for every other construct in the app, so a table is edited the way it is edited today — as markdown —
and it looks like Obsidian's the rest of the time. What is missing is typing in a cell.

*Closed by:* a per-cell editor, which is a much larger thing than the widget: a nested `EditorView`
per cell, its own selection and undo behaviour, and a mapping from cell edits back to the pipe row.
Worth pricing before starting.

### LP-3 · A paragraph longer than 200 lines or 20,000 characters renders its tail raw

`PARA_LOOKBACK = 200` and `INLINE_SLICE = 20_000` (`src/livepreview.ts`) bound the
paragraph-scoped inline scan so that seam rule 5 keeps binding. Past either bound the scanner stops
backing up, so a `**` that opened 201 lines earlier is not seen and its run renders with its
asterisks showing. **Nothing warns; it just looks unformatted.** The same bound applies to
frontmatter through `FM_MAX_LINES = 1000` (the same file), which is Cairn's and not Obsidian's — `tP` walks
to the end of the document.

Deliberate, and the trade is stated where the constants are. It is here because the failure is silent
and a reader who hits it will read it as a parser bug.

### LP-4 · The reveal is gated on `view.hasFocus`, so an unfocused window shows no markers

Obsidian's own behaviour (`v10 = t10.hasFocus ? … : []`, CONTRACT §0.23 E48) and therefore correct.
Recorded because it **cost a red G9 once** and will cost the next person the same hour: any harness
that asserts a revealed marker must take real window focus first, and `show()` alone does not do it —
`app-main.mjs` needs all three of `show()`, `focus()` and `webContents.focus()`.

### LP-16 · CLOSED — `--hr-color` is Oceanic `#334052`, not either Obsidian base-30

The Oceanic ruling retuned the token (`[C]`; Obsidian's value stands beside it in `tokens.css`), so the
distance from Obsidian's border grey is a choice.

### LP-17 · The thematic break sits 1.78px low in its line 🟡

**Opened 2026-09-13 (candidate 3).** Within its 24px line, the top of the rule is at **11.00** in
Obsidian and **12.78** in Cairn: **+1.78px**.
- **Obsidian:** `.markdown-source-view.mod-cm6 .hr { display: flex; align-items: center }` (app.css:13028).
- **Cairn:** `.nc-hr-rule { display: inline-block; width: 100%; vertical-align: middle }`
  (`src/styles/editor.css`).

In absolute y the rule lands **+3.97px** low, which includes the drift LP-18 and PR-8 add above it.

No ruling covers it.

*Closed by:* Obsidian's flex centring, re-measured.

### LP-18 · The first list line after a heading keeps its top padding — MEASUREMENT CONTRADICTS CONTRACT §0.30.4 🔴

**Opened 2026-09-13 (candidate 4).** The 🔴 is for the conflict with the contract, not for the size;
1.19px is small. On the same note:

| | height | padding-top | padding-bottom |
|---|---|---|---|
| Obsidian | **25.19** | 0 | 1.2 |
| Cairn | **26.38** | 1.2 | 1.2 |

**Every line below it sits +1.19 low.** At dpr 1 those heights are exactly 25.1875 and 26.375, because
`--list-spacing: 1.2px` truncates to 1.1875 (§0.53 E103).

Obsidian's rule is:

```css
.cm-s-obsidian .cm-line.HyperMD-header + .cm-line:not(.HyperMD-header):not(:has(>br:only-child))
  { padding-top: var(--p-spacing-empty) }                       /* = 0, app.css:12873-12875 */
```

It outranks `.mod-cm6 .HyperMD-list-line.cm-line { padding-top: var(--list-spacing) }` (:13236).
Cairn's list padding is on `.cm-line.nc-li` in `src/styles/editor.css`, and Cairn has no counterpart to the rule.

> **THE CONTRACT SAYS THIS RULE CANNOT CHANGE A PIXEL. THE MEASUREMENT SAYS IT DOES.**
>
> **What the contract says.** CONTRACT §0.30.4 lists it as Obsidian's rule 2 and left it *"not
> transcribed, deliberately. It cancels a base `.cm-line` top padding that Cairn does not have, so
> writing it would be a rule that can never change a pixel."* §0.30.5 repeats the reason: *"no base
> line padding for the third rule to cancel"*.
>
> **Why it fails here.** That reason holds for a paragraph line. It does not hold for a list line,
> which carries a top padding of its own — `--list-spacing`, §0.35.1 E82 — and that is exactly what
> the rule cancels.
>
> **What this file does about it.** Following CLAUDE.md §2, the contract's words are **not rewritten
> here**. CONTRACT §0.53 E102 reports the conflict, with a dated note beside §0.30.4.

*Closed by:* transcribing rule 2. That is an app change, and it needs approval; the measurement has
already disposed of the stated reason not to.

### LP-19 · A task's checkbox and its text sit 4px right of Obsidian's 🟡

**Opened 2026-09-13 (candidate 5).** Checkbox x: **451.328** in Obsidian, **455.328** in Cairn —
**+4.000**, and the task's text moves by the same 4px.

Obsidian has `.markdown-source-view.mod-cm6 .task-list-label { padding: 0; margin-inline-start: -0.25em }`
(app.css:~14132); −0.25em is −4px at 16px. Cairn's `.nc-task` (`src/styles/editor.css`) has no
counterpart.

No ruling covers it.

*Closed by:* transcribing that negative margin.

### LP-20 · The task tick is white; Obsidian's is the ground colour 🟡

**Opened 2026-09-13 (candidate 6).** Measured: the tick in a ticked box is `#ffffff` in Cairn and
dark — the ground colour — in Obsidian.

**The cite is right about the line and wrong about what applies.** `src/styles/tokens.css` sets
`--checkbox-marker-color: var(--text-on-accent)` and cites `app.css:3254`. In 1.13.7 that declaration
(:3324) is scoped to `.attachments-gallery .download-attachment-item`. The value on `body` is
`var(--background-primary)` (:2158).

It is LP-11's tick: its mask stays, and only its colour is wrong. Once PR-6 is fixed, the Properties
checkbox will read the same token.

No ruling covers it.

*Closed by:* pointing the token at `--background-primary`.

### LP-21 · A rendered `[text](url)` has no external-link glyph, so the rest of its line sits 14.39px left 🟡

**Opened 2026-09-13 (candidate 10). Recorded nowhere before this pass.** Obsidian's `.external-link`
(app.css:13358) takes `padding-inline-end: 0.9em` = **14.4px**, plus a background glyph. Cairn's
`.nc-link` (`src/styles/editor.css`) has neither, so everything after the link on that line sits
**14.39px left** in Cairn.


> **THE FIX COLLIDES WITH A TEST'S RULE.** Obsidian's glyph is an SVG CSS image.
> `tests/frontend/no-svg-images.test.mjs` forbids those and allows exactly one, LP-11's tick. The rule
> exists because of §0.50 E98's strike-poisoning race.

*Closed by:* a ruling first. Either the allowlist takes a second SVG image, accepting LP-11's hazard,
or the glyph is drawn another way — as §0.50 E98 redrew the chevron as an inline `<svg>`.

### LP-22 · Cairn draws no list indentation guide, and nothing ever ruled it out 🟡

**Opened 2026-09-13 (candidate 11).** Obsidian draws a vertical guide beside a nested bullet; Cairn
draws none.

**The contract states that as a fact and never rules on it.** §0.35 E81 says *"Cairn
draws none"*, and gives it as the reason not to reproduce the `.cm-indent` split. **§0.51 E99 withdrew
that reason** (LP-6's postscript). What is left is an absence nobody decided.

This pass did not record the line of Obsidian's guide rule, and Cairn has no rule to cite.

*Closed by:* a user ruling: draw it, or record it as an omission.

### LP-23 · The editor has no bottom file margin: `scrollHeight` 1303 against Obsidian's 1333 🟡

**Opened 2026-09-13; measured outside every gated region.** Same note, `clientHeight` 924: the
scroller's `scrollHeight` is **1333** in Obsidian and **1303** in Cairn.
- **Obsidian** pads `.cm-scroller`'s bottom by `--file-margins`, which is 32.
- **Cairn's** bottom padding is `0`: `.cm-scroller` in `src/styles/editor.css`,
  `padding: var(--editor-inset-y) var(--editor-inset-x) 0 var(--editor-inset-x)`.

**You see it as a longer scrollbar thumb and a shorter maximum scroll.**

**The comment beside that line records a different gap.** spec-03 §8.2's `30vh` bottom padding is
STRUCK there, and *"the last line does not scroll to mid-pane"* is written down as a functional gap.
Obsidian's 32px bottom margin is not mentioned, so no recorded decision covers it.

*Closed by:* a 32px bottom padding on the scroller, re-measured.

---

### LP-24 · A note full of pasted pictures can come back at another line 🟡

**Opened 2026-12-24.** A note comes back at the line it was left at (`reading-place.test.mjs`). In a
note with many pasted pictures it can land some lines away, when the pane was moved by 4,000 px or
more at once and the note was left straight after that: 3 of 24 returns, and none of 126 after a mouse
wheel. The heights in CodeMirror's own map are still wrong at that moment. It says so with
"Measure loop restarted more than 5 times", and can then move the pane by itself, with or without a
return. *Closed by:* a height for a pasted picture that is known before it is drawn.

### LP-25 · A letter typed on the line of a large pasted picture costs about 20 ms 🟡

**Opened 2026-12-24.** A pasted picture is its data, on one line of the note: megabytes. Measured with
2.8 MB: 17 to 23 ms of page work for each letter on that line, so frames are missed, and about half of
it is CodeMirror comparing the line with what is on the screen. On every other line a letter costs
what it costs in any note. *Closed by:* pictures kept outside the text, which is another file format.

### LP-26 · Several keys within one frame can leave the note 19 px further down 🟡

**Opened 2026-12-24.** It needs both at once: more than one input in the same frame, and in that
frame the first word of a list item outgrows its row. 2 of 8 such bursts, sent by a program; 0 of 8
with a frame between the inputs, which is what typing is. *Closed by:* nobody has met it.

### LP-27 · Heavy pictures take much memory 🟡

**Opened 2026-12-24.** Looking at large pictures again and again, pasted ones or previews, takes the
page's process to 1.1 to 1.4 GB (measured). It is most likely Chromium's own store of decoded pictures;
Cairn keeps none. There is no memory goal (CLAUDE.md), and nothing is lost if the page dies of it
(CONTRACT §0.64).

## 2. The Properties block (§5.4.5, CONTRACT §0.24)

### PR-2 · The fold state is remembered per note-open, not per file

The fold lives in a `StateField` (`collapsedField`, `properties.ts`), whose lifetime is the whole reason it is the
right home: a note switch is `view.setState(EditorState.create(…))` (M70), which builds a fresh field,
so the fold resets per note without anything having to notice a switch, and a document edit is a
transaction the field survives. The remembered state is applied as `display: none` directly, not by
running the animation — a fresh render has nothing to slide from.

**STILL OPEN, AND IT IS A FEATURE RATHER THAN A DEFECT:** Obsidian persists the fold **per file** —
`setCollapse` ends in `this.owner.onMarkdownFold()`, the same path that saves heading and list folds
into the vault's `workspace.json`. Cairn has no per-file fold store, and adding one is a new persisted
field in `state.json`. So the block remembers its fold for as long as the note is open and forgets it
on a switch.

### PR-3 · Three property features are absent, and each needs something upstream of it

The header of `src/properties.ts` states them: **delete** (Obsidian puts it on a context menu, which is §0.13's
open ground), **list editing** for `tags` / `aliases` / any block sequence (gated by `isScalar`,
because a one-line write cannot reach a value that lives on the following lines), and the **type
picker / drag-reorder / vault-wide autocomplete** (all of which want a `metadataTypeManager` Cairn has
no equivalent of). The one-line-write rule in §4 of that file is what let the editing land without a
data-loss pass; whatever adds list editing has to keep it or earn its own pass.

### PR-4 · Two deliberate divergences from Obsidian, both stated in the source

- **`inferType(null)` is `'text'`, where `app.js:33085` gives `unknown`** (`src/properties.ts`).
  Obsidian never reaches that branch, because its type manager remembers a type per key across the
  vault; a literal transcription would render every empty `key:` as an orange `null` that cannot be
  edited, so a property you had just added could never be filled in.
- **`app.css:11188`'s `.is-collapsed .metadata-property { display: none }` is NOT copied**
  (`src/properties.ts`, at `slideFold`). With `setCollapse` adding the class before the slide runs, the two
  halves of Obsidian disagree, and copying both would reproduce exactly the abrupt fold the user
  reported. **This one is a guess that renders correctly, not a reading** — it is the item in this
  file most likely to be wrong, and the way to settle it is to watch the real app's rows during a
  collapse.

### PR-5 · The YAML subset refuses eleven constructs, and a duplicate key bails

Block scalars, anchors, aliases, explicit tags, tab indentation, two-level maps, sequences of maps,
flow mappings — `parseFrontmatter` returns `null` and the block renders raw in `--text-error`
(`.nc-fm-invalid`), which is Obsidian's own rule. Eleven bail cases are tested by name. **This is the
feature, not a gap** (§0.24 E50): a Properties panel that disagrees with the file is the failure this
design exists to prevent.

A duplicate key **bails at any level** — exact and case-sensitive, which is YAML's rule and
Obsidian's (asked of the live 1.13.7: `name:` twice and `a:` twice in a nested map both render raw and
invalid; `Name` and `name` together are two different keys). The parser bails rather than guessing.

### PR-6 · The Properties checkbox is the native macOS control 🟡

**Opened 2026-09-13 (candidate 7).** Measured on macOS at dpr 1 against Obsidian 1.13.7 (the pass
CONTRACT §0.53 describes):

| | size | `appearance` | colour |
|---|---|---|---|
| Cairn | **13 × 13** | `auto` | `#0075ff` |
| Obsidian | **16 × 16** | `none` | `rgb(138,92,245)` |

Obsidian's box also takes `margin: var(--input-padding)`. Its rules are app.css:12360, plus the global
`input[type=checkbox]` rule at :14009.

Cairn's checkbox rules are scoped to `.nc-task input[type=checkbox]` (`src/styles/editor.css`), and
the property row's box matches none of them. **The comment on `.metadata-input-checkbox` there is false**: it says the
checkbox *"reuses §5's task-box rules"*, and it does not. §0.24.6 E55 made the box toggle, so it works;
it is just unstyled.

No ruling covers it.

*Closed by:* giving the property checkbox Obsidian's global rule, together with LP-20's tick colour.

### PR-7 · A `date` property renders as plain text 🟡

**Opened 2026-09-13 (candidate 8). Recorded nowhere before this pass.** A value of `2026-09-01`:

- **Cairn:** a plain longtext div showing `2026-09-01`.
- **Obsidian:** `<input type=date class="metadata-input metadata-input-text mod-date">`, showing a
  **locale-formatted** `01/09/2026` with a calendar glyph and a link icon.

**Its pixels depend on the locale**, so a capture comparison against Obsidian moves with the
machine's locale and not with any app change — untested here.

No ruling covers it, and PR-3's list of absent property features does not name it.

*Closed by:* a date input, or a ruling that a date stays text.

### PR-8 · Property rows differ in height, so the body below the block sits 1px low 🟡

**Opened 2026-09-13 (candidate 9).** Measured row heights:

| | text | list | number | checkbox | date |
|---|---|---|---|---|---|
| Obsidian | 29 | 29 | 28 | 28 | 28 |
| Cairn | 29 | 28 | 29 | 28 | 29 |

Two causes, both READ from the DOM:
- **number and date:** Cairn uses longtext divs (29px), where Obsidian uses inputs (28px).
- **list:** Cairn has no trailing input (28 against 29). That half traces to **PR-3**.

The net is **+1.0px from `+ Add property` down** (320.19 against 321.19), so every body line under
the block sits one row low.

**A rigid pixel count cannot see a misregistered 1px feature vanish** (CONTRACT §0.53 E102): every
such feature under the block is already offset, so deleting one *lowers* the count.

*Closed by:* inputs for number and date (with PR-7), and PR-3's list editing for the list half.

---

### PR-9 · Text in a Properties field is saved when the field is left 🟡

**Opened 2026-12-24.** The text of a field goes into the note when the field is left: Enter, Tab, a
click elsewhere, another window, a quit. Until then it is in the page only. A power cut, a killed app
or a crashed page (CONTRACT §0.64) loses it, however long ago it was typed.

*Closed by:* writing the field into the note after a pause in typing, without closing it.

### PR-10 · A note that ends right behind its closing `---` has no line to type in 🟡

**Opened 2026-12-24.** Only other programs write such notes; in Cairn neither Backspace, Delete, a cut
nor Ctrl+A takes that line away (tried in the app). The block is all there is on the screen, so a click
below it goes into its last field, and `tags: work` becomes `tags: workhello`.

*Closed by:* a caret behind the closing `---` that adds the line end with the first letter.

## 3. Cross-cutting

### X-1 · `base.css`'s blanket `transition: none !important` is a rule whose reason was deleted

The `*, *::before, *::after` rule of `src/styles/base.css`. §5.1 rule 5 is in force and was **not** unilaterally repealed, but its
stated rationale is §5.12.6's main-thread scroll path, which was WebKitGTK with async scrolling off —
an engine this repo deleted (§0.20.6 E35), whose successor sustains 105 fps (spike P). **FIVE**
exemptions now exist (CONTRACT §5.1 lists them):

- two inside the Properties block, Obsidian's own numbers: the fold slide as an inline
  `!important`, because **a stylesheet `!important` outranks a normal inline style**, and the fold
  arrow as a stylesheet `!important` (§0.24.5 E53);
- `tree.css`'s `.tr.d::before`, the folder chevron's `transform 100ms ease-in-out` (§0.44 E90),
  Obsidian's number, written as a **stylesheet** `!important` — which wins because between two
  author `!important` declarations the cascade falls back to **specificity**, and `.tr.d::before`
  (0,2,1) outranks `*::before` (0,0,1). Its duration is `var(--chev-ms, 0ms)` and not a literal,
  because the tree's rows are POOLED: a blanket transition animates a slot that merely changed which
  node it draws;
- `memoir.css`'s checking animation (ink ring, ink dot, shimmer lines), scoped to `#memoir` by the
  same specificity mechanism, after the user reported it frozen. Its numbers are Memoir's own;
- `explain.css`'s badge fade and thinking dots (§0.56 E109), comart's numbers, scoped to
  `.ep-explain`. Their staggered dots needed `!important` delays too, because the blanket shorthand
  resets `animation-delay`.

So there are two *different* ways round this rule and one dead declaration (§0.24.5's checkbox
`box-shadow`) that nobody has bothered to rescue. **And the same failure mode is not confined to this
rule**: §0.45 E93 found `caret-color` had been silently outranked by CM6's own base theme since the
editor was first mounted, so the caret rendered white against a token marked `[M]`; Memoir's
reduced-motion override lost to its own exemption on source order (UI-14); and Memoir's 9px
scrollbar rules were switched off by an inherited `scrollbar-color` (UI-15); and Memoir's shimmer
lines lost their stagger, because both `animation` shorthands (the ban's and the exemption's) reset
`animation-delay` to 0s, so all three pulsed together. All three Memoir cases are fixed, and
`electron-shell/memoir.test.mjs` measures each in the engine. Eight occurrences, five mechanisms (a blanket `!important`, an inline style losing to one, a base-theme selector at
higher specificity, source order between two equal `!important`s, and one property disabling
another's pseudo-elements). **When a declaration looks right and the pixels disagree, read the
computed style before re-reading the source.** Anything else that needs to animate will hit the
same wall silently, and the list grows each time.

*Closed by:* a ruling — either the rule stands as an aesthetic choice, or it goes and the exemption
list goes with it.

### X-5 · Two UI absences that are decisions, and one that is a gap

Restated in one place only because each has been "fixed" by mistake before — the full reasoning is
CLAUDE.md §4 and the contract sections it names. **Collapse all is gone** (§0.12), the button and
the code behind it. **A network vault has no refresh at all** (§0.12.2) and its
banner must not be drawn while `watching` is true.

**③ THERE IS NO CONTEXT MENU ANYWHERE THE APP DOES NOT DRAW ONE.** The old note here said the
engine's menu remained reachable as a fallback; that was true of WebKitGTK, which drew Back /
Forward / Reload / Inspect Element on its own. **Electron draws no default context menu at all** —
`app-main.mjs` registers no `context-menu` handler, verified — so a right-click over the search
panel, the tab strip or the vault bar shows *nothing*. The editor and the Memoir page draw their
own through `menu.ts`: Copy on a selection and Paste when the clipboard holds text (`clipMenu`),
and over a pasted image one Copy image row (`imageMenu`, CONTRACT §0.54 E107). The
tree's row menus still work (`tree.ts`'s own `contextmenu` listener). The Reload exposure is gone
with the engine's menu, and **Cut has no mouse path**. CONTRACT §0.13 describes the old stack and
needs a ruling.

### X-6 · "Reveal in Finder" errors on Debian, and the button is still there — by ruling

`revealInOs` (`core-ts/src/entries.ts`) works on macOS only, so on Debian command 20 answers a §1.5
`io`. `entry-flows.ts`'s delete-failure dialog still offers `Show in Finder`, so **the button is
reachable and pressing it produces an error toast** — the shape §9 E4 forbids, standing here because
the user ruled it: *"Fuck this feature. Just show an error, for all. Don't over engineer this app"*
(CONTRACT §0.25.1 E59, 2026-09-10). The label still says *Finder* on a machine that has none.

**Not a task.** §0.20.2's costed fix (`org.freedesktop.FileManager1.ShowItems` over D-Bus with an
`xdg-open`-the-parent fallback) is cancelled, not deferred. It is here so the next person reads the
error as a decision rather than as a regression to fix.

### X-10 · `forget_vault` given a non-canonical spelling of the open vault is a silent no-op 🟡

**Opened 2026-09-13 (CONTRACT §0.53 E106, candidate 13). The UI cannot reach it.** Call command 21
with a `/var/…` spelling, or with a symlink, of the vault that is OPEN, and it returns `ok: true` and
**does nothing** — it neither refuses nor forgets (measured with a symlink on Debian).

`forgetVault` in `core-ts/src/core.ts` compares strings. `openVault` stores the real path of the root,
on purpose, and the header of `core-ts/src/prefs.ts` says that every caller must pass that spelling.

**It was found through a test, not through the app.** `native.test.mjs`'s §0.30 E70 row built its
vault under `os.tmpdir()`. On a Mac that path begins `/var/folders/…`, and `/var` is a symlink to
`/private/var`. The row then compared that raw spelling with the canonical root in recents. So it
failed on macOS, and passes on Debian, where `/tmp` is a real directory. The test now
`realpathSync`s its work directory and is 22/22.

**Why no data is at risk:** every root the frontend hands to command 21 comes out of
`recent_vaults`, which already holds the canonical spelling.

**One more quirk, INFERRED, NOT MEASURED:** `switchTo` (`src/vaultbar.ts`) compares the raw
`pick_vault` path with the canonical `current.root`. So picking a symlink spelling of the open vault
would release it and reopen it, where it should do nothing. The release flushes first, so nothing is
lost. Whether macOS's open panel even returns such a spelling was not measured.

*Closed by:* resolving `root` inside `forgetVault` before the comparison, with a fallback to the raw
string so a deleted vault can still be forgotten; or a ruling that an unreachable quirk stays
recorded.

### UI-1 · Cairn has no unfocused window state; Obsidian has one

Obsidian dims two things when its window loses focus, and Cairn dims neither. Its title strip goes
from `--background-secondary-alt` to `--background-secondary` (`app.css:3998-4006`, keyed on
`body.is-focused`), and its active tab's label goes from `--text-normal` to `--text-muted`
(`:6132-6143`, keyed on `body.is-focused .mod-active`). Cairn always draws the focused values.

Found while diagnosing the user's Cairn-vs-Obsidian tab screenshots on 2026-09-10 (CONTRACT §0.26.3):
the two crops differed in strip grey and label grey — the pre-Oceanic values were `#333333` vs
`#282828` and `#dadada` vs `#b3b3b3` — and both differences are this, **that Obsidian window was not
focused.** They read as palette defects, which is why they are written down here rather than left to
be re-diagnosed. Oceanic has since retuned Cairn's own values (`--bg-titlebar` `#323e4c`,
`--text-normal` `#d7dfe9`), so a new capture must compare the ROLES, not those old hexes.

*Closed by:* a focus class on `body` (Electron's `browser-window-focus`/`-blur`, or the page's own
`window.onfocus`), plus the two token rows. Small, and nobody has ruled on whether an unfocused state
is wanted — Cairn is single-pane, so `.mod-active` has no analogue and only the `is-focused` half
applies.

**The practical cost was measured 2026-09-13** (CONTRACT §0.53 E101): an unfocused Obsidian looks
like a palette defect — its strip reads `--background-secondary` against Cairn's
`--bg-titlebar`, and its active label `--text-muted` against Cairn's `--text-normal` — so any
future capture comparison must record focus first and refuse a shot without it. In the 1.13.7
asar the focus rules are at **app.css:~4112-4123**; a focused Obsidian's strip is its base-30
value, which Oceanic has now replaced in Cairn by `--bg-titlebar`.

### UI-4 · `--shadow-popover` is not Obsidian's modal shadow, and §5.1's "one permitted shadow" is false

**The modal half is TAKEN** (measured 2026-09-14): `src/modal.ts` draws Obsidian's own
`--shadow-l`, the three-layer value under `.modal-container.mod-dim .modal` (app.css:8894/2944) —
which is the dimming confirm case Cairn's modal is. See `--shadow-l` in `tokens.css` for the value and the
light/dark twins.

**What remains is the token and three consumers.** `--shadow-popover` (`tokens.css`, the single
`0 2px 8px`) still backs:

- `src/name-prompt.ts` — the `promptForName` dialog;
- `src/styles/chrome.css` — `.inline-edit-msg`;
- `src/styles/find.css` — the find bar.

So the app draws two different shadows, and "the one permitted shadow", which `src/modal.ts` still
quotes from §5.1, is stale: it describes one, and a second is now measured and in use. Either those
consumers take a measured token of their own, or §5.1's sentence gets an erratum.

*Closed by:* a measurement for the inline-message/prompt shadow, or a ruling that it does not matter.

### UI-5 · The menu's drop shadow differs by ≤ 2 of 255 in a synthetic A/B

Below any gate. Recorded so nobody re-runs it: the interiors are pixel-identical, the diff is the two
harness DOCUMENTS and not the two menus (substituting Obsidian's literal shadow changes nothing), and
the pixel region that would have settled it is gone with that gate.

### UI-6 · The list bullet's disc anti-aliases ≤ 6 of 255 differently from Obsidian's

CONTRACT §0.52 E100 put the disc on Obsidian's device column; what is left is edge coverage — 16
pixels over an 11×10 region differ, max 6 of 255, same grounds and size in both. Below any gate.

### UI-7 · `-webkit-font-smoothing: antialiased` is Cairn's, not Obsidian's 🟡

**Opened 2026-09-13 (candidate 1).** Five sheets declare it: `base.css` on `body`, `editor.css` on
`.cm-content`, `memoir.css`, `reader.css` and `explain.css`. **Obsidian 1.13.7's `app.css` declares no
font smoothing anywhere.** Nothing ruled it in: the first declaration came from a design note
(*"grayscale AA, matches macOS default"*).

**Measured on macOS at dpr 1, on Cairn-only captures:** the two declarations that existed then
(`base.css` and `editor.css`) were flipped to `auto`, captured, then restored byte-identical.
Differing pixels against Obsidian:

| capture region | `antialiased` | `auto` |
|---|---|---|
| `note body` region | 29,709 | 25,368 |
| Properties crop | 5,111 | 2,768 |
| `tab strip` region | 500 | 302 |
| `vault bar` region | 486 | 329 |
| `tree band` region | 2,993 | 2,800 |
| `sidebar column` region | 4,683 | 4,333 |

**So the 2026-09-09 account — *"the residual is Blink coverage, no CSS reaches it"* — is only
partly true on macOS.** One declaration reaches every region.

**Two things were NOT measured: the mechanism, and the effect on Linux.** The Debian comparison
that would have to be repeated recorded the property as inert there (CONTRACT §0.50 E98's
investigation); it neither confirms nor refutes this.

*Closed by:* removing the declarations, or a user ruling that they stay.

### UI-8 · Tree labels sit ~1px low inside their rows 🟡

**Opened 2026-09-13 (candidate 12).** Measured on macOS at dpr 1, in the same 27px row slot: every
tree label's ink centroid sits **+1.00 to +1.06px lower in Cairn** than in Obsidian. That holds on all
7 rows, with identical row-to-row spacing — so the rows are placed right and the text inside them is
not. **G9 cannot see it**, because it measures box edges. It is part of the `tree band` capture
residual (2,993 px).

**THE CAUSE IS INFERRED FROM CSS, NOT ISOLATED.** The two rows are built differently:
- **Cairn:** `line-height: var(--row-h)` = 27px (`.tr` in `src/styles/tree.css`), with a 25px
  hover/active fill on `.tr::before`.
- **Obsidian:** `padding-top` 4, `line-height` 1.3 and `margin-bottom` 2 (app.css:10353-10363).

Read that way, the offset dates from the scaffold and affects every platform. But the first diagnosis
also left an engine cause open — baseline snapping in Chrome 142 against 150 — and nothing has ruled
that out.

*Closed by:* a measurement that separates the CSS from the engine, then a fix. Debian is the cleaner
place to take it: its Obsidian runs Cairn's own pinned Chrome 142 (§0.52 E100).

### UI-9 · No ruling omits Obsidian's status bar or its view header 🟡

**Opened 2026-09-13.** Cairn draws neither, and **no ruling says it should not.** The contract
mentions neither (E43, the only place that described the status bar's absence, is removed). Any
future comparison must account for both — Obsidian's view header off via its own
`showViewHeader` setting, its status bar present — with a region boundary, never a CSS mask standing
in for an omission nobody ruled on.

*Closed by:* a user ruling on each.

### UI-10 · On macOS the editor's scrollbar gutter is unsettled: line box 1432 in Cairn, 1444 in Obsidian 🟡

**Opened 2026-09-13; measured outside the gated regions.** At dpr 1 on the Mac, the editor's line box
is **1432** in Cairn and **1444** in Obsidian. The 12px difference is the gutter §0.37 E84 transcribed.

**E84's own reading does not cover macOS.** It quotes Obsidian's 12px as *"live on every platform but
macOS"* (`rd.isMacOS || document.body.addClass("styled-scrollbars")`), and on this Mac Obsidian's body
has no `styled-scrollbars` class. Cairn reserves the 12px on every platform.

**It is not simply a defect, because Obsidian's own macOS gutter moved between runs.** Under the
overlay scrollbar, the hr's last ink column was 1872 in one capture and 1887 in another. That is also
why the `note body` region stopped at column 1871. Nobody has measured the right macOS value with the
system's scroll-bar setting held fixed.

*Closed by:* measuring Obsidian's macOS gutter with the system's *show scroll bars* setting pinned,
then a ruling on whether Cairn's editor gutter becomes per-platform.

---

### X-12 · K6 — `contextIsolation` is a product ruling, still undecided

It is entangled with how bytes reach the page and **NOT decided**: no CONTRACT section rules on it,
and §0.60 E113 and §0.61 E114 cite it as undecided. Obsidian ships `contextIsolation:false,
nodeIntegration:true`; Cairn ships `contextIsolation:true, nodeIntegration:false, sandbox:true`,
which is safer and more work. The K4 measurement made it a performance question as well as a
security one: the ipcMain structured clone is 81% of the frontend's blob wait, and that cost comes
from the core living behind the main process — which is what keeps the renderer's `nodeIntegration`
off. **Decide deliberately; do not inherit it by accident.** E113 (CONTRACT §0.60) and E114 (§0.61),
with E115 and E116 (§0.62, §0.63), confine the page only while `sandbox`, `contextIsolation` and no
`nodeIntegration` stand; a K6 ruling toward Obsidian's settings must revisit all four.

*Closed by:* a user ruling, recorded as a CONTRACT §0 ruling.

### X-13 · In-note find ships; the tree admits every file, and content search is note-only

**Opened 2026-09-23.** Three absences, one subject — what the app can look at. The first is now
closed: Mod-F opens an in-note find bar over the NOTE viewer only (`src/find.ts`, `src/styles/find.css`,
Mod-F in `src/chrome.ts`, wired in `src/main.ts`, probed by `tests/frontend/find.test.mjs`). Plain
case-insensitive substring with an `Aa` toggle, `Enter` / `Shift+Enter` / `↑` / `↓` to step, `Esc` to
close; every match is marked in the editor (`.cm-find-match`, current `.cm-find-current` — owner 03's
decoration set in `src/editor.ts`, which paints while the bar holds focus) and the current match is
also the editor's selection, capped at 2,000 matches. Mod-F with the bar open refocuses the field
instead of closing it; a pointer press outside the bar dismisses it. The Memoir page is deliberately excluded — it is a plain textarea outside the
editor, the toggle refuses while it is visible, and every route to it hides the bar. The field takes
no focus ring, by user ruling.

The second is closed too: the tree lists every regular file (CONTRACT §3.6) — notes, EPUB books,
and every other file as an attachment with a simple preview (§0.59 E112, gaps in X-16).
Still open: vault-wide search greps `.md` files only. EPUBs are excluded by design and have their
own in-book find; attachments are excluded by the same ruling, and nothing finds them by name
either. Each remaining absence is a decision by construction, not an accidental omission.

*Closed by:* a user ruling on each remaining absence, or the feature.

### X-14 · The Memoir tab has three rendered scrollers — MEASUREMENT CONTRADICTS CONTRACT §5.12.4.3 🔴

**Measured, and a conflict with CONTRACT §5.12.4.3**, which allows a third rendered scroller only
where §5.12.4's table rules one. On the Memoir tab the rendered-box test counts three:
the sidebar's scroller, `textarea#mm-editor` (`overflow-y: auto`, `memoir.css`) and the check
drawer's `.mm-scroll` (`overflow-y: auto`, `memoir.css`). The drawer counts **open or closed**,
because closed is `transform: translateX(100%)`, not `display: none`: the box is
clipped by `.editor`'s paint containment but still has client rects. G9 never opens Memoir, so no
gate sees it. §5.12.4's table now records the count as measured and unruled. The reader's
explanation band, by contrast, has a ruled third scroller (§0.56 E109), a ruled fourth only while
it is split or previews the split (§0.57 E110), and is `display: none` when closed.

*Closed by:* a ruling that allows the Memoir scrollers, or a drawer that is `display: none` when
closed (which brings the closed state back to two).

### X-15 · CLOSED — The Lora files kept the Reserved Font Name "Lora" as a Modified Version

`src/styles/fonts/` holds Cyreal's unchanged files (`THIRD-PARTY-NOTICES.md`). Keep each face's
`unicode-range`: without it the `real` badge is 102.141px wide against comart's 100.766px, and
`explain-badge.test.mjs` fails.

### UI-11 · Mod-N with the cursor on a folder creates the note in the folder's PARENT

**Reported, not changed** — the source says so at `main.ts`'s `newNote`. `destinationFor(_, false)`
computed beside-the-cursor before §0.16 E18 deleted it; with the cursor ON A FOLDER the note lands in
that folder's parent, which is not what E18's own model would predict. Changing a keyboard shortcut's
destination is not a silent edit, so it is recorded here.

*Closed by:* a ruling on which side of the folder row Mod-N means.

### UI-12 · `Copy absolute path` uses `navigator.clipboard`, where command 23 `copy_text` exists for exactly that failure

`entry-flows.ts`'s `copyAbsolutePath` calls `navigator.clipboard.writeText` straight from the click. The
TOTP work measured that this path FAILS in this app's own harness runs — *"Document is not focused"* —
and added §1.3 command 23 (`copy_text`, shell-implemented in the main process) for it; the totp and
secrets rows use the command, and this row does not. On a window that never took focus the copy
silently does nothing until the user pastes.

*Closed by:* routing this row through command 23 like the other two copiers.

### UI-13 · The tree keyboard ring is one column short, and a yak's glyph ink escapes the row by 2px

Both are stated in `tree.css`'s cursor-ring comment and recorded here for visibility. (1) When the row
fill does not reach the scroller's right edge, the ring's right side wants x 400..401 and x 401 is
Cairn's reserved gutter, so it is clipped (Obsidian reserves none and draws it). (2) The ring's 2px
`overflow-clip-margin` also lets label glyph ink out by 2px, so a name built from stacked combining
marks paints into its neighbours while it is the keyboard row. Both need a layout change (an inner
clip box for the text) rather than a token.

*Closed by:* the inner text box, or rulings that neither matters.

### UI-14 · CLOSED — Memoir's reduced-motion override now comes after its exemption

Both are `!important` with equal specificity, so source order decides. `memoir-css.test.mjs` pins the
order, and `electron-shell/memoir.test.mjs` reads the running animations.

### UI-15 · CLOSED — Memoir's two scrollers draw the 9px bar the sheet asks for

Never set `scrollbar-width` or `scrollbar-color` on `#memoir`: both are inherited, and Chromium then
ignores `::-webkit-scrollbar`. `memoir-css.test.mjs` and `electron-shell/memoir.test.mjs` guard it.

### X-16 · Attachments and their preview: recorded gaps (E112) 🟡

**Opened 2026-12-04 with CONTRACT §0.59 E112.** The preview is a preview, not a viewer: the user's
purpose is to see that a file is in the vault. These are its edges and its unmeasured risks,
recorded so nobody mistakes them for regressions:

- **An `.svg` preview may bring back LP-10.** The preview shows an SVG in an `<img>` (a blob typed
  `image/svg+xml`, as Obsidian does), which Blink renders as an isolated `SVGImage` page — the
  hazard class CONTRACT §0.50 E98 records as writing scale 1.0 into the process-wide font-strike
  scale (the 24.8px line), and the same class as LP-11's tick. Not measured: it needs dpr ≠ 1 and
  the 21-launch method. *Closed by:* that measurement, or showing SVG as text or in a sandboxed
  frame (a `[C]` divergence from Obsidian).
- **HEVC video has sound and no picture on Linux.** Chrome decodes HEVC in hardware only and
  Chromium leaves VA-API off on Linux, so an HEVC `.mp4`/`.mov` (a phone's default) reaches
  `loadedmetadata` with a 0×0 picture and the preview swaps it to `<audio>`, Obsidian's own fallback
  — measured through the real `preview.ts`. Theora `.ogv` and ProRes `.mov` decode sound only too
  (measured) and take the same swap. macOS,
  where Chrome has a VideoToolbox path, is not measured. *Closed by:* nothing in the app; a codec
  the engine cannot decode is the engine's.
- **TIFF, HEIC, JPEG XL and AVI get a banner, not a picture.** The engine decodes none of them
  (TIFF, JPEG XL and AVI measured; HEIC unsupported in Chrome per caniuse, not measured). Their
  extensions map to no kind and their magic is not sniffed, so they take the text test, fail it (a
  NUL in the first 8 KiB, or bytes that are not UTF-8) and show the BINARY banner — measured for TIFF, pinned for `tiff`/`heic`/`avi` by
  `tests/frontend/preview.test.mjs`. An AVI renamed `.mkv` and an ALAC `.m4a` get the "format is
  not supported" banner instead (measured). Either way the file is shown to be there, which is the
  ruling's purpose.
- **Files over 256 MiB get the too-large banner.** Image, audio, video, PDF and ZIP are read whole,
  through IPC, up to command 30's cap; a longer clip says "too large to preview" with its name and
  size. A streaming path (a custom protocol with Range support) was measured to play a 225 MB video
  in 96 ms, but it is a second renderer→shell channel and was not chosen.
- **A text file shows its first 1 MiB.** A longer one says "Showing the first 1.00 MB of N." above
  the head; there is no paging and no "load more". Text is never refused for size.
- **A text file is shown in clear.** Masking is for secret files, which are notes
  (`cairn-type: secrets`); a `.txt`, `.pem` or `.key` that holds a secret previews as plain text.
- **No external-change reload of an open preview.** An outside edit refreshes the tree and nothing
  else; the preview keeps what it read until it is opened again (CONTRACT §0.59 E112 ruling; content
  hits and `nc://note-external-change` are `.md`-only).
- **Embeds of and links to attachments are out of scope.** `![[photo.png]]` stays raw source
  (LP-2), and `[[photo.png]]` resolves to nothing, so a click on it does nothing, like a wikilink to
  a missing note. *Closed by:* a ruling on embeds.
- **Attachments count toward the 50,000-node cap.** Accepted by the ruling (Obsidian has no cap). A
  vault that loaded whole before can now be truncated by its pictures, and what the walk would have
  reached after the cut — notes included — is not shown; the cap banner says so (CONTRACT §3.3).
- **A row being renamed shows no tag.** The inline edit row carries no `.tr-tag`, so the extension
  is not visible while renaming; Obsidian keeps its tag. The rename still keeps the extension.
- **Renaming a previewed extensionless file to `x.md` or `x.epub` leaves the preview up** until the
  row is clicked: re-opening from inside the rename's write chain would deadlock.
- **Deleting a book whose error page is up leaves the page and the tab name.** A book that failed to
  open shows its error page without holding a path, so the delete does not know it is the one shown.
- **Not measured: shortcuts while focus is inside the PDF frame.** App shortcuts are probably
  unavailable there, and Ctrl+P may open a print dialog. Ctrl+S is measured and does nothing: the
  viewer's key handler takes no `s`, and with focus in the frame or in the page no `will-download`
  and no window followed. The viewer's real save path is the toolbar's Download button, hidden by
  `#toolbar=0`; called directly it arrives as a `will-download` of the blob, which `app-main.mjs`
  refuses, and no dialog opens.
- **A read that outlives its IPC timeout, or a vault switch, still claims the open note.** Commands
  28 and 30 claim when their read lands, and a read cannot be called back; `note-tab.ts`
  (`reassertOpenDocument`) re-sends `lastNote` when it abandons an open, which takes the claim
  back. Two cases land AFTER that re-send: a read slower than its 120 s timeout (the page gave up,
  the core did not), and a read still running across a vault switch (the core has one open note, and
  no re-send is made under the incoming vault). Until the next `lastNote`, the note in
  the editor gets no `nc://note-external-change`; nothing is lost, because the base-mtime check
  still raises the conflict bar on its next save. Command 8 claims the same way. *Closed by:* a
  claim token on the read, which is a wire change.
- **A failed open of another row while Memoir is up leaves the Memoir tab lit.** Every open steps
  the page aside before its read, so when the read fails the pane shows the note in the editor, or
  nothing if the note tab held a book or a file (both stay hidden), under the Memoir tab, and
  Ctrl+1 does nothing until a row or Ctrl+2 is used. Older than E112: a note or a book does
  the same; measured with the `main-flows` harness. *Closed by:* putting the page back when an
  open it stepped aside for fails.
- **`O_NOFOLLOW` covers only the final path component.** Commands 8 (`read_note`), 14 (the search
  workers), 15 (`search_expand`), 25 (`secret_notes`' head read), 28 (`read_epub`) and 30 open a
  walked entry one way, `openRegular` (`core-ts/src/read.ts`): one `O_NONBLOCK | O_NOFOLLOW` open,
  `ELOOP` → `notFound`, and `fstat` on the handle must say regular file. So an entry swapped for a
  symlink or a FIFO after the walk is `notFound` for 8, 28 and 30, a skipped file for 14, `[]` for 15
  and no secret mark for 25 (`read.test.ts`, `vault-commands.test.ts`, `vault.test.ts`). A PARENT
  folder swapped for a symlink after the walk is still followed by all six (measured for 8), until
  the watcher's repair a moment later, or until the vault is opened again where nothing is watched;
  the walk itself never admits a symlink. *Closed by:* opening one component at a time through
  `/proc/self/fd` on Linux, as `remove-tree.ts` does for a permanent delete. Node has no `openat`,
  so there is no such way on macOS.
- **Other uses of a vault path still follow a swapped PARENT folder** (read from the code, the save
  measured; none of them fixed). It takes another program that puts a symlink in the place of a
  folder between the walk and the call:
  - save, create, move, rename, import and delete resolve through the tree and then use paths, so a
    save can land outside the vault (measured), and a delete can take a file outside it to the trash;
    a permanent delete checks every folder BELOW the one it was given, on Linux;
  - a save opens the note's folder with a plain `open`, so a folder swapped for a FIFO holds the
    core's thread; `O_DIRECTORY | O_NOFOLLOW` would close it;
  - the walk lists a folder by its path, so a folder swapped for a symlink in the middle of the walk
    brings outside names into the tree, and `recoverRenameTmps` (every open) can rename one of our
    own rename files inside it;
  - `fs.watch` follows a symlink, so an outside folder can be watched (events only).

### X-17 · Renderer confinement: what E113–E116 do not cover 🟡

**Opened 2026-12-07 with CONTRACT §0.60 E113.** E113 limits what the page can READ: its own bundle
over `app://cairn`, and the vault the user chose. E114 (§0.61, the same day) limits where it can
SEND: ai-service's three routes. E115 (§0.62) lets command 22 open a link only right after a real
click or key press, and E116 (§0.63) has main fetch the pronunciation clip, E114's one exception.
These are their edges, recorded so nobody mistakes them for regressions or for coverage:

- **Recents from before E113 are trusted as they stand.** A root a renderer opened before the gate
  existed is in `state.json` and stays openable. The app cannot audit it; the vault list shows it.
- **Egress is E114's (user ruling 2026-12-07, G-1): ai-service's three routes only.** Main cancels
  every other request, and five engine settings close what the hook cannot see (CONTRACT §0.61
  lists each channel and its measurement). What still sends, or was not measured:
  - **`open_external` still sends, but only right after a real click or key press: a partial
    measure, by ruling (E115).** With no input, page script's calls are refused, from the page, its
    frames and through a worker (CONTRACT §0.62 lists what counts and what does not). What still
    gets through:
    - **typing counts.** A key press other than Escape grants about 5 s of activation, so a script
      that waits for the user to type can hand any http, https or mailto URL, data included, to the
      system browser or mail client (measured: a typed `a` opened, Escape did not). The ruling
      accepts this;
    - **an activation is not used up.** One click or key press allows any number of opens inside
      the window (measured: a click's own open and a 1 s timer both opened). *Closed by:* main
      counting input events; the ruling did not ask for it;
    - **a middle click counts as activation.** Nothing opens on one (measured on book and answer
      links), but it opens the window for a script, as any click does;
    - **the window starts at the press.** A mouse press held over about 5 s before its release
      opens nothing, and the refusal reaches only the console (measured). The ruling's "within a
      few seconds of a real click" reads it this way;
    - **DevTools and the harness.** CDP `Runtime.evaluate` with `userGesture: true` counts;
    - **macOS is not measured.** The gesture cases (C23–C26 and explain's link block) skip off
      Linux, because there `shell.openExternal` ignores `PATH` and would open a real browser, so on
      macOS only the unit tests U17–U19 pin the rule;
    - **outside the rule:** command 20 `reveal_in_os` (macOS `open -R`, a vault path through the
      tree) and the native pickers (G-2 below).
  - **Main's clip fetch is a send, by ruling (E116).** Merriam-Webster sees the clip's file name,
    which the page chooses within the rule (up to 48 characters of `[a-z0-9_-]` per request, 4 at
    a time, no other limit). That is the leak the ruling accepts.
  - **The three routes are a send.** The page can post anything it reads to `/api/explain` or
    `/api/memoir/check`: those are the routes the ruling admits.
  - **Desktop notifications.** Main's permission handler refuses only `openExternal` (E115), so the
    page can still post one (read from the code; the `granted` reading was measured before that
    handler existed). Its icon, image and badge fetches are cancelled (measured); nothing else
    about it was measured.
  - **`webkitSpeechRecognition` exists** (`typeof` is `function`). `start()` was never called,
    because it would open the microphone, so where its audio would go is not measured.
  - **DevTools can still reach the ai origins.** CDP's `Network.loadNetworkResource` (DevTools'
    source-map loader) is made by the browser and reached ai-service and `8770` at any path; other
    hosts failed at the dead proxy. Only with DevTools open.
  - **The dead proxy is `127.0.0.1:1`.** On macOS any user can listen there, and that process would
    get what the proxy carries (WebRTC's TCP, the dictionary download). Not measured.
  - **The prefix rule admits look-alike paths** (`/api/pronX`, `/api/explainX`, `/api/memoir/<any>`,
    `/api/pron//x`), as the ruling's `AI_ROUTES` patterns read. ai-service answers 404 to each today;
    a route it adds under those prefixes would be reachable with no new ruling.
- **CLOSED — E114 no longer silences the pronunciation badge.** The user chose option 3 (CONTRACT
  §0.63 E116): the page plays `app://cairn/mw-clip?src=<MW URL>` and main fetches the clip;
  `electron-shell/explain.test.mjs` gives 73 of 73. What the fix leaves open:
  - **the real Merriam-Webster was never contacted**, by rule (every test uses a loopback
    stand-in). Whether it serves Node's client, with `Mozilla/5.0`, a 200 `audio/mpeg` body and no
    redirect is not measured. If it does not, the badge stays silent and main logs
    `cairn: a pronunciation clip could not be fetched (<reason>; shown once)`. *Closed by:* one real
    badge click in a built app;
  - **main holds the whole clip before the page plays it.** The size and type checks finish first,
    so a slow upstream delays `playing` to the clip's last byte (measured: a 1.2 s clip sent over
    2.5 s played at 2290 ms). A clip that played is replayed from the page's media cache with no
    fetch; a failed fetch is a network error, so the next play asks again (CONTRACT §0.63, C27).
    *Closed by:* streaming within the cap, if a slow link ever makes it matter;
  - **refused, so silent:** Spanish (`es/me`) clips, uppercase names and names over 48 characters.
    None appears among the 169 clips in ai-service's cache (measured);
  - **macOS is not measured**; the code is platform-neutral. C22 runs only in a private network
    namespace, so it skips there.
- **E114 stops the spellchecker's dictionary download.** On a fresh profile the download fails at
  once and is not retried (measured: `dict-fail en-US` 22 ms after `dict-begin`, silent). Every
  field but one has `spellcheck=false`, its own or the editor's around it. The label in the secrets
  viewer's forms (`src/credential-form.ts`) keeps Chromium's default (measured), so on a profile with
  no dictionary it gets no squiggles. A profile that has one keeps it; macOS uses the system
  spellchecker (not measured). *Closed by:* `spellcheck=false` on that label, if no spellcheck is
  wanted anywhere; or adding the download to the list, a ruling.
- **A symlink swapped in after the walk** is X-16's recorded gap: only the parent-folder half
  remains, for commands 8, 14, 15, 25, 28 and 30. Not repeated here.
- **E113–E116 hold only while K6 keeps Node out of the page** (X-12: `sandbox` +
  `contextIsolation`, no `nodeIntegration`). With Node, the page could reach the network or start a
  launcher itself (inferred, not measured).
- **The page can open a native dialog unasked** (`pick_vault`, `import_epub`, the File System Access
  pickers). Each needs the user's answer, which is §0.60's "chose"; nothing requires a recent user
  gesture. *Kept as designed (G-2): no change; not a user ruling.* Whether Electron gates the File
  System Access pickers behind a permission is not measured (it would put a dialog on the screen).
- **CORS stops reads, not sends; E114 stops the sends.** Under E113 alone, a simple request (a GET,
  or a POST typed `text/plain`, `application/x-www-form-urlencoded` or `multipart/form-data`)
  reached any loopback server and only its answer was unreadable (measured: an unreadable
  `GET /api/credits` reached the server), so a page could start ai-service's billed
  `/api/transcribe-verbatim`, which accepts `multipart/form-data`, blind. E114 cancels such a
  request in main before it is sent. Measured in the engine: ai-service saw neither
  `GET /api/credits` nor a `<script>` naming `/api/screenshot` (`confinement.test.mjs` C17), and
  C15's no-cors and keepalive POSTs reached no loopback server. `/api/transcribe-verbatim` itself
  is refused by the rule (`tests/frontend/confine.test.mjs` U8) and was not sent in the engine.
- **CORS governs `fetch` and XHR, not a WebSocket or a `<script>`; E114 closes both.** Under E113
  alone, `new WebSocket('ws://127.0.0.1:<port>/…')` read the messages of any loopback service that
  does not check `Origin`, and `<script src=http://127.0.0.1:<port>/…>` ran what that service
  served (measured on the dev shell, identical on the old `file://` page). E114's hook cancels ws,
  wss and `<script>` outside the three routes: from the page, a worker and both frames they reach
  no server (C15, C16), and a WebSocket to ai-service's own port is cancelled (C17). A
  SharedWorker, whose WebSocket the hook never sees, does not exist in the page (C16). A `<script>`
  naming one of the three routes is not cancelled, because the rule judges the URL alone; those
  routes answer JSON and SSE.
- **Memoir's route through the hook runs end to end only in a network namespace here.**
  `confinement.test.mjs` C12c binds `127.0.0.1:8770` itself and never sends to an 8770 it did not
  bind. The user's ai-service holds that port on this machine, so C12c re-runs itself alone inside
  `unshare --user --map-root-user --net` (its own loopback; the real service cannot be reached) and
  skips only where no namespace can be made: off Linux, or with unprivileged user namespaces off.
  `memoir.test.mjs` replaces `fetch` in the page, so C12c is the only end-to-end check; off Linux,
  what pins it is `tests/frontend/confine.test.mjs` (the hook's patterns always include
  `http://127.0.0.1:8770/api/memoir/*`).
- **A port-80 `CAIRN_AI_BASE` may not be hooked.** Its patterns are written with `:80`; whether that
  matches a URL that omits the default port is not measured. If it does not, the band cannot reach
  that base (it fails closed). No real configuration uses one.
- **Not measured on macOS.** The packaged check (`CAIRN_CONFINE_BIN` against a signed `Cairn.app`)
  has run on Debian only; that the bundle's realpath still serves the page under App Translocation
  and `/var` → `/private/var` is inferred. E114's channels below the hook (WebRTC, WebTransport,
  FedCM, DNS, mDNS) are measured only by C18, which skips off Linux.
- **The dev binary logs Electron's "Insecure Content-Security-Policy" warning** once per load
  (CONTRACT §6.1). It is B12's, not E113's: the `file://` page printed the identical line
  (measured). The packaged `cairn` does not (measured).
- **ai-service logs a 404 for the CORS preflight,** once per burst (Chromium caches the preflight).

### X-18 · The core on macOS: what nobody has tried, and what is weaker there 🟡

**Opened 2026-12-23.** `release.yml` runs the core's tests on GitHub's Mac (macOS 15, APFS) with Node 24,
then the engine suites that need no window and `trash-refused`, and then `mac-app` with the signed app:
the real Trash and the Finder's Put Back, tags, changes by other programs, a deleted folder, and a word
typed just before Cmd+Q. Nothing is published before they pass. With Electron's own node the core's
tests passed there too, but by hand (X-29). Never run on a Mac:

- `/bin/df` on a dead mount (`disk-probe.ts`), and a disk that is not APFS. HFS+ and exFAT were only
  played on Linux.

Known to be weaker there, by construction:

- **a save drops an access list that was given to the note itself** (`chmod +a`). The list that a note
  has from its folder stays, and so do its tags. Node cannot read such a list, and `cp` without `-p`
  does not copy it; `ls -le` into `chmod -E` would. `mac-app` has it as a `todo`;
- **a change that no event told is found by a look** (CONTRACT §0.22.7), up to two seconds later, and
  in a vault of several hundred folders up to three. If it is only another text in a note that is not
  open, it is found when the window gets the focus. On exFAT a folder's time may not move when
  something in it changes (not measured), and then the focus finds that, too;
- **a file that is written through an open handle is told only when it is closed.** The open note is
  looked at every 500 ms, so an edit of it is found meanwhile;
- **a permanent delete goes by paths.** Between the look at a folder and the delete of what is in it,
  another program could put a link there. On Linux the folder is held open, so that cannot happen;
- **a folder that is renamed by another program in the middle of a save** can keep one
  `.<name>.tmp-…` file, which the sweep of a later open removes;
- **the `cp` that a save starts outlives a core that is killed**, by some milliseconds, and can still
  make its hidden `.tmp-…` file, a whole copy of the note. The next open sweeps it, unless it comes
  within that moment (measured: 8 of 100 when the sweep came at once, 0 of 150 after the `cp`);
- **one file that never answers on a disk that does** holds the core for good. On Linux the core is
  given up after 15 s (X-19); macOS does not tell how long a thread has waited.

*Closed by:* a save that keeps such an access list, and a run on a disk that is not APFS.

### X-19 · A disk that stops answering 🟡

**Opened 2026-12-23.** A call to a dead network disk holds its thread until the disk is back, and
nothing can end it. When the user turns to another vault, the core asks `df`, gives the held thread
up and starts a new one; the vault is then reported lost, with the bar of CONTRACT §7.3 case 8. What
that leaves:

- **It takes a moment:** about 4 s after opening another vault, 10 s when a save or another change was
  at work, 30 s while a book is being imported, and 15 s when only one file does not answer and its disk
  does (Linux only). A disk that wakes up, or that has a flush to do, must not be taken for a dead one:
  one that needs more than 8 s to say how much room it has is still reported lost during a save. The
  text is safe in the page then, and *Re-open* brings the vault back.
- **A save sent to the dead disk is refused,** and the page keeps its text.
- **Until the old thread ends, saves of other vaults lose Finder tags, extended attributes and
  access lists** (one line in the log says so). The attributes are copied by `cp`, and starting a
  program could hang on a file that is open on the dead disk.
- **The same when an ended search is held by a read of more than 5 s.** A save waits for it that long,
  and only then goes on without `cp`; every other command waits behind that save. A dead disk is waited
  for once.
- **A sidebar setting changed less than a second before the disk died** may be lost.
- **A vault can show as `(missing)` although it is there**, when `/bin/sh` does not start or the disk
  needs more than 300 ms for an answer. The vault of the last session is still opened when it answers
  within a second.
- **Quitting takes up to half a second longer,** and the shell then ends the app with `SIGKILL`,
  because a held thread does not let a process exit.
- **Quitting takes up to 15 s when a disk is slow and not dead,** because the last write of `state.json`
  is waited for; the same when one file never answers and its disk does. The window stays open
  meanwhile. Somebody who types again during a second such write can lose those words.

*Closed by:* nothing in the app; Node offers no file call that can be given up.

### X-20 · One thread runs every command, so a long one holds the next 🟡

**Opened 2026-12-23.** The core answers one command at a time (CONTRACT §8.5), which is what keeps a
save and a delete of one note apart. Search has threads of its own, and the look for the credentials
notes lets others run in between. What it costs:

- **A save waits behind an import.** 250 MB from a slow disk can take many seconds. The text is safe
  in the editor meanwhile. If the user quits, the close waits up to 15 s and then ends without the
  save, with a line in the log and, if the import was cut off, a hidden `.tmp-` file that the next
  open sweeps.
- **Moving a large folder to the trash of another disk blocks for about 3 s per 1,000 notes**
  (measured: 2.76 s). Every file is flushed before the original goes, on purpose. A trash on the same
  disk is one rename.
- **A `cp` that hangs costs one save 5 s.** It is then not asked again for 5 minutes, and saves in that
  time lose Finder tags, extended attributes and access lists; a note that only its group may read
  (0640) becomes 0600.
- **A delete that takes over 30 s is reported as refused, and then it happens.** The dialog says that
  the folder is still in the vault; seconds later it is in the trash, whole. Look there before you try
  again. *Closed by:* `delete_entry` in `ipc.ts`'s `NO_TIMEOUT`, as for a rename and a move.

*Closed by:* nobody has asked for it.

### X-21 · Files: small gaps of the core 🟡

**Opened 2026-12-23.** All of them are rare.

- **Another program that writes into the Trash at the same instant can lose its file there.** The name
  is free when the core looks, and a rename replaces what is there a moment later.
- **A change of only a note's permissions or attributes is not announced.** The text is the same.
- **A file that takes the open note's place with the same time and the same size is not announced**
  (another text of equal length, with its time copied). The next save replaces it without asking,
  because a save knows an outside edit by its time and size.
- **After a flood of changes the watcher starts again** (Linux). If the vault folder itself cannot be
  watched at that moment, the bar asks for a Refresh and only that brings the watcher back;
  `VaultInfo.watching` still says `true` meanwhile.
- **Between the last look at a note and the rename over it lie 50 to 90 microseconds** (measured). What
  another program writes in them is overwritten. Two Cairns on one vault are such programs for each other.
- **On a disk without hard links** (exFAT, some network shares) a kill or power cut between two steps of `New
  secret file` can leave an empty note with that name. The other choice there is to replace a file that
  another program made at that moment.
- **A lone `\r` becomes a line ending** at the first save of a note that has one (CONTRACT §2.4.1).
- **A conflict copy of a private note can be readable for others.** It takes the rights of the note
  beside it, which it finds by its own name; when that had to be shortened to fit 255 bytes, it gets
  0644.
- **What is flushed:** on macOS the folder is not flushed after a save, and on both systems the name of a
  new folder is not. A power cut in that moment can bring the old text back, or lose the empty folder.
- **In a folder with a default ACL** a note without an ACL of its own takes the folder's at a save, so the
  users named there can read it. A note with the rights 0600 stays closed (measured).
- **A trash folder that another user has prepared** at the top of a shared disk is used as it is. A
  private note in it stays closed, but that user can see its name and remove it.
- **A folder that is swapped for a link during a command** is followed (X-16).
- **A folder that cannot be listed at one moment** (a disk error, no free file handles) is empty in the
  tree until something in the vault changes. An open note in it is locked meanwhile, behind the bar for a
  note that was removed; its text stays, and it comes back with the next reading.
- **A disk that lies:** a false "no such file" at a rename, or an NFS server that carries out a move a
  second time, is believed. The same is true for `state.json`: a false "no such file" at the start gives
  the settings of a first start.
- **A helper program of the core inherits its open files.** It is `/bin/sh`, `cp` or `df`, and lives for
  moments.
- **A hostile page of Cairn can hold up saves** with many commands. No text from outside runs as code
  (CONTRACT §0.60).
- **A row of a file that was gone stayed in the sidebar once** for more than 3.5 s. The cause was not
  found, and it did not happen again in 459 rounds of files that another program replaced.

### X-22 · Search: the edges of its pattern engine 🟡

**Opened 2026-12-23.** `/…/` in the search box takes ripgrep's syntax, but the engine is the core's own
(CONTRACT §4.1). The differences a person could meet:

- **`(?-u)` keeps whole characters.** `.`, `\W`, `\S` and `[^x]` match one character where ripgrep
  matches one byte, so `(?-u)a.b` finds `aéb` here.
- **Bytes that are not UTF-8 match nothing**, not even `.`.
- **Some Unicode property names are refused:** 285 of the 24,080 spellings ripgrep takes. Characters
  are classed by the Unicode version of Electron's V8.
- **The size limits are the engine's own,** so a very large pattern can be refused here and taken by
  ripgrep, or the other way round. A class with more than 256 properties and negations in it is
  refused.
- **A pattern that counts** is slow: `/a.{50}\d{5}/` takes 0.3 to 0.45 s per thread on the 10 MB
  corpus, where ordinary queries take 15 to 35 ms. A few that are made to be slow run up to 40 s. A new
  key press ends them.
- **A note with a pasted picture is not found by its text.** The picture is one line of base64, and a note
  with a line of 64 KiB or more is skipped (spec-05 §5.4); the count line says "1 skipped" and no name.
  **For the user to decide:** leaving the data of a picture out of the search was tried in a copy, about 25
  lines, and then all 8 searches found their note.
- **A UTF-16 note is searched, with two exceptions** that hardly exist: in one with a NUL character
  in its first 64 KiB the part before it is not searched, and in one with two byte order marks the
  second counts as text.

### X-23 · The Syncthing suite has not run with this core 🟡

**Opened 2026-12-23.** `electron-shell/sync-client.test.mjs` needs the `syncthing` program, which is
not installed on the development machine, so it skips. §7.3 case 9 rests on `dataloss.test.ts`, which
plays the other program itself. *Closed by:* one run of the suite with Syncthing installed.

### X-24 · Folders that are gone stay in the list of open folders 🟡

**Opened 2026-12-23.** CONTRACT §3.4 says that `expanded` loses its dead entries after a full scan. No
code does that, in the core or in the page: a vault with `P` and `Q` open, reopened without `Q`, still
answers `['P', 'Q']`. Nothing is drawn for such an entry, and the folder opens by itself if it comes
back. The cost is only the cap: with more than 2,000 entries the newest are not kept.
*Closed by:* pruning in `openVault`, or striking the sentence in the contract.

### X-25 · A browser that Cairn starts does not use the slow cores either 🟡

**Opened 2026-12-24.** Linux only, and only on a processor with a few very slow cores: the start script
(CONTRACT §0.20.5) keeps the app off them, and a program that the app starts inherits that. So a
browser that was not running when a link was clicked has 12 of 14 cores until it is closed (measured on
the one such processor there is here). *Closed by:* giving the cores back around `open_external`, which
costs about 14 ms for each link.

### X-26 · Where the last words can still be lost 🟡

**Opened 2026-12-24.** A quit, a shutdown and a `SIGTERM` save first (CONTRACT §1.6), and the main
process holds the text of a page that crashes (§0.64). What is left:

- **A logout that ends every process at once** gives nobody the time to save: systemd stops them all, and
  the text that the main process holds goes with it. That is what was typed since the last save, at most
  5 s; in a note that waits in a conflict it is everything since the conflict. A shutdown or a restart
  that logind announces waits for the save (`electron-shell/system-quit.test.mjs`). Two ways were tried and not taken. Writing the held text from the main
  process when the page dies came too late in 14 of 16 runs and left hidden files with the whole text in
  the vault. The switch that keeps the main process alive longer would make a computer with a broken
  graphics driver start that process for ever.
- **A credential that was typed and not sent** waits in the memory of the page alone, on purpose: it is
  never given to the main process or to the disk. A quit asks about it; a crash of the page or a killed
  app loses it. When another program has changed the entry meanwhile, even only its comment, an edit
  comes back as a filled Add form: sending it makes a second entry and overwrites nothing. When another
  program has deleted the note, the quit still asks, about a form that nobody can reach any more.
- **A page that hangs for more than 15 s while Cairn quits** takes what was typed since the last save with
  it. The main process may hold a copy, but it does not write it.
- **Keys that are pressed while the window is already closing**, after the last save, are lost: about
  25 ms of typing in a note, 100 ms in the journal (measured).
- **The Add form of a `totp` block in an ordinary note** does not keep unsent text: it is gone after a
  change of note or an outside change. Only the viewer of a credentials note keeps it.
- **While the journal is in conflict** nothing is written until the user chooses. A killed app or a power
  cut loses what was typed since the conflict began.
- **The first keys after Mod-2** go nowhere while `Memoir.md` is still being read. That takes a slow
  disk. If it cannot be read at the first visit, the page stays empty and read-only, with nothing on the
  screen, until the journal is opened again.
- **Text typed past 8 MB cannot be saved.** The bar says so at once, and the text stays on the screen.
- **Unsaved text of a vault that never comes back** keeps the window: *Switch vault* does nothing, only
  the bar with *Re-open* says why, and the way out is a quit that discards the text. Copy it first.
- **While the question after three crashes of the page is open**, the main process holds the unsaved text
  and nothing saves it, a shutdown or a `SIGTERM` neither. Answer it first: *Try again* brings the text
  back and saves it, and the copy button keeps it in the clipboard for after a quit.

### X-27 · Installing a package over an open Cairn 🟡

**Opened 2026-12-24.** Quit Cairn before you install another package: as long as the old one is open,
starting Cairn only brings its window to the front. Use `sudo dpkg -i`; `apt install` does nothing,
because every build is version 1.0.0. After an install over an open Cairn, a crash of its page can leave
a dead window for about 33 s (measured), and then it goes on.

### X-28 · Four refusals of the disk that nobody sees 🟡

**Opened 2026-12-24. For the user to decide.** A click on a note that may not be read or is not UTF-8,
New note in a read-only folder, and a drop on one do nothing and say nothing; the reason is only in the
console. After the click the old note stays open, so one can type into the wrong note. No text is lost.
*Closed by:* the dialog that a refused delete already uses, with the reason.

### X-29 · Electron's own node sometimes does not end a process or a thread 🟡

**Opened 2026-12-24.** At its end Node waits for the background work of V8, and there a thread that
compiles can be waiting for the main one: both wait for ever. Seen with Electron 39.8.3 (node
22.22.1), never with node 24, by running test files with `ELECTRON_RUN_AS_NODE=1`:

- `search-file.test.ts` had passed all its tests and did not end in 7 of 90 runs on Debian, and in 0
  of 234 with `--no-concurrent-recompilation`. On GitHub's Mac 2 of 12 runs of it did not end, and a
  stack sample shows the main thread in `NodePlatform::DrainTasks`;
- the switch is not enough for everything: of 6 complete runs with it on Debian one had not ended
  after 100 s (the others took 40), and one broke off in the middle of `client.test.ts`, as when
  `worker.terminate()` never answers. Why is not known.

**What it means for the app:** a thread that the core has ended may stay behind. Quitting does not wait
for it: after half a second the app ends itself (X-19). `release.yml` runs the core's tests with node
24 only, or such a hang would stop a release; of its engine suites only `trash-refused` starts
Electron. By hand, `--single-threaded` never hung (over 1,000 files), but it makes `query.test.ts`
slower than its limit allows.

*Closed by:* an Electron whose node no longer does this.

### X-30 · The journal opened on a new computer before the sync has finished becomes empty 🟡

**Opened 2026-12-24. For the user to decide.** The first look at the journal page makes an empty
`Memoir.md` when there is none. While Syncthing still fills the vault, that empty file is the newer one,
and it replaces the journal on the other computer too. No text is lost: the whole journal is in
`Memoir.sync-conflict-….md` beside it, on both computers. But both pages are empty, and nothing says why.

**The way round:** on a new computer, wait until Syncthing says *Up to Date* before the first click on
the Memoir tab. If it has happened, quit Cairn on both, delete the empty `Memoir.md` and give the
conflict copy that name.

*Closed by:* making the file at the first typed letter and not at the first look (`load` in
`src/memoir.ts`). An old file time for the empty file was tried and is only half a repair: it does not
help once a word was typed before the real journal arrives.

### X-31 · Accented names on a Mac with Syncthing 🟡

**Opened 2026-12-24.** Cairn makes `Café.md` with `é` as one character. Syncthing on macOS soon renames
the file so that `é` is two (its option `autoNormalize`, on by default), and Cairn compares names byte
for byte. Seen on a disk that plays a Mac's, not on a real one:

- **a note that was just made or renamed is cut off from its file while one types.** The bar says that
  the file is gone, and the note is read-only. The last words are only on the screen. *Save as…* with the
  same name is refused; with another name it saves them. Each name has this once;
- **`[[Café]]` does nothing** when the name on the disk has the two characters;
- **a book with such a name opens at its beginning** once after the rename.

**The way round:** names without accents. *Closed by:* one comparison of names that ignores the
difference. For the open note it was tried in a copy, about 55 lines; links and reading places need the
same.

### X-32 · A computer that is very busy 🟡

**Opened 2026-12-24.** Measured with 1,000 notes and the processor held back; nothing was lost.

- **The start and the search take longer than with the Rust core.** With a tenth of one core the start
  took 15 to 17 s (the Rust core 9 to 10), with a quarter 3.5 to 6 s (3.6 to 3.8). A search with a fifth
  of a core took 1 to 2 s (0.4 to 0.8). With a whole core the start took 1.1 to 1.3 s (0.9 to 1.0).
- **A bar can speak of the user's own work** when one file operation takes seconds. After a crash of the
  page during a save of over 2 s it says that the note has changed on disk: *Keep mine* is right. A new
  note that is renamed before it has opened can say that its file is gone (seen in a simulation only):
  click the row with the new name.

*Closed by:* nobody has asked for it.

### X-33 · The window: a covered button and a dead folder dialog 🟡

**Opened 2026-12-24.**

- **In a small window the Memoir tab lies over the window buttons.** With the sidebar at 409 px and scale
  1, *Minimize* is covered at 900 px of width and all three buttons at 800 px, and a click on the close
  button opens the journal. At 960 px, half of a 1920 px screen, all are free. Make the window wider or
  the sidebar narrower, or close with Alt+F4. *Closed by:* the user's choice: tabs that shrink first, or
  a smallest window size.
- **When the system's dialog service (`xdg-desktop-portal`) dies while the folder dialog is open**, the
  window hears no key and no click any more. Alt+F4 still closes the app. *Closed by:* nothing in the
  app; a dialog without its parent window would look and behave differently every time.

## 4. What is verified, and what only looks it

### V-4 · The hit-test probe samples 30px into a text rect, which can land on a glyph midpoint

`harness/live-preview.mjs`'s hit-test phase (the guard for §0.26 E62) picks its sample point as
`x = rect.left + min(30, rect.width / 2)`. That is an arbitrary offset into the row, and on some
strings it lands within half a glyph of a character boundary — where `caretRangeFromPoint` and
`posAtCoords` round to opposite sides and the row reports a mismatch of ONE position.

Found 2026-09-12 (CONTRACT §0.31.4) by adding `1. an ordered item …` to the fixture: one mismatch,
`cm 421 / dom 420`, **and the same mismatch with the feature under test removed.**

**It is not a false alarm about the thing the guard guards.** A stale height map shifts every row
below the offending element by whole lines — tens of positions, many rows — which is what E62
measured. A single ±1 on a single row is the sampling, and telling them apart is one run with the
change backed out.

Not fixed because the fix is a change to the guard itself (sample at a rect edge, or at several x per
row and require agreement at all of them), and that is worth doing deliberately rather than in the
middle of a feature. **Do not widen the assertion's tolerance to admit a ±1** — that blunts the one
row standing between this app and E62's defect.

*Closed by:* a sampling rule that cannot land on a boundary.

### V-6 · Above 120 Hz, scroll-bench's `fps` and `deficit` measure its synthetic driver, not the app 🟡

**Opened 2026-09-13.** The full account is `docs/spike-S-scroll-on-electron.md` §11 (and CONTRACT §0.53). On the Mac's
144 Hz panel (Dell AW2725DM, dpr 1), the bench reported a 16.8% deficit, and **none of it is Cairn's.**
The comparison was like-for-like and MEASURED: a 2560×1319 window at dpr 1, 50,500 notes, median of runs 2-5.

| | fps of 143.97 Hz | deficit | dropped | handler p99 | step_cv | uneven |
|---|---|---|---|---|---|---|
| Cairn | 119.75 | 16.84% | 0.5 | 0.167 ms | 8.49% | 0.42% |
| live Obsidian 1.13.7 | 118.41 | 17.77% | 6 | 6.26 ms | 18.90% | 2.59% |

A driver that delivers exactly 120 events a second caps the deficit at **1 − 120/143.97 = 16.65%**.

**The cause is READ in Chromium's source.** `Input.synthesizeScrollGesture` dispatches an event every 8.333 ms:
- `content/browser/renderer_host/input/synthetic_gesture_target_base.cc` hard-codes a 16667 µs vsync.
- The controller halves that for high-frequency dispatch.
- `SyntheticGestureTargetMac` does not override it.
- The controller is byte-identical in Chrome 142 and 150, and `GetVSyncParameters()` is the same code in
  both: `:111-116` in 142, `:114-119` in 150. `target_base.cc` differs between the two tags only by three
  `#include` lines that Chrome 150 adds above it. So both apps share the cap (spike S §11.4).

What was MEASURED:
- cc's own trace gives `vsync_interval_ms` 6.946 (143.97 Hz), and the display link fires at about 144/s.
- Wheel events arrive at 120.2/s.
- **Driven by a trusted CDP wheel at 144/s, Cairn's tree presents 143.99 fps, with 0/864 janky frames and 0 dropped.**

**What the same runs still tell you:** §5.12.6(d)'s handler budget passed in every run. **What they do not:** the
begin-frame → submit pairing printed `paired=false` in every run, so this build of the bench cannot
report the app-controlled frame cost. Spike S §10's Debian figure, 115.70 of 120, came from a panel at the driver's
own rate, so the cap could not show there (inferred).

*Closed by:* a scroll driver that is not capped at 120 Hz. Until then, quote `fps` and `deficit` only
from a panel at or below 120 Hz.

## 5. The EPUB reader (v1) — recorded gaps, not defects

**Opened 2026-11-15 with CONTRACT §0.55 E108.** The reader ships the minimal
surface the ruling names: continuous scroll, Mod-F in-book search and automatic
resume.  There is no reader header: no title strip, chapter arrows, percentage or
progress line. These absences are scope, and each has a visible
consequence worth knowing before filing it:

- **Publisher CSS and fonts are ignored.** A book whose only italics/weight is
  a stylesheet class loses that emphasis; semantic `<em>`/`<strong>` survive.
  The reading type, measure and rhythm are Cairn's.
- **Fixed-layout and comic EPUBs render as ordinary flow.** Their page geometry
  is not interpreted; they are not refused, they are simply reflowed.
- **DRM is unsupported.** An encrypted spine gets the reader's error page; there
  is no DRM library and no network path.
- **No Contents/TOC view, no Contents strip and no visible Search button.**
  Continuous scrolling and Mod-F search are the whole navigation.
- **No cover shelf, font-size/width controls, highlights or annotations.** The
  ruling left all four out of v1.
- **Import is a MOVE, by ruling, and has no undo.** A successful import removes
  the source file; a failed copy or destination write leaves it untouched. A
  name collision is uniquified, never overwritten.
- **A note whose read ends after a book click wins.** Click a note, then a book
  before the note's read is back: the editor then applies the note and moves the
  tab to it (`editor.ts`'s `openNote` has no staleness check), so `openNoteAt`
  closes the book to keep the pane and the tab in agreement, and the book click
  is lost. A book still loading at that moment is left to finish. Only a slow
  note read (a network vault) makes the window wide.
- **Progress is per-path.** A rename/move through the app re-keys the bookmark;
  an external rename does not, and the old key is harmless but unused. A
  replaced file restores to the nearest chapter by `href`/fraction.
- **In-book search is literal, case-insensitive substring**, capped at 2,000
  book-wide matches (`MAX_FIND_MATCHES`), non-overlapping. It does not index
  publisher CSS or script text.
- **ZIP64 and CRC verification are not implemented.** A ZIP64 book is refused
  with a named error; a CRC mismatch in an otherwise-readable entry is not
  detected. Declared uncompressed sizes are not trusted for the size cap — the
  inflater counts actual output and aborts past 1 GiB.
- **XML is decoded as UTF-8.** A UTF-16 `container.xml`/OPF is refused as
  unreadable rather than transcoded.
- **EXIF orientation on JPEGs is not interpreted.** A rotated photo can change
  its rendered aspect ratio after decode; the late-layout re-centering keeps the
  current find match stable, but a restored reading position may settle one
  image-height differently.
- **The 500-bookmark cap is lexicographic, not recency-based.** With more than
  500 bookmarked books, the alphabetically last key can be dropped; the reader
  has no way to pin the current book into the retained set.
- **G9 has no EPUB fixture.** The gate exercises the tree, chrome and note
  editor, not `.tr.is-book` or the reader surface; those are covered by unit
  tests and headless probes, so a green G9 is not evidence for E108's pixels.
- **An EPUB imported from inside the same vault is moved without re-keying its
  bookmark.** The picker is normally used for an outside file; a source already
  under the vault root keeps its old bookmark key.
- **External rename/deletion of a book that is hidden behind the Memoir tab is
  only noticed when the active row disappears.** The visible-book path detaches
  (`reader.lost`) and suppresses further saves; a hidden book can keep its
  in-memory text until the next open.

### Click-to-explain (E109)

**Opened 2026-11-17 with CONTRACT §0.56 E109.** The rulings themselves (the bottom band, no title and
no ×, unselectable book text, the badge's blend over Cairn's ground, the fifth exemption, the
band's scroller, and §0.57 E110's full-width answer and split with its fourth scroller) are settled
and are not gaps. These are:

- **The real band in a real `#reader` is only the real-engine suite's to show.** The unit suites run
  on the minidom with a fake ai-service. Live SSE through the app window, the grip's pointer
  capture, MW playback, the reveal scroll, code words, the find-bar click and Esc after a badge
  click are `electron-shell/explain.test.mjs`'s subject. Its latest run, with E110, its review
  fixes and the hover cursor on the word's block, gives 65 of 65 against a fake ai-service (wide leg
  at dpr 1.25, 1700×900 CSS px; build hash `50f8b650e2b0d6b9`). With E115's 7-case link block and
  MW playback through main's clip fetch (E116), it gives 72 of 72 (build hash `708a4b8523ec3c70`);
  with that block's whole-block count, 73 of 73 (the same hash).
  Quote a fresh run before calling any of them verified.
- **The badge's pixel match is per machine.** `electron-shell/explain-badge.test.mjs` measures 0
  differing pixels on Debian at dpr 1, 1.25, 1.5 and 2, where the glyphs outside the faces'
  `unicode-range` (comart's subsets' 226 code points) fall back to Liberation Serif. On macOS the
  same stack may draw `ˈ`/`ə` from Georgia or a later face. Unmeasured. The test needs comart's two
  Lora files (`COMART_DIR`, default `~/comart`) and skips its rendering rows without them. The test compares a static, fully rasterised badge; in a long, scrolling answer an
  arc's anti-aliasing can move by one level, in comart's own panel too. Its render child now exits
  only after its ~146 KB result line is written; before that, 3 of 8 runs died mid-line (SIGTRAP)
  and failed. Since the fix: 8 of 8 runs in a row in the repository (build hash
  `afeda6bf5f5f0334`, screen on throughout) and 8 of 8 in a review copy of the tree give 21 of 21,
  with the E110 fixture. If the test reading it is gone, the render child exits quietly; an
  unhandled `EPIPE` there raised Electron's main-process error dialog on the user's screen.
  Runs taken while the GNOME screensaver is on measure nothing: every render child times out
  after 120 s with empty output.
- **CJK is not segmented.** A run of CJK text with no spaces is one "word", as in comart, and
  `。！？` do not end a sentence, so the ±5-sentence window counts whole paragraphs there.
- **Text with no block around it moves the cursor class onto its chapter.** The pointer cursor sits
  on the hovered word's block (CONTRACT §0.56, the hit-test). A book whose text lies directly in
  its chapter body, with no `<p>` or `<div>`, has no block below the chapter, so each hover change
  there restyles that whole chapter. In a one-file book that is the whole book, the cost the rule
  exists to avoid. Unmeasured: no such book has been opened.
- **`Mr.` ends a sentence.** There is no abbreviation list (comart has none either). It only
  narrows the window.
- **Picked words are not NFC-normalized.** A decomposed `café` is sent decomposed, and the
  Merriam-Webster lookup may miss it. NFC would make the word differ from the passage by code
  points. `U+2010`/`U+2011` hyphens and ZWJ/ZWNJ still split a word, as in comart.
- **A middle click on a book's external link does nothing.** The shell's navigation guard denies
  the new window it would open. A real left click, or Enter on the focused link, opens it in the
  system browser; a script's click does not (CONTRACT §0.62 E115).
- **A phrase cannot run through an external or chapter link.** A drag stops there, because the
  link's own words are never picked and the phrase would have a hole in it.
- **Every placed pick is a new billed request.** Nothing is cached on Cairn's side, so picking the
  same word twice asks twice, as in comart. A pick on a band that holds an answer is staged and
  costs nothing until it is placed (E110, below).
- **The Lora Reserved Font Name**: closed (X-15). Cairn ships Cyreal's unchanged Lora files.

### The band's two halves (E110)

**Opened 2026-11-17 with CONTRACT §0.57 E110.** comart behaviours kept on purpose, and gaps:

- **While a pick is staged, a click anywhere in the band below the grip places it, and that is a
  billed request.** This includes a click aimed at an answer word, a badge, a link or a column's
  scrollbar: the transparent overlay covers all of them (comart's behaviour, `explain.ts`'s
  half-click handler). Only the wheel scrolls the answers while a pick waits. Esc, or a click
  outside the band, gets out without spending anything (the outside click also closes the band).
- **Staging is invisible until hover or focus.** The overlay has no text and no label on screen.
  The only cues are the book mark on the staged word and a pointer cursor over the band, so a user
  may not notice that a pick is waiting (comart is the same).
- **No control goes back to one panel.** Closing the band does, and so does a split whose two
  halves have both ended empty: the next pick, or D6 at the click, starts one panel. There is no
  control that closes one half. The split is a fixed 50/50, with no draggable divider and no
  minimum width per half, so a narrow pane squeezes both halves.
- **Enter places the FOCUSED half, whatever the preview shows.** Tab to the left half, then hover
  the right one: the preview shows the split, and Enter replaces the whole panel (comart is the
  same).
- **A window resize can stop a half following its stream.** D2 re-pins a following half only
  around the width changes the band makes itself (the right preview, its removal, a committed
  split). `relayout()` does not re-pin, because the band cannot tell whether a half was following
  before the resize. E109's single panel has the same flaw.
- **Replacing a half does not stop its clip.** A badge clip that is playing goes on after its half
  is replaced and its badge is gone (comart is the same). Closing the band stops it.
- **Not measured in the real engine** (CONTRACT §0.57 Tests lists what is): Ctrl+wheel over a
  staged pick, and line or page wheel deltas (the engine steps send pixel deltas: 40px of wheel
  scrolls the answer under the overlay by 40); Space as a commit key (Enter is measured); D2 after
  a window resize (the gap above, read from the code); focus staying on the book after an Esc
  pressed there (the engine step starts with focus on `.ep-scroller`, then asserts the stage, the
  mark and the answer, not focus). These are covered by unit tests only: a split whose halves both
  ended empty going back to one panel, at the next pick or at D6's click; a start dropping an older
  stage; and the outside-click rule's keyboard click (`detail` 0), its untrusted press, a press in
  a context menu slid off over the book, and a band press whose click was already judged.
- **Closed in review: the press that keeps the band open.** It was recorded on `mousedown`, so a
  band gesture with no document click after it (a right or middle press, or a drill-down, whose
  click the band swallows) left it set, and a click whose `mousedown` a handler suppresses (the
  sidebar's resize grip) inherited it and did not close the band. It is now recorded on
  `pointerdown`, left button only, and a press in a layer (the find bar, a menu, the modal) counts
  like one in the band, so a drag-select in the find field released over the book no longer
  closes the band (CONTRACT §0.57, Esc, the outside click and focus). The real-engine step for
  this fails on the old rule in all three of its legs (right press, drill-down, find field) and
  passes now. A press on a file-tree
  context-menu row released over the book now keeps the band too (unit test only). The menu stays
  open after that gesture, as it did before: that is the menu's own rule, not the band's.
- **Two quirks that are not defects.** `explain()` on a destroyed band does nothing and returns
  `'started'`, because the seam needs a value; the reader never calls it after destroy. `find.ts`'s
  own Esc handler, on the find field, has no repeat check; after its first press closes the bar,
  the repeats reach `#reader`'s handler, which ignores them.

## 6. Traps that cost real time here — read before measuring

Not defects. Recorded because each one produced a **confident wrong answer** before it was found, and
each will do it again.

| Trap | Where it is written up |
|---|---|
| Three mechanisms that fail **with no error message** on this shell | CONTRACT §0.20.1 |
| A backtick in a comment inside a page script for `executeJavaScript` ends the script, and the launch can hang with no output. `tests/frontend/shell-syntax.test.mjs` finds it in 40 ms | CONTRACT §0.24.10 |
| A **skip is a third kind of green**: no summary line separates "16 skipped" from "16 that cannot fail here" | CONTRACT §0.22.2 E40 |
| **A test that reads the wrong file cannot fail**, and neither can a feature nobody has executed | CONTRACT §0.20.6.1 E36 |
| **A relaunch while Cairn is open keeps the OLD renderer**: the single-instance lock hands the new process back to the existing window, and a cached `app.js` can outlive a rebuild. `npm run electron:app` then builds new files that nobody executes — every screenshot still shows the old bug | Dev shell: `app-main.mjs` reloads when the bundle stamp changes; `build-app.mjs` hashes the `app.js` URL |
| **In a steady glide the page that hangs can show MORE frames.** Chromium waits for a page that is quick, and stops waiting for one that hangs. A mouse wheel moves in notches, and there the quick page wins. Read the longest gaps, not only the frames per second | `tools/scroll-bench.mjs`, its header |
| Screenshot colour is **framebuffer bytes, not colour**, without `--force-color-profile=srgb` | CONTRACT §0.22.8 |
| A **relative unit declared twice down one chain is applied twice** — `0.875em` on both the cell and its child is 12.25px | CONTRACT §0.24.9 E58 |
| **A settle scroll is not neutral.** Scrolling the document twice before reading a line height re-creates every line's DOM, and the re-created lines take whatever strikes are cached — which is why four passes of the 0.8px-line investigation read 24.0 in instances that would have read 24.8. Read the first render, then settle | CONTRACT §0.50.5 E98 |
| **A font strike remembers the device scale it was born under.** Blink's strike scale is a process-wide static that ANY view's `LayoutRoot` rewrites, and an SVG loaded as a CSS image is a view of its own at scale 1.0. A probe that lays out to measure cannot see it — the layout rewrites the static first; only a style-time population (`min-width: 6ch`) observes the transient | CONTRACT §0.50.2–3 E98 |
| A **threshold measurement cannot see a flex-shrink**: the left edge said 0.25px off, the centroid said 1.2 | CONTRACT §0.24.7 E56 |
| **When the question is "what does Obsidian do", read Obsidian** — it is an Electron app and its `app.js` / `app.css` are text. Four rulings settled by derivation were overturned in one pass | CONTRACT §0.17 |
| **CM6 measures BORDER BOXES.** A CSS margin inside `.cm-content` is real to the layout and invisible to the height map, and `posAtCoords` resolves clicks through the map — so the caret lands below the pointer and nothing about the DOM, the CSS or the decorations looks wrong | CONTRACT §0.26.1 E62 |
| **Two sidebars can look identically placed at the seam and put the tab on different device pixels.** The tab's left edge is `pane + 18` CSS = `pane + 22.5` DEVICE px at dpr 1.25 — dead on a rounding boundary — so ~0.4 CSS px of sidebar difference flips it, while the seam itself rounds to the same column either way. Measured identical in Cairn and Obsidian at every width, so it is never a Cairn defect: **compare only at an identical `sidebar_w`, both windows maximized** | CONTRACT §0.26.4 |
| **A `Page.captureScreenshot` clip at a fractional CSS x resets the rasteriser's sub-pixel phase**, so it cannot see a sub-device-pixel offset at all. Clip from the WINDOW ORIGIN (`x: 0`) and use absolute device columns | CONTRACT §0.26.4 |
| **CM6 reports ESTIMATED block heights until it has measured them.** A scroll-walk comparing line positions down a note produced a clean 230.9px "jump" at one line and a 489px total-height difference — both artefacts: the same Cairn instance reported `scrollHeight` 3836 then 4902 for the same note, and the "jump" put two consecutive source lines out of order. **A height read from a document CM6 has not finished measuring is not a measurement** | CONTRACT §0.42.3 |
| **A FRESH Obsidian profile is not a neutral reference — it is a different configuration.** The first measurement taken with `tools/obsidian-live.mjs` reported a 1-device-pixel difference in the Properties block's gap, with a confident explanation attached. Both were the test profile's own defaults: `readableLineLength: true` (the user's vault says `false`) capped its content column at 700px against Cairn's 1064, a property value wrapped onto extra lines, and everything below moved 21px. With the vault's `app.json` copied in and the sidebar set to 412 on both sides, **every number matches to the sub-device-pixel**. §0.26.4's "compare only at an identical `sidebar_w`" has a second half: **and at identical SETTINGS** | CONTRACT §0.41.1 |
| **A 7px thumb can hide a 12px track.** `--scrollbar-gutter-w: 8px` was tagged `[M]` and read off the VISIBLE thumb, which is 7px wide in both apps by two different routes (Obsidian: a 12px track less a `3px 3px 3px 2px` transparent border; Cairn: an 8px track less a 1px one). The 4px that differs is invisible track — and it is reserved by `scrollbar-gutter: stable`, so it comes out of `.cm-content` and moves where every line WRAPS. Found by a user photographing one url breaking one unit early. **Ink is not the box**, now four times over | CONTRACT §0.37 E84 |
| **A cap-height band inverted through a font ratio has now been wrong three times** — `--h1-size` 29, the E12 font diagnosis, and the 12px tab label. The screenshots were never rendered in Inter | CONTRACT §0.19 E24, §0.18 E23, §0.26 E63 |
| **CDP emulation is not a rasterisation scale.** On a dpr-1 Mac, `Emulation` alone made `devicePixelRatio` read 1.25, while a 1.2px box still laid out on the host's grid at 1.1875. A `contain: paint` / `none` A/B differed in **0 of 2,892,000 px**. With the real `--force-device-scale-factor`, the box is 1.2000000477 and 8,372 px differ. A test that needs a fractional scale must launch at one, and must assert the raster, not `devicePixelRatio` | CONTRACT §0.53 E104 |
| **A CSS-px number can move with dpr.** Chromium lays out in 1/64 of a DEVICE pixel and truncates, so `1.2px` of padding is 1.1875 at dpr 1 and 1.2 at 1.25. That is how the "fixed" 26.4 / 25.2 line boxes failed on the Mac. An inline-block's text width snaps UP instead. Derive the expected value from the page and its dpr; never fold one in from one machine | CONTRACT §0.53 E103 |
| **A rigid pixel diff cannot see a misregistered 1px feature vanish — its count goes DOWN.** One pixel of drift under the Properties block meant that deleting strikethrough *lowered* a region count (29,709 → 29,693), and it passed. **A lower number is not evidence that anything was fixed** | CONTRACT §0.53 E102 |
| **An unfocused Obsidian looks like a palette defect.** Another app took the front 3 s before a capture: its strip read `--background-secondary` against Cairn's `--bg-titlebar`, and the tab strip "failed" at 86.9%. Record focus with the capture, and refuse a shot without it | CONTRACT §0.53 E101, UI-1 |
