# An utterance end on the transcript row (#217 / #223)

*Short design. Decided with Chris, 2026-12-29.*

## Intent

`listening.transcript_entries` records when an utterance **started** and nothing
about when it stopped. Two separate readings of the transcript are blocked on
that one gap, and the issues say so explicitly: #223 asks that the migration be
"specified once with both readers in mind rather than twice."

- **#217** — a seven-minute constructive renders as one unbroken paragraph.
  Breaking on a pause needs the gap between one row's end and the next row's
  start, and `spoken_at` alone cannot give it: the interval between two
  `spoken_at` values contains the first row's own duration, so a long sentence
  and a short sentence followed by silence are indistinguishable.
- **#223** — two people talking across each other render as two sequential
  speeches. Showing the overlap needs each row's interval, not its start.
  Printing both start times would not reveal it; a quick exchange of short
  turns looks identical.

The data exists in the live path and is being thrown away. Deepgram's `Results`
messages carry per-word `start` and `end` offsets, which the #209 probe read as
`committedEndOf` before #222 deleted it (`8b8b5ad`).

## Goals

- One nullable end-of-utterance column on `listening.transcript_entries`, filled
  by the live transcription path.
- Reachable by both future renderers without reopening the writer: present in
  the two transcript route payloads and in the live `final` broadcast.
- An end that is accurate enough to compare **across two speakers**, because
  that is the harder of the two readings.

## Non-goals

- **The renderers.** #217's paragraph breaks and #223's overlap rendering are
  separate PRs, and both issues stay open after this one. Chris's call,
  2026-12-29: migration and writer only.
- **Backfilling the 471 historical rows.** The audio is gone and the offsets
  were never stored. Every row from the four sittings to date keeps a NULL end,
  permanently, so both renderers need a degraded path anyway.
- **Per-word timings inside a row.** #223 lists "split a row where the other
  speaker starts" as one rendering option; one end column cannot serve it. The
  options it does serve are a per-row gutter bar and interleaving by time.

## Anti-goals

Things that would make this a failure even if the column shipped:

