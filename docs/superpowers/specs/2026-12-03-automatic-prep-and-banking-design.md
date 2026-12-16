# Automatic prep, and Banking Time — design

**Date:** 2026-12-03
**Status:** design, awaiting approval
**Author:** Chris Andrews with Claude
**Follows:** `2026-12-03-between-segment-prep-design.md`, which this amends — see
*Amendments to the prep design* at the end. Read that document first; this one
assumes it.

---

## Intent

Two changes, in this order, to the thing that shipped as PR #160 and #161.

**First, prep stops being something you claim.** Chris, after the sitting:

> "The prep should start automatically when the last section ends. You don't get
> to wait to decide to take the prep — the prep just begins, unless you're out,
> in which case the bonus depletion begins, unless that's out and then the next
> section should begin."

The prep that shipped is a resource with a button on it. In a real
Lincoln-Douglas debate nobody offers you the minutes before you speak and waits
for you to accept — the round moves, and the time between speeches is yours
because it is there. Putting a *Take prep* button in front of it made a
deliberate act out of something that should just happen, and it created a
state — "the gap is open, nobody has claimed it" — that does not exist in the
format being modelled.

**Second, Banking Time.** Half of a speaker's unused segment time joins their
bonus pool. Half rather than all, so debates get shorter, which is intended.
What a banked second is worth is already settled by the previous project: the
bonus pool backs prep once the prep pool is gone, so banked seconds buy
thinking time. Finishing early stops being pure loss.

**Why now:** these are the same mechanism seen twice. The first makes the gap a
thing that happens to the clock; the second makes what happens *in* a segment
change what the gap can hold. Building banking before prep became automatic
would have meant banking seconds you then had to remember to spend.

---

## Goals

1. Under `between_segments = 'prep'`, the gap after every segment runs itself:
   prep begins, rolls into bonus, and the next segment starts, with no press
   required at any point.
2. `I'm ready` survives as the one control a debater has over their own gap.
3. Half of a segment's unused time joins the speaker's bonus pool, recorded on
   the segment row so it is legible afterwards.
4. The pool that can now grow still has an exact invariant, with its own term
   rather than a relaxed equality.
5. A retake cannot mint time.
6. `listening.end_segment` stops being the one RPC that can take a segment out
   of prep for free — the remainder of issue #159.

## Non-goals

- **Changing who owns which prep window.** §2 of the prep design stands: three
  windows each, a cross-examination's prep belongs to the side asking the
  questions, no prep before AC.
- **Changing the pools' sizes.** 240 seconds of prep, 60 of bonus, seven
  segments, 1920 speaking seconds. `lib/debate/segments.ts` is untouched.
- **Prep under `none` or `moderator`.** Unchanged: those settings have no prep
  on any path, and automatic prep does not give them one.
- **A cross-examination drawing on or feeding a pool.** See *Constraints*.
- **Showing banked time as an event.** The bonus pool grows where everyone can
  already see it. No new surface in this round.
- **A moderator who can add time to either pool.** Named by Chris as the eventual
  repair for a pool spent by accident, and the reason automatic prep needs no
  per-window cap. Not built here.
- **Pausing a running prep.** Wanted — see *Known gaps, accepted* — but a
  workstream of its own.
