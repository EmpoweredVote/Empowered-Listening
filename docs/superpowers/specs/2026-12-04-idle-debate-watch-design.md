# A debate nobody is running should not run all night — design

**Date:** 2026-12-04
**Status:** design, awaiting approval
**Author:** Chris Andrews with Claude

---

## Intent

Twice — in April and in November 2026 — a debate was left running and burned
through a month's media budget. Chris, 2026-12-04, on what the worry actually
is: *"What I'm worried about is giving moderator privileges to someone who
doesn't know the site but knows how to moderate debates — like from the Braver
Angels — and them accidentally leaving a debate running and using up all of our
tokens for the month. That happened twice for me... and it's pretty
exhausting."*

That is the problem. Not an unreliable sweep, not a missing cron: an
experienced debate moderator who does not know this software, handed the
moderator seat, walking away from a tab.

### What is already closed

**November is fixed.** That incident was a debate left `live` for six and a
half hours, and `lib/debate/abandon-watch.ts` was written for it: if the
LiveKit room has been empty of speakers and the moderator for two minutes, the
debate is cancelled and `teardownDebateMedia` releases the egress, the Mux
stream and the Deepgram worker. A closed laptop, a crashed tab, a lost
connection — all of those empty the room.

`lib/debate/egress-sweep-watch.ts` (merged 2026-12-04) adds a five-minute
backstop for an egress that outlives its debate by any route, and PR #166
bounded every external call in the teardown so the release itself cannot hang.

### What is still open, and it is exactly the described case

A debate is held alive by **one signal only: somebody holding a LiveKit seat.**
Nothing anywhere notices a debate that is `live` while nothing is happening in
it. There is no idle clock, no activity column, and no ceiling on a debate's
total duration.

So a moderator who does *not* close the tab keeps their seat, the room never
reads empty, and the debate never ends. Whether that costs money depends on a
per-debate setting:

```
between_segments = 'prep'       (the column default)
  segment expires -> prep starts -> prep force-ends -> next segment starts ->
  ... -> segment 7 ends -> debate 'completed' -> teardown.   Self-driving.

between_segments = 'moderator'
  segment expires -> segment ends -> nothing starts the next one.
  Debate sits 'live'. Egress composites. Deepgram transcribes. Indefinitely.
```

A paused segment is the same shape: `status = 'active'` with
`paused_remaining_seconds` set is a segment whose clock is stopped. A moderator
who pauses and walks away is running no clock at all, and today nothing notices.

## Goals

1. A debate where nothing has happened for ten minutes asks whether anyone is
   still there, and ends itself two minutes later if nobody answers.
2. A real sitting is never cancelled out from under people. Anyone in the room
   can say "we are still here", and getting on with the debate says it too.
3. The release at the end is the one that already exists — `endDebate`, which
   runs the bounded `teardownDebateMedia`. No second way to end a debate.

## Non-goals

- **A Render cron calling `/api/maintenance/egress-sweep`.** Proposed earlier in
  this conversation and **withdrawn**. It guards the case where the Listening
  service is down or mid-deploy; what actually went wrong twice was a moderator
  walking away, and in that case the service is up and already sweeping every
  five minutes. It would have added a schedule, a credential story for a
  moderator-gated route, and recurring noise, without touching the failure it
  was supposed to prevent. *Chris on crons generally, 2026-12-04: "I've honestly
  only had limited success with crons and find they create a lot of noise
  without value."*
- **A hard ceiling on total debate duration.** Raised as an option and not
  chosen: Chris picked warn-then-end instead. A ceiling would also cancel a
  debate with people actively in it, which is the one outcome worth avoiding
  most. Revisit only if a debate is ever lost to someone holding the check-in
  open deliberately.
- **Changing `abandon-watch`'s own two-minute empty-room rule**, the egress
  sweep, or anything in the teardown.
- **Telling observers.** The countdown is for the people who can answer it.

## Anti-goals

- 🔴 **Cancelling a debate that is being run.** Worse than the bug: it destroys
  something real rather than leaving something dead. Two independent outs — an
  explicit button and simply starting the next segment — exist for this reason.