- 🔴 **Changing `spoken_at` or `debate_time_mmss`.** They anchor quoted notes
  (#132, #133) and the observer delay line (#151). The end is derived *from*
  `spoken_at`, never alongside it on a second clock.
- 🔴 **Making a transcript row fail to insert.** `writeUtterance` swallows its
  error to `console.error`, so a row that fails is gone from the permanent
  record with no trace on any surface. A missing or nonsensical measurement
  becomes NULL; it never raises.
- **Reopening the `UtteranceEnd` boundary question.** #209 is closed for this
  configuration (`utterance_end_ms: 1000`, `endpointing: 500`, `vad_events` on,
  one mono track per speaker). Nothing here changes where a row ends, only what
  the row records about itself.
- An `ended_at` that can precede `spoken_at`.

## Constraints

- `mcp__supabase-local` is the live shared production instance.
- The migration's version is whatever the apply stamps, and the filename follows
  it (`CLAUDE.md`). The SQL is staged at
  `docs/superpowers/specs/2026-12-29-utterance-end-column.sql` until the apply
  moves it into `supabase/migrations/`, the same two-location pattern
  `prep-sql.test.ts` and `banking-sql.test.ts` use — but staged **beside this
  document, not under `.superpowers/sdd/`**, which those two named and which is
  git-ignored in its entirety (`.superpowers/sdd/.gitignore: *`). A file staged
  there reaches no reviewer and no CI runner; their tests pass today only
  because their apply already happened and moved the SQL into the tree.
  🔴 **The apply deletes the staged copy as it creates the applied one** — two
  copies would diverge silently, because the test's search prefers
  `supabase/migrations/` and never compares them.
- Applying through the Supabase API transliterates non-ASCII, so **every string
  literal in the migration stays ASCII** — here that is the `COMMENT ON COLUMN`
  text. 🔴 and em-dashes are fine in comments. A test pins this, copying
  `banking-sql.test.ts`'s `keeps every string literal ASCII`.
- Work lands by PR. **Not merged without Chris's say-so.**
- ⚖ `steward.claim_migration_slot` is not used. Its namespaces (`''`, `CA`, `CC`,
  `X`) are EV-Accounts integer slots; Listening versions are timestamps assigned
  by the apply. Chris's call, 2026-12-29: nothing is claimed in `steward`.

## Approaches

Three were considered. Chris picked **B**.

**A — wall clock, from the last chunk's arrival.** `Utterance.endedAt =
chunks[last].receivedAt`; `FinalChunk` unchanged. Simplest, always present,
cannot precede `spoken_at`. Rejected because the interval it describes is an
*arrival* interval: each speaker's socket latency sits inside it, and Deepgram
commits windows about a second wide. For #217, where both endpoints come off one
speaker's own clock, that largely cancels. For #223 it does not — the two
sockets drift against each other, so a brief overlap can read as a near-miss, or
two near-misses as an overlap. The harder reader is the one that decides.

**B — derived from Deepgram's own word offsets. ← picked**
`ended_at = spoken_at + (last word's end − first word's start)`, both offsets
read off the `Results` messages that built the utterance. The offsets are stream
-relative and reset to zero on every socket, which is why the probe carried a
`reset()` — but an utterance never spans a socket (`scheduleReconnect` empties
the buffer synchronously before reconnecting), so the subtraction always happens
inside one stream clock and needs no wall-clock anchor. `spoken_at` stays
untouched and keeps anchoring everything it anchors; the *duration* becomes
audio-accurate, so a cross-speaker comparison inherits only `spoken_at`'s jitter
instead of adding a second helping of it. Costs two fields on `FinalChunk` and a
NULL path for messages carrying no offsets.

⚠ **The length is exact; the placement is not, and #217's reader must know the
difference.** Both endpoints are translated by the same amount — `spoken_at` is
a chunk's arrival, and a chunk cannot arrive before its own window has been
received — so the interval's *length* is right. But the whole interval sits
late by the first chunk's own audio duration plus latency, and that quantity is
**not** common-mode between two consecutive rows. What #217 actually reads is

    gap_measured = true_gap + dur(next.firstChunk) - dur(this.firstChunk)

With `endpointing: 500` and roughly one-second commit windows, that error is
plausibly 0.5-2s, the same order as the >=1s silence `utterance_end_ms: 1000`
already guarantees at every row boundary. So the gap is a **signal that a pause
ran longer than usual**, not a measurement of how long the silence was; a
paragraph threshold set at a specific number of seconds will fire on the wrong
rows some of the time. If a tighter gap is ever wanted, the answer is storing
the stream offsets themselves, not post-processing this column. #223 is
unaffected beyond the cross-speaker shift already accepted above. (Found in
review, 2026-12-29: this paragraph claimed the duration was audio-accurate,
which is true, and was being read as more than it says.)

**C — `duration_ms integer` instead of an end time.** Cannot contradict
`spoken_at`, and smaller. Rejected: every reader must add before it can compare,
"which rows overlap this one" becomes arithmetic in the `WHERE` clause, and
there is nothing for an index to sort on. Store the thing both readers compare.

**Dropped before the choice.** A `tstzrange` span — its lower bound duplicates
`spoken_at`, giving two places to disagree, and it is clumsy from JavaScript.
Storing the raw word array as `jsonb` — it would also answer #223's
split-the-row option, but it changes what the table is for and is not "one
utterance-end column."

## The how, as decided

### Schema

```
listening.transcript_entries.ended_at  timestamptz  NULL
```

- Nullable, with no default. NULL means "not measured", which covers every
  historical row and every future row whose Deepgram messages carried no usable
  offsets.
- `CHECK (ended_at IS NULL OR ended_at >= spoken_at)`, named. Chris's call,
  2026-12-29: keep it. Under B the writer already clamps a missing or negative
  duration to NULL, so the only way to violate it is a future writer that skips
  the clamp — which is exactly the case worth finding out about. The trade was
  stated and accepted: because `writeUtterance` swallows insert errors, a check
  that does fire costs that row of the record.
- `COMMENT ON COLUMN`, ASCII only, saying what the value is derived from and
  that NULL means unmeasured.
- No new index. 471 rows across four sittings; both readers walk an already
  ordered list.
- 🔑 Nothing else is needed for the column to reach clients.
  `transcript_entries` is already `REPLICA IDENTITY FULL` and already in the
  `supabase_realtime` publication (`20260423000000`), and
  `listening.correct_transcript_entry` returns the table's rowtype via
  `RETURNING * INTO`, so it picks the column up with no change.

### Writer

`lib/transcription/` — the offsets travel with the chunk and are reduced at flush.

1. **A small pure module** reads the offsets off one `Results` message: the
   first word's `start`, and the last word's `end`, falling back to the
   message's own `start` and `start + duration` when the alternative carries no
   words. This is the probe's `committedEndOf` shape, and it is the part with
   the edge cases, so it gets its own file and its own tests rather than sitting
   inline in the connection.
2. **`FinalChunk`** gains a start offset and an end offset, in stream seconds,
   each nullable.
3. **`UtteranceBuffer.flush`** returns an `endedAt` alongside `startedAt`. It is
   `startedAt + (last chunk's end offset − first chunk's start offset)`, over the
   chunks that *survived* `CONFIDENCE_FLOOR` — the same chunks `startedAt` and
   `text` are already taken from. It is **NULL** when either offset is missing,
   when either is non-finite, or when the difference is negative. That clamp is
   the anti-goal above made mechanical: a bad measurement is no measurement.
4. **`writeUtterance`** inserts the column.

The wall-clock release (`syncUtteranceTimer`, `MAX_UTTERANCE_MS`) needs no
special case: it flushes the chunks already buffered, so the measured end is the
audio actually committed, which is the right answer and generally shorter than
fifteen seconds.

### Plumbing (Chris's call, 2026-12-29: include it)

Without this the column is invisible to every surface and both renderer PRs
would start by reopening the writer.

- `app/api/debates/[debateId]/transcript/route.ts` — add to the `SELECT` and to
  `TranscriptEntryRow`.
- `app/api/moderator/debates/[debateId]/transcript/route.ts` — add to the
  `SELECT`.
- `broadcastFinal` — the `final` payload gains the end as an ISO string or null,
  so a row arriving live carries what a row fetched from the database carries.

Not touched: `lib/transcript/render-items.ts`, `TranscriptPanel`, the PDF export.
Those are the renderers.

## Left to the builder

- Field and module names in TypeScript, and the constraint's name.
- Test placement, following the modules' existing `*.test.ts` siblings. The
  current `deepgram-connection.test.ts` mocks send no `words`, `start` or
  `duration`, so they exercise the NULL path as they stand — that is worth
  keeping rather than retrofitting, and the measured path gets its own fixtures.
- Whether the migration also carries a `COMMENT ON CONSTRAINT`.