- The observer delay (#151), highlight-to-remember (#154), moderator-less
  debates.

## Anti-goals

Things that would make this a failure even if it technically worked:

- **A gap that stalls.** Automatic prep removes the presses that used to move a
  debate between segments. If the cascade's third branch does not fire, a debate
  with two empty pools sits in a gap with no clock, no prep and no button but
  the moderator's. The whole point is that the round moves.
- **A time printing press.** Banking credits a pool on a path a retake can
  repeat. End early, bank, repeat, end early again mints bonus seconds without
  limit — and bonus seconds now buy prep, so the mint is on both pools at once.
- **Banking on a pause.** `pause_segment` stops a clock without completing a
  segment and stores the whole unused remainder for `resume_segment` to hand
  back. Crediting half of it as well pays the speaker twice, once per pause,
  with no cap.
- **Prep that drains for a seat nobody is in.** Automatic prep starts whether or
  not a person is behind the seat. Accepted, with mitigations — see §1.4 — but
  a five-minute silence nobody can explain is a failure.
- **A second copy of the after-start sequence.** The mic permissions, the expiry
  timer, the transcription bootstrap and the notify already exist twice. A third
  hand-written copy is how the transcription bootstrap went missing under `none`.

---

## Constraints

Carried from the codebase and from the previous project, not negotiable here:

- 🔴 **PostgREST only exposes `public`; this app's data is in `listening`.**
  Every read and write goes through a `getPool()` route handler or a
  `SECURITY DEFINER` RPC. The service-role pool bypasses RLS, so a gate that
  lives only in a policy is not a gate.
- 🔴 **A new Postgres function grants `EXECUTE` to `PUBLIC` by default.** Every
  one needs its own `REVOKE ... FROM PUBLIC` and `FROM anon, authenticated,
  service_role`. *Chris's standing constraint, restated 2026-12-03.*
- 🔴 **`CREATE OR REPLACE` for an existing function, never `DROP`.** A drop takes
  the revokes of `20260617000000` with it and reopens the June 2026 IDOR. This
  rules out changing any existing function's return type or parameter list.
- 🔴 **Migrations go to shared production.** Stop and ask before every apply, and
  name the file after the version the apply assigns. *Chris's standing
  constraint.* The instance is shared with Treasury Tracker, Essentials and
  Transparent Motivations on a small compute size with a daily Disk IO budget,
  so no unfiltered aggregate on a big table.
- 🔴 **Timers are server-authoritative.** Clients render; they never enforce.
- 🔴 **Every path that changes a segment's `end_time` re-arms the segment expiry
  timer**, and every path that ends a prep cancels its force-end.
- 🔴 **A cross-examination has no pool relationship in either direction.** A CX
  carries `speaker_id IS NULL` because the floor is shared.
  `expiryTimestamp` gives it no bonus extension, so it expires at `end_time`
  exactly; `charge_segment_overrun` returns 0 for it, so no overrun is charged;
  `bonus-pools.ts` shows no drain during one. Banking follows the same rule and
  credits nothing. *Chris's call, 2026-12-03.* The reason it is zero rather than
  charged to somebody is that there is no honest answer to *whose*: charging the
  questioner punishes the side driving the examination, charging the respondent
  punishes the side being driven, and splitting it is arbitrary.
- 🔴 **jsdom has no layout engine**, so no test here can see a layout defect.
  `scripts/measure-cockpit/` is the real-browser rig.
- Desktop-only for speaker and moderator surfaces in v1.

**Noted, not fixed here.** The invariant below has a soft spot that predates
this work: `prep_bonus_seconds_used` sits on the segment a prep ran *before*,
but `charge_prep` nulls `prep_speaker_id` on its way out, so whose bonus that
row spent is recoverable only through `LD_SEGMENTS[].prepOwnerRole`. Adding a
term to the invariant does not make it worse, but anyone writing a checker will
meet it.

---

## Approaches

### Part 1 — where the cascade lives

**Chosen: a pure decision module, called from `performSegmentEnd`.**

`performSegmentEnd` (`lib/debate/end-segment-flow.ts`) already holds the
equivalent branch for `between_segments = 'none'`, and it has exactly two
callers — the segments route's `end` action and `expireSegment` — so both the
press and the timer reach it. A pure function decides what the gap should do
and `performSegmentEnd` carries it out, which is the shape
`prep-window.ts`, `abandon-rules.ts`, `advance-slot.ts` and `expiry-time.ts`
all already have: the decision is testable without a database and the effects
sit in one place.

**Rejected: the cascade in SQL, inside `end_segment`.** Attractive because the
gap's next state would be atomic with the segment ending, leaving no window in
which a client reads "between segments, nothing happening". It does not fit.
`end_segment` would have to duplicate `start_segment`'s sequence enforcement or
call a function whose authorisation block would refuse it, and TypeScript would
*still* have to apply the mic permissions, arm the expiry timer, bootstrap the
transcription worker and notify the clients. The SQL would do half the job and
the server would have to notice and finish it — inverting how `none` works
today, for a window measured in milliseconds.

**Rejected: a timer in the expiry registry.** Segments already end through
`performSegmentEnd` whether a person or a timer ended them, so this is the
chosen approach reached from one caller instead of all of them.

### Part 2 — the shape of the banking charge

**Rejected: extend `charge_segment_overrun` to bank in its other branch.** By
far the most attractive on paper. `CREATE OR REPLACE` keeps the ACL, *zero*
call sites change, and every path that already remembers to charge would bank
for free — exactly what CLAUDE.md asks for.

It is wrong, and `pause_segment` is why. Pause calls `charge_segment_overrun`
and then writes the whole unused remainder into `paused_remaining_seconds`,
which `resume_segment` hands back as a fresh `end_time`. Banking inside that
call would credit half the remaining time *and* return all of it, so pause,
resume, pause, resume mints bonus seconds without limit. Fixing it needs a
"this is a completion, not a stop" parameter, and a parameter cannot be added
with `CREATE OR REPLACE` without creating an overload.

**Rejected: one `settle_segment_clock` returning both numbers.** Its selling
point is that a new clock-stopping path can only get it right or wrong once.
The same `pause_segment` fact undercuts it: banking's callers are a *subset* of
charging's, so a merged function has to be told which kind of stop this is, and
a flag parameter is that subset expressed badly. Changing the return type to a
composite also means a `DROP`, which the constraints forbid.

**Chosen: a sibling, `listening.bank_unused_segment_time`.** One column, one
direction, its own guards, called beside `charge_segment_overrun` at the sites
that *complete* a segment and deliberately not at the one that merely stops a
clock. It is the shape `listening.charge_prep` already is — a small sibling
that owns one charge and nothing else — and it leaves the function holding the
live invariant untouched.

Its cost is honest and goes in CLAUDE.md: the standing warning there says a
path that stops a clock without charging breaks the invariant silently. It
becomes two questions — *does this path stop a clock*, and *does it complete a
segment* — and the second is new.

---

# Part 1 — automatic prep

## 1.1 The cascade

Under `between_segments = 'prep'`, the moment a segment completes:

| state of the coming window's owner | what happens |
|---|---|
| prep pool has seconds left | **prep starts**, the clock runs on the prep pool |
| prep pool empty, bonus pool has seconds left | **prep starts**, the clock runs on the bonus pool, in red |
| both pools empty | **the next segment begins**, on its own |

There is no fourth branch and no waiting state. The first two are one act —
`listening.start_prep` already refuses only when *both* pools are empty, and
`prepStanding` already decides which pool the first second comes out of — so
the cascade has two outcomes in code: start a prep, or start a segment.

🔴 **One gap can consume a debater's whole 240 seconds and their whole 60.**
*Chris's call, 2026-12-03, asked explicitly.* `listening.start_prep` sets the
force-end floor at `NOW() + pool + bonus` and there is no per-window share, so a
debater who never presses `I'm ready` spends everything in their first window —
five minutes of silence before CX, and no prep for the rest of the round.

A per-window cap was considered and declined: it adds a fourth state — *your
window's share is spent but your pool is not* — to a rail that currently
explains itself, and the real protection is that a debater who is present
presses the button, with the clock on both their screen and the moderator's.
The repair for a pool spent in error is a **moderator who can add time to either
pool**, which Chris named as eventual work and which is a non-goal here.

Three things this does not change:

- **Segment 1 always needs a human press.** Nothing has happened for the server
  to advance from, and there is no prep before AC.
- **`none` and `moderator` are untouched.** `none` keeps the auto-advance it
  has; `moderator` keeps waiting for the gavel. Neither gains prep.
- **The window's owner is unchanged.** §2 of the prep design decides it, and
  `LD_SEGMENTS[].prepOwnerRole` and the `CASE` in `listening.start_prep` are
  still the two copies of that rule.

## 1.2 `gapPlan` — the decision

A new pure module, `lib/debate/gap-plan.ts`, answering what the gap after a
completed segment should do:

```
gapPlan({ betweenSegments, debateStatus, segments, speakers })
  → { kind: 'prep';  segmentId; speakerId }
  | { kind: 'start'; segmentId }
  | { kind: 'wait' }
```

- `wait` for `between_segments = 'moderator'`, for a debate that is not `live`,
  for a debate whose segments have all completed, and whenever another segment
  is `active` or `paused`.
- `start` for `none` — which is what `advanceToNextSegment` decides inline
  today — and for `prep` when the owner's two pools are both empty.
- `prep` for `prep` when the owner has anything left in either pool.

It reuses `prepWindow` for whose window it is and `advanceToNextSegment`'s
existing guards as its own: never a segment at or below the one that just
ended, never while another segment runs, never when a prep is already running.

🔴 **The debate-status test is part of the decision, not a caller's
afterthought.** `performSegmentEnd` carries a comment explaining why its
existing branch tests `=== 'live'` rather than `!== 'completed'`: a `cancelled`
debate keeps its `upcoming` rows, and `start_segment` sets `status = 'live'`
unconditionally, so an end arriving after `abandon-watch` cancelled the debate
would resurrect it with no egress, no worker and nobody in the room.
`listening.start_prep` refuses on the same reasoning. Both tests move into
`gapPlan` so there is one copy.

## 1.3 Carrying it out

`performSegmentEnd` replaces its `none`-only branch with a call to `gapPlan`,
and acts on the answer:

- `wait` — return, as today.
- `start` — what `advanceToNextSegment` does today, unchanged.
- `prep` — call `startPrep` as the moderator, arm the force-end with
  `schedulePrepForceEnd`, and notify with `'prep-start'`.

Acting as the moderator is what `advanceToNextSegment` and `forceEndPrep`
already do, for the reason given there: the SQL authorises its caller and the
server has no user of its own. `listening.start_prep` accepts the moderator by
design, so no new RPC and no internal non-user path is needed. A debate with no
moderator `user_id` starts no prep and no segment, logs it, and waits for a
press — the same failure mode `advanceToNextSegment` has today.

🔴 **A failure to start the prep is logged, never thrown.** The segment has
already ended; the clients have already been told. The same rule the `none`
auto-advance states applies: a miss costs a press, not a debate, because the
moderator's `Start` is available under every setting.

## 1.4 Prep starts for a seat nobody is in

*Claude's call, 2026-12-03, flagged to Chris and accepted.*

Automatic prep starts whether or not a person is behind the owning seat. Seats
are created with `user_id NULL` (`lib/debate/create.ts`) and claimed later, and
a claimed seat tells you nothing about whether that person is still connected —
only LiveKit presence does, and that is `abandon-watch`'s business, not this
one. So a debater who drops has their pool drain until the cascade's third
branch advances the debate, up to five minutes later.

This is the one new way automatic prep can waste a pool, and it is accepted
because both mitigations already exist: the moderator's `Start` ends a prep and
starts the segment at any moment, and `abandon-watch` cancels a debate whose
room has been empty of speakers and moderator for two minutes.

## 1.5 Pool exhaustion starts the segment

🔴 **This overrides §9 case 3 of the prep design**, which force-ended an
exhausted prep and left the debate waiting for the moderator. It was right when
prep was claimed — the debater had asked for the time and had not said they were
ready, so handing the gap back to the moderator was the conservative answer.
With prep automatic nobody asked for anything, and stopping the clock to wait
for a press is exactly the stall the cascade exists to remove.

`forceEndPrep` in `lib/debate/expiry-registry.ts` therefore calls `startSegment`
rather than `endPrep`. One call, exactly what `I'm ready` does:
`listening.start_segment` charges the prep itself through
`listening.charge_prep`, so nothing is spent for free and the two acts stay one
press-equivalent. Its re-read, its `EXPIRY_MAX_ATTEMPTS` retry budget and its
`shouldRunSegmentExpiry` gate are unchanged.

🔴 **Correctness still does not depend on the timer firing.** It is gated,
in-memory, single-instance and gives up after four attempts. When it does not
fire, the prep clock keeps counting on screen and the moderator presses `Start`,
which charges the prep clamped to the pools exactly as the timer's path would
have. That is a display problem, not an accounting one — the same rule §9 of the
prep design already states.

## 1.6 The after-start sequence, extracted

`advanceToNextSegment` ends with four steps that must follow a server-started
segment: apply the mic permissions, arm the segment expiry timer, bootstrap the
transcription worker, tell the connected clients. Each names itself in its log
line and none aborts the rest, because past the start a failure is no longer a
failure to start.

`forceEndPrep` now starts segments too, so it needs the same four. They become
one exported helper in `end-segment-flow.ts`, called by both. It also cancels
the prep force-end after the start, which the segments route does explicitly
and for a stated reason: a start that failed leaves the prep running, and the
force-end is the only thing that will ever stop it.

🔴 **The segments route's own copy is deliberately left alone.** It does
something these two do not: it bootstraps Mux and the LiveKit egress on first
segment start. Segment 1 is always a human press, so no server-driven path ever
needs that, and folding the route into the helper would drag egress creation
into a function that must never create one.

## 1.7 The controls that disappear

**`Take prep` comes off.** It existed only because prep was claimed.

**`Give prep to <name>` comes off.** It existed to repair the case where the
owning seat was unclaimed or disconnected and so nobody could press `Take prep`.
Automatic prep starts that prep without anybody, which is the repair.

**`I'm ready` survives, unchanged**, as the one control. It is still the owner's
alone, still only while their prep is running, and still one call to
`listening.start_segment`.

**`Start <segment>`, `Repeat <segment>` and `Pause` are unchanged.**

In `lib/debate/advance-slot.ts` this removes the `take_prep` kind, the
`grantPrep` member of `SlotDecision`, `prepBudgetOf` and its gate, and the
`prepStanding` call that built the button's label — the label was the only
reason `advanceSlot` imported it. `prepStanding` and `prepPoolNamed` stay: the
cockpit clock and the observer timeline still call them, which was always the
reason they were one copy.

In `components/debate/cockpit/AdvanceSlot.tsx` it removes the `grantPrep` prop,
the `grant` presser, the `GRANTING` label and the `take_prep` arm of
`requestFor`. The `PRIMARY_TONE` map stays — `SlotAction.spending` was only ever
set by `take_prep`, so every remaining action falls to `'pool'` and the green —
**or** it collapses to one class. *Builder's call;* keeping the map costs
nothing and keeps the red available if a future control ever spends bonus.

## 1.8 The moderator's `Start` still cuts a running prep short

*Chris's call, 2026-12-03, after putting the question explicitly.*

Automatic prep makes the argument stronger rather than weaker. Before, a Start
during prep was an edge case, because most gaps had no prep running. Once prep
starts on its own, **every gap from AC onward has a clock running**, so a Start
that cannot cut prep is a Start that never works at all between segments — the
moderator loses the gavel for six of the seven transitions. That contradicts the
standing rule that auto-advance is a convenience and never the only way forward.

Two things keep it from being theft, and both already hold:

- **Unused prep stays in the pool.** `listening.charge_prep` debits the seconds
  that elapsed and nothing more, so the moderator can stop someone's thinking
  time but cannot spend it.
- **The moderator can see what they are ending.** §5 of the prep design puts
  `Neg prepping 2:40` on the rail in the moderator's view, beside the Start.
  That stays, and it is the whole of the mitigation.

**No confirmation step.** Considered and declined: a second press on a live rail
is a cost paid at every transition to guard against a press that is sometimes
exactly right.

## 1.9 The prep route becomes dead, and is removed

`app/api/debates/[debateId]/prep/route.ts` accepts `start` and `end`. After
§1.7, nothing calls either:

- `start` was `Take prep` and `Give prep`. Both are gone. The server starts prep
  by calling `startPrep` from `lib/debate/transitions.ts` directly, as
  `performSegmentEnd` does for every other transition.
- `end` already had no client caller before this change. `I'm ready` posts
  `start` to the segments route, because ending the prep first would clear
  `prep_speaker_id` and the start that followed would refuse the very person who
  pressed the button. `forceEndPrep` calls `endPrep` directly, and after §1.5 it
  calls `startSegment` instead.

*Claude's call:* delete the route and its test. A route handler that nothing
calls is an authorisation surface nobody is reading, and this one takes a bearer
token and spends somebody's pool. `listening.start_prep` and
`listening.end_prep` stay — they are the gate `startPrep`/`endPrep` go through,
and `end_prep` is still reachable if a later feature needs a standalone stop.

---

# Part 2 — Banking Time

## 2.1 The rule

When a segment completes with time left on its clock, **half of what was left
joins that speaker's bonus pool.**

```
banked = FLOOR(GREATEST(0, end_time - NOW()) / 2)
```

- **Half, not all.** Chris's call: debates get shorter, which is intended.
- **Rounds down.** The house keeps the odd second, which runs the same way.
- **The speaker's own pool.** `debate_segments.speaker_id`, the same seat
  `charge_segment_overrun` debits.
- **A cross-examination banks nothing**, per *Constraints*.
- **Under every `between_segments` setting.** Banking is about segment time, not
  about the gap. What differs is what the seconds buy: under `prep` a banked
  second can become thinking time, under `none` and `moderator` it can only
  become overrun.

## 2.2 The pool grows past 60, and it grows for everything

🔴 **A bonus pool above 60 is real, and it is worth what any bonus second is
worth.** *Chris's call, 2026-12-03.* There is no cap on the pool and no cap on
what a banked second may be spent on — it backs prep under `prep`, and it backs
overrun everywhere.

Chris: *"you can grow a pool above 60 by not using your bonus time and ending
early."* That names two separate mechanisms, and only one of them adds:

- **Ending early adds** — half of the segment's unused time, per §2.1. 🔴 Half,
  never all. This is the only thing in the system that credits a bonus pool.
- **Not using your bonus keeps** — nothing is added for leaving it alone; an
  unspent pool simply is not debited. Unused bonus does not carry, compound, or
  convert, because it never went anywhere.

So a pool reaches 450 by banking 390 across three segments and spending none of
it, not by the 60 earning anything.

The alternative, raised in the builder check and declined, was to let the pool
grow for prep while capping at 60 the *overrun extension* the server allows.
What that was guarding against: `expiryTimestamp` is `end_time + bonus` and is
the only backstop on a segment nobody ends, so an affirmative who banks heavily
across AC, 1AR and 2AR — up to 390 of their 780 speaking seconds — could carry a
450-second pool into 2AR, and the server would not end it until seven and a half
minutes past its clock. `charge_segment_overrun`'s "nothing stopped it" `WARNING`
keys on the same pool and would go quiet with it.

Declined because the pool should mean one thing, and because the risk is largely
self-cancelling: the expiry timer is a backstop for when nobody acts, and the
speaker holding a 450-second pool is by definition the speaker who has been
ending early — the opposite profile from the one that runs seven minutes long.
A speaker finishing on their own, the moderator's End, and the moderator's Start
on the next segment all end a segment before the timer is reached.

🔴 **The consequence is recorded here rather than guarded against**, so that
somebody reading a seven-minute overrun on a 2AR knows to look at
`banked_seconds` before looking for a bug.

## 2.3 `listening.bank_unused_segment_time(p_segment_id uuid) RETURNS integer`

A new `SECURITY DEFINER` function with `SET search_path = ''`, the sibling of
`charge_segment_overrun` and modelled on it line for line.

It returns 0, having changed nothing, unless **all** of these hold — the same
guard set as its sibling, copied rather than re-derived:

- the segment exists (`SELECT ... FOR UPDATE`),
- `status = 'active'`,
- `speaker_id IS NOT NULL`,
- `end_time IS NOT NULL`,
- `paused_remaining_seconds IS NULL`,
- `NOW() < end_time`.

The last is the mirror of the sibling's `NOW() <= end_time`, and the two are
mutually exclusive: a segment is either over its deadline or short of it, so
exactly one of the pair ever returns a non-zero number.

🔴 **`paused_remaining_seconds IS NULL` and `status = 'active'` mean a segment
ended out of a pause banks nothing.** A paused segment has a NULL `end_time`
and holds its remainder in `paused_remaining_seconds`, so banking from there
would need a second arithmetic path for a repair case — the moderator ending a
segment they had stopped — rather than for a speaker deciding they are done.
*Claude's call.* One guard set, copied from the sibling, and no second way to
compute the same number.

It takes its locks **segment first, then speaker**, which is the order
`charge_segment_overrun`, `charge_prep` and every one of their callers uses, so
a bank racing a charge inside one debate cannot deadlock.

It writes both sides itself:

```sql
UPDATE listening.debate_speakers
   SET bonus_time_seconds = COALESCE(bonus_time_seconds, 0) + v_banked
 WHERE id = v_prior.speaker_id;

UPDATE listening.debate_segments
   SET banked_seconds = COALESCE(banked_seconds, 0) + v_banked
 WHERE id = p_segment_id;
```

Accumulating rather than assigning, for the reason the prep counters
accumulate: a counter a retake refunds has to hold the whole of what this take
produced.

🔴 **`REVOKE ALL ... FROM PUBLIC` and `FROM anon, authenticated, service_role`,**
both, as every sibling in this schema carries. A new function grants `EXECUTE`
to `PUBLIC` by default, and a default-privileges grant in this schema hands
`service_role` `EXECUTE` on a newly created function.

## 2.4 The new column

`listening.debate_segments.banked_seconds integer NOT NULL DEFAULT 0` — what
this take of this segment added to its speaker's bonus pool.

Writing it on the row, rather than only crediting the pool, is what makes the
feature legible afterwards and what gives `repeat_segment` something exact to
take back. It is the same argument §7 of the prep design makes for the two prep
counters.

Existing rows backfill to 0 by the default, which is true: nothing has banked.

## 2.5 Call sites — and the one that must not

Called beside `charge_segment_overrun`, at the two places that **complete** a
segment:

| site | charges overrun | banks |
|---|---|---|
| `listening.end_segment` | yes | **yes** |
| `listening.start_segment` — the loop that completes a still-active segment | yes | **yes** |
| `listening.pause_segment` | yes | **no** |
| `listening.repeat_segment` | — (it refunds) | **no — it claws back, see §2.6** |

**Why `start_segment`'s loop banks.** The moderator starting the next segment
stops this one's clock just as surely as ending it does, and that path already
charges for exactly that reason. A speaker gaining bonus seconds because the
moderator cut them off reads oddly, and it is still right: the time was not
used, and the alternative is two different rules for two paths that do the same
thing to the clock — the asymmetry this codebase has been bitten by before.

**Why `pause_segment` does not.** It does not complete a segment. It stores the
whole unused remainder in `paused_remaining_seconds` and `resume_segment` hands
it back as a fresh `end_time`, so crediting half of it as well pays the speaker
twice per pause, without limit. This is the Anti-goal, and it is the reason
banking is a sibling rather than a branch inside `charge_segment_overrun`.

All three existing functions change by `CREATE OR REPLACE`, so no ACL moves and
no `REVOKE` is needed on them. Verify the ACLs after the apply regardless.

## 2.6 What a retake does

`listening.repeat_segment` already refunds `bonus_seconds_used` and zeroes it,
so a discarded take costs nothing. It gains the mirror for banking:

🔴 **It claws back what is still in the pool, never more** — and reduces
`banked_seconds` by what it actually recovered rather than zeroing it:

```sql
-- Before the UPDATE that restarts the take, under the row lock it already holds.
-- v_banked and v_speaker_id come from the same SELECT ... FOR UPDATE that
-- already reads bonus_seconds_used.
v_recovered := 0;
IF COALESCE(v_banked, 0) > 0 AND v_speaker_id IS NOT NULL THEN
  SELECT LEAST(v_banked, GREATEST(COALESCE(bonus_time_seconds, 0), 0))
    INTO v_recovered
  FROM listening.debate_speakers WHERE id = v_speaker_id FOR UPDATE;

  IF v_recovered > 0 THEN
    UPDATE listening.debate_speakers
       SET bonus_time_seconds = COALESCE(bonus_time_seconds, 0) - v_recovered
     WHERE id = v_speaker_id;
  END IF;
END IF;
```

and `banked_seconds = v_banked - v_recovered` joins `bonus_seconds_used = 0` in
the `UPDATE` that restarts the segment.

🔴 **Without a claw-back at all, a retake is a time printing press.** End AC two
minutes early, bank 60; repeat AC, end two minutes early, bank 60 again. The
pool grows without limit, and since the bonus pool backs prep, the mint is on
thinking time too.

🔴 **A plain `GREATEST(0, pool - banked)` breaks the §2.7 equality, and
automatic prep makes that ordinary.** *Found in the builder check, 2026-12-03.*
Banked seconds can leave the pool before the retake — as overrun, or as prep
spill in a gap the debater owns — and a clamped subtraction then silently
forgives the unpayable remainder while `banked_seconds` is zeroed, so the
left-hand side keeps a term the right-hand side has thrown away:

> NC ends 90 seconds early → bank 45, pool 105. NR overruns by 105 → pool 0,
> `bonus_seconds_used(NR) = 105`. Moderator repeats NC → `GREATEST(0, 0 - 45)`
> recovers nothing, `banked_seconds(NC) := 0`. The equality is now
> `0 + 105 + 0 = 60 + 0` — off by 45, permanently, with nothing on any row
> saying so.

With `LEAST`, the same run ends `0 + 105 + 0 = 60 + 45`. ✓ The ordinary run —
bank 45, spend nothing, repeat — recovers all 45 and zeroes the counter:
`60 + 0 + 0 = 60 + 0`. ✓ And a partial — bank 45, spend 30, repeat — recovers
45 from a pool of 75, leaving 30, which is exactly the 60 they started with less
the 30 they spent. ✓

🔴 **The principle this follows is already in the project: a benefit already
taken is not refunded.** §7 of the prep design refuses to refund the prep
counters on a retake because "the thinking happened and the debater had the
benefit of it." Banked seconds that have *already been spent* have the same
property — as prep they bought thinking, as overrun they bought speaking — so
what a retake can take back is the banked time still sitting in the pool, and no
more. The clamp is not a rounding-off of an awkward case; it is the same rule.

*Claude's call.* The three alternatives were: let the pool go negative, which
breaks every reader that floors it at zero and would have `start_prep` refusing
a debater with credit; carry the unpayable remainder in a fourth column and a
fourth term, which is a column and a migration for a case the rule above already
answers; or relax the equality to an inequality, which Chris ruled out and which
would hide exactly the defects §2.7 exists to catch.

🔴 **A retake that is itself ended early banks again, from whatever
`banked_seconds` was left at.** The counter accumulates (`+=`), so the new
take's saving is added to whatever the claw-back could not recover — which is
the number that keeps the equality true.

## 2.7 The invariant

Per debater, after this project:

```
bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used)
    = 60 + SUM(banked_seconds)

prep_time_seconds  + SUM(prep_pool_seconds_used)
    = 240
```

🔴 **The pool that can grow gets its own term on the right-hand side**, rather
than the equality being relaxed to a `≤` or a `≥`. *Chris's requirement,
2026-12-03.* An inequality would hide exactly the defects this is here to catch:
a bank that ran twice, a claw-back that did not, a path that stopped a clock and
charged nothing.

Where each sum is taken over that debater's segments:
`bonus_seconds_used` and `banked_seconds` over segments whose `speaker_id` is
theirs; `prep_bonus_seconds_used` over segments whose `prepOwnerRole` is their
role, per the soft spot noted in *Constraints*.

The prep equality is unchanged: banking never touches the prep pool. A banked
second enters the bonus pool and can leave it as overrun or as prep spill, both
of which the first equality already accounts for.

### 🔴 What the invariant does not catch

*Added 2026-12-03 after an adversarial review of the migration. Chris's call:
document it, do not cap it.*

The paragraph above overstates the equality, and the correction matters because
a reader who trusts it will use the wrong tool. **The invariant is an accounting
check, not a fraud detector.** It proves that every second a debater holds was
either given to them at the start or recorded as banked. It says nothing about
whether the banking *should* have happened.

A moderator pressing Repeat can mint thinking time without bound, and the
equality stays exact at every step:

> AC is 360 seconds. Repeat AC, end it immediately → bank 180, pool 240.
> `0 + 0 + 0 = 60 + 180` ✓
> The debater's next prep window spends all 240 of their prep pool and then
> 180 of bonus → pool 60. `60 + 0 + 180 = 60 + 180` ✓
> Repeat AC again → the claw-back recovers `LEAST(180, 60)` = 60, so pool 0 and
> `banked_seconds(AC)` falls to 120. `0 + 0 + 180 = 60 + 120` ✓
> End AC immediately → bank 180 again. Pool 180, `banked_seconds(AC)` 300.
> `180 + 0 + 180 = 60 + 300` ✓

Each cycle nets that debater **+180 seconds of real thinking time**. Nothing is
wrong with the arithmetic; the cycle is a direct consequence of §2.6's rule that
*a benefit already taken is not refunded*, which is the rule that keeps the
equality exact in the first place. The two cannot both be had.

Why it is accepted rather than fixed:

- **It needs the moderator.** A debater cannot reach it. A moderator who wants
  to hand someone an advantage can already repeat a segment without limit,
  which grants unbounded *speaking* time; this grants unbounded prep. The trust
  boundary is unchanged, only the currency.
- **The fix is a second rule.** Capping a segment's net payout at half its
  allocation would bound it in three lines and would never bind in ordinary
  play. It was offered and declined for now — one rule about what banking pays
  is easier to hold in the head than two, and the condition to revisit is the
  same one §Approaches names for the prep ledger: **if Empowered Listening moves
  toward anything judged — rankings, tournaments, a scoreboard people care
  about — this stops being a quirk and becomes a way to cheat, and the cap
  should be built then.**

Two smaller things in the same family, both left alone:

- **`listening.repeat_segment` has no status guard** (pre-existing). Repeating
  an `upcoming` segment gives it a full active clock, which can then be ended
  early and banked — a payout it did not have before banking existed. The rail
  never targets an upcoming segment with Repeat, so this is route-only and
  moderator-only. *Chris's call, 2026-12-03: documented, not guarded.*
- **`listening.start_segment` IS guarded**, and deliberately: it refuses any
  target that is not `upcoming`, under a row lock. That guard is not symmetry
  with the above — it closes a mint reachable by an ordinary double press and
  by the prep force-end racing a moderator's Start. See §2.5.

## 2.8 What anyone sees

Nothing new is drawn, and two things were checked rather than assumed
(2026-12-03, builder check):

- **`bonus-pools.ts` scales against `poolSeconds`**, which is
  `speaker.bonus_time_seconds` straight off the row, and `remainingSeconds` is
  clamped to `[0, poolSeconds]` rather than to a constant 60. A pool past 60
  renders correctly, and the bar in `BonusPools.tsx` is drawn as a fraction of
  it. Nothing to change.
- **`timer-state.ts` is undisturbed.** The segment's four-state visual keys on
  `remainingMs` and its share of the *allocated* time, not on the bonus pool.
  `prepTimerState(elapsedMs, poolMs, bonusMs)` goes red when `elapsedMs >
  poolMs` — that is, on the pivot out of the prep pool — so a larger `bonusMs`
  makes a prep last longer without changing when it turns red. Correct, and the
  reason the pivot was made the rule rather than "no time left".

`banked_seconds` on the segment row is what makes "she banked 70 seconds and
spent 40 of it thinking" answerable later, which is the reporting §7 of the prep
design describes. Adding it to the snapshot routes is **not** required in this
round: no surface reads it.

---

# Part 3 — the rest of issue #159

`listening.end_segment` is the last RPC that can take a segment out of prep for
free, and it has no status guard at all. Both are folded in here because the
migration is already replacing it for banking.

**A status guard, with idempotency preserved.** `performSegmentEnd` documents
itself as safe to run twice, and it has to be: a client `End` and the expiry
timer can both reach it. So the guard cannot simply raise on anything that is
not `active`:

- `active`, `paused` — proceed as today. The moderator ending a segment they
  paused is a supported path; `advance-slot.ts` renders End for exactly it.
- `completed` — return the row untouched, changing nothing. Today a second end
  rewrites `actual_end` to `NOW()`; a no-op is both idempotent and more
  truthful about when the segment actually ended.
- `upcoming` — **raise.** This is the hole. Ending an upcoming segment today
  marks it `completed`, leaves `prep_started_at`, `prep_speaker_id` and
  `prep_time_end_time` set, and charges nothing — free prep, on a row whose
  stale owner is exactly what `store/debateStore.ts` now says cannot happen.

**`PERFORM listening.charge_prep(p_segment_id)`**, before the status branch
acts, matching `start_segment`. In every reachable state it is a no-op:
`listening.start_prep` refuses while any segment is `active` or `paused`, and
`start_segment` and `repeat_segment` both charge any prep they interrupt, so a
prep running alongside an active segment has no path to exist. It is defence in
depth against the path nobody has thought of, it costs a lock the function
already holds, and `charge_prep` returns immediately when `prep_started_at` is
NULL.

🔴 **`CREATE OR REPLACE`.** `end_segment`'s signature is unchanged, so the ACL
`20261202140746` restored stays put. Do not drop it.

The `COMMENT ON COLUMN listening.debate_segments.prep_speaker_id` that #159 calls
out as false — *"NULL whenever no prep is running"* — becomes true once this
lands, so it stays as written. Confirm it after the apply rather than assuming.

---

## Migrations, and the apply protocol

Three, in this order. 🔴 **Stop and ask Chris before each apply**, and name each
file after the version the apply assigns, never a round number.

1. **`<version>_bank_unused_segment_time.sql`**
   - `ALTER TABLE listening.debate_segments ADD COLUMN banked_seconds integer NOT NULL DEFAULT 0`
   - `COMMENT ON COLUMN` for it
   - `CREATE FUNCTION listening.bank_unused_segment_time(uuid) RETURNS integer` + both `REVOKE`s
   - `CREATE OR REPLACE` `end_segment` — banking, the status guard, `charge_prep` (Part 3)
   - `CREATE OR REPLACE` `start_segment` — banking in the completion loop
   - `CREATE OR REPLACE` `repeat_segment` — the claw-back and the zeroing

   One migration rather than three because the column, the function and the
   claw-back are not independently safe: `end_segment` banking without
   `repeat_segment` clawing back is the printing press, live, between two
   applies.

2. Nothing else needs SQL. Automatic prep is entirely TypeScript — it calls
   `listening.start_prep` and `listening.start_segment` exactly as they are.

Verify after the apply: both new `REVOKE`s took, and the three replaced
functions still carry `{postgres=X/postgres}`.

---

## Known gaps, accepted

> **Closed by #163** (migration `20261216183000_pause_a_running_prep.sql`,
> pending apply). Built as two sibling functions, `pause_prep` and
> `resume_prep`, rather than by widening `pause_segment` / `resume_segment`, so
> segment pause stays exactly as deployed. A paused prep stays `upcoming` with
> `prep_started_at` set and gains `prep_paused_at`; `charge_prep` measures to
> `COALESCE(prep_paused_at, NOW())`, and resume shifts `prep_started_at` and
> `prep_time_end_time` forward by the pause. The text below is the gap as it
> stood.