- **A countdown that lives in the moderator's tab.** Clients render, they never
  enforce (CLAUDE.md). The deadline is the server's and every surface reads the
  same one.
- **A second definition of "is this debate busy".** The answer is derived from
  `debate_segments` on every tick, never from a flag a code path has to remember
  to set.
- **Nagging a working room.** Ten minutes of complete silence is not a pause for
  breath; it is nobody at the wheel.

## Constraints

- **Server-authoritative timers.** Under 200ms of variance across clients; the
  four-state visual must look identical on every surface (CLAUDE.md).
- **Never an unfiltered scan.** The shared `kxsdzaojfaibhuzmclfq` instance is on
  a small compute size with a daily Disk IO budget (ev-cto decision 0038). The
  watcher's query stays filtered to `d.status = 'live'`, as it is today.
- **Single instance, in-memory clock.** Module-scope state, the same caveat
  `abandon-watch.ts` already carries and documents.
- **The service-role pool bypasses RLS**, so any gate lives in the SQL
  (CLAUDE.md).
- 🔴 **Migration naming follows the apply**, and no string literal may contain
  non-ASCII (CLAUDE.md).
- State reaches clients the way everything else here does: the server writes,
  `notifyDebateChanged` broadcasts a bare nudge, clients re-fetch the snapshot.

## Approaches

**Chosen: A — a derived idle clock inside `abandon-watch`.** It already polls
every live debate every 30 seconds, already keeps a per-debate grace clock
(`emptySince`), and already ends debates through `endDebate(id, 'cancelled')`.
Each tick additionally asks the database whether this debate has a running
clock. If it does not, for ten minutes, the watcher writes a warning deadline
and nudges; two minutes later it cancels.

*Costs:* one more condition on a query that already runs, and an idle clock
that resets on a deploy — a restarted service gives a quiet debate a fresh ten
minutes. That is the caveat the abandonment clock already carries, and it errs
toward not cancelling.

**Rejected: B — armed timers in the expiry registry.** Precise and poll-free,
mirroring `scheduleSegmentExpiry`. But every path that starts a segment, starts
or ends prep, pauses, resumes or repeats would have to cancel and re-arm, and
CLAUDE.md already carries a 🔴 about exactly that failure for the segment
timers: *"Miss one and the segment either never expires or expires on a
deadline that no longer applies — and neither failure is visible until a
sitting."* This would put a second set of arming points on the same paths.

**Rejected: C — a `last_activity_at` column, swept.** Survives restarts
cleanly. Same miss-a-path risk as B but silent, and failing the other way: a
path that forgets to stamp makes a busy debate look idle and cancels it with
people in it.

A wins on one property. It **derives** idleness from state that already exists,
so a new code path added six months from now cannot break it by omission. B and
C both depend on somebody remembering to call something.

## The design

### What counts as busy

A debate is **busy** when either is true of its segments:

- a segment is running **and is not yet absurdly overdue**:
  `status = 'active' AND now() < actual_start + (allocated_seconds * 2) * interval '1 second'`
- prep is running, on the same terms:
  `status = 'upcoming' AND prep_started_at IS NOT NULL
   AND now() < prep_started_at + (LD_PREP_TIME_SECONDS * 2) * interval '1 second'`

Anything else is **quiet**.

🔴 **A running segment is not busy for ever, and that is the point.** A segment
can be stuck `active` long past its deadline: `SEGMENT_EXPIRY=0`, the documented
escape hatch during a sitting; `EXPIRY_MAX_ATTEMPTS` exhausted, whose own log
line reads *"it now has no server-side deadline and only the moderator's End
button will close it"*; `expireSegment` finding no `moderator_user_id`; or
`performSegmentEnd` failing non-transiently. That state is the November shape
verbatim — *"one sat that way for six and a half hours with its segment 1 timer
six hours past expiry"* — so a predicate that trusts `status = 'active'` alone
would do nothing in precisely the states where nothing else does either. Found
by the builder check, 2026-12-04.

