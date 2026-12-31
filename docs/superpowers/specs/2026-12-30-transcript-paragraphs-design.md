# Paragraph breaks inside a speaker card (#217)

*Short design. Decided with Chris, 2026-12-30.*

## Intent

A seven-minute constructive renders as one unbroken paragraph. From the sitting
of 2026-12-29: a 598-word block of text with no visual rest in it, which stops
being readable long before it stops being accurate.

`buildTranscriptRenderItems` merges every consecutive row from one speaker into
a single card's `parts`, and `TranscriptEntry` renders those parts as inline
`<span>`s inside one `<p>`, joined by spaces — deliberately, "so the card still
reads as one paragraph of speech". At the length of a real speech that choice
inverts: the card reads as one paragraph because it *is* one paragraph, and a
speech is not one paragraph.

## What the data says

Measured against the 2026-12-29 sitting (debate `93ffec0b`, 189 rows, the only
punctuated sitting in production). These numbers decided the design, so they are
recorded rather than summarised.

**The wall is the merge, not the rows.** Rows are short: median 9 words, p75 15,
longest 57. The 598-word constructive is **47 separate rows** merged into one
card. Break points with real, independent times are abundant.

**Each speech segment is exactly one card; cross-examinations are not.**

| segment | cards | biggest card |
|---|---|---|
| 1 Aff constructive | 1 | 598 words |
| 2 CX by Neg | 21 | 53 words |
| 3 Neg constructive | 1 | 253 words |
| 4 CX by Aff | 24 | 57 words |
| 5 Aff rebuttal 1 | 1 | 79 words |
| 6 Neg rebuttal | 1 | 180 words |
| 7 Aff rebuttal 2 | 1 | 300 words |

So this change affects the five speech segments and leaves cross-examination
essentially untouched, which is the right division: CX is where #223 lives.

**Three quarters of the existing record has no punctuation.** 282 of the 471
historical rows carry no sentence terminator at all, because `smart_format` and
`punctuate` were only turned on 2026-12-16 and the first punctuated sitting is
2026-12-29. A rule that needs sentences must degrade, or three of the four
sittings in production stay exactly as they read today.

**The sentence *count* is inert as a threshold.** Breaking every 3, 4 or 5
sentences produces almost identical output (86 / 85 / 82 paragraphs across the
sitting) because a 9-word row already carries 2.15 terminators on average. What
actually controls paragraph size is the word count; the sentence boundary is
useful for deciding *where* to break, not *when*.

**`spoken_at` jitters, and that is why the pause rule is deferred.** Across 187
consecutive same-speaker row pairs the implied speaking rate reaches 5.0 words/s
at p99 and 8.06 at maximum — 480 words a minute, which is not speech. A speaker
cannot overlap himself, so those values are the ±0.5–2s per-row placement error
that `utterance-buffer.ts` documents, visible directly in the data. Any pause
threshold below about four seconds is reading that noise.

## Goals

- A long speaker card reads as several paragraphs instead of one block.
- Every transcript already in production improves, including the unpunctuated
  ones.
- The break rule is one pure function, so the pause signal can be added later by
  editing one file and tuned offline against stored spans.

## Non-goals

- **The pause break.** Deferred by decision (Chris, 2026-12-30): sentences only
  for v1, the pause added after the next sitting provides real `ended_at`
  spans. A spike comparing pauses-only, sentences-only and a hybrid found the
  hybrid indistinguishable from sentences-only on current data, and the pause
  half unverifiable for the reason above.
- **#217 v1 uses `ended_at` for nothing.** The column shipped in #229 to unblock
  both issues; this half turns out not to need it.
- **#223.** Stays open. Its path is recorded below.
- **Splitting a row.** Not supported and never will be at this resolution — a
  piece of a row has no time of its own, which would need per-word timings and a
  second migration.
- **The moderator correction view and the PDF export.** Neither consumes
  `render-items.ts`; both are out of scope.

## Anti-goals

- A paragraph break that flattens `parts` into one string. That would silently
  destroy quoted-note anchoring, which is #217's own stated constraint.
- A rule that fragments speech into one-line paragraphs. The spike's
  pauses-at-1.5s column turned 598 words into 29 paragraphs of chat-log
  one-liners; that is worse than the wall, not better.

## Constraints

