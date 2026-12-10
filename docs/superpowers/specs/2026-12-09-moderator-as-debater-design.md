# The moderator can take a side — design

**Date:** 2026-12-09
**Status:** design, awaiting approval
**Author:** Chris Andrews with Claude
**Follows:** nothing directly. It leans on `2026-11-20-debate-abandon-watch-design.md`
for presence, and on PR #117 (`lib/debate/user-role.ts`) for what happens when one
person holds two seats.

---

## Intent

A debate needs three live humans today: two speakers and a moderator. That is a
hard scheduling floor, and for a volunteer-run product it is the floor that
actually binds. Chris:

> "The moderator gets one merged surface. Creator is still default moderator.
> Moderator can claim Affirmative or Negative."

So: the person who creates a debate may also take a side, and the sitting runs
with two people in the room instead of three. The moderator still moderates —
they keep the clock, the rail and the room — and they also speak when the
schedule reaches their side.

**Why this is cheap to build.** The data model already permits it and nobody
planned it that way. `listening.debate_speakers` is one row per *seat*, not per
person, and there is no unique constraint on `(debate_id, user_id)` — only
`livekit_identity` is `UNIQUE`. `lib/debate/user-role.ts` already names this exact
case in its doc comment ("a moderator who also speaks later") because PR #117 hit
it from the other direction. And the whole LD schedule in `lib/debate/segments.ts`
is keyed on the **role** — `affirmative`, `negative` — never on a person, so
clocks, prep pools, bonus pools and banking work untouched when the chair happens
to occupy a speaking role.

**So there is no migration.** That is the headline, and it is worth stating
plainly because it sets the size of this project: the schema is already right,
and everything below is about four places that assume three distinct humans.

**Why now.** Chris:

> "I believe we've built stronger safeguards in place to prevent the debate from
> running indefinitely unattended, and this is what that work was preparing us
> for."