**Twice the segment's own length.** *Chris, 2026-12-04: "let's make it twice as
long as that section. So for a 7 minute section, 14 minutes."* Expressed from
`actual_start` and `allocated_seconds`, both already on the row, so it scales
per segment: a 7-minute constructive is busy for 14 minutes, a 3-minute
cross-examination for 6. Generous against a legitimate overrun — the server
already lets a segment run to `end_time` plus the speaker's bonus pool, and a
pool above 60 seconds is normal since banking shipped.

*Known consequence:* a short segment with a large banked pool can legitimately
run past twice its length. The debate then reads quiet while somebody is still
speaking, and the check-in could appear about ten minutes later mid-speech. It
is not destructive — pressing the button or the segment ending clears it — and
the alternative is leaving the stuck-segment case uncovered.

**A paused segment is quiet.** `pause_segment` writes `status = 'paused'`
(migration `20261203143903`), so it simply is not `active` and needs no special
case. 🔴 This knowingly overrides that migration's note — *"A pause is
unbounded. No cap, no timer, no auto-resume: a dead microphone takes as long as
it takes."* *Chris, 2026-12-04*, choosing to override it: the check-in is the
gentle form of a cap, a real dead-microphone pause has people in the room who
can press a button, and that rule was written when nothing was going to ask
them anything.

### The two clocks

| | value | what it is |
|---|---|---|
| `IDLE_GRACE_MS` | 10 minutes | quiet before anyone is asked |
| `IDLE_GRACE_AFTER_ANSWER_MS` | 15 minutes | quiet before anyone is asked *again*, once this stretch has been answered |
| `IDLE_WARNING_MS` | 2 minutes | the countdown, once asked |

*Chris's numbers, 2026-12-04.* Ten minutes is comfortably past a real gap — an
LD debate is 32 minutes of speaking in total, and a legitimate pause is a
moderator introducing a segment or a speaker taking a drink.

A quiet tick advances an in-memory `quietSince` clock, the same shape as
`emptySince`. A busy tick clears it, and clears any warning on the row.

### The warning is a row, not a message

`listening.debates.idle_warning_expires_at timestamptz NULL`.

Written when the quiet clock passes `IDLE_GRACE_MS`; the deadline is
`now() + IDLE_WARNING_MS`. Cleared by anything that answers it. The countdown
every client renders is `idle_warning_expires_at - serverNow`, the same way
segment clocks are rendered, so the deadline survives a reload and a redeploy
and reads identically on every surface.

The write is followed by `notifyDebateChanged(debateId, 'idle-warning')`, which
is the existing nudge; clients re-fetch `/api/debates/[id]/snapshot`, which
gains the column.

### Its own switch

🔴 **`IDLE_WATCH`, not `ABANDON_WATCH`.** *Claude's call, from the builder
check.* The abandon watcher's gate reasoning does not transfer: it fails *safe*
without LiveKit credentials, because `countParticipants` returns `null` and an
unknown count never starts a clock. The idle clock needs nothing but the
database — which is the sharper hazard that earned `SEGMENT_EXPIRY` its own
switch, since *"a local checkout against the shared instance already has [the
database], so it would end segments in a real debate"* (CLAUDE.md). Reusing
`ABANDON_WATCH` would mean that setting it to `1` on a staging box, as its own
documentation invites, silently cancels real sittings. Same three states:
`1` on anywhere, `0` off in production, unset means production only.

🔴 **The two switches are not independent, and the separation is
one-directional.** *Corrected at review, 2026-12-04, after the first
implementation's docs claimed otherwise in three places.* The idle clock runs
*inside* the abandon watcher's pass — `shouldRunIdleWatch()` is read by
`sweepAbandonedDebates`, which only ever runs from the interval
`startAbandonWatch` creates — so `IDLE_WATCH` is **necessary and not
sufficient**. `ABANDON_WATCH=0`, documented as the mid-sitting escape hatch,
stops the idle clock too, i.e. the half that has twice cost a month's media
budget; and `IDLE_WATCH=1` where `shouldStartAbandonWatch()` says no does
nothing at all. What the separation buys is only the direction above: turning
the abandon watcher *on* where it does not belong cannot cancel real sittings.
Mid-sitting, reach for the narrower switch. The boot-time clear of stale
deadlines is behind neither, because leaving a warning standing with nothing
left to end it is worse than clearing one unnecessarily.

