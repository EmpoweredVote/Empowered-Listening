# Cockpit controls: the rail advances the debate

**Status:** design, awaiting approval — both open questions resolved by Chris
(the prep migration is in scope; both end-debate buttons move)
**Date:** 2026-12-02
**Follows:** `2026-12-02-speaker-cockpit-design.md` (the first pass, shipped as PR #153)

## Intent

The first sitting on the cockpit, on 2026-12-02, worked — "definitely a big
improvement over yesterday" — and surfaced one shape of problem. The controls
that *move the debate forward* are not where the debate is.

- The moderator's **Start Next Section** lives inside a panel that is also
  their notes panel, behind a tab. It is the single most-used control in a
  sitting and it is two clicks and a scan away.
- A speaker asked to end her segment early **took noticeable time to find the
  button**. It was in the footer. (It was also thousands of pixels below the
  fold — a separate defect, found and fixed in PR #155 — but even on a
  correct page the footer is the wrong home for it.)
- The moderator panel's design was called out directly: *"I don't like the
  design of the current moderator tab."*

The segment rail already shows the shape of the debate — AC, CX, NC, CX, 1AR,
NR, 2AR, with the running one tinted. The controls that advance through those
segments should be there too, so that pushing the debate along is one motion
in one place.

## Goals

1. The action that advances the debate is always in the same place, beside
   the rail, for whoever is entitled to take it.
2. A speaker ending early and a moderator starting the next segment use the
   same slot — they are the same job seen from two seats.
3. The moderator's third zone becomes Notes, with no tabs.
4. Prep is visibly owned: every seat can see whose prep is running, and the
   server stops trusting the client about whose pool to debit.
5. The page still never scrolls, at the viewport sizes the cockpit supports.

## Non-goals

- The transcript and notes panels themselves. Their content, the auto-fold
  and the keyboard shortcuts are unchanged.
- Highlight-to-remember, and the decision that note-taking is part of
  watching. That is its own piece of work, already agreed separately.
- Debate options at creation (no downtime, banking time, moderator-less).
  That is the project after this one, and it will change what the slot has to
  show — see **Forward pressure** below.
- The clock's size, shipped separately as PR #156.

## Anti-goals

Things that would make this a failure even if it technically works:

- **The page scrolls again.** PR #155 made the cockpit exactly one viewport
  tall. Everything here is additive to a header that already carries topic,
  clock, rail and bonus pools, and the header is `shrink-0` — every pixel it
  gains comes out of the video. A design that needs more header than it has
  is wrong, not cramped.
- **The clock gets harder to read.** It is the one readout a speaker paces
  themselves by, and it was just made bigger on purpose.
- **Two places to end a segment.** `canEndSegment` is already true for the
  moderator, so today the moderator sees "End segment" in the footer *and*
  in the run-of-show panel. Two controls for one action, and one of them
  disabled at a different moment than the other, is how a moderator learns
  not to trust either.
- **A control that appears where it cannot be used.** A button that 403s is
  worse than no button.

## Constraints

These come from the codebase and are not negotiable in this design:

- **`canEndSegment` (`lib/debate/end-segment-authz.ts`) is the authority on
  who may end a segment**, and it is already richer than "the speaker":
  the moderator may end any segment, either debater may end a cross-examination
  (`speaker_id IS NULL`), and otherwise the caller must hold the segment's own
  seat — matched by seat id, so one account holding two seats does not get the
  other seat's turn. The slot renders what this function says; it does not
  re-derive the rule.
- **Timers are server-authoritative.** The slot renders, it never enforces.
- **One tick.** `CockpitShell` owns the single 200ms interval and passes
  computed values down. The slot takes props; it starts no interval.
- **Desktop only**, enforced by user agent, not by width. The narrow case is
  a 1024px-wide laptop at 125% zoom, not a phone.
- **Starting, repeating and ending a debate are moderator-gated server-side**
  (`requireModeratorFromRequest`, which reads `listening_moderator` from
  `public.user_roles` — a different fact from holding the moderator seat).
  The client gate is a rendering decision.

  🔴 **The slot's moderator column is driven by the seat**, as today's panel
  is. Someone in the moderator seat without the role would see the page's most
  prominent button and get a 403. That acceptance was made deliberately in the
  first pass and it stands here, but it is worse than it was: the control is
  moving from inside a panel to the top of the page. The alternative is an
  async capability check (`GET /api/moderator/me`, which `ModeratorGate`
  already uses) inside a component this design wants to be a pure function of
  state. Revisit if anyone actually hits it.
- **The rail's boxes are not focusable.** That was an accepted deviation in
  the first pass: seven dead tab stops ahead of every real control was judged
  worse than losing the hover tooltip for keyboard users. This design must not
  make it worse, and option A below would have.

## Approaches

**A — the control lives on the rail boxes themselves.** The next segment's box
carries its own start; the running one carries its end. Truest to "push the
debate along the rail." Rejected: seven boxes across a header are small, a
button inside one is smaller, and making the boxes interactive reopens the
focus deviation this design is constrained not to worsen.

**B — one slot at the end of the rail.** The rail stays a readout. A single
control sits at its right-hand end showing the one action available now, and
it changes owner with the floor. **Chosen.**

**C — beside the clock.** Eyes are already there, but it crowds the readout
that must never be misread, and the clock just grew.

Chris picked B.

## The design

### The slot

One control, at the right-hand end of the rail row, in the header. It shows
at most one action at a time, and what it shows is a function of state:

| State | Moderator sees | Speaker holding the floor sees | Anyone else |
|---|---|---|---|
| No segment started yet | `Start AC` | — | — |
| Segment running | `End segment` | `I'm finished` | — |
| Cross-examination running | `End segment` | `I'm finished` (both debaters) | — |
| Segment ended, next upcoming | `Start NC` | — | — |
| Prep running | `End segment`, with `Repeat NC` beside it (prep itself is ended on the pools row) | — | — |
| Debate `completed` or `cancelled` | — | — | — |

The end states come straight from `canEndSegment`; the role-aware label
already exists in `CockpitControls` and moves with it. The start states are
moderator-only and come from the next `upcoming` segment in sequence order.

🔴 **The moderator keeps End-segment while prep has the segment paused**, and
the `Prep running` row above says so because an earlier reading of it as `—`
deleted that capability and a review had to catch and restore it. A debate
stranded in prep with no End has no way forward but Repeat, and a repeat costs
the take, in front of an audience.

The two halves of that row come from different authorities, which is why the
row is easy to misread. `canEndSegment` (`lib/debate/end-segment-authz.ts`) is
the **speaker-side rendering rule**: it refuses a `paused` segment for
everybody, deliberately, because a speaker's clock is not running during prep.
The moderator's prep-paused End is **not** a second seat test — it is the
route's `listening_moderator` role check given a surface, which is why
`advanceSlot` reaches it through `isModerator` on the `paused` branch alone.

For every `active` segment, and for every other seat, `canEndSegment` remains
the sole decider. Nothing re-derives it.

🔴 **The last row keys on the debate, not on the segments.** `abandon-watch`
can cancel a `live` debate mid-sitting and its remaining segments stay
`upcoming` — so a slot that asked only "is there a next upcoming segment?"
would offer `Start NC` on a cancelled debate, and the route would start it.
The guard is `debate.status`.

An empty slot renders no button, but **keeps its width**. The rail sits
beside it and a slot that collapsed would let the seven boxes resize every
time the debate changed state — the rail already reserves blank height under
its boxes for exactly this reason. Absent, not disabled; reserved, not
collapsed.

### Repeat

Moderator-only, and secondary to the slot in weight — a quiet control beside
it rather than a second primary button. It is a correction and must not read
as the way forward.

**It is offered against the running take *and* the one that just ended.**
Today's panel shows it only while a segment is `active`, which hides it at
the exact moment a moderator most wants a retake: after the buzzer, when the
take is over and the slot has already moved on to `Start NC`.
`listening.repeat_segment` has no status precondition and will revive a
completed segment, refunding its `bonus_seconds_used`, so the capability is
already there — only the UI withheld it.

Because its target can differ from the slot's, **it names the take**:
`Repeat AC`, not `Repeat`. A quiet button whose object is ambiguous, next to
a primary button with a different object, is a misfire waiting to happen.

### Prep

Moves out of the run-of-show panel and onto the bonus-pools row, one button
per debater, beside that debater's pool. Prep is per-speaker and time-shaped,
and the pools row is already both of those things. Moderator-only.

**The pools row owns prep start *and* prep end.** Today's `PrepButton` is a
toggle, and leaving it a toggle while the slot also offered `End prep` would
put two controls on one action — the anti-goal above, applied to prep instead
of to a segment. So the slot stays out of prep entirely.

#### The server has to start recording whose prep it is

Today it does not. `listening.start_prep_time` writes
`paused_remaining_seconds`, `prep_time_end_time` and `status = 'paused'` onto
the segment row and throws `p_speaker_id` away; the only record of whose prep
it is lives in `ModeratorPanel`'s local `useState`, and `end_prep_time` debits
whichever speaker id the client then names. **A moderator who reloads
mid-prep can therefore debit the wrong speaker's pool**, and no other seat can
know whose prep is running at all.

Chris approved the migration. `debate_segments` gains a nullable
`prep_speaker_id uuid` referencing `debate_speakers(id)`; `start_prep_time`
writes it, `end_prep_time` reads it instead of trusting the caller, and the
snapshot carries it so every seat can render it.

Three rules from CLAUDE.md bind this migration:

- 🔴 **`CREATE OR REPLACE`, not `DROP` + `CREATE`.** Neither function's
  parameter list changes, so replacement is available — and it preserves the
  ACL. A `DROP` would take the revokes with it and silently re-grant
  `EXECUTE` to `PUBLIC`, reopening the June 2026 IDOR that
  `20260617000000` closed. If a signature ever does have to change, the
  revokes go in the migration's own text, as
  `20261202140746_widen_end_segment_to_the_speaker.sql` does.
- 🔴 **The filename follows the apply**, not a round number — the version is
  stamped when the migration is applied, and a file whose version is missing
  from `supabase_migrations.schema_migrations` reads as pending and re-runs.
- 🔴 **`end_prep_time` must keep charging through
  `listening.charge_segment_overrun`.** Prep taken after the buzzer is one of
  the three paths that stop a clock, and the invariant
  `bonus_time_seconds + SUM(bonus_seconds_used) = 60` is what it protects.
  This change touches whose pool is debited, which is the most dangerous
  possible neighbourhood for that invariant — it wants a test that ends prep
  after a reload and checks the right pool moved.

### Ending the debate

Moves to the footer, moderator-only. It is rare, consequential and
irreversible, and it must not sit beside "Start NC" — "End segment" and
"End debate" are a bad pair to confuse, which is why they are already in
separate sections of the panel being dismantled.

The footer is otherwise freed: the end-segment control leaves it for the slot.

**Both buttons move** — Finish and Cancel, through the one state machine they
share (`lib/debate/end-debate-state.ts`). Chris decided this. Dropping Cancel
would have been the cheap answer and the wrong one: `abandon-watch` only
catches a room that has emptied, so without it a moderator who wants to stop a
debate has no way to, and closing the tab is the exact failure the teardown
path exists to prevent.

**The explanatory paragraph does not move with them.** The footer is
`shrink-0` chrome and every pixel it gains comes out of the video, and the
sentence is already said where it is actually read — `window.confirm` names
the egress, the Mux stream and the transcription worker before anything
happens. A paragraph of standing prose beside a permanent button is furniture;
the same words in the confirmation are a question. The `role="status"` line
stays: it is transient, and it is the acknowledgement the press used to lack.

### The moderator's third zone

Becomes `NotesPanel`, the same component a speaker gets. `RunOfShowZone`, its
tabs, and `ModeratorPanel` are deleted once their four pieces have the homes
above. `asideLabel` becomes "Notes" for every seat, and the `N` shortcut
stops meaning two different things depending on who is looking.

### What this removes

`RunOfShowZone`, its tab state in `DebateRoom`, `ModeratorPanel`, and the
duplicate end-segment control. Four controls move; two components go.

## Forward pressure

The debate-options project will add a **no-downtime** mode in which a segment
ending starts the next one immediately, and a **moderator-less** mode in which
nobody holds the moderator seat at all. Both change what the slot shows:
no-downtime removes most `Start` states, and moderator-less removes the
moderator column entirely, leaving the slot owned by whichever debater holds
the floor.

The slot should therefore be written as *one component deciding from state*,
not as a moderator control with a speaker special case. That is the cheapest
thing to get right now and the most expensive to retrofit.

## What is left to the builder

- Exact markup, class names and spacing, following the existing header.
- Whether the slot is its own component or an extension of `CockpitControls`
  moved into the header. Either is fine; the state table above is the contract.
- How `Repeat` is visually subordinated.
- Test placement, following the existing split: pure rules get a unit test
  against the function, and the wiring gets one mounted test in
  `DebateRoom.test.tsx`.

## Verification

🔴 **No test in this repo can see a layout defect** — jsdom has no layout
engine. The header is gaining content in a page that is exactly one viewport
tall, so this design is not done until it has been **measured in a real
browser** at 1512×900 and at 1024×768, confirming no page scroll and no stage
overflow.

**The method is a static fixture, not a live debate.** A real sitting would
need seats, tokens, the `listening_moderator` role, an egress to tear down
afterwards and a way to stage each slot state on demand — and the states that
stress the header most (prep running, Repeat beside the slot, an error message
beside both) are the hardest of all to stage. The fixture is cheap and
repeatable: the cockpit's DOM, the **compiled stylesheets the app actually
serves**, headless Edge, geometry read out of the document.

🔴 **The fixture must load LiveKit's stylesheet as well as Tailwind's, in the
order the page serves them.** That ordering is the entire cause of PR #155 —
a fixture with only the Tailwind sheet reproduced nothing and would have
cleared a page that was 13812px tall in reality.

The PR #155 rig lived in a scratch directory and is gone. **This time it goes
in the repo**, so the next person measuring the header does not rebuild it
from a commit message.
