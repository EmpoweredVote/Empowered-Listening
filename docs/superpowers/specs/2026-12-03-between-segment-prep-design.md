# Between-segment prep — design

**Date:** 2026-12-03
**Status:** design, awaiting approval
**Author:** Chris Andrews with Claude
**Follows:** `2026-12-02-cockpit-controls-design.md` (the rail became the control surface)

> 🔴 **Amended 2026-12-03 by `2026-12-03-automatic-prep-and-banking-design.md`.**
> Prep is no longer claimed: it starts automatically when the previous segment
> ends. *Take prep* and *Give prep to \<name\>* are gone, `I'm ready` survives as
> the one control, and an exhausted prep now starts the next segment rather than
> waiting for the moderator. The amended passages are §5, §9 and the decisions
> list, each marked in place. Everything else here still binds.

---

## Intent

In a real Lincoln-Douglas debate, the minutes before you speak are yours. You
stop the room, gather your thoughts, and start when you're ready. Chris, who
debated LD, named this directly: *"the minutes between before you spoke and
gathered your thoughts were very helpful."*

Empowered Listening has no such thing. Prep exists in the database and in the
cockpit, but it can only be taken **while someone is already speaking** —
`listening.start_prep_time` refuses any segment that is not `active`, and what
it does is pause a live speech. Between segments there is simply a gap of
unbounded, invisible length while the moderator decides when to press Start.

This project makes the gap between segments a deliberate thing, chosen when the
debate is created, and makes prep a resource the debater spends.

**Why now:** the 2026-12-02 sitting put the controls that advance a debate onto
the segment rail. The rail is now the place where the debate's state is read and
changed, which means there is somewhere for a between-segment control to live.
Before that work it would have gone into a tab.

---

## Goals

1. A debater can claim prep time before their own turn, see it counting, and end
   it when they are ready.
2. Prep is a real budget: it depletes, it is visible, and running out has a
   consequence the debater can see coming.
3. The gap between segments is a property of the debate, chosen at creation:
   none, the moderator's call, or prep.
4. A debate can be halted for reasons that are nobody's fault without anyone
   paying for it.
5. Prep accounting becomes exact. Today it is wrong in two directions
   (see *Constraints*), and this design makes prep currency, so approximate is
   no longer survivable.

## Non-goals

- **Banking Time.** Half of unused segment time joining your bonus pool is the
  next project. It is closely related — banking feeds the bonus pool, and after
  this project the bonus pool also backs prep, so banked time buys thinking
  time — but it is not built here. *Built 2026-12-03 in
  `2026-12-03-automatic-prep-and-banking-design.md`.*
- **Moderator-less debates.** The third of Chris's three creation options, and
  the deepest: `start_segment` and `repeat_segment` hard-require
  `role = 'moderator'` in SQL, the creator always takes a moderator seat, and
  `abandon-watch` counts the moderator's presence when deciding a room is empty.
  Separate project, after this one.