**The moderator cannot pause a running prep, and should be able to.**
*Chris's call, 2026-12-03: out of this round, but wanted.* §6 of the prep design
justified Pause with "a debater who loses ninety seconds to somebody else's
audio failure should not pay for it out of their own prep." `Pause` acts only on
a running *segment* — `advanceSlot` offers it when a segment is `active` or
`paused` — and now every gap from AC onward has a running prep. So an
interruption during a gap bills to whichever debater owns that window, which is
the exact hole that argument was written to close.

The workaround until it is built: the moderator presses `Start`, which ends the
prep charging only the seconds already elapsed, and then `Pause`, which stops
the segment's clock and debits nobody.

What building it would take, so the next round does not have to re-derive it: a
column holding elapsed-prep-so-far, both `pause_segment` and `resume_segment`
learning to act on an `upcoming` segment with `prep_started_at` set, and
`charge_prep` measuring from a resumed `prep_started_at` rather than the
original. It is a workstream, which is why it is not folded in here.

**The media keeps running through every gap, and the gaps are now longer.**
*Noted in the builder check, 2026-12-03; not fixed here.* During prep the
LiveKit egress is still compositing, Mux is still ingesting and the Deepgram
worker is still subscribed — `performSegmentEnd` revokes the speakers' mics and
tears down nothing short of debate completion. Six automatic gaps of up to five
minutes is roughly twenty-five minutes of egress and transcription over silence,
and `abandon-watch` will not fire because the seats are occupied.