### Answering it

Two things clear the warning and reset the quiet clock:

1. **`POST /api/debates/[debateId]/still-here`** — a new route. The caller must
   be a speaker or the moderator *of this debate*; 🔴 the check goes in the SQL,
   because the service-role pool never consults an RLS policy. *Chris,
   2026-12-04: cancellable "by either speaker or the moderator."*

   *Claude's calls, from the builder check:* one guarded `UPDATE` through
   `getPool()` with an `EXISTS` against `debate_speakers`, not a new
   `SECURITY DEFINER` RPC — there is no privilege here a definer function would
   confer, and an RPC would bring a migration plus the revoke boilerplate for
   nothing. `204` on success; `409` when the debate is live but no warning is
   set, so nobody can top the clock up pre-emptively. A seat whose `user_id` is
   NULL cannot answer, because `=` matches nothing against NULL — correct, as
   an unclaimed seat is nobody.
2. **Becoming busy again.** Starting the next segment, or resuming a paused one,
   makes the next tick clear the warning with no button pressed. A moderator who
   has come back and is getting on with it should not also have to dismiss a
   dialog.

**An answer buys `IDLE_GRACE_AFTER_ANSWER_MS` — fifteen minutes, not ten.**
*Chris, 2026-12-04.* A press is evidence rather than an absence: somebody read
the banner and acted, which earns a longer leash than silence does, and it
halves how often a genuinely long break is interrupted.

🔴 **It is the same quiet clock with a longer bound, not a timer that fires in
fifteen minutes.** The re-ask happens only if the debate is still dead after
fifteen minutes of *continuous* quiet from the answer. If anything starts in
between, the clock clears and nobody is asked anything; when the debate next
goes quiet, that is a fresh stretch and the first ask is at ten again.

Three things the longer window is not. It does **not** apply to the first ask,
which is the one that catches a walked-away moderator and stays at
`IDLE_GRACE_MS`. It does **not** escalate — a second answer buys the same
fifteen minutes, not twenty. And it does **not** survive the debate becoming
busy, because that ends the quiet stretch it belongs to.

Someone determined to hold a debate open can; that is a person making a choice,
not an accident, and it is not what this guards.

### When nobody answers

`endDebate(debateId, 'cancelled')` — the same call `abandon-watch` makes, and
the same one PR #166 bounded. `cancelled`, not `completed`: a debate that ran to
the end of segment 7 is already `completed`, so one still reading `live` did not
finish, and the record should say so.

🔴 **The row is the authority at the moment of cancelling**, not the in-memory
clock. *Claude's call, from the builder check.* The pass awaits
`countParticipants` per debate before it reaches the idle decision, so a press
of "We're still here" landing inside that window would otherwise be overtaken
by a cancel decided from a stale map — the anti-goal, exactly. So the cancel
goes through a guarded
`UPDATE … WHERE id = $1 AND idle_warning_expires_at IS NOT NULL
 AND idle_warning_expires_at <= now() RETURNING id`, and `endDebate` is called