That is the correct read. The abandon watcher (#167), the idle clock, the
periodic egress sweep (#165) and the guarded status writes (#168) exist so that a
debate cannot outlive the people in it. Two-person debates make rooms emptier and
sittings more frequent, which is exactly the pressure those watchers were built
to take. This project spends that safety margin on purpose.

---

## Goals

1. The creator of a debate may claim `affirmative` or `negative` at creation
   time, in addition to the moderator seat they always get.
2. A dual-seated person gets **one** surface that carries both the moderator rail
   and the speaker cockpit, not two pages and not a toggle.
3. Their words are attributed to the side they are speaking for, not to the chair.
4. They are never muted by the segment schedule while they are chairing.
5. The abandon watcher counts them as exactly one person present, and a two-person
   debate is never mistaken for an empty room.
6. Clocks, prep, bonus and banking behave as they do today, with no new arithmetic.

## Non-goals

- **Changing the format.** Seven segments, 1920 speaking seconds, 240 of prep, 60
  of bonus. `lib/debate/segments.ts` is untouched.
- **A debate with no moderator at all.** Somebody still chairs. This is three
  seats held by two people, not two seats.
- **Both speaking seats to one person.** A debate is between two sides, and one
  person cannot hold them both. §2.3 enforces it.
- **Letting a moderator claim a side after the debate was created.** Creation time
  only, for this round. §9.1 says why.
- **`panelist`.** Still unused in v1.
- **Observers noticing.** The audience sees a debate with two named sides, as
  always. §7.

---

## 1. The shape: one person, three rows

A debate creates three `debate_speakers` rows today, in `lib/debate/create.ts`:
affirmative and negative unclaimed (`user_id IS NULL`), moderator claimed by the
creator. A moderator-as-debater sitting creates the same three rows, with the
creator's `user_id` on **two** of them — the moderator seat and the side they
chose.

Nothing else about the row changes. Each seat keeps its own `id`, its own
`display_name`, its own `livekit_identity`, its own `bonus_time_seconds` and
`prep_time_seconds`. The pools belong to the *seat*, which is what makes the
accounting in `2026-12-03-automatic-prep-and-banking-design.md` survive this
project without a line of change: the moderator seat has pools nobody spends, and
the speaking seat has pools that deplete exactly as any speaker's do.

🔴 **The two rows are not interchangeable and must never be merged.** The
temptation, on seeing one person with two rows, is to collapse them. Do not. The
speaking seat is what the segment schedule, the transcript, the bonus pool and the
banking invariant all point at; the moderator seat is what ownership, the rail and
`roomAdmin` point at. They answer different questions about the same person.

---

## 2. Creation

### 2.1 The input

`CreateDebateInput` gains one optional field:

```ts
/** The side the creator will also speak for, if they are debating as well as
 *  chairing. Omitted for an ordinary three-person debate. */
moderatorSide?: 'affirmative' | 'negative';
```

`POST /api/debates` accepts it, validated with
`z.enum(['affirmative', 'negative']).optional()`.

### 2.2 The write

The three-row insert in `create.ts` sets `user_id` on the chosen side as well as
the moderator seat. The chosen side's `display_name` is the moderator's own
display name rather than a name typed into the form — they are the speaker, so the
form should stop asking for that side's name when the box is ticked.

### 2.3 What stops both sides

`moderatorSide` is a single enum, not a set, so the type system already prevents
claiming both. Nothing further is needed; the non-goal is enforced by the shape of
the input rather than by a check that could drift.

### 2.4 The form

`CreateDebateForm` grows a checkbox — *I'm debating too* — and, when ticked, a
two-way choice of side. Ticking it replaces that side's name field with the
moderator's own name, shown read-only, so it is visible what the audience will
see.

---

## 3. Identity and presence

🔴 **This is the section that can cancel a live debate, and it is the only part of
this project that can.** CLAUDE.md is explicit that `debate_speakers.livekit_identity`
is the abandon watcher's **allowlist**, not a headcount: the room also holds the
transcription worker and the egress recorder, and counting those meant no room was
ever empty and nothing was ever ended. A human who joins without a row in that
column is invisible to it, the room reads empty, and the watcher cancels a debate
with people still in it.

### 3.1 The moderator-debater joins once, on their speaking identity

They hold two identities but are one person in one browser, so they occupy one.
**They join on the speaking seat's identity.** Not the moderator seat's.

This follows from attribution and is not a free choice. `lib/transcription/worker.ts`
builds `speakerMap: livekit_identity -> debate_speakers.id` and stamps every
transcript row's `speaker_id` from the identity of the publishing participant. Join
on the moderator identity and every word of their own constructive is attributed to
the chair — the record would show a moderator delivering the affirmative case, and
Goal 3 is lost. The egress composite follows the same identity, so the video would
disagree with the transcript in the same direction.

### 3.2 The count is still right

`countParticipants` filters LiveKit's live participant list against the allowlist
and counts matches. The moderator seat's identity sits in the allowlist and is
never present; the filter simply never matches it. One person in the room produces
a count of 1. The watcher asks "is anyone running this debate", and 1 is the true
answer.

🔴 **The allowlist must keep both identities in it.** It is built by
`array_agg(ds.livekit_identity)` over every seat (`lib/debate/abandon-watch.ts`),
and the instinct to "clean up" by excluding a seat nobody occupies is the exact
mistake that makes a room read empty. An identity in the allowlist that nobody
holds costs nothing. An identity held by somebody and missing from the allowlist
cancels their debate.

### 3.3 What the moderator seat loses by not being joined

`mintToken` grants `roomAdmin: true` only for `role === 'moderator'`, and the token
route derives that role from the seat (`slot.role === 'moderator' ? 'moderator' : 'speaker'`).
Joining on the speaking seat therefore yields a token **without** `roomAdmin`.

This is safe today, and the reason is worth recording: every privileged room action
this app performs — `setMicPermission`, `listParticipants`, egress start and stop —
runs server-side through `getRoomService()`, authenticated with the API key and
secret, from a route handler that has already checked the caller. No client-side
code path depends on a participant's `roomAdmin` grant. The grant is vestigial.

🔴 **If a future change gives the client a reason to need `roomAdmin`, this breaks
quietly** — the moderator-debater would be the only chair in the product without
it, and only in two-person sittings. Either grant `roomAdmin` for a token minted on
a seat whose holder also holds the moderator seat, or keep every privileged action
server-side. The second is the existing rule and the better one.

---

## 4. The microphone

This is where a correct-looking implementation fails in the room, so it gets its
own section.

`micPermissionTargets` (`lib/debate/mic-targets.ts`) currently filters to seats
that are **claimed** (`user_id !== null`) and **not the moderator**, then grants
`canPublish` only to the side whose turn it is. The moderator is excluded on
purpose: their mic is manual, always available, because they run the debate out
loud and `canPublish: false` would mean moderating over a separate call.

A moderator-debater's speaking seat is claimed and is not the moderator seat, so
today's code would mute them for six of the seven segments — including every gap,
where the chair has to introduce the next speaker. They would be silenced while
chairing, which is the one thing the moderator exemption exists to prevent.

### 4.1 The rule

**A speaking seat held by the debate's moderator is exempt from mic scheduling,
exactly as the moderator seat is.** `micPermissionTargets` learns which `user_id`
holds the moderator seat and filters out any seat held by that user.

```ts
const chair = seats.find(s => s.role === 'moderator')?.user_id ?? null;
return seats
  .filter(seat => seat.role !== 'moderator')
  // A chair who also debates keeps the manual, always-on mic that chairing
  // needs. Scheduling their speaking seat would mute them in every gap.
  .filter(seat => chair === null || seat.user_id !== chair)
  .filter(seat => seat.user_id !== null)
  .filter(seat => seat.livekit_identity)
  .map(/* ... unchanged ... */);
```

The function is pure and already has tests; this is a filter and a test case, not
a redesign.

### 4.2 What this gives up, deliberately

Turn-taking stops being *enforced* for the moderator-debater. They can speak out
of turn, because their mic is always live.

That is the right trade and it is the same trade already made for every moderator:
the chair's mic has never been on the schedule. A chair who speaks out of turn in
their own debate is a chair problem, not a permissions problem, and the clock still
runs against whoever's segment it is. The alternative — scheduling their mic —
means a moderator who cannot call time, which is worse and self-evidently so.

---

## 5. The merged surface

Chris chose one merged surface over a toggle. The merged surface is the moderator
view with the cockpit's speaker affordances folded into it, not the cockpit with a
rail bolted on — the rail is the thing that must never be more than one click away,
because it is how the debate advances.

### 5.1 What merges

- **The rail stays.** Start, End, repeat, prep, End debate: unchanged, always
  present, in its usual place.
- **The cockpit's own-speech affordances appear when the active segment belongs to
  the moderator's side**: their running clock, their bonus and prep pools, their
  rebuttal checklist.
- **When it is the other side's turn**, the surface is today's moderator view with
  one addition: the moderator's own pools stay visible, because what they have left
  changes how they chair the gap.

### 5.2 The thing that gets easier

#136 already lets a speaker end their own segment. A moderator-debater mid-speech
does not have to reach for a different control to finish — ending their own segment
is the same press either way. This is the one piece of groundwork that already fits
without modification.

### 5.3 The thing to watch

🔴 **The 4-state timer visual must stay identical.** CLAUDE.md requires normal /
warning / red_mode / expired to look the same on every surface, and the merged
surface is a new surface. It renders the same component with the same state; it does
not get its own treatment because it is showing two things at once.

---

## 6. Role resolution

`resolveParticipantRole` returns `moderator` for anyone holding a moderator seat.
It stays exactly as it is.

That is the decision, not an oversight. PR #117 set that precedence after a real
bug in which heap order silently decided someone's role, and the merged surface is
precisely what makes the precedence safe: a dual-seated person resolving to
`moderator` now lands on a surface that *contains* their speaker affordances, so
nothing is lost by the moderator seat winning. The alternative — flipping
precedence, or returning a new `moderator_speaker` role — would mean every consumer
of `UserRole` learning a fourth case, and the ones that forgot would fail the way
#100 failed: silently, by showing someone the wrong thing.

What the merged surface needs beyond the role is "does this moderator also hold a
side, and which" — a separate question with a separate answer, resolved from the
same seat rows:

```ts
/** The side a moderator also speaks for, if any. Null for an ordinary chair. */
export function moderatorSide(
  seats: readonly SpeakerSeat[],
  userId: string | null,
): 'affirmative' | 'negative' | null
```

One pure function beside `resolveParticipantRole`, in the same module, tested the
same way. `useUserRole` returns it alongside the role.

---

## 7. What the audience sees

Nothing new. The observer page lists two sides with their display names, and the
moderator-debater's side carries their name like any speaker's. The transcript
attributes their words to that side (§3.1). A viewer who knows the person is
chairing can work it out; a viewer who does not sees an ordinary debate, which is
correct, because it is one.

No badge, no label, no "moderator is also debating" notice in v1. If it turns out
to matter for perceived fairness, it is a copy change on a page that already has
the data.

---

## 8. Invariants

The banking equality from the prep-and-banking design holds unchanged, per debater
seat:

```
bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used)
    = 60 + SUM(banked_seconds)
prep_time_seconds  + SUM(prep_pool_seconds_used)
    = 240
```

A moderator-debater's **speaking seat** satisfies both exactly as any speaker's
does. Their **moderator seat** satisfies both trivially, with every term zero and
the pools untouched at 60 and 240 — nothing debits a moderator seat, because every
charging path keys on the segment's speaker.

🔴 **Do not "tidy" this by zeroing the moderator seat's unused pools.** The equality
is checked per seat; a moderator seat with `bonus_time_seconds = 0` and no
`banked_seconds` breaks it, and the check would then report a real-looking
accounting fault on every debate ever run.

New invariant, from §2.3:

```
A debate has at most one seat per user per side, and no user holds both
'affirmative' and 'negative' in the same debate.
```

---

## 9. Open questions

### 9.1 Claiming a side after creation

Out of scope here, and the reason is the mic. Claiming mid-debate flips a seat from
unclaimed to claimed, which changes what `micPermissionTargets` returns at the next
transition — and if the claimer is the chair, §4.1's exemption starts applying to a
seat that was being scheduled a moment ago. That is a state change in the middle of
a running clock, and it wants its own design. Creation-time only is the whole of
the decision for now.

### 9.2 What happens if the moderator-debater drops

A three-person debate that loses its moderator still has two speakers in the room,
so the abandon watcher sees 2 and the debate survives until someone ends it. A
two-person debate that loses its moderator-debater drops to **one** participant, and
a debate with one person in it is not obviously abandoned — the other speaker is
sitting there waiting. The watcher's rule is "empty of speakers and moderator",
so a count of 1 keeps the debate alive and the idle clock takes over, which is the
right outcome and needs no change. Worth a line in the verification runbook rather
than code.

### 9.3 Does the moderator-debater need a second browser for anything?

No, and it should be stated so nobody builds for it. One identity, one connection,
one surface. If someone opens the moderator seat's link in a second tab they will
get a token for the moderator identity and appear as a second participant — harmless
for the count (it is a real presence in the allowlist) but it would publish a second
audio track into the room and the transcript. §10 includes a test for it; if it
proves to be a foot-gun in practice, the fix is to refuse a token for a seat whose
holder is already present on another seat.

---

## 10. Test plan

Unit, all pure, all beside existing tests:

1. `micPermissionTargets` omits a speaking seat whose `user_id` matches the
   moderator seat's — and still schedules the opposing side normally.
2. `micPermissionTargets` is unchanged for an ordinary three-person debate
   (regression; the existing cases must all still pass).
3. `moderatorSide` returns the side for a dual-seated chair, `null` for an ordinary
   chair, `null` for a speaker, `null` for `userId === null`.
4. `resolveParticipantRole` still returns `moderator` for a dual-seated user
   (regression — this is the PR #117 behaviour, asserted on purpose).
5. `createDebate` with `moderatorSide: 'affirmative'` writes the creator's
   `user_id` on two rows, leaves `negative` unclaimed, and gives all three distinct
   `livekit_identity` values.
6. `POST /api/debates` rejects a `moderatorSide` that is not one of the two sides.

Integration / sitting, in the verification runbook:

7. Two browsers, one debate. The chair claims affirmative. Run all seven segments.
   Assert: the chair is audible in every gap; the transcript attributes their
   constructive to the affirmative seat and their chairing to... (see §9.3 — with
   one identity, all of it lands on the affirmative seat, which is the known and
   accepted consequence of §3.1).
8. The chair closes their tab mid-debate. Assert the debate is not cancelled while
   the remaining speaker sits in the room (§9.2).
9. Both leave. Assert the abandon watcher ends it within its grace window and
   `teardownDebateMedia` releases egress, Mux and the transcription worker.

🔴 **Test 7 exposes a real limitation, and it is better to name it than to discover
it in a sitting.** With one identity, *everything* the moderator-debater says is
attributed to their speaking seat — their chairing included. "Thirty seconds
remaining" will appear in the transcript as affirmative speech. That is the price of
§3.1, and it is the right price, because the alternative attributes their actual
argument to the chair. If it proves intolerable, the fix is not a second identity;
it is segment-aware attribution — stamp `speaker_id` from the *active segment's*
speaker when the publisher holds both seats — and that is a separate project with
its own correctness questions.

---

## Summary of changes

| File | Change |
|---|---|
| `lib/debate/create.ts` | `moderatorSide` input; set `user_id` on the chosen side |
| `app/api/debates/route.ts` | accept and validate `moderatorSide` |
| `app/moderator/new/CreateDebateForm.tsx` | checkbox, side choice, name field swap |
| `lib/debate/mic-targets.ts` | exempt a chair-held speaking seat (§4.1) |
| `lib/debate/user-role.ts` | add `moderatorSide`; `resolveParticipantRole` unchanged |
| `hooks/useUserRole.ts` | return `moderatorSide` alongside the role |
| the moderator surface | fold in the cockpit's own-speech affordances (§5) |
| **no migration** | the schema already allows it (§Intent) |