This is not new — a `moderator` gap has always been unbounded with the media
live — but automatic prep makes long gaps systematic rather than occasional. It
is left alone deliberately: §11 of the prep design has observers watching prep,
so stopping the egress would black out the broadcast at exactly the moment it
needs to explain itself, and the transcription worker's segment lookup already
collects nothing while no segment is `active` or `paused`. What this costs is
Mux transcode minutes and Deepgram seconds, which is a budget question rather
than a correctness one, and it belongs with whatever answers the per-gap
duration question rather than with this migration.

## What's left to the builder

- The exact signature and internals of `gapPlan`, following the module shape of
  `prep-window.ts` and `abandon-rules.ts`. Its tests should cover all three
  settings, both empty-pool boundaries, the cancelled-debate case and the
  already-running-segment case.
- Whether `PRIMARY_TONE` in `AdvanceSlot.tsx` collapses to one class or keeps
  its two-entry map once `take_prep` is gone (§1.7).
- Whether `bank_unused_segment_time` raises a `WARNING` for an implausibly large
  bank, the way `charge_segment_overrun` warns on an overrun far past the pool.
  There is no equivalent "something failed to stop this" signal on the banking
  side, so probably not.
- `prep-sql.test.ts` and `pause-sql.test.ts` pin the deployed plpgsql against
  the TypeScript contract. Decide whether banking earns the same treatment; it
  has arithmetic simple enough that it may not.
