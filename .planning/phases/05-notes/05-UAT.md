---
status: testing
phase: 05-notes
source: [05-VERIFICATION.md, 05-01-SUMMARY.md, 05-02-SUMMARY.md, 05-03-SUMMARY.md, 05-04-SUMMARY.md]
started: 2026-11-16T15:24:00Z
updated: 2026-11-19T03:40:00Z
against_commit: f4c8991
---

## Run conditions

Run against production `https://listening.empowered.vote` at commit `f4c8991`
(deploy `dep-dbtht5uq1p3s7380oh0g`, live 15:19:30Z). Health endpoint returned
200 before the sitting started.

**PRs #75 and #76 are deliberately NOT in this build.** That is the point of
holding them. Two consequences for the run:

- Segment auto-expire is still client-side. **The moderator tab must stay open
  and focused enough to keep timers running** — closing it freezes the debate.
- The bonus pool does not decrement across segments (the bug #75 fixes). B1 is
  about render behaviour through the transition, not pool arithmetic, so it is
  still a valid check — but a pool that looks too generous is expected here.

**No debate exists to run.** Every `scheduled` and `live` debate was closed out
earlier today (migration `20261116010000` plus the cancelled test debate). A
fresh debate must be created at `/moderator/new`. This is the right starting
state for a clean run, not an obstacle.

## Current Test

number: 1
name: Speaker sees the rebuttal checklist
expected: |
  Speaker opens /debates/<debateId> — the SAME url the observer uses, not the
  speaker room. The notes panel shows a "Rebuttal checklist" heading above an
  "Other notes" heading.
awaiting: user response

**Check 1 is stop-the-run.** It is the question behind PR #70: a WorkOS-issued
token used to resolve to the raw `sub`, never match `debate_speakers.user_id`,
and silently classify every speaker as an observer. If this fails, the identity
layer is still wrong and nothing after it means anything.

## Tests

### 1. Speaker sees the rebuttal checklist
expected: Notes panel shows "Rebuttal checklist" above "Other notes"
result: PASS 2026-11-18 — "Rebuttal checklist" renders above "Other notes" for the affirmative speaker

### 2. Observer sees a flat list
expected: One flat notes list. No "Rebuttal checklist", no "+ Rebuttal" on hover
result: [pending]

### 3. Moderator sees a flat list
expected: Same as observer — flat list, no checklist
result: PASS 2026-11-18 — moderator saw a flat "Notes" list, no checklist, no + Rebuttal (screenshot rebuttal.JPG)

### 4. Speaker transcript selection offers the popup
expected: Floating "Add to rebuttal list" button appears near the selection
result: PASS 2026-11-18 — selecting text in a settled transcript line on `80110ad3` surfaced the floating "Add to rebuttal list" button

### 5. Observer and moderator selection offers nothing
expected: No popup appears for either
result: PARTIAL 2026-11-18 — moderator half PASS: no popup on `d72df79a`, where the tester holds the moderator row. Observer half still blocked (needs a signed-in non-participant) — see check 2.

### 6. Settled transcript line to checklist
expected: Note appears in checklist with a ❝ marker
result: PASS 2026-11-18 — note landed in the checklist with the ❝ marker; DB shows rebuttal_order=0 and source_transcript_entry_id=1e259fe0-5f74-4f57-bf5e-db10083b27df (the marker renders off that column). Same row has `debate_time_mmss = NULL`: the quote keeps its link to the line but loses the line's time, so it exports above the transcript with no `@ mm:ss`. Filed as #101 — the check still passes, the export placement is the defect.

### 7. Live-arriving transcript line to checklist
expected: Note created, no 400 in console. ❝ marker may be absent — correct
result: BLOCKED — needs a live sitting. `80110ad3` is `completed`, so no transcript line can arrive while selecting.

### 8. Promote a note to the checklist
expected: Moves from "Other notes" into the checklist, at the end
result: PASS 2026-11-18 — alpha moved to the checklist; DB shows rebuttal_order=0, beta/charlie null

### 9. Drag to reorder survives reload
expected: New order persists after reload
result: PASS 2026-11-18 — dragged charlie to top; charlie/alpha/beta = 0/1/2 in DB and order held across reload

### 10. Keyboard reorder survives reload
expected: ⠿ handle, Space, arrows, Space moves item. Order persists on reload
result: PASS 2026-11-18 — Tab to handle, Space, arrows, Space moved beta to top; beta/charlie/alpha = 0/1/2 in DB, held across reload. Screen-reader announcement on pickup/drop NOT verified

### 11. Checkbox state is ephemeral
expected: Line-through while ticked; ALL boxes clear on reload (by design)
result: PASS 2026-11-18 — ticks showed line-through, all cleared on reload, order unchanged

### 12. Demote an item off the checklist
expected: × returns the item to "Other notes"
result: PASS 2026-11-18 — × returned charlie to Other notes (rebuttal_order null). Remaining items keep their indices (beta=0, alpha=2); the gap is by design, promote uses MAX+1 not count

### R1. PDF export unbroken
expected: PDF downloads, notes in debate-time order
result: FAIL 2026-11-18 — "Export failed. Please try again." Server: `[notes-export] error: column "scheduled_at" does not exist` (SQLSTATE 42703). The route selects `scheduled_at`; the column is `scheduled_start`. Broken for every debate and every user — the route has no test coverage. See issue #96.

  Fixed in #97 (`5702986`), deployed `dep-dbv4nkh42hec73b1cqig` live 01:08:48Z. Re-run 2026-11-18:
  the PDF now **downloads**, so the 500 is closed — but the export is unusable for a second,
  unrelated reason. Every transcript row is one word, so the PDF is a column of `AFF — JACKSON`
  headings one word apart. That is a transcription-layer defect, not a PDF one: all 27
  `transcript_entries` rows for `80110ad3` are word-level (`now` / `now` / `i` / `me` /
  `alright` / `so`), because the Deepgram connection inserted a row per `is_final` rather than
  per `speech_final`. The live transcript panel and the moderator review page read the same
  rows. Fixed in #98 (`6bcd18d`), deployed `dep-dbv6i9mq1p3s7383do30` live 03:14:04Z.

  **R1 stays open.** The grouping fix only affects rows written from now on; the stored rows for
  `80110ad3` are word-level and no export can regroup them. Closing R1 needs a fresh sitting
  recorded after `6bcd18d` — audio-only, so it costs no transcode minutes. Whether
  `endpointing: 500` puts the utterance boundary in the right place is a question about real
  speech that no unit test answers; `endpointing` is the knob if rows still come out choppy.
  Expect #101 to show on that run too — quoted notes will now quote a whole sentence and will
  still export above the transcript with no `@ mm:ss`.

### R2. Console clean on all three tabs
expected: No errors. Rolled-back writes log here, so empty console is the result
result: [pending]

### B1. Bonus-time transition render (issue #69)
expected: Timer renders correctly through expiry into bonus and the segment end;
  no duplicated or frozen state on any surface
result: [pending] — 🔴 **still pending.** Sitting 2's `B0` (the pool depletes in
  the database) was recorded as "B1" for nine days and read as closing this. It
  does not: B1 is what the *screen* does through the transition, on every
  surface, and nobody has watched it. #69 stays open.