- The observer delay (#151), highlight-to-remember (#154), fallacy tagging.
- Changing the LD schedule in `lib/debate/segments.ts`. Seven segments, 1920
  speaking seconds, 4 minutes of prep, 60 seconds of bonus. All unchanged.

## Anti-goals

Things that would make this a failure even if it technically worked:

- **A prep clock that can run forever.** Prep no longer has a natural end — it
  stops when the debater says so, or when both their pools are empty. If nothing
  enforces the second case, a forgotten prep clock runs until someone notices.
- **A retake that refunds prep.** `repeat_segment` hands back
  `bonus_seconds_used` when a take is discarded. If prep's spill is written into
  that same counter, repeating a segment returns bonus seconds the debater
  genuinely spent thinking. This is the one defect in the chosen approach that
  is invisible until a sitting, and it gives people free time.
- **A rail box that looks idle while a clock is running.** The chosen approach
  makes `upcoming` stop meaning "nothing is happening here". Around a dozen
  files read that status or prep state. Each needs a decision; the ones that get
  it wrong fail silently.
- **Prep before the Affirmative Constructive.** The debate has not started.
- **Granting client `EXECUTE` on any `listening` RPC.** See *Constraints*.

---

## Constraints

Carried from the codebase, not negotiable here:

- 🔴 **PostgREST only exposes `public`; this app's data is in `listening`.**
  Every read and write goes through a `getPool()` route handler or a
  `SECURITY DEFINER` RPC. **The service-role pool bypasses RLS, so a gate that
  lives only in a policy is not a gate** — authorisation goes in the SQL.
- 🔴 **Client `EXECUTE` on the `listening` RPCs is revoked on purpose**
  (migration `20260617000000`, after a June 2026 IDOR audit). New RPCs are
  invoked server-side only and are never granted to `anon` or `authenticated`.
  Changing an existing function uses `CREATE OR REPLACE`, never `DROP` —
  a drop re-grants `EXECUTE` to `PUBLIC` and reopens the audit finding.
- 🔴 **Migrations are named after the version the apply assigns**, not a round
  number.
- 🔴 **Timers are server-authoritative.** Clients render; they never enforce.
  Under 200ms variance across connected clients, and the four-state visual must
  look identical on every surface.
- 🔴 **Every path that changes a segment's `end_time` must re-arm the server
  expiry timer** (`lib/debate/expiry-registry.ts`). Miss one and a segment
  either never expires or expires on a deadline that no longer applies —
  neither visible until a sitting.
- 🔴 **jsdom has no layout engine**, so no test in this repo can see a layout
  defect. `scripts/measure-cockpit/` is the real-browser rig; run it before
  claiming any header change is safe, and rebuild first.
- Desktop-only for speaker and moderator surfaces in v1.
- The access token lives in page memory only.

**Two existing defects this project must repair**, because the design depends on
prep being counted correctly:

1. **Stopping prep early charges nothing.** `end_prep_time` contains
   `-- Early stop — conservative: track 0 to avoid over-decrement` and debits
   zero. The 4-minute pool has therefore never depleted on an early stop.
2. **Letting prep run to its natural end debits a meaningless number.** The
   other branch computes
   `prep_time_end_time - NOW() + paused_remaining_seconds`, which mixes in how
   much *speech* time was left in the paused segment. It is not prep usage by
   any reading.

Nobody has noticed because the prep pool has never mattered. This design makes
it currency with a visible consequence, so both are fixed here: **record when
prep started and charge the elapsed seconds.**

---

## Approaches

The fork is where a prep clock lives when no segment is running. Today prep
hangs on the `active` segment it pauses; between segments the previous is
`completed` and the next is `upcoming`, so there is nothing to hang it on.

Both approaches produce the same debate experience — same screen, same rules,
same red treatment, same setting, same accounting fix, same new server timer.
The difference is whether a prep take leaves a record or only a smaller number.

### A — on the next segment's row *(chosen)*

The upcoming segment carries the prep: who owns it, when it started. "Prep is
running" becomes `status = 'upcoming'` plus a start timestamp. The segment
begins for real when prep ends.

- Reuses columns that exist, and the rail already reads segments, so the clock
  appears where the debate already is.
- The prep is attached to the thing it is prep *for*, which is how a person
  thinks about it.
- There is always exactly one upcoming segment to hang it on, and never a prep
  before AC with nowhere to live.
- **Cost:** `upcoming` stops meaning "nothing is happening". Around a dozen
  files read that status or prep state; each needs a decision.
- **Cost:** needs its own counters, kept apart from the overrun counter, or a
  retake refunds prep (see *Anti-goals*).

### B — a prep ledger table

`listening.debate_prep`, one row per take: debate, the segment it preceded,
speaker, `started_at`, `ended_at`, seconds drawn from pool and from bonus, and
why it ended. Prep is running when a row has no `ended_at`.

- Every second is auditable afterwards, per take rather than per segment: *"she
  prepped twice before NR — 40 seconds, then 15"*, which A reports as 55.
- Exact wall-clock times, so prep lines up against the recording.
- A retake cannot corrupt it, because prep was never written into a counter that
  means something else.
- **Cost:** a table, two RPCs, and both snapshot routes ship an extra object so
  the client knows prep is running. More machinery than a feature whose daily
  job is showing a clock.

### Why A

Nothing described so far needs per-take history. What a debater or an audience
would eventually be shown — *"ended early three times, banked 70 seconds, spent
40 of it thinking"* — A answers, provided the counters go on the segment row.

The asymmetry was named and accepted: **B is cheap now and expensive later.**
Adding the ledger in six months is the same work plus a hole where every earlier
debate has no record. A's exact timestamps are what B would be built from.

The condition to revisit: if Empowered Listening moves toward anything judged —
rankings, tournaments, a scoreboard people care about — per-take history stops
being reporting and becomes evidence, and B should be built then.

---

## The design

### 1. One setting, three answers

Chris's original "no downtime between segments" and this prep are the same
setting, not two toggles — three answers to one question, and no two can be on
at once.

On the create-debate form:

```
Between segments

  ( ) No downtime — the next segment starts the moment the last one ends
  ( ) Moderator's call — the gap is as long as the moderator takes      [today]
  (•) Prep time — the next speaker may claim prep from their own pool
```

Stored as `listening.debates.between_segments text NOT NULL DEFAULT 'prep'`
with `CHECK (between_segments IN ('none','moderator','prep'))`.

**Default is `prep`** — Chris's call, 2026-12-03. This is a tool for practising
Lincoln-Douglas debate, and in Lincoln-Douglas you get prep. A moderator who
never reads the form should get the real thing, not the thing that was easiest
to build first.

🔴 **`none` and `moderator` have no prep at all.** Chris's call, 2026-12-03.
*Take prep* is offered only under `prep`, and mid-speech prep is removed for
everyone, so a debate on either of the other two settings has no prep on any
path and each debater's 4-minute pool sits unused. This is the answer, not an
oversight: the setting *is* the question "what happens between segments", and
"nothing" is a legitimate answer to it. It keeps the three choices genuinely
distinct, and it means choosing **Moderator's call** is a choice to run without
thinking time. A reader who finds `prep_time_seconds` untouched on a finished
debate should look at `between_segments` before looking for a bug.

🔴 **The column default and the backfill are different values.** New debates
default to `prep`; **every row that exists when the migration runs is backfilled
to `moderator`**, because that is what those debates actually ran under. A
completed debate must not retroactively claim a setting it never had — its
segments carry no prep counters, and a reader that trusts the column would
report prep windows nobody was offered. *Claude's call.*

**`none` is the riskiest third of this project and is called out here
deliberately.** Segments already expire server-side — one timer per active
segment in `expiry-registry.ts`, re-armed at boot because a deploy drops them
all. Today that timer *ends* a segment. Under `none` it must also *start* the
next one, which means the server begins running the debate on its own and a
debate can advance while nobody is watching it. `start_segment` also requires a
moderator's user id, so the server's auto-advance needs an internal path that is
not a user. Under `none` the transition is immediate — no count-in. *Claude's
call;* a count-in is a kinder option and can be added later without rework.

🔴 **Auto-advance is a convenience, never the only way forward.** *Claude's
call.* The moderator's `Start <segment>` stays available under every setting,
including `none`. This matters because the expiry registry is weaker than it
looks: `shouldRunSegmentExpiry` is production-only unless `SEGMENT_EXPIRY=1`,
the timers live in one process's memory, `expireSegment` gives up after four
attempts, and `rescheduleActiveSegments` re-arms only `active` rows — so a
debate sitting *between* segments has nothing to re-arm after a deploy. Rather
than build boot recovery for a state that recovers itself, the rule is that a
missed auto-advance costs a press, not a debate. **Segment 1 always needs a
human press** under every setting: nothing has happened yet for the server to
advance from.

### 2. Who may take prep, and when

Prep belongs to whoever **drives** the coming segment, which for a
cross-examination is the side asking the questions, not the side that spoke
last. Chris: *"The first CX is Neg, the second CX is for affirm — they are the
ones driving questions."*

| before | who takes prep |
|---|---|
| 1 · AC | — *the debate has not started* |
| 2 · CX *(Neg asks)* | Negative |
| 3 · NC | Negative |
| 4 · CX *(Aff asks)* | Affirmative |
| 5 · 1AR | Affirmative |
| 6 · NR | Negative |
| 7 · 2AR | Affirmative |

Three windows each. Each side gets one back-to-back pair — Negative before 2 and
3, Affirmative before 4 and 5 — so neither is punished for driving a
cross-examination. Dropping the AC window is what makes it symmetric.

Only the owner's side may take prep before a given segment. The other side waits.

### 3. The pools

- Each debater has **one 4-minute prep pool**
  (`debate_speakers.prep_time_seconds`, default 240), **shared across all three
  of their windows.** It is not four minutes per window. Spend it all before NC
  and there is none left before 2AR.
- When the prep pool reaches zero **the clock does not stop and does not ask.**
  It rolls straight through into that debater's **60-second bonus pool**
  (`debate_speakers.bonus_time_seconds`).
- The bonus pool therefore now has two jobs: it was the cushion that let a
  speaker run past their allotted time, and it is now also reserve prep. Spend it
  thinking and you cannot run long later. That trade is the point.

### 4. The red treatment

The moment prep crosses from the prep pool into the bonus pool, the page shows
what it already shows a speaker who is over time: **the whole frame turns red and
pulses, and the clock goes red with it.** Same signal, same meaning — *this is
costing you.*

🔴 **This cannot be done by widening the expired rule.** `segmentTimerState`
deliberately reads a prep-paused segment as `normal`, with a comment explaining
why: during prep the segment's deadline is already behind us, so reading "no
time left" there would paint the frame red through *every* prep. A second,
separate reason to go red is required — "prep is spending bonus" — and it must
not fire during ordinary prep.

The visual to match is the one `CockpitShell` already renders for `expired`: a
4px red frame (`border-red-500`) plus the `motion-safe:animate-pulse` overlay,
which does not exist at all for anyone who asked for reduced motion. The clock
itself takes `text-red-400`.

The exact shape of the rule is left to the builder, subject to the repo's
standing principle that there is **one copy of the rule** — whatever computes
"how urgent is this page" stays a single function that every surface calls.

**Everyone's screen goes red, not just the spender's.** *Claude's call.*
`segmentTimerState` is a pure function of the segment and takes no viewer, and
CLAUDE.md requires that the four-state visual "look identical on every surface".
Making this one state viewer-dependent would mean the same page means different
things to different people, and would push a viewer argument through every call
site. It is also true to the event: a prep that has started eating bonus time is
a fact about the debate, the same way a speaker running over is. The *clock*
already says whose prep it is.

Known gap, **not fixed here**: the observer page does not use this function at
all. `SegmentTimeline.tsx` computes its own progress and has no four-state
treatment, so CLAUDE.md's "every surface" is already untrue today. Closing that
belongs with the observer delay (#151), which rebuilds that surface anyway.

### 5. The controls

On the rail, between segments, in the advance slot built by the previous
project:

*Amended 2026-12-03: `Take prep` is gone, because the prep is already running
the moment the gap opens. The owner's view carries the clock and the one
control; the moderator's is unchanged.*

```
negative's view
[AC ✓] [CX ✓] [NC ●] [CX] [1AR] [NR] [2AR]     Prep · you  2:40     I'm ready

moderator's view
[AC ✓] [CX ✓] [NC ●] [CX] [1AR] [NR] [2AR]     Neg prepping  2:40   Start CX
```

🔴 **The prep pool and the bonus pool are two distinct pools, and no surface
ever shows them as one number.** *Chris's call, 2026-12-03*, overriding an
earlier amendment of mine that had merged them into a single `5:00`. "If you
go through your prep pool, it pivots to your bonus pool, but they shouldn't be
combined visually." The clock counts the prep pool down to zero, **pivots**,
and counts the bonus pool down in red: `4:00 → 0:00`, then `1:00 → 0:00`. A
single `5:00` hides the moment one pool becomes the other — which is precisely
what the red treatment exists to announce — and the two are not the same
currency: the prep pool is this debate's thinking time, the bonus pool is the
cushion that lets you run long later.

The one argument from that amendment which survives: **the label must never
read `0:00` on a button whose press would work.** The pivot handles it. A
debater whose pool is spent but whose bonus remains is already *on* the bonus
pool before the press, so the button reads `Take prep 0:18` in the bonus tone,
not `0:00`. The button therefore shows what a press would start spending, and
the clock it hands over to opens on that same number — one rule,
`prepStanding` in `lib/debate/prep-charge.ts`, called by the rail, the cockpit
clock and the observer timeline, because three surfaces showing it is three
chances to disagree.

The *gate* is unchanged and is still the sum: offer the control only when
`prep_time_seconds + bonus_time_seconds > 0`, which is exactly what
`listening.start_prep` refuses on. A guard stricter or looser than the server's
own refusal reintroduces a bug already fixed — its message matches none of the
prep route's 409 patterns, so the press comes back 500 and the raw server text
lands in the red line under the rail, in a live debate.

- ~~**Take prep**~~ — **removed, 2026-12-03.** It was offered to the owner of
  the coming window, showed what was left of the pool the press would spend, and
  was toned red when that pool was the bonus one. Prep now starts on its own, so
  there is nothing to claim. The pivot it announced is still announced — by the
  clock, which opens on the same number the button used to show, in the same
  tone. `prepStanding` survives as the one copy of that rule because the cockpit
  clock and the observer timeline still call it.
- **I'm ready** — ends prep **and starts the segment.** One press, not two. This
  mirrors *I'm finished*, which ends a speaker's own turn: *I'm finished* ends
  your turn, *I'm ready* begins it. Unused prep stays in the pool.
- **Start \<segment\>** — the moderator's, unchanged, available throughout. The
  moderator keeps the gavel: pressing it while prep runs ends the prep and starts
  the segment, and unused prep returns to the pool.
- **Pause** — moderator-only, new, sits beside `Repeat <segment>` in the quiet
  secondary stack. That stack has room because `End prep` leaves it when
  mid-speech prep is removed.
- ~~**Give prep to \<speaker\>**~~ — **removed, 2026-12-03.** It existed for one
  real case: speaker seats are created with `user_id NULL`
  (`lib/debate/create.ts`) and claimed later, so an unclaimed or disconnected
  seat meant nobody on any screen could start that prep. Automatic prep starts
  it without anybody, which *is* that repair, so the affordance has nothing left
  to do. §10's grant of authority to the moderator stands and is still what the
  server uses — `performSegmentEnd` starts each prep as the moderator, exactly
  as `advanceToNextSegment` and `forceEndPrep` already act.

~~**A debater who wants no prep waits for the moderator's Start.**~~
**Superseded, 2026-12-03.** The original ruling: `I'm ready` exists only while
that debater's prep is running, so skipping prep left the debate where it was —
the moderator pressed Start. The rejected alternative was offering `I'm ready`
whenever the debate is between segments, because it "would let a debater begin
their own turn while the moderator is still dealing with something, and the
moderator has no way to hold them — `Pause` only acts on a running segment."

🔴 **Automatic prep enacts that alternative.** The rule itself does not change —
`I'm ready` is still only the end of a running prep — but under `prep` every gap
from AC onward now *has* a running prep, so the control is available throughout
every gap, and a debater who wants none presses it immediately. The consequence
the original ruling declined is therefore live.

Accepted rather than re-litigated, for two reasons. It is what the format does:
a debater saying they are ready is the round moving, not a debater jumping the
gun. And the moderator's hold is one beat late rather than absent — `I'm ready`
starts the segment, `Pause` acts on a running segment, so the moderator stops it
on the next press and nobody is charged for the gap between.

### 6. Pause, and the removal of mid-speech prep

Mid-speech prep is **removed**. `start_prep_time` stops accepting an `active`
segment, and the prep buttons on the bonus-pools row come off.

This matters more than it looks, because mid-speech prep is currently the only
way anyone can stop a live clock. Removing it without a replacement would leave
a barking dog or a dead microphone with no answer. So the two jobs are split:

- **Prep** is thinking time. It is yours, it happens before your turn, and it
  costs you.
- **Pause** is for interruptions. Moderator-only, available while a segment is
  running, it stops the clock and **debits nobody**. The gavel reopens it.

A debater who loses ninety seconds to somebody else's audio failure no longer
pays for it out of their own prep. That is the whole reason for the split.

Pause needs its own RPC pair. Resume must re-arm the segment expiry timer, under
the standing rule above.

**Pause stops three things, not one.** The clock is the obvious one and the
least sufficient. During a pause the LiveKit room, the Mux stream and the
Deepgram worker all keep running, and the transcription worker attributes what
it hears to the segment that is `active` **or `paused`**
(`WHERE debate_id = $1 AND status IN ('active', 'paused')` in
`lib/transcription/deepgram-connection.ts`). So a moderator who pauses *because
someone's household became audible* would, as a naive implementation, keep
broadcasting it and keep writing it into a transcript observers read live.

1. **The clock stops.** Nobody is debited. The segment expiry timer is cancelled
   and re-armed on resume.
2. **The debaters are muted.** Pause revokes both speakers' publish permission;
   resume restores whatever `applySegmentMicPermissions` says for that segment.
   **The moderator keeps their mic**, so a pause is not silence — the person who
   should be explaining still can. Moderators publish by design
   (`lib/livekit/tokens.ts`: *"with canPublish false they could not be heard in
   their own room at all"*), and their mic is deliberately not on the segment
   schedule.
3. **Transcript attribution stops.** A paused segment collects nothing. What is
   said while the debate is stopped is not part of the debate. This narrows the
   worker's segment lookup, which today accepts `paused` precisely so that
   mid-speech prep kept transcribing — a reason that disappears with mid-speech
   prep.

**A pause is unbounded.** No cap and no auto-resume: a dead microphone takes as
long as it takes. The existing backstop still applies — if everyone leaves,
`abandon-watch` ends the debate after two minutes of an empty room. The page
must make a paused debate impossible to overlook; nothing else stops a moderator
forgetting one while the egress bills.

⚠️ **A stale comment the builder will meet.** `lib/debate/mic-control.ts` says
*"Moderator always canPublish = false (per mintToken grant). We do not touch
moderator permissions."* The first clause is wrong and `lib/livekit/tokens.ts`
is right; only the second clause is true. Correct the comment in passing rather
than designing around it.

### 7. The counters, and what a retake does

Two new columns on `listening.debate_segments`, both `NOT NULL DEFAULT 0`,
recording prep taken **before** that segment:

- `prep_pool_seconds_used` — seconds drawn from the 4-minute prep pool
- `prep_bonus_seconds_used` — seconds drawn from the 60-second bonus pool

🔴 **These are deliberately separate from `bonus_seconds_used`**, which means
"overrun charged during this take of this segment". `repeat_segment` refunds
`bonus_seconds_used` so that a discarded take costs nothing. **A retake must not
refund prep** — the thinking happened, and the debater had the benefit of it. So
a repeat touches `bonus_seconds_used` only and leaves both prep counters alone.

Prep is not offered before a retake in v1: a repeat is started directly by the
moderator. The counters accumulate (`+=`) rather than assign, so allowing it
later needs no schema change.

Writing the seconds onto the segment row, and not only subtracting them from the
debater's totals, is what makes the feature legible afterwards. Without it, prep
dissolves into *"her pool is at 2:10"* and there is no way to say where the rest
went.

### 8. Invariants

Today's invariant is `bonus_time_seconds + SUM(bonus_seconds_used) = 60`. After
this project, per debater:

```
bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used) = 60
prep_time_seconds  + SUM(prep_pool_seconds_used)                            = 240
```

Anything that stops a clock must charge through the function that owns the
charge, the way `end_segment`, `start_segment` and `start_prep_time` all charge
through `listening.charge_segment_overrun` today. A fourth path that stops a
clock without charging breaks the invariant silently.

### 9. Ending prep

Three ways, and exactly three:

1. **The owner presses *I'm ready*.** Elapsed prep is charged, unused stays in
   the pool, and the segment starts.
2. **The moderator presses *Start*.** Elapsed prep is charged, unused stays in
   the pool, and the segment starts.
3. **Both pools reach zero.** The server force-ends the prep **and starts the
   segment.** *Amended 2026-12-03 — see
   `2026-12-03-automatic-prep-and-banking-design.md` §1.5.*

   🔴 The original ruling was the opposite: the segment did **not** auto-start,
   because "the debater never said they were ready", so the debate returned to
   waiting for the moderator. That was right while prep was claimed — the
   debater had asked for the time, and handing the gap back to the gavel was the
   conservative answer to a resource they had spent deliberately. With prep
   automatic nobody asked for anything, and stopping the clock to wait for a
   press is exactly the stall the cascade exists to remove.

   In code this makes `forceEndPrep` call `startSegment` rather than `endPrep` —
   one call, exactly what `I'm ready` does, and `listening.start_segment` charges
   the prep itself through `listening.charge_prep`, so nothing is spent for free.

Case 3 is why `expiry-registry.ts` gains a prep timer: armed at
`prep_started_at + (prep pool remaining + bonus pool remaining)`, cancelled when
prep ends by either of the other two routes, and **re-armed at boot** alongside
the segment timers, because a deploy drops them all. It is gated by
`SEGMENT_EXPIRY` like its neighbours, and for the same reason: a local checkout
against the shared instance would otherwise end prep in somebody's real debate.

🔴 **Correctness must not depend on that timer firing.** *Claude's call.* The
timer is gated, in-memory, single-instance, and gives up after four attempts, so
there are ordinary conditions under which it does not fire — a dev box, a deploy
mid-prep, a moderator who presses Start twenty minutes later. Therefore **the
charge is computed and clamped at the moment prep ends, by whichever path ends
it**: elapsed seconds since `prep_started_at`, taken from the prep pool first
and the bonus pool after, each clamped with `LEAST` to what is actually there,
the way `charge_segment_overrun` already clamps. Overspend beyond both pools is
forgiven rather than recorded, which is what keeps §8's invariants true as
equalities rather than inequalities.

What the timer buys is timeliness, not truth: without it a forgotten prep clock
keeps counting on screen until someone acts. That is the Anti-goal it answers,
and it is a display problem, not an accounting one.

### 10. Authority

Following the shape the existing prep functions already have: **the moderator or
the owning speaker** may start and end a between-segment prep. Matched on
`debate_speakers.id` for the seat, never `user_id`, because one account can hold
two seats in a test debate. A NULL caller matches nothing and is refused, which
is deliberate rather than incidental.

Starting the segment from *I'm ready* requires widening `start_segment`, which
today hard-requires `role = 'moderator'`. It widens to **the owner of the prep
that is currently running for that segment** — not to any speaker, and not
unconditionally. This is the same kind of widening #136 did for `end_segment`,
and the moderator clause is kept intact so that widening the rule cannot narrow
it.

### 11. Observers

Observers see prep. The observer snapshot already carries `prep_time_end_time`,
and a broadcast that goes silent for ninety seconds with no explanation is worse
than one that says *"Negative is taking prep — 1:20"*. The observer's delay
(#151) is unaffected and still unbuilt.

---

## What's left to the builder

- The exact shape of the "page is red" rule, subject to one copy of it existing.
- Where prep state is surfaced in the snapshot routes and the store, and how
  `upcoming` is disambiguated for each of the roughly dozen readers of that
  status. The rail, `advance-slot.ts`, `cockpit-focus.ts`, `segment-rail.ts`,
  `timer-state.ts`, `transitions.ts`, `debateStore.ts`, `SegmentTimeline.tsx`
  and both snapshot routes are the known set; the build should confirm it rather
  than trust this list.
- RPC names and signatures, following the existing `listening.*` conventions.
- The internal, non-user path by which the server starts a segment under
  `between_segments = 'none'`.
- Copy for the create-debate form beyond the three labels above.
- Whether the prep clock takes the big readout in the header the way the
  existing prep clock does. It should; the builder should confirm it reads well
  when no segment is running at all.

## Decisions Chris made in the design conversation

Recorded here so a later reader does not have to reconstruct them from the
prose, and so that a deviation from any of them is visible as a deviation:

- ~~Prep is **yours to claim**, not a gap that happens to you.~~ **Reversed
  2026-12-03**, the same day, after the first sitting under this design: the gap
  *does* happen to you, prep starts on its own when the previous segment ends,
  and `I'm ready` is how you end it early. See
  `2026-12-03-automatic-prep-and-banking-design.md`.
- When your prep pool empties, the clock **rolls straight through** into your
  bonus pool rather than stopping to ask — with the red treatment, so the cost
  is never silent.
- **No prep before AC.** The debate has not started.
- A cross-examination's prep belongs to **the side asking the questions**.
- Prep and the emergency pause are **split**, so nobody pays out of their own
  prep for somebody else's dead microphone.
- **One setting with three answers**, not separate toggles.
- Approach **A**, with the two counters on the segment row.
- One prep pool per debater, **shared across their three windows**.
- The setting **defaults to `prep`**.
- **Pause mutes the debaters** — the moderator keeps their mic.
- **No prep under `none` or `moderator`.** The setting is the whole question.