- The CLAUDE.md edit: the standing invariant block gains the banking term, and
  the "fifth path that stops a clock" warning becomes two questions.
- Running `scripts/measure-cockpit/` if anything in the rail's height changes
  when two buttons come off it. jsdom cannot see it.

## Decisions Chris made in the design conversation

- Prep **starts automatically** when the previous segment ends, under `prep`.
  This reverses *"prep is yours to claim, not a gap that happens to you"* from
  the previous design.
- The cascade is **prep pool → bonus pool in red → the next segment begins**,
  with no waiting state.
- **`Take prep` and `Give prep to <name>` both disappear.** `I'm ready` survives
  as the one control.
- **The moderator's `Start` still cuts a running prep short**, with no
  confirmation step.
- **A cross-examination banks nothing**, and cannot go over: it has no pool
  relationship in either direction.
- **Half, rounding down.**
- Banking is a **sibling function**, not a branch inside `charge_segment_overrun`.
- **The growing pool gets its own term in the invariant**, not a relaxed
  equality.
- `repeat_segment` **claws banked time back**.
- The `end_segment` half of #159 is **folded into the banking migration**.
- **One gap may consume a debater's whole prep pool and their whole bonus pool.**
  No per-window cap; the eventual repair is a moderator who can add time back.
- **The bonus pool grows past 60 and is worth the same per second for
  everything**, prep and overrun alike — no cap on the pool and none on the
  overrun extension it buys.
- **Pausing a running prep is wanted, and is not in this round.**

## Amendments to the prep design

`2026-12-03-between-segment-prep-design.md` is amended as follows. Each is
recorded there in place, with a pointer back to this document, so a later reader
meets the amendment rather than the superseded ruling.

| § | was | is |
|---|---|---|
| §5 | `Take prep` offered to the window's owner | removed — prep starts automatically |
| §5 | `Give prep to <speaker>` for the moderator | removed — automatic prep is the repair it existed for |
| §5 | "A debater who wants no prep waits for the moderator's Start" | superseded — `I'm ready` is available throughout every gap, which is the alternative §5 declined |
| §5 | the rail sketch showing `Take prep 4:00` | the owner's view shows the running clock and `I'm ready` |
| §9 | three ways to end a prep; case 3 force-ends and waits for the moderator | case 3 force-ends **and starts the segment** |
| Decisions | "Prep is **yours to claim**, not a gap that happens to you" | reversed: the gap happens to you, and `I'm ready` is how you end it early |

Unchanged and still binding: §2 (who owns which window), §3 (the pools), §4 (the
red treatment), §6 (Pause), §7 (the prep counters and what a retake does), §8
(extended here, not replaced), §10 (authority), §11 (observers).