only if a row comes back. `endDebate`'s own guard is `status IN
('scheduled','live')` and will not catch this, so nothing below this layer
would.

**Three related housekeeping calls**, all from the builder check:

- `endDebate` clears `idle_warning_expires_at`, so a `cancelled` or `completed`
  row does not keep a deadline for ever.
- Boot nulls any stale deadline on live debates, beside
  `rescheduleActiveSegments` and `reschedulePendingPreps` in
  `instrumentation.ts` — the quiet clock is in memory and the column is not, so
  without this every cockpit of a quiet debate renders an already-expired
  countdown after a deploy.
- Past zero the client renders "Ending now…", never a negative number. The 30
  second poll means up to half a minute can pass between the countdown reaching
  zero and `endDebate` running.

**Out of scope, deliberately:** the cancel does not close the LiveKit room or
evict the people in it. `teardownDebateMedia` never has, and `DebateRoom`
already renders a "This debate was cancelled" panel. But 🔴 **the segments route
must refuse a `cancelled` debate**, which it does not today:
`listening.start_segment` ends with an unconditional
`UPDATE listening.debates SET status = 'live'`, so a Start press already in
flight when the cancel lands would resurrect a debate whose media has just been
released. Unreachable under `abandon-watch` by construction — the room was
empty — and this feature makes it reachable, so it is in scope here.

### What people see

Everyone holding a seat — both speakers and the moderator — sees the same
countdown, because a warning only the absent moderator could see would cut the
speakers off mid-conversation with no idea why. One button, the same for all
three: **"We're still here"**.

Wording is the builder's, but it should say what happens and when, not just
that something is wrong: *"No one has started a segment for 10 minutes. This
debate will end in 1:47."*

## Settled by the code, not open

Both raised by the builder check and answered by reading the repo:

- **One surface, not two.** All three seats route through
  `app/join/(speaker|moderator)/[debateId]` → `components/debate/DebateRoom.tsx`
  → `components/debate/cockpit/CockpitShell.tsx` with a `viewerRole`. One banner
  in the shell reaches everybody, including `beforeKickoff` while `WaitingRoom`
  is showing. Observers read `observer-snapshot`, which stays untouched, and
  `/moderator/[debateId]/*` renders no debate state.
- **A `scheduled` debate is not timed, and nothing needs changing.** `status`
  only becomes `live` at the first segment start, which is the same branch that
  bootstraps the Mux stream and the egress — so a `scheduled` debate holds
  nothing, and the watcher's existing `d.status = 'live'` filter already
  excludes it. One line in the module comment.
- **The clock plumbing exists.** `CockpitShell` already runs the single 200ms
  tick against `serverNow()`, and the snapshot route already returns
  `server_now`. Adding the column to that route's `debate` SELECT and to
  `DebateRow` in `store/debateStore.ts` is the whole of it; `useDebateSync`
  re-fetches on the nudge it already listens for.

## What's left to the builder

- Where the banner sits in the shell, and how it coexists with the segment
  clock's four-state visual without competing for attention.
- Whether the button clears locally before the nudge arrives, or waits.
- Whether the quiet clock is a second `Map` in `abandon-watch.ts` or one `Map`
  of a small record holding both clocks.
- The migration's filename follows the version the apply assigns (CLAUDE.md).

## Decisions

- Ten minutes quiet, then a two-minute countdown, cancellable by either speaker
  or the moderator. *Chris, 2026-12-04.*
- **A debate that has answered is asked again only after fifteen minutes of
  continuous quiet, not ten.** *Chris, 2026-12-04.* An explicit press is
  evidence, not merely an absence of activity — somebody read the banner and
  acted — so it earns a longer leash than silence does, and it halves how often
  a genuinely long break gets interrupted. The cost, stated plainly: a press
  followed by walking away burns **17 minutes** of egress and transcription
  rather than 12. That is the accepted trade. Flat, never escalating; the first
  ask stays at ten minutes; and the longer window dies the moment a clock runs
  again.
- Approach A, the derived idle clock in `abandon-watch`. *Chris, 2026-12-04.*
- The Render cron is withdrawn, not deferred. *Claude's call, 2026-12-04, after
  finding it addressed a different failure from the one that has twice cost
  real money.*
- A segment overdue by more than twice its own length counts as quiet, so the
  stuck-segment case is covered rather than exempted. *Chris, 2026-12-04.*
- A paused segment counts as quiet, knowingly overriding the unbounded-pause
  🔴 in migration `20261203143903`. *Chris, 2026-12-04.*
- Its own `IDLE_WATCH` switch; the row is the authority at the moment of
  cancelling; `still-here` is a guarded `UPDATE`, not an RPC; and the segments
  route gains a refusal for a `cancelled` debate. *Claude's calls, from the
  builder check.*
