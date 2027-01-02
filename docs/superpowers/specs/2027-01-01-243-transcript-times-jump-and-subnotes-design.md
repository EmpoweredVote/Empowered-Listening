# #243 — A time per paragraph, a jump to the quoted line, and notes under a rebuttal

Date: 2027-01-01
Issue: [#243](https://github.com/EmpoweredVote/empowered-listening/issues/243)
Source: the sitting of 2026-12-31
Status: APPROVED by Chris, 2027-01-01. Items 1 and 2 are being built now
(plan: `docs/superpowers/plans/2027-01-01-243-paragraph-times-and-jump.md`);
item 3 is deferred until after the 2027-01-05 playtest because it needs
production DDL.

Revised 2027-01-01 after a builder check, which found three gaps in the first
draft: the demote path (§7.3), a jump into a folded or filtered panel (§7.2),
and the claim that the time mark was safe from text selection (§7.1, which was
simply wrong). It also caught `/reorder` as a third writer of `rebuttal_order`
and the reveal gold colliding with the Negative speaker's role colour. All
five are resolved below.

---

## 1. Intent, and why

Three complaints from one sitting, all about finding your way around a debate
after it has started.

**A long speech is a wall.** NC ran about seven minutes under a single
timestamp. #217 already broke that wall into paragraphs and they read well, but
a paragraph has no time on it, so there is no way back to a moment you
remember. The card heading tells you when the speaker took the floor and
nothing after that.

**A rebuttal item points at a line you cannot get to.** A note quoted from the
transcript already records the row its words came from — that was #132 and
#133 — and the checklist shows the quoted text and its `@mm:ss`. But the
`@mm:ss` is decoration. You can read the fragment you kept; you cannot go and
see what was said either side of it, which is exactly what you need while
deciding how to answer it.

**A rebuttal item cannot be answered in writing.** The checklist is a fixed
list: tick an item, drag it, delete it. You cannot say anything about it. A
speaker preparing an answer has nowhere to put the answer, so it goes in a
separate note that then has no connection to the point it replies to.

The week of 2027-01-05 is a playtest. These three are the last items before it.

## 2. Goals

- A reader scanning a long speech can see roughly when each paragraph was said.
- A speaker can get from a rebuttal item to the transcript line it quotes in
  one click, and see it lit when they arrive.
- A speaker can write their own notes under a rebuttal item, and those notes
  are real notes: they survive a reload and they come out in the exported PDF,
  nested under the item they answer.

## 3. Non-goals

- **Pause detection.** `paragraphs.ts` carries a 🔴 saying it reads no
  timestamp at all, because `spoken_at` is an arrival time carrying its
  socket's latency and the implied speaking rate across the 2026-12-29 sitting
  reaches 8 words/second. This work does not change where a paragraph breaks.
  It only labels breaks that already exist.
- **Jumping the other way** — from a transcript line to notes about it.
- **Sub-notes on anything but a rebuttal item.** Not on a plain note, not on a
  transcript row directly.
- **More than one level.** A note under a note under a note is refused.
- **#223, #219, #231, #242.** Untouched.

## 4. Anti-goals — what would make this a failure even if it worked

- **A timestamp on every paragraph.** Ten marks on a 600-word constructive
  would compete with the bright per-speaker CX labels, which the sitting
  singled out as the best part of the transcript. The mark has to be quiet
  enough to ignore.
- **A jump that strands you.** Landing on the line and then being yanked back
  to the bottom of the panel by the next arriving row is worse than no jump.
- **A sub-note that disappears from the PDF.** The export is what you carry out
  of a sitting. A note you can only read inside a live debate is a note you
  lose.
- **A sub-note aligned to the transcript by its own time.** Written ten minutes
  after the point it answers, it would print next to a line it has nothing to
  do with.

## 5. Constraints

- **The pool bypasses RLS.** Every gate goes in the SQL of the statement, not
  in a policy (project `CLAUDE.md`).
- **A migration is named after the version the apply assigns**, not a round
  number, and the file is written after the apply, not before.
- **No non-ASCII in any SQL string literal.** Applying through the API
  transliterates it.
- **A migration must be safe to re-run** — `IF NOT EXISTS`, or guarded.
- **`master` is `strict: true`.** Every merge staleness-blocks the next PR:
  *Update branch*, fresh green run on the new head, then merge.
- **`gh pr view --json statusCheckRollup` lies.** Match `headRefOid` to the
  run's `headSha`, poll `gh run view <id>` to `completed`, read per-step
  conclusions.
- **Never stage `app/preview/crosstalk/`.** It is Chris's untracked mockup and
  it carries the repo's one pre-existing `tsc` error. Name every path; never
  `git add -A`.
- Production is the shared instance `kxsdzaojfaibhuzmclfq`, on a small compute
  with a daily IO budget. No unfiltered aggregates.

## 6. Approaches considered

### 6.1 Where the paragraph-time rule lives

| | |
|---|---|
| **A new pure module**, `lib/transcript/paragraph-times.ts` (**chosen**) | Takes grouped paragraphs, answers which show a mark. No DOM, unit-testable, same split as `render-items.ts` and `final-entry.ts`. Keeps the rule out of `paragraphs.ts`, whose 🔴 says it reads no timestamps. The threshold will be retuned after the playtest, and this is the one place to do it. |
| Decide it inline in `TranscriptEntry` while mapping | Fewer files. But it buries a tunable rule inside JSX and can only be tested through the DOM. |
| Put it in `paragraphs.ts` | Rejected outright: that module's whole contract is that it reads no time. |

### 6.2 How the click travels from the checklist to the transcript

The two panels are siblings on all four surfaces — `DebateRoom`,
`DesktopLayout`, `MobileLayout`, `app/preview/viewer` — and never parent and
child.

| | |
|---|---|
| **A window event behind a typed module** (**chosen**) | The idiom the repo already uses: `NotesPanel` listens for `notes:focus-input`. One emitter, one listener, every surface works at once including ones that do not exist yet. A small module owns the event name and the payload shape, so neither is a string typed in two places. |
| A Zustand slice | A whole store for one field, and a second click on the same item needs a nonce anyway, so it is not simpler. |
| Thread props through each layout | Four files change for one arrow, and `MobileLayout` builds its panels inside a `tabs` array. |

### 6.3 Sub-notes

| | |
|---|---|
| **`parent_note_id` on `listening.notes`** (**chosen**) | One self-referencing column. Every existing route, the store, the export and the PDF keep working on one table. A sub-note is a note, which is what it is. |
| A separate `note_annotations` table | Keeps `notes` untouched, but duplicates the tier check, the ownership predicate, the RLS policy and the export query for something that is a note in every respect. |

Chris chose, 2027-01-01: *a note, nested in the export under its parent.*

## 7. The design

### 7.1 A time mark per paragraph

**New:** `lib/transcript/paragraph-times.ts`.

```
export const PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS = 60;

export function paragraphTimeMarks(
  paragraphs: { debateTimeMmss: string }[][],
  headingMmss: string,
  minGapSeconds?: number,
): (string | null)[]
```

One entry per paragraph: the `mm:ss` to draw, or `null` for no mark.

The rule, in full:

- The card heading's own time is the first "last mark shown". So paragraph 1
  never carries a mark — its first row *is* the heading time, and repeating it
  immediately is noise.
- A paragraph shows a mark when its **first row's** time is
  `PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS` or more after the last mark shown *in
  that card*. Showing it resets the comparison point to that mark, so marks
  land at least a minute apart rather than drifting relative to the heading.
- An unparseable or absent time shows no mark and does not move the comparison
  point.
- A time that goes backwards shows no mark. `debate_time_mmss` is elapsed time
  from `debates.actual_start` (`computeDebateTimeMmss`), so it is monotonic
  across the whole debate and this should not happen; the rule exists so that
  a clock repair cannot paint a card with a mark on every paragraph.

Seconds parsing follows the existing `mmssToSeconds` in
`lib/notes/align-notes-to-transcript.ts` — `\d{1,3}:\d{2}`, minutes can exceed
99. That helper is private to its module; copy the four lines rather than
exporting it, or export it — builder's call, but do not let the transcript
module import the notes module.

**Why 60 seconds.** Chris said "every minute or so, when a new paragraph is
created". Paragraphs run 39 to 100 words, so on the measured 598-word
constructive they arrive every 25 to 60 seconds; a mark on each would be ten
marks. At 60s the same speech gets roughly five or six. Reopen it if the
sitting says otherwise — it is one exported constant.

**Drawing it.** `TranscriptEntry` renders the mark as the first thing inside
the paragraph, inline before the first row's text:

```
00:05  Andrews - Aff
       So the resolution asks us to weigh two things...
       2:05 ...and that is why the second contention
       stands on its own.
       3:10 Turning to my opponent's framework...
```

Faded and monospace — `font-mono text-xs text-slate-500`, the tone already
used for a note's `@mm:ss` and for "(edited)". Bare, with no `@`, matching the
card heading. It sits *inside* the `<p>` so it wraps with the text rather than
needing a gutter column that the panel has no room for at cockpit widths.

🔴 **The mark carries `user-select: none`** (`select-none`), and that is
load-bearing rather than tidy. It sits inside the `<p>` but outside every row
span, so a selection that *starts* on it resolves both
`closest('[data-transcript-entry-id]')` and
`closest('[data-transcript-entry-time]')` to null in
`TranscriptSelectionPopup`. The note is then filed with no anchor and no time
— which is #101 and #133 exactly, parked in the PDF's pre-transcript block —
and with no jump button, on the note most likely to want one. Selecting it
would also put "3:10" at the front of the quoted text.

The cost is real and accepted: times cannot be copied out of the transcript by
hand. The anchor regression is much the worse of the two, and the times still
reach a reader through the card heading and the exported PDF. An earlier
draft of this document claimed the mark was safe from selection merely by
sitting outside the row spans. That was wrong; this is the fix.

### 7.2 Jump from a rebuttal item to the line it quotes

**New:** `lib/transcript/reveal.ts` — the event, typed in one place.

```
export const TRANSCRIPT_REVEAL_EVENT = 'transcript:reveal';
export interface TranscriptRevealDetail { entryId: string }
export function requestTranscriptReveal(entryId: string): void
export function onTranscriptReveal(fn: (d: TranscriptRevealDetail) => void): () => void
```

`requestTranscriptReveal` refuses anything that is not a uuid, for the same
reason `TranscriptEntry` only writes `data-transcript-entry-id` for a uuid: a
broadcast row's synthetic `${speakerId}-${spokenAt}` id is not a selector-safe
string and is not a row anyone can link to.

**Emitter — `RebuttalChecklist`.** When `note.source_transcript_entry_id` is
set, the `@mm:ss` and the `❝` glyph become one `<button>`:
`aria-label="Jump to the transcript at {mm:ss}"`, or
`aria-label="Jump to the quoted line"` when the note has no time. When the
source id is null they stay exactly as they are today, plain spans. Dragging is
bound to the `⠿` handle and the `PointerSensor` has a 4px activation
constraint, so a button elsewhere in the row does not fight the sort.

**Listener — `TranscriptPanel`.** On an event:

1. **Resolve the target in the data, not the DOM.** Look the id up in
   `entries`. If it is a moderator row and `showModerator` is off, turn
   `showModerator` back on. This has to be a data lookup, because a filtered
   row is not in the DOM at all and so cannot be asked what it is.
2. Release *follow live* (`isFollowingLiveRef.current = false` and
   `setIsFollowingLive(false)`) **before** scrolling. 🔴 The order matters and
   this is the failure the anti-goal names: the panel auto-scrolls to the
   bottom on every new row or interim, so without releasing it the very next
   utterance throws the reader back to the live edge a moment after they
   arrive. Releasing it also makes the existing "Back to live ↓" button
   appear, which is the way back.
3. Scroll in a layout effect keyed on the pending reveal, not inline in the
   handler — step 1 may have just unhidden the moderator, and the row does not
   exist until React has re-rendered.
   `scrollRef.current.querySelector('[data-transcript-entry-id="<id>"]')`,
   then `scrollIntoView({ block: 'center', behavior: 'smooth' })`.
4. Set `revealedId`, and clear it after `REVEAL_HIGHLIGHT_MS` (2500). The
   timer is cleared on unmount and re-armed if a second reveal lands first.
5. **Still not found → do nothing,** and leave follow-live alone. After steps
   1–3 the only way to reach this is a note quoting a line that was never
   persisted, where there is no row to go to; a spinner or a toast would be
   pretending there is one. 🔴 Do not release follow-live on this path: a jump
   that silently drops the reader out of live *and* moves nothing is worse
   than one that does nothing at all.

**The folded cockpit zone.** `CockpitShell`'s transcript zone collapses to a
2.75rem rail and keeps its children **mounted, clipped and `inert`**
(`h-0 w-0 overflow-hidden opacity-0`) rather than unmounting them. So
`querySelector` succeeds, `scrollIntoView` runs against a zero-size box, and
the speaker sees nothing — on the main debater surface. `CockpitShell`
therefore takes a second `onTranscriptReveal` listener of its own that opens
the transcript zone. This costs almost nothing and is the concrete payoff of
choosing a window event in §6.2: a second consumer is a subscription, not a
prop chain.

*Chris, 2027-01-01: the jump clears its own way — unfold and unfilter.*

**The highlight.** `revealedId` passes down to `TranscriptEntry` as
`revealedEntryId`, and the matching row's `<span>` takes a faint
`bg-amber-400/10` wash with a transition, so it fades in rather than blinks. A
background rather than a ring, because the row is an inline span and a ring on
a span wrapping across three lines draws three boxes.

🔴 **The wash is gold; the text stays `text-slate-100`.** The issue asks for
"the same gold as the Rebuttal Checklist font", and `text-amber-400` is that
gold — but it is also `ROLE_COLORS.negative`, the Negative speaker's colour on
every card heading in the same panel. Painting a lit row's *text* amber would
render a line inside an Affirmative card in the colour that means Negative
everywhere else on screen. The wash carries the gold; body text is never
coloured in this panel and does not start now
(*Chris, 2027-01-01*).

**The observer delay (#151) — decided.** Nothing to build.

- The rebuttal checklist renders only when `viewerDebates(userRole,
  moderatorSide)` is true. An observer has no checklist and so no jump.
- A debater's surfaces — `DebateRoom` and the cockpit — mount no
  `PlaybackOffsetProvider`, so `usePlaybackOffsetMs()` is 0 and no message is
  held at all.
- On the one crossing case, a signed-in debater watching `/debates/[debateId]`,
  the delay holds *broadcast* messages only. The snapshot
  `GET /api/debates/[debateId]/transcript` is not delayed and returns the whole
  debate, so every persisted row — which is the only kind a note can anchor to
  — is already in the DOM.

So the target row is present by construction, and step 2 is a guard, not a
feature. This is recorded here so the next person does not re-derive it.

**Mobile.** `MobileTabs` renders every tab at once in a horizontal snap
scroller; nothing unmounts. The jump therefore lands correctly in the
transcript panel while the notes tab is showing, and the row is lit when the
reader swipes across. Switching the tab for them is out of scope — the
checklist is a desktop-only surface in v1 by the `x-mobile-gate` rule, and this
path is only reachable by a debater on the observer page.

### 7.3 Your own notes under a rebuttal

#### The column

```sql
ALTER TABLE listening.notes
  ADD COLUMN IF NOT EXISTS parent_note_id uuid
    REFERENCES listening.notes(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS notes_parent_note_id_idx
  ON listening.notes (parent_note_id)
  WHERE parent_note_id IS NOT NULL;

-- guarded, because ADD CONSTRAINT has no IF NOT EXISTS
-- notes_child_has_no_rebuttal_order:
--   CHECK (parent_note_id IS NULL OR rebuttal_order IS NULL)
```

`ON DELETE CASCADE`, not `SET NULL`: a sub-note whose parent is gone is an
answer to a question nobody can see. It goes with it. This differs from
`source_transcript_entry_id`, which is `SET NULL` because a note that quoted a
deleted transcript row is still the speaker's own writing.

The `CHECK` is the backstop for "a child is never in the checklist". The live
gate is in the statements below.

**Applying it.** Through `mcp__supabase-local__apply_migration` — which is
production, despite the server's name — then `list_migrations` to read the
version the apply assigned, then write
`supabase/migrations/<version>_add_note_parent.sql` with exactly that SQL. The
column is nullable and additive, so the deployed code ignores it until the PR
lands. Reversible by `DROP COLUMN`, which would take any sub-notes written in
between with it. **This step needs Chris's go-ahead at the time**, because it
is the one irreversible-ish act in the work.

#### The API

`NoteRow` gains `parent_note_id: string | null`, in
`app/api/debates/[debateId]/notes/route.ts`, in the `[noteId]` route's copy of
`NOTE_COLUMNS`, and in `store/notesStore.ts`.

**POST** takes an optional `parentNoteId: z.string().uuid().optional()`. When
present, the insert becomes `INSERT ... SELECT ... FROM listening.notes p`,
and every rule is one predicate in that one statement:

```sql
INSERT INTO listening.notes
  (user_id, debate_id, content, debate_time_mmss,
   source_transcript_entry_id, parent_note_id, created_at)
SELECT $1, $2, $3, <QUOTED_NOTE_TIME>, $5, p.id, NOW()
  FROM listening.notes p
 WHERE p.id = $6::uuid
   AND p.user_id = $1               -- not someone else's note
   AND p.debate_id = $2             -- not a note on another debate
   AND p.parent_note_id IS NULL     -- one level only
RETURNING <NOTE_COLUMNS>
```

No rows back → `404 {"error":"Parent note not found"}`. The four failures
collapse to one answer on purpose, the same way the PUT route already returns
404 for both "not found" and "not owned": telling a caller *which* of them it
was tells them a note exists.

🔴 This is why the rule is in the SQL rather than in a `SELECT` followed by an
`INSERT`: the pool bypasses RLS and two statements are two snapshots.

`addToRebuttal` together with `parentNoteId` is rejected by the Zod schema with
a `400` — a child is never a checklist item, and refusing it at the edge gives
a clearer answer than the `CHECK` raising `23514` as a 500.

**PUT** gains `AND (NOT $3::boolean OR parent_note_id IS NULL)` in its `WHERE`,
where `$3` is the existing "are we updating rebuttal_order" flag. Editing a
child's *content* is untouched; promoting a child returns the route's existing
404.

**DELETE** needs no change — the cascade does it. The client does: see below.

**GET** returns children in the same flat list, ordered by `created_at ASC` as
now. Nesting is the client's job, in one place.

🔴 **`/reorder` is a third writer of `rebuttal_order`,** and it was missed in
the first draft of this document.
`app/api/debates/[debateId]/notes/[noteId]/reorder/route.ts` updates the
column by id under an ownership predicate only, so a crafted `orderedIds`
carrying a child id would hit the new `CHECK` as a bare `23514` inside the
transaction and return the route's generic 500. The fix is one predicate on
the ownership query it already runs — `AND parent_note_id IS NULL` — after
which the child fails the existing `rows.length !== orderedIds.length` test
and the route answers with the 400 it already has. No new refusal shape.

**A sub-note has no edit affordance in v1** — delete it and write another.
The PUT route will accept a content edit on a child because it already
accepts one on any note the user owns, and carving children out would be
extra code to remove a capability nobody can reach from the UI. §9 pins that
it keeps working.

#### The store

`notesStore.removeNote(id)` also drops any note whose `parent_note_id` is that
id, and clears their `checkedIds`. Without it, deleting a rebuttal item leaves
its children in the store as orphans that the panel would then have to filter
defensively in two places.

#### The panel

**New:** `lib/notes/nest-sub-notes.ts` — pure, tested, used by both the panel
and the PDF.

```
export function nestSubNotes<T extends { id: string; parent_note_id: string | null; created_at: string }>(
  notes: T[],
): { parents: T[]; childrenByParent: Map<string, T[]> }
```

Parents keep their incoming order; children sort by `created_at ASC`. A child
whose parent is not in the list is returned as a parent, so a partial fetch can
never make a note vanish.

**`RebuttalChecklist`** renders each item's children beneath it, indented,
always visible — you wrote them in order to read them — in a smaller, quieter
type than the item itself, each with its own delete. Clicking the item's body
toggles an `+ Add note` button and, when pressed, a one-line input; Enter or
Save posts with `parentNoteId`, Escape closes. Clicking the body is a toggle
only: it does not tick the checkbox, which stays its own control.

```
⠿ ☐ @2:05 ❝ "...the city cannot afford both..."                   ×
       ↳ Answer: the bond measure covers the first three years.   ×
       ↳ Check the 2024 figure before using it.                   ×
       [ + Add note ]
```

Each `×` on a child deletes that child. There is no edit pencil — see above.

The `@2:05 ❝` is now the jump button from 7.2.

**`NotesPanel`** — `otherNotes` gains `&& n.parent_note_id === null`, and so
does the non-speaker flat list. Without it a sub-note would be drawn twice:
once under its parent and once in "Other notes".

🔴 **`NoteItem` renders children too, and this is not optional.** The `×` on a
checklist row is `demoteNote`, not delete: it sets `rebuttal_order = null` and
the note moves into "Other notes", where `NoteItem` draws it. Deleting a
rebuttal item in fact *requires* demoting it first, so this state is on the
way to every delete. Without the same nested block on `NoteItem`, a demote
would make a speaker's sub-notes vanish from every screen while they sat in
the database still printing in the PDF.

A note is never invisible. The §3 non-goal — sub-notes on rebuttal items only
— is a rule about where one can be **created**, not about where it is
**shown**. `nestSubNotes` is already the shared seam, so both panels ask the
same question of the same function (*Chris, 2027-01-01*).

`promoteNote`'s `nextOrder` scan is unaffected — children carry
`rebuttal_order === null` and are already skipped by the `MAX` reduction.

#### The export

`app/api/debates/[debateId]/notes/export/route.ts` adds **`parent_note_id` and
`created_at`** to its local `NoteRow` and its `SELECT`. That query currently
takes `id, content, debate_time_mmss, is_edited` only, and `nestSubNotes`
sorts children by `created_at`. Everything else happens in
`components/pdf/DebateNotesPdf.tsx`:

- `nestSubNotes(notes)` first.
- `alignNotesToTranscript(parents, transcript)` — **parents only**. A child
  never gets a time alignment of its own. This is the anti-goal in §4 made
  concrete.
- `NoteItem` takes a `children` prop and renders them under the note, indented
  with a thin left rule, in the same faded tone as the note timestamp.
- The no-transcript `flatNotesSorted` path sorts **parents** and nests the same
  way.

🔴 `lib/notes/align-notes-to-transcript.ts` is not touched. It is a pure,
tested module about time, and a child note is not a time question.

## 8. What is left to the builder

- The tint opacity of the reveal wash, around `bg-amber-400/10`. The hue and
  the neutral text are decided above and are not the builder's. Measure
  contrast through canvas if anything moves, never by reading the class name
  — project rule.
- Whether `mmssToSeconds` is exported from the notes module or duplicated in
  the transcript one. Do not make the transcript module depend on the notes
  module.
- The sub-note input's exact chrome: reuse `NoteInput` or a smaller inline
  field. `NoteInput` reads `usePlaybackOffsetMs` and stamps a time; a sub-note
  does not need one, so a small local input is likely simpler. Either is fine.
- Whether `REVEAL_HIGHLIGHT_MS` (2500) and the indent sizes want adjusting once
  seen on screen.

## 9. How it gets verified

TDD throughout, each test watched red for the right reason before the code
exists. `npm test`, `npm run lint` and `npx tsc --noEmit` green locally — the
one pre-existing `tsc` error in the untracked `app/preview/crosstalk/` is not
mine and is not fixed here.

New or extended tests:

| file | what it pins |
|---|---|
| `lib/transcript/paragraph-times.test.ts` | heading not repeated; a mark only past the gap; the reset is to the last mark, not the heading; bad and backwards times |
| `lib/transcript/reveal.test.ts` | emit/receive round trip; unsubscribe; a non-uuid is refused |
| `lib/notes/nest-sub-notes.test.ts` | parent order kept, children by `created_at`, an orphan is returned as a parent |
| `components/transcript/TranscriptEntry.test.tsx` | marks drawn where the rule says; the mark is `select-none` and outside every `data-transcript-entry-id` span; the revealed row takes the gold wash and keeps neutral text |
| `components/transcript/TranscriptPanel.test.tsx` | a reveal event scrolls, lights, and releases follow-live; a moderator target turns `showModerator` back on and then scrolls; an unknown id changes nothing **and leaves follow-live on** |
| `components/debate/cockpit/CockpitShell.test.tsx` | a reveal event opens a folded transcript zone |
| `components/notes/RebuttalChecklist.test.tsx` (new) | the time is a button only with a source id; clicking emits; children render; add-note posts `parentNoteId` |
| `components/notes/NotesPanel` test | a demoted parent still shows its children in "Other notes"; a child never appears as a top-level note |
| `app/api/debates/[debateId]/notes/route.test.ts` | a child is created; a child of a child, another user's parent, a parent on another debate, and `addToRebuttal` with a parent are all refused |
| `app/api/debates/[debateId]/notes/[noteId]/route.test.ts` | `rebuttalOrder` on a child → 404; content edit on a child still works |
| `.../notes/[noteId]/reorder/route.test.ts` | a child id in `orderedIds` → 400, not 500 |
| `store/notesStore` test | removing a parent removes its children and their checked state |

Then: branch from `origin/master`, one PR, CI verified the long way
(`headRefOid` → matching run → poll to `completed` → per-step conclusions),
*Update branch* if `master` moved, fresh green run, then merge.

## 10. Order of work

1. `paragraph-times.ts` + `TranscriptEntry` — self-contained, ships value alone.
2. `reveal.ts` + `TranscriptPanel` + `CockpitShell` + the `RebuttalChecklist`
   jump button — no schema.
3. The migration, applied with Chris's go-ahead, then named from the apply.
4. API (POST, PUT, `/reorder`, export), store, `RebuttalChecklist` children +
   add-note, `NotesPanel` + `NoteItem` children, `DebateNotesPdf`.

1 and 2 do not depend on 3, so if the migration has to wait, the first two
still land before the playtest.