- 🔴 **Every row stays separately addressable.** `data-transcript-entry-id` per
  row is what lets a quoted note anchor to the line the words came from (#132,
  #133). A paragraph is a group of rows, never a re-joined string.
- Breaks fall **only at row boundaries**. Nothing else has a time.
- No test in this repo can see layout, so every claim here is either a unit test
  on the pure rule or a hand-run measurement.

## Approaches

Three were considered, with Chris on 2026-12-30.

1. **Break inside `buildTranscriptRenderItems`.** Smallest conceptual change —
   it already groups rows into cards. Cost: the break rule and the card-grouping
   rule become tangled in one function, which matters because the rule is known
   to be changing again when the pause arrives.
2. **Break inside `TranscriptEntry`.** Smallest diff; nothing else changes.
   Cost: a content rule buried in a presentation component, hard to test without
   rendering, and unavailable to any other reader. v2 would have to pass row
   spans into a component that has no other use for them.
3. **A separate pure module consumed by `buildTranscriptRenderItems`.** ← chosen.
   The break rule is one exported function with its own test file, taking rows
   and returning groups of rows. Costs one more file and the same shape change
   as 1.

**Chris chose 3**, for v2: the rule will be edited again by someone with real
span data and a threshold to tune, and a pure function is a one-file change at
that point. It is also the split the repo already uses for `render-items.ts`,
`interim-state.ts` and `final-entry.ts` — the places where a rule can be got
wrong silently.

## The rule

A new `lib/transcript/paragraphs.ts` exports one function taking a card's rows
and returning an array of groups of those rows.

Walking the rows in order, a paragraph closes when **both** hold:

- it has reached the word floor, and
- the row just added ends a sentence.

If a card contains no sentence terminator anywhere — the unpunctuated case, and
every card in the three sittings before 2026-12-16 — the second condition is
dropped and the floor alone breaks it.

A trailing group below half the floor is folded back into the paragraph before
it, so a speech never ends on a two-word stub.

**Word floor: 45.** My call, from the measurement. On the 598-word constructive
it gives 10 paragraphs of 39 to 100 words; 30 gives 12 and starts fragmenting,
60 gives 8 and lets one run past 100. Across the whole sitting, 45 gives a
median paragraph of 26 words and a p90 of 62 — the small ones being single-row
cards, which are short because the speaker said one short thing, and correctly
stay that way.

🔴 **This is a refinement of the recorded guidance, not a reversal of it.** The
#229 design and the project memory both say "keep sentence count as the primary
rule", in the context of forbidding a threshold on seconds. The measurement
above shows sentence *count* does not control paragraph size here; word count
does, with the sentence boundary choosing the break point. The safety point the
guidance exists for — do not threshold on time — is preserved absolutely: v1
reads no timestamp at all.

## What is left to the builder

- Whether `RenderItem`'s `parts` is replaced by `paragraphs` or gains it
  alongside. Replacing is cleaner; it touches `TranscriptPanel`,
  `app/preview/viewer/page.dev.tsx` and the existing tests.
- How `TranscriptEntry` renders several `<p>` while keeping the heading once.
- Test shape, following `render-items.test.ts`.

## Verification

- Unit tests on the pure rule: the floor, the sentence-end condition, the
  unpunctuated fallback, the folded tail, and — the one that protects the
  constraint — that the set of row ids coming out equals the set going in.
- A rendering test that every row still carries `data-transcript-entry-id`.
- By hand against the real 598-word card before and after.

## #223's path, recorded

Not built here, and not blocked by this.

Crosstalk is structurally confined to cross-examination: `shouldPublishMic` only
opens a second microphone when the segment's `activeSpeakerRole` is `'both'`,
and the two CXs are the only `'both'` segments. Two carve-outs stay open — the
moderator is never on the schedule, so their mic is manual in any segment, and a
paused segment returns the server's grant, which in a two-person debate is an
open floor.

In the sitting, every estimated overlap fell in segments 2 and 4, and nowhere
else.

Three consequences for whoever builds it:

- **Do not encode "CX only".** Overlap is computed by comparing two rows' spans
  and needs nothing from the segment type. Special-casing CX means writing extra
  code to suppress it elsewhere, and that extra code is exactly what would hide
  the moderator talking over a speaker.
- **Ordering alone cannot express it.** In CX the panel already produces 21 and
  24 small alternating cards; the back-and-forth is there. What is missing is
  only the mark that says two of them were spoken at once — and in the one long
  case measured, the second speaker's row started *and* finished inside the
  first's, which position can never show.
- **The overlap carries the same error as the gap.** Each row's `spoken_at` is
  an arrival time carrying its own socket's latency, and the two speakers being
  compared are on separate sockets. An apparent overlap of a second or two is
  inside the noise in both directions. Whatever it draws must be honest at that
  resolution.
