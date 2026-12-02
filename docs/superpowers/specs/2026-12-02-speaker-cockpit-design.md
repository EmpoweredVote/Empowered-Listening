# The speaker cockpit — design

**Date:** 2026-12-02
**Issues:** #136 (speaker ends own segment), #137 (segment breakdown for speakers), #148 (bonus pools visible to everyone)
**Interactive mockup:** https://claude.ai/artifact/MSoZ7mMrCYSYcu45zCF8aL
**Status:** approved — ready to plan

---

## What this is, and why

A speaker in a live debate today needs two browser tabs. Their own page
(`/join/speaker/[debateId]`) holds the video grid, the timer and nothing else.
Their transcript, their notes and their rebuttal checklist live on the
observer's page (`/debates/[debateId]`), which they open in a second tab and
must remember to mute, because that page also plays the broadcast stream and
would otherwise echo them into their own microphone.

That arrangement has three costs:

1. **It is the single most fragile thing in a sitting.** The UAT runbook calls
   the two-tab setup "the detail most likely to derail the sitting". Leaving
   the room tab drops the LiveKit connection and the microphone with it.
2. **It blocks the observer delay.** The transcript currently runs about ten
   seconds ahead of the observer's video, because Deepgram is faster than the
   HLS pipeline (#151). The fix is to hold the transcript back to match the
   video — but that would break the speakers' live checklist, *only because
   speakers are reading the observer's page*. Move their tools onto their own
   page and the delay becomes observer-only by construction.
3. **Nothing linked to it.** A speaker reached their own rebuttal checklist
   only by being told the URL.

This design moves the speaker's working tools onto the page they are already
on, and in doing so gives the moderator the same treatment — `DebateRoom` is
one component serving both seats, and the moderator opens that same second tab
today.

## Goals

- A speaker runs a whole debate from one page: faces, clock, bonus, live
  transcript, notes, rebuttal checklist.
- A moderator runs a whole debate from one page: faces, clock, both bonus
  pools, live transcript, and the segment controls that currently sit below
  the grid.
- The attention cost of the extra panels is near zero while someone is
  speaking, and the panels are one click away at all times.
- Both bonus pools are legible to everyone in the room (#148).
- A speaker can end their own segment (#136).
- The observer page is left exactly as it is, so that the delay work (#151)
  can land on it afterwards without touching any speaker surface.

## Non-goals

- **The observer delay itself (#151).** This design unblocks it and must not
  pre-empt it. The cockpit's transcript is live and stays live.
- **Mobile.** `/join/(speaker|moderator)/*` is desktop-only in v1 and
  `middleware.ts` already renders the inline gate. The cockpit inherits that
  and nothing more.
- **Note-taking for observers.** Unchanged.
- **A speaker-side prep control.** `listening.start_prep_time` already
  authorises "the moderator **or** the target speaker" and `POST …/prep`
  already takes any caller's token, so this is available for the asking — but
  not in this work. Prep stays in the moderator's run of show, and a
  speaker-side prep button is a follow-up once the layout has had a sitting.
- **The notes tier gate.** `NotesPanel` gates note-taking, and therefore the
  rebuttal checklist, on `tier === 'connected' | 'empowered'`. A speaker on
  the `inform` tier sees an upgrade prompt where their checklist should be.
  That is true today and this work does not change it, but it contradicts the
  promise that the checklist is core speaker equipment. File it as its own
  issue rather than widening notes authorisation here.
- **Moderator transcript correction.** `components/transcript/moderator/TranscriptEditor.tsx`
  stays where it is; the cockpit's transcript is read-and-quote, as the
  observer's is.
- **Panel layout persistence across debates.** Panel sizes may persist per
  machine as they already do on the observer page; which panels are *open* is
  derived per segment (see below) and is not persisted.

## Anti-goals — things that would make this a failure even if it works

- **An HLS player appearing anywhere on this page.** The echo loop that muting
  Tab B used to prevent comes straight back, inside a single tab, with no
  second tab to mute. The speaker video grid is LiveKit and only LiveKit.
- **The delay attaching to the page rather than to the role.** `/debates/[debateId]`
  is what the moderator opens today and what an observer opens always. A delay
  implemented as "the debates page is late" would lag the moderator.
- **A third address for the same people.** Speakers and moderators already have
  one URL each; this adds none.
- **The read-only microphone badge acquiring button affordances,** or the real
  control losing them. A status badge that read as a control cost a moderator
  their entire transcript on 2026-12-01. See the header of
  `components/debate/MicIcon.tsx`.

## Constraints the builder must hold

- **Timers are server-authoritative.** Clients render, they never enforce.
  Every clock in the cockpit — segment, bonus, elapsed — derives from the
  server's `end_time` and `actual_start`, never from a local countdown that
  started when the component mounted.
- **The bonus invariant is `bonus_time_seconds + SUM(bonus_seconds_used) = 60`.**
  Anything that stops a segment clock must charge through
  `listening.charge_segment_overrun`. The speaker's own End must go through
  `listening.end_segment`, which already calls it — not through a new path.
- **A cross-examination segment has `speaker_id = NULL`** and
  `charge_segment_overrun` deliberately charges nothing for it. So no pool
  drains during CX, and the cockpit must not display one as if it did.
- **Identity is dual-issuer.** Client-side role resolution is
  `userIdFromToken` (`external_id` first, then `sub`); server-side it is
  `verifyToken(bearer).userId`. A mismatch shows up as a speaker silently
  classified as an observer, not as an auth error.
- **The service-role pool bypasses RLS**, so any new authorisation lives in
  SQL or in the route handler, never in a policy alone.
- **`export const runtime = 'nodejs'`** on any route touching `pg`,
  `@livekit/rtc-node` or `@react-pdf/renderer`.
- **Never regenerate `package-lock.json` on Windows.** This design needs no
  new dependencies; `react-resizable-panels` is already in use on the observer
  page.

---

## Approaches

Three ways to put the panels in front of a speaker were considered. The user
handed over the "how", so the pick below is mine, with the reasons.

### A. Give the room page the observer's shell — **chosen**

`DebateRoom` already mounts the LiveKit room for both the speaker and the
moderator routes. Replace `InnerRoom`'s centred 1152px column with a
full-height three-zone shell: LiveKit tiles where the observer's HLS player
sits, `TranscriptPanel` in the middle, `NotesPanel` (speaker) or the segment
controls (moderator) on the right.

- The anonymous observer page is untouched, so the delay work lands cleanly.
- The mobile gate, the session requirement and the LiveKit connection all
  already apply to these routes.
- The panels are self-contained: `TranscriptPanel` and `NotesPanel` each take
  a `debateId` and read everything else from the store that `useDebateSync`
  already populates inside this room. Little plumbing is needed.
- Cost: a second three-pane layout component exists alongside
  `DesktopLayout`. Accepted — see "Calls I made" below.

### B. Add a LiveKit room to the observer page when the viewer holds a seat

Rejected. `/debates/[debateId]` is fully anonymous by design and has no auth
at all; conditionally mounting an authenticated real-time room inside it
inverts that. It also puts the HLS player and the LiveKit microphone on one
page, which is the echo anti-goal, and it makes the delay a property of the
page when it has to be a property of the role.

### C. A new `/cockpit/[debateId]` route

Rejected. It is a third address for people who already have one, it duplicates
the seat-claiming and token-minting that `/join/speaker` does, and it would
need its own entry in `middleware.ts` for the mobile gate.

---

## The design

### The shell

One full-height column: a header bar, three resizable zones, a control bar.

```
┌──────────────────────────────────────────────────────────────────┐
│ topic · segment rail · segment clock · both bonus pools          │
├────────────────────────┬──────────────────┬──────────────────────┤
│                        │                  │                      │
│   LiveKit tiles        │   Transcript     │  Notes + rebuttal    │
│   (aff · mod · neg)    │   (live)         │  checklist           │
│                        │                  │  — or, moderator —   │
│                        │                  │  run of show         │
│                        │                  │                      │
├────────────────────────┴──────────────────┴──────────────────────┤
│ mic ▾   camera ▾   [I'm finished]                    shortcuts   │
└──────────────────────────────────────────────────────────────────┘
```

The whole frame carries the segment clock's state (below), which is why it is
drawn as a frame and not as three loose panels.

### Focus follows the floor

Which panels are open is **derived from who holds the floor**, with a manual
override that expires when the floor changes hands.

| moment | transcript | notes / run of show | stage |
|---|---|---|---|
| your segment | collapsed | collapsed | widest; clock at double size |
| the other side's segment | open | open | narrower |
| cross-examination | open | collapsed | narrower |
| prep time | open | open | narrower |
| moderator, any segment | open | open (run of show) | narrower |

A collapsed zone becomes a vertical rail carrying its name and its chevron; it
is never hidden and never more than one click away. Clicking a chevron sets an
explicit override for that zone. **The override is cleared whenever the phase
changes** — a new segment, or the same segment entering or leaving prep — so
an override made to read one line is not still hiding a checklist three
segments later, and a speaker who collapsed their notes to concentrate gets
them back when prep begins.

Prep is treated as a phase change even though the segment id does not change,
because what the speaker is doing changes completely. The override is
therefore keyed on segment *and* status, not on segment alone.

Rationale: a speaker who is speaking needs the clock and the faces; a speaker
who is listening needs the transcript and needs to be fast with it. Making
that the default rather than a setting means the right thing happens without
anyone configuring it, and the override means the default is never a cage.

### The segment rail (#137)

Seven boxes across the header, one per segment, using the canonical
abbreviations and display names from `lib/debate/segments.ts` — AC, CX, NC,
CX, 1AR, NR, 2AR. Large enough to read the letters at a glance.

- A **finished** segment shows the time it actually ran, underneath its box.
  That figure is `actual_end − actual_start`, from the server.
- The figure is **emphasised when it exceeded `allocated_seconds`**, because
  the difference came out of someone's bonus pool. By 2AR the row is a record
  of where the debate's time went.
- The **current** segment's box is taller and tinted by which side holds the
  floor. The space below it stays empty so the row does not jump when a
  segment completes.
- **Hover or keyboard focus** on any box gives its full display name, its
  allotment, and — for a finished one — what it used. The two CX boxes must
  disambiguate direction ("Negative questions Affirmative"), since their
  abbreviations are identical.

### Before the first segment, and after the last

Every row of the focus table keys off who holds the floor, and before segment
one nobody does. These two states are the ones people look at while deciding
whether to start, and while deciding whether they are finished.

**Before the debate is live** (`status = 'scheduled'`, no active segment): the
stage zone holds the waiting room — the per-seat connected/waiting readout
that `WaitingRoom` renders today — and both panel zones are open. Two changes
from today: the waiting room shows to **every seat, not only the moderator**,
because a speaker needs to know the other side has arrived as much as the
moderator does; and it sits inside the stage zone rather than above the whole
page. The rail shows seven upcoming boxes, the clock is blank, both pools
read their full 60, and the frame is in its plain state.

**After the last segment** (`status = 'completed'`): the page stays useful
rather than collapsing. Tiles, transcript and notes remain; the rail is a
complete record of what every segment cost; the control bar's End is gone,
because `canEndSegment` requires an active segment. Nothing is endable and
nothing says it is.

### Both bonus pools (#148)

Two readouts in the header, one per debating speaker, each showing seconds
remaining and a drained-proportion bar. Everyone in the room sees both; the
viewer's own is marked. A spent pool reads `0:00` in a muted treatment rather
than disappearing, because a speaker needs to know the pool is gone, not that
the readout is.

The remaining figure is computed the way `BonusTimeDisplay` already computes
it: the stored `bonus_time_seconds` is a static pool for the segment, and live
remaining is `pool − (serverNow() − end_time)` for the speaker who currently
holds the floor, clamped at zero. For the speaker who does *not* hold the
floor, the stored value is the answer. During CX neither drains.

`BonusTimeDisplay` is superseded by this and should be folded into it rather
than left beside it; it is currently rendered only inside `ModeratorPanel`.

### The frame is the buzzer

The border of the whole cockpit carries the segment clock's state, using the
four states `computeState` already defines in
`components/debate/SegmentTimer.tsx`:

| state | threshold | frame |
|---|---|---|
| normal | — | plain |
| warning | ≤ 25% of allotment left | amber |
| red_mode | ≤ 10% left | red |
| expired | past `end_time` | red, pulsing |

It is the frame rather than a tile for two reasons: a speaker catches it in
peripheral vision without looking up from their notes, and it still reads when
the video tiles have been hidden. It must be suppressed under
`prefers-reduced-motion` down to a static red.

The header clock moves through the same states at the same thresholds, so the
two can never disagree.

### Hiding video feeds

Each tile carries a control that drops that feed. A hidden person becomes a
chip under the stage; the remaining tiles grow, and the stage zone itself
narrows so the transcript and notes claim the space. Hiding all three leaves a
labelled empty state and gives the panels the page.

Unlike the panel collapse, **this choice is not reset when the floor changes
hands** — not wanting to watch the moderator is not a per-segment opinion. It
is per debate and need not persist beyond it.

### The speaker ends their own segment (#136)

End-only. The moderator still starts the next segment; this design does not
change that.

Today `listening.end_segment(p_debate_id, p_segment_id, p_moderator_user_id)`
raises `Not authorized: caller is not the debate moderator` unless the caller
holds the moderator seat, and `POST /api/debates/[debateId]/segments/[segmentId]`
gates every action behind `requireModeratorFromRequest`. Both have to widen,
and the SQL is the real gate because the pool bypasses RLS.

- **SQL:** the caller check in `end_segment` becomes "the debate's moderator,
  **or** the segment's own `speaker_id`, **or** — when `speaker_id IS NULL`,
  which is CX — either debating speaker in this debate." Everything else in
  the function is unchanged, so the charge against the bonus pool still
  happens on exactly the same path.
- **Route: role *or* seat.** `'start'` and `'repeat'` stay behind
  `requireModeratorFromRequest` unchanged. `'end'` accepts **either** a caller
  holding the `listening_moderator` role — exactly the check that runs today,
  so nothing the moderator can do today gets easier — **or** a caller who
  passes the seat test above. The route passes the *caller's* id down, and the
  SQL function applies the seat rule again as the gate that binds.
  Rejected: making `end` seat-only for everyone. It is one rule instead of
  two, but it silently drops the role check from a route whose other two
  actions still demand it, and that widening is not what #136 asked for.
- **UI:** the control appears in the control bar only while the viewer holds
  the floor, and reads as finishing rather than as stopping ("I'm finished").
  During CX either speaker sees it. It is a plain one-press control on **every**
  segment, including 2AR — which means a speaker finishing the last segment
  completes the debate and releases the recording. That is deliberate: a
  confirmation on one segment out of seven teaches people to click through
  confirmations, and finishing early is exactly what the control is for.
- **No record of who ended it.** #136 asks whether a segment should remember
  that a speaker ended it rather than the clock running out. It should not —
  not in this work. It would mean a column, a migration, a snapshot field and
  a readout, for a fact nothing currently reads. The segment already records
  `actual_end`; if a reason to audit provenance appears, it can be added then.
- Everything downstream — `cancelSegmentExpiry`, `performSegmentEnd`,
  teardown-on-last-segment, mic revoke, `notifyDebateChanged` — is reused
  unchanged. A new ending path that skips any of those is the failure mode
  this bullet exists to prevent.

### The moderator's third zone

The moderator's right-hand zone is **tabbed: Run of show | Notes**, defaulting
to Run of show. Without the tab the moderator silently loses note-taking,
which they have today in their second tab — and removing the link to that tab
without replacing what it held would be taking a capability away under cover
of a layout change.

`ModeratorPanel`'s contents become the Run of show tab: the segment
start/end/repeat controls, prep time for each speaker, and end debate. Two
changes while moving it:

- The destructive controls carry the consequence at the point of action — that
  ending releases the LiveKit egress, the Mux stream and the transcription
  worker — rather than in documentation elsewhere.
- `SegmentTimer`, `PrepTimeDisplay` and `BonusTimeDisplay` come out of this
  panel, because the header now carries all three for every seat.

### What goes away

- The "Open transcript & notes ↗" link in `InnerRoom`. Nothing should send a
  speaker or a moderator to the observer page any more.
- `BonusTimeDisplay` as a separate component, folded into the header pools.
- `SpeakerView`'s large centred overlay, whose job — telling the active speaker
  it is their turn, with a big clock — is now done by the header clock growing
  and the frame changing. Confirm before deleting; if it survives, it must not
  cover a tile.

---

## Calls I made

These were not decided in conversation. A builder may overrule any of them
with a reason, but should do so deliberately.

1. **No shared layout component with the observer page.** `DesktopLayout`
   mounts an HLS player and the cockpit must never mount one. Extracting a
   common shell now puts the one forbidden thing one prop away from the one
   page that must not have it. Write the cockpit's shell beside it and revisit
   if a third caller ever appears.
2. **Panel open/closed state is derived, not stored.** It is a function of the
   active segment plus an override that the segment change clears. Persisting
   it per machine would mean a speaker returning to a debate with their
   checklist hidden during the one segment they need it.
3. **Hidden video feeds are per debate, not persisted.**
4. **The transcript keeps its existing selection behaviour**, including the
   auto-scroll hold while a selection is being made (`lib/transcript/auto-scroll.ts`).
   Nothing about quoting into the checklist changes.
5. **Keyboard shortcuts follow the observer page's convention** — a letter per
   zone, suppressed while typing — rather than inventing a second scheme.
6. **The moderator's panels default to open**, with no focus mode. A moderator
   never holds the floor, so there is no moment when their tools should recede.
7. **The waiting room shows to every seat, not only the moderator.**
8. **The moderator's zone is tabbed rather than losing notes.**
9. **Prep counts as a phase change for the override**, so panels return to
   their defaults when prep starts and again when it ends.
10. **The Phase 5 UAT runbook is rewritten in this branch.**
    `.planning/phases/05-notes/05-UAT-RUNBOOK.md` is written around Tab A /
    Tab B, including "mute Tab B or wear headphones" and "Tab B does not keep
    the debate alive". This work invalidates about a third of it. Shipping the
    cockpit while leaving a runbook that describes a UI nobody has any more is
    how the next sitting derails. Checks 4, 6 and 7 need re-planning against
    one tab.

## Left to the builder

- Exact Tailwind classes, spacing and type scale; match the existing dark
  surfaces rather than introducing new ones.
- Whether to drive the three zones with `react-resizable-panels` (as
  `DesktopLayout` does) or with a plain CSS grid. The collapse behaviour is
  the deciding factor; both are acceptable.
- Minimum and default zone sizes.
- Which letters the keyboard shortcuts use.
- Icon choices for the hide-feed and collapse controls.
- Whether `SpeakerView` is deleted or reduced.

---

## Deviations from this spec, as built

Three places where the code knowingly does something else. Recorded here
because the alternative is a future reader finding code that contradicts an
approved spec with no record of why — all three were decided in the final
whole-branch review on 2026-12-02 and are in `lib/debate/segment-rail.ts` and
`components/debate/cockpit/SegmentRail.tsx`.

**1. The rail's emphasis keys on `bonus_seconds_used > 0`, not on
`elapsed > allocated_seconds`** (against the second bullet of "The segment rail"
above). The spec gives a rule *and* its reason — "because the difference came
out of someone's bonus pool" — and the two disagree. `start_prep_time` pauses
an already-active segment, so up to four minutes of prep sit inside
`actual_end − actual_start` while the clock is stopped and the pool is
untouched: a segment with prep taken in it read as minutes over, in bold red,
beside a pool readout correctly showing nothing spent. The elapsed figure is
still wall-clock, exactly as the first bullet says. Only the emphasis moved, to
the thing the spec said it meant.

**2. The rail's boxes are not keyboard-focusable** (against the fourth bullet).
`role="group"` plus `tabIndex={0}` on seven `<li>`s took the items out of the
list in the accessibility tree and put seven stops that do nothing in front of
every real control on the page. Removing the tabindex is a **real loss and is
accepted as one**: a sighted keyboard-only user can no longer bring up the
tooltip, and so can no longer tell the two CX boxes apart, which is the one
thing that bullet exists for. A screen-reader user is unaffected — the full
name, the allotment and what the segment used are on `aria-label`, which a
`listitem` carries — and a pointer gets the same string from `title`. Seven
dead tab stops ahead of every control was the worse trade. A roving tabindex
over the rail would give both and is the obvious follow-up.

**3. The current segment's box is tinted but not taller** (against the third
bullet). The tint by side is built; the extra height is not. The rail sits
inside the header whose measured height (~169px) is what `CockpitStage`'s
arithmetic divides the stage against, and a box that grows when the first
segment starts moves the whole page under it mid-sitting — which is the same
reflow the spec's own "the space below it stays empty" clause exists to
prevent, one level up. Doing it properly means every box reserving the taller
height from the start, which is a bigger change than that review should make.
Deferred, not dropped.