## Run note — checks 1, 3, 8–12 (2026-11-18)

Run against production at commit `18a09d6`.

Checks 8–12 need a **speaker** seat; the only tester available holds the
`moderator` row on every real debate, and `useUserRole` takes the *first*
matching speaker row, so holding both roles makes the result order-dependent
rather than wrong-but-predictable (filed as #100). Check 3 was recorded from
that same attempt — a moderator correctly saw a flat list with no checklist.

🔴 **Both fixtures in this file are now destructive, and the reverts written
with them no longer work.** They were safe when they ran. They are the record
of what was done, not a recipe to repeat.

Since migration `20261211023845` (PR #169, applied 2026-12-11) a
`BEFORE UPDATE OF user_id` trigger watches `listening.debate_speakers`.
Emptying a `user_id` that was *set* is exactly how an account deletion looks,
so the trigger overwrites `display_name` with `'Deleted member'`, clears
`credentials`, and stamps `account_deleted_at`. It then refuses any update
that puts a `user_id` back on a stamped seat, raising `check_violation` —
and that refusal is precisely the "restore the row to `4e6dde8f-…`" line
both reverts below depend on.

Recovery is possible but it is surgery, and this document does not hold what
it needs: clear `account_deleted_at` in a statement of its own, restore
`display_name` and `credentials` from somewhere else, and only then set
`user_id`. Neither fixture recorded the name or the credentials line it was
overwriting, because when they were written nothing could overwrite them.

**Take a different route.** The fixtures could not be re-applied as written in
any case: `db5b2241` and `80110ad3` have both been deleted, and so has
`d72df79a-2bf5-400c-b134-fdb50b8d454a`, the no-fixture debate
`05-UAT-RUNBOOK.md` Phase B still calls the cheapest option. Checked
2026-12-11: production holds **three** debates in total, and the tester has a
seat on all three, so "open an old debate you have no seat on" is not
available either. That leaves the second-account route, which is the one
sitting 3 used — two real accounts in the same debate. If a seat genuinely has
to be freed, delete the speaker row and insert a fresh one rather than
emptying `user_id` on a row you intend to keep.

Fixture: the cancelled walkthrough debate `db5b2241` (no transcript, no notes)
was repurposed. Its `moderator` speaker row (`946393b7`) had `user_id` set to
NULL and the debate's status moved `cancelled` → `completed`, leaving the
tester matching only the `affirmative` seat. No other debate, transcript or
note was touched.

**REVERTED 2026-11-19.** Row `946393b7-f3cf-422e-9663-9ee06d940e01` restored to
`4e6dde8f-2bd0-4054-824f-4164744165ea`, and debate
`db5b2241-f540-494c-92f7-dea5fd7545fa` restored to `cancelled`.

Note for next time: the revert line originally written here named only the
`user_id` and omitted the status change, even though the paragraph above it
records both. A revert instruction that covers part of a fixture is worse than
none — it reads as complete. Write the fixture and its revert as one pair, and
state the full debate id rather than an 8-character prefix: `db5b2241` alone
matched nothing, and the row had to be found through the speaker id instead.

Still blocked, and why:
- **2** (observer flat list) — needs a signed-in non-participant.
- **4–7** (transcript selection → checklist) — need a speaker seat on a debate
  that *has* a transcript. `db5b2241` has none; the debates with transcripts
  have the tester as moderator.
- **R1, R2, B1** — R1/R2 not run; B1 needs a live sitting with a segment.

## Fixture — checks 4–7 (2026-11-18)

Checks 4–7 need a speaker seat on a debate that **has** a transcript. The
walkthrough debate `db5b2241` has none, so it could not serve here.

`80110ad3-e2c5-46f5-aff9-fea260109c86` ("Bainbridge should have a new ferry")
does. It ran for about a minute on 2026-11-18 and holds **27 transcript
entries**, all attributed to the `affirmative` seat (`Jackson`), because only
segment 1 — `affirmative_constructive` — ever started.

All three speaker rows on it pointed at the tester's own account, which is why
no rebuttal checklist appeared during the session: `useUserRole` takes the
*first* matching row, the `moderator` row was first, and `NotesPanel` gates the
checklist on `userRole === 'speaker'`. The checklist itself works as built — the
tester was simply never in the role it is for — but the first-match resolution
is its own defect, filed as #100.

🔴 **Do not re-apply this one either** — see the block under "Run note —
checks 1, 3, 8–12" above. A `user_id` emptied today renames the seat holder to
"Deleted member" and locks the seat; the revert recorded below would fail.

Fixture: `user_id` set to NULL on the `moderator` row
(`e2444d67-e611-4eb4-b71e-b610552695c3`), leaving the tester matching the `negative` seat
first. That seat is the right one: the transcript is entirely the *affirmative's*
speech, so every entry is opponent material, which is what a rebuttal checklist
is built from. Verified through the live observer-snapshot — the client receives
`negative, affirmative, moderator(null)` and resolves `userRole = 'speaker'`.

**REVERTED 2026-11-19.** Row `e2444d67-e611-4eb4-b71e-b610552695c3` restored to
`4e6dde8f-2bd0-4054-824f-4164744165ea`.

While this fixture was in place the tester did **not** hold the moderator row on
`80110ad3`, so `/moderator/80110ad3/...` 404'd for them by design (PR #94's
gate). That is over — moderator access to this debate works again.

Both reverts verified: no row in `listening.debate_speakers` has a NULL
`user_id`, and all three seats on each debate point at their original accounts.
Re-running checks 4–7 or 8–12 used to mean re-applying these fixtures, and
they are written above exactly as applied — but 🔴 **applying either one now
destroys the seat it touches.** Read the block under "Run note — checks 1, 3,
8–12" before reaching for them, and take the second-account route instead.

### Side finding — orphaned Mux live streams

Two Mux live streams were created one second apart at this debate's start
(21:59:43Z and 21:59:44Z) and left behind. Two concurrent segment-start calls
both observed `livekit_egress_id IS NULL` and both ran the Mux bootstrap; both
then failed with LiveKit `429 resource_exhausted` ("egress minutes exceeded"),
which is the known transcode-allowance blocker, not a new fault.

The rollback path ran correctly, but `completeMuxLiveStream` calls Mux's
`complete()`, which ends a live *session* and leaves the stream *object* in
place as `idle`. The code comment claims the stream is "released rather than
orphaned"; for a stream that never received a frame, `delete()` is what
releases it. `mux_stream_id` was already NULLed, so nothing in the app could
ever find these two again.

Both were deleted by hand (HTTP 204, neither had a recorded asset). The Mux
account now holds zero live streams and zero assets. **The underlying gap is
not fixed** — every start attempt while egress is blocked leaves another, and
egress stays blocked until ~1 Dec 2026. Filed as #99.

Note for whoever picks that up: `complete()` is *correct* in
`lib/debate/teardown.ts`, where the stream really did ingest and
`findLiveStreamRecording` later reads its `recent_asset_ids`. Only the
segment-route rollback should delete.

---

# Sitting 2 — 2026-12-02, against `9a8cecf` / `a89c70e`

Two people (moderator + affirmative), negative seat deliberately unclaimed.
Three debates were started; the first died, the second ran complete, the third
settled every open check.

## Result: B0, B2 and B3 all PASS — but **not** B1

These three had never run in the app's history. They ran here, on production,
with the server doing the work.

🔴 **The first one was labelled `B1` here until 2026-12-11, and it is not B1.**
B1 is the check in the Tests list above — *bonus-time transition **render***,
the timer going normal → warning → red → expired → bonus without duplicating or
freezing on any surface. That is **issue #69**, it is a browser-side check, and
it has never been run. What this sitting measured is the *database* half: that
a charge is taken against the pool at all. Distinct check, so it is `B0` — the
precondition B1 and B3 both sit on top of.

The mislabel spread before it was caught: `STATE.md` and this runbook's summary
box both said "B1 passed on 2 December", and #69 was recorded as probably
closable. It is not. The runbook's own check table was right all along —
B1 "needs a live segment".

### B0 — the bonus pool depletes at all · PASS

Debate `e373b429-bbd0-4644-b028-47ea4a533234`, segment 1: allocated 360s, ran
388s, `bonus_seconds_used = 28`. Speaker pool 60 → 32. **First non-zero charge
ever recorded in a real debate.** Invariant `bonus_time_seconds +
SUM(bonus_seconds_used) = 60` held exactly.

### B2 — segments expire on the server · PASS

Debate `66cb04ce-1881-483b-b741-966e8cd2695d`, segment 7: `end_time`
03:51:07.953, `actual_end` 03:51:07.982 — **29 milliseconds**. Not reachable by
a human click. Segment 5 in the same debate ended at `end_time` + exactly the
speaker's remaining pool. Both ran with nobody touching the controls, and the
moderator's tab was backgrounded through the end of segment 5.

### B3 — the pool does not refill between segments · PASS

Debate `66cb04ce`, one speaker, one pool, three segments:

| segment | allocated | ran | overran | charged | pool after |
|---|---|---|---|---|---|
| 1 — AC | 360s | 397s | 37.4s | 38 | 60 → 22 |
| 5 — 1AR | 240s | 262s | 22.03s | 22 | 22 → 0 |
| 7 — 2AR | 180s | 180s | 0.029s | 0 | 0 |

Segment 5 auto-ended after **exactly the 22 seconds that were left**, not a
fresh 60. Segment 7 got no bonus window at all. Final state: pool 0, charged
60, invariant 60. Before PR #75 segment 5 would have handed out another full
minute.

## Also verified

- **#132 / #133 — quoted notes anchor correctly.** Two notes on `66cb04ce`: one
  anchored, `debate_time_mmss = 04:28`, its source transcript row also `04:28`;
  one unanchored from a live-arriving row, still carrying `05:26`. That second
  case is exactly the gap #133 was opened for.
- **The moderator is transcribed.** 60 and 98 rows across the two complete
  debates. On the morning sitting of 2026-12-01 the moderator produced zero
  rows, which is what motivated the whole tile-controls rework.
- **Transcript grouping (#98) holds.** Rows read as clauses and sentences, one
  speaker heading per utterance. Not one-word rows.
- **Egress → Mux end to end.** Both complete debates started egress, Mux went
  `active`, and left `ready` assets (1307s and the second debate's). Teardown
  released egress and returned both live streams to `idle` each time.

## Still unverified after this sitting

Not failures — never exercised, because the sitting had two people and spent
its time on the timer checks.

- **Check 2 / check 5 (observer half)** — a signed-in non-participant's notes
  panel. Needs an account with no seat.
- **Checks 1 and 3** — rebuttal checklist present for both speakers, absent for
  the moderator. Only one speaker seat was filled.
- **R2** — a clean console across three tabs for a whole debate.
- **Export PDF** — not opened.
- **B1 (issue #69)** — the bonus-time transition *render*. Added to this list
  2026-12-11: it was missing because `B0` had been filed under B1's name. Unlike
  the rest of this list it needs no third person and **no video**, so the zero
  LiveKit transcode minutes do not block it — two browsers and one segment left
  to run past its clock will settle it.

## R1 — transcript readability: decided 2026-12-16

Grouping works. Readability is a separate question and the sitting produced the
evidence for it:

> k well it is like a five to ten second delay right okay it is at least yeah
> transcript but yeah it still just says connecting the stream what happens if
> i refresh oh if i refresh it

`punctuate` and `smart_format` were off by deliberate decision — the transcript
is a verbatim civic record and nothing rewrites a speaker's words
(`utterance-buffer.ts`). The consequence was unpunctuated 40-word blocks. That
is a product decision between verbatim-and-hard-to-read and
punctuated-and-slightly-rewritten, and it was **not** a bug. ~~Left open.~~

**Decided 2026-12-16 (#193): both are on.** The blocks were too hard to read.
`punctuate` adds punctuation and capitalization and leaves the words alone;
`smart_format` also writes spoken numbers, dates and money in written form
("twenty five percent" -> "25%"), so the stored text is no longer strictly
word-for-word. `filler_words` stays on and neither flag costs anything.
`smart_format` is **on trial** — judge it after the next sitting, and if the
number rewriting is unwanted fall back to `punctuate` alone. Still unmeasured:
whether punctuated interim results make the live rail churn.

`endpointing: 500` is not the problem — the boundaries fall in sensible places,
and since 2026-12-16 rows no longer end on its `speech_final` at all: the
boundary is `UtteranceEnd` (#138), which closes the 40-word blocks from the
other side.

## Bugs found and fixed during the sitting

Seven PRs, all merged and deployed within the sitting:

| PR | What it fixed |
|---|---|
| #142 | Tile menu rendered off the top of the viewport; mute button opened a menu instead of muting |
| #143 | A refused device switch said nothing, reading as a dead button |
| #144 | 🔴 An unclaimed seat threw from `applySegmentMicPermissions` and killed the egress, transcription worker, expiry timer and realtime notification for the whole segment |
| #145 | `hls.startLoad()` cannot recover a manifest that never parsed — the player sat on "Connecting to stream…" until a reload |
| #146 | Speakers had no camera toggle; the camera handler swallowed its own failure |
| #147 | A refused device switch left LiveKit's capture default pointing at the failed device, changing the speaker's microphone one segment later |

#144 is the one worth remembering: **one empty seat silently disabled video,
transcription, the expiry timer and live updates**, while `startSegment` had
already committed so the debate advanced looking healthy. It would hit any
debate where a speaker is late, drops, or reloads at the wrong moment.

## Open, filed, not started

- **#136** — a speaker ending their own segment. Decided during this sitting:
  **end only**, the moderator still starts the next one; auto-advance is a
  possible later direction, so the build must not make it expensive.
- **#148** — a speaker seeing their own remaining bonus time, tracked per
  speaker. Raised while watching a segment run into bonus with nobody able to
  tell how much was left.
- **Transcript selection vs. auto-scroll.** Selecting a line while someone is
  speaking loses the "+ Rebuttal" button: a new chunk arrives, the panel
  auto-scrolls, and `TranscriptSelectionPopup`'s `scroll` listener dismisses
  the popup. Works fine when nobody is talking. Check 7 is therefore a
  **partial pass** — the mechanism works, but not while it is needed.
- **Device contention is environmental.** Andrews could not switch camera or
  microphone with Google Meet open; with Meet closed the switcher worked. Most
  webcams cannot be opened twice on Windows. This is why #135 was filed in the
  first place.
---

# Sitting 3 — 2026-12-10, against `7ce84c7` (production)

**The first two-person debate.** Debate `6e3b5999-6eb6-4076-87cd-6bef66ede61c`
("Empowered Vote should accept corporate donations"), 17:27:05Z to 17:34:25Z.
Kades held **both** the `moderator` seat and the `negative` seat;
chrisandrewsedu held `affirmative`. One observer watched. All seven segments ran
and the debate completed.

Run against the deploy of #177 (`dep-dcd61hvlk1mc73d5uqjg`, live 08:21:51Z), so
this is the moderator-as-debater build exercising itself the day it shipped.

## Two of the four spec checks pass — §10.13 and §10.16

### §10.13 — all seven segments, run by a chair who is also debating · PASS

Every segment reached `completed`, in order, with no manual repair. Segment 7
ended at 17:34:25.890, which is also the debate's `end_time` — the completion
path closed the debate off the last segment, as designed.

### §10.16 — the transcript credits the chair's side, not the chair · PASS

**This is the check that mattered.** `lib/transcription/worker.ts` attributes
every line by the publishing participant's `livekit_identity`, so a chair who
joined on the moderator seat would have had their own constructive filed under
the moderator — invisible until somebody read the transcript months later.

| seat | display name | rows |
|---|---|---|
| affirmative | chrisandrewsedu | 31 |
| negative | Kades (the chair) | 34 |
| **moderator** | **Kades** | **0** |

Zero rows on the moderator seat. The join-link fix in #177 — sending a chair who
debates to `/join/speaker?s=<their speaking seat>` instead of
`/join/moderator?s=<the moderator seat>` — is doing exactly what it was written
for, on real speech.

### Still unrun from §10

- **§10.14** — the chair closes their tab mid-debate; the debate must *not* be
  cancelled while the opponent is still sitting there.
- **§10.15** — both leave, and the abandon watcher ends it.

## Banking, on a two-person debate

Nobody overran. Every segment ended early, so banking ran seven times and
charging ran zero times:

| seat | pool after | started at |
|---|---|---|
| affirmative (chrisandrewsedu) | **383s** | 60 |
| negative (Kades, the chair) | **397s** | 60 |
| moderator (Kades, same account) | 60 | 60 |

Banked across the debate: 161 + 177 + 89 + 160 + 73 = 660s, split between the
two debaters. Pools far above 60 are **normal now** (PR #164) and they extend
how long the server lets a later segment run. Worth noting for its own sake: the
chair's two seats keep **separate pools** — the moderator seat sat untouched at
60 while the negative seat banked to 397. One account, two budgets, no bleed.

## 🔴 The observer saw a transcript and nothing else — no video, no audio

Reported by the observer during the sitting. **The cause is not in this repo.**
At 17:27:06.772Z, one second after segment 1 started:

    [egress] bootstrap failed — debate continues without video:
    Too Many Requests: egress minutes exceeded
      at async f.startRoomCompositeEgress (lib/livekit/egress-service.ts)

**LiveKit's free-tier transcode allowance was spent.** No egress means no RTMP,
which means no Mux stream, which means `mux_playback_id` stays null and the
observer page has nothing to hand `HlsPlayer`. Video and audio both ride that
one composited stream, which is why the observer lost both.

The transcript survived because **Deepgram subscribes to the LiveKit tracks
directly** — an entirely separate path from egress. Words without a picture is
the exact signature of this failure, and it is worth recognising on sight.

### What went right inside the failure

- **The debate ran anyway.** `[egress] bootstrap failed — debate continues
  without video` is the designed behaviour (#144's lesson applied): egress is not
  allowed to take the sitting down with it.
- **#99 is fixed, and it worked in the wild.** The rollback **deleted** the Mux
  stream it had just created rather than completing it. The Mux account still
  holds only the six streams from 1–3 December; nothing was orphaned. This is the
  first time that path has run since the fix.

### The allowance, with the real numbers

LiveKit's **Build (free) tier includes 60 transcode minutes per calendar
month**, they do not roll over, and when they are gone new requests **fail
rather than billing overage** — a hard cap, which is precisely the 429 above.
Room composite egress is what spends them.

December's recordings before this sitting, from the Mux assets:

| created | duration |
|---|---|
| 1 Dec 17:12Z | 12.3 min |
| 2 Dec 03:01Z | 21.8 min |
| 2 Dec 03:34Z | 16.6 min |
| 2 Dec 03:59Z | 0.8 min |
| 2 Dec 19:29Z | 8.1 min |
| 3 Dec 16:11Z | 14.4 min |
| **total** | **≈74 min** |

The 2 December sitting alone spent about 47 minutes. **Two real sittings exhaust
the month**, and this sitting was the third. Nothing was wasted and nothing
leaked — the allowance is simply smaller than one evening of testing.

🔴 **This corrects the runbook.** §5 of `05-UAT-RUNBOOK.md` stated that the
November blocker was **Mux's** allowance and not LiveKit's, and sent the reader
to the Mux dashboard when video fails. Today's evidence says otherwise: LiveKit
threw, Mux was healthy throughout, and LiveKit's documented Build cap is 60
minutes — which December's ≈74 minutes had already passed. **Open the LiveKit
dashboard first when video fails.**
