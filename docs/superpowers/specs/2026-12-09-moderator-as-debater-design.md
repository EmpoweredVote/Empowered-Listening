# The moderator can take a side — design

**Date:** 2026-12-09
**Status:** design, awaiting approval
**Author:** Chris Andrews with Claude
**Follows:** nothing directly. It leans on `2026-11-20-debate-abandon-watch-design.md`
for presence, on PR #117 (`lib/debate/user-role.ts`) for what happens when one
person holds two seats, and on PR #157, which turned the moderator panel into the
one cockpit this project needs.

---

## Intent

A debate needs three live humans today: two speakers and a moderator. That is a
hard scheduling floor, and for a volunteer-run product it is the floor that
actually binds. Chris:

> "The moderator gets one merged surface. Creator is still default moderator.
> Moderator can claim Affirmative or Negative."

And, on what that moderator may do with their microphone:

> "The moderator in a 2 person can't speak when they want but are constrained as
> the other speaker is constrained. The moderator is a light touch with the
> speaking seat the primary."

So: the person who creates a debate may also take a side. When they do, they are
**a debater first**. They hold the controls, but they do not hold a privileged
microphone — their mic obeys the segment schedule exactly as their opponent's
does. Chairing a two-person debate is done with the rail, not with the voice.

**Why this is small.** Three separate pieces of the codebase already anticipate it,
none of them on purpose:

- `listening.debate_speakers` is one row per **seat**, and there is no unique
  constraint on `(debate_id, user_id)` — only `livekit_identity` is `UNIQUE`. One
  person can hold two seats today. **There is no migration.**
- `lib/debate/segments.ts` keys the whole LD schedule on the **role** —
  `affirmative`, `negative` — never on a person. Clocks, prep pools, bonus pools
  and banking are untouched by this project.
- `lib/debate/advance-slot.ts` already separates **authority** from
  **presentation**: `isModerator` decides who may Start, Repeat and Pause, while
  `viewerRole` only picks a button's label. A moderator-debater is precisely
  `{ isModerator: true, viewerRole: 'affirmative' }` — a combination the cockpit
  can already render and that nothing produces yet.

**Why now.** Chris:

> "I believe we've built stronger safeguards in place to prevent the debate from
> running indefinitely unattended, and this is what that work was preparing us
> for."

That is the correct read. The abandon watcher (#167), the idle clock, the periodic
egress sweep (#165) and the guarded status writes (#168) exist so a debate cannot
outlive the people in it. Two-person debates make rooms emptier and sittings more
frequent — exactly the pressure those watchers were built to take.

---

## Goals

1. The creator may claim `affirmative` or `negative` at creation, in addition to
   the moderator seat they always get.
2. One surface. They see the cockpit as a debater, with the advance controls on it.
3. Their words are attributed to the side they speak for, not to the chair.
4. **Their microphone is constrained exactly as their opponent's is** while a
   segment runs. No privileged mic.
5. A pause never silences the person who pressed it, and the moderator can turn
   any debater's microphone on or off while the clock is stopped.
6. The abandon watcher counts them as one person present.
7. Clocks, prep, bonus and banking behave as they do today. No new arithmetic.

## Non-goals

- **Changing the format.** Seven segments, 1920 speaking seconds, 240 of prep, 60
  of bonus. `lib/debate/segments.ts` is untouched.
- **A debate with no moderator.** Somebody still chairs. Three seats, two people.
- **Both speaking seats to one person.** §2.3.
- **Claiming a side after creation.** §9.1.
- **`panelist`.** Still unused in v1.
- **A spoken-moderation two-person debate.** Ruled out by the decision above, and
  §4 is the whole consequence.
- **A moderator mic control outside a pause.** §4.4 is scoped to a paused segment;
  letting it reach a running clock would undo §4.1 by hand.

---

## 1. The shape: one person, three rows

Three `debate_speakers` rows as today. The creator's `user_id` goes on **two** of
them — the moderator seat and the side they chose. The third is unclaimed and
waits for the opponent's link.

Each seat keeps its own `id`, `display_name`, `livekit_identity`,
`bonus_time_seconds` and `prep_time_seconds`. Pools belong to the *seat*, which is
why the accounting in `2026-12-03-automatic-prep-and-banking-design.md` survives
this project unchanged: the moderator seat holds pools nobody spends, and the
speaking seat depletes exactly as any speaker's does.

🔴 **The two rows are not interchangeable and must never be merged.** The
speaking seat is what the schedule, the transcript, the pools and the banking
invariant point at. The moderator seat is what ownership and the rail's authority
point at. They answer different questions about the same person.

---

## 2. Creation

### 2.1 The input

`CreateDebateInput` gains one optional field:

```ts
/** The side the creator will also speak for, if they are debating as well as
 *  chairing. Omitted for an ordinary three-person debate. */
moderatorSide?: 'affirmative' | 'negative';
```

`POST /api/debates` accepts it as `z.enum(['affirmative', 'negative']).optional()`.

### 2.2 The write

The three-row insert in `lib/debate/create.ts` sets `user_id` on the chosen side as
well as on the moderator seat. That side's `display_name` becomes the moderator's
own display name rather than a name typed into the form — they are the speaker, and
that is the name the audience will see.

### 2.3 What stops both sides

`moderatorSide` is a single enum, not a set, so the input's shape prevents it. No
check to drift.

### 2.4 The form

`CreateDebateForm` grows a checkbox — *I'm debating too* — and, when ticked, a
two-way choice of side. Ticking it replaces that side's name field with the
moderator's own name, shown read-only.

---

## 3. Identity and presence

🔴 **This is the only part of this project that can cancel a live debate.**
CLAUDE.md is explicit that `debate_speakers.livekit_identity` is the abandon
watcher's **allowlist**, not a headcount: the room also holds the transcription
worker and the egress recorder, and counting those meant no room was ever empty
and nothing was ever ended. A human who joins without a row in that column is
invisible to the watcher, the room reads empty, and a debate with people in it is
cancelled.

### 3.1 They join on their speaking identity

They hold two identities and are one person in one browser, so they occupy one:
**the speaking seat's**. This follows from attribution and is not a free choice.
`lib/transcription/worker.ts` builds `speakerMap: livekit_identity -> debate_speakers.id`
and stamps every transcript row's `speaker_id` from the publishing participant's
identity. Join on the moderator identity and their own constructive is attributed
to the chair. The egress composite follows the same identity, so the video would
disagree with the transcript in the same direction.

Concretely, they open their **speaker** link —
`/join/speaker/[debateId]?s=<their speaking seat id>`. That route already gates on
the seat being a speaking seat, which it is. No join route changes.

### 3.2 The count is still right

`countParticipants` filters LiveKit's live participant list against the allowlist
and counts matches. The moderator seat's identity sits in the allowlist and is
never present; the filter simply never matches it. One person in the room gives a
count of 1, which is the true answer to "is anyone running this debate".

🔴 **Both identities must stay in the allowlist.** It is built by
`array_agg(ds.livekit_identity)` over every seat. The instinct to "tidy up" by
excluding a seat nobody occupies is the exact mistake that makes a room read empty.
An unoccupied identity in the allowlist costs nothing; an occupied identity missing
from it cancels a debate.

### 3.3 What the moderator seat gives up by not being joined

`mintToken` grants `roomAdmin: true` only for a token minted on the moderator seat,
so a moderator-debater's token has no `roomAdmin`.

Safe today, and worth recording why: every privileged room action this app performs
— `setMicPermission`, `listParticipants`, egress start and stop — runs server-side
through `getRoomService()` with the API key and secret, from a route handler that
has already checked the caller. No client path depends on a participant's
`roomAdmin`. The grant is vestigial.

🔴 **If a future change gives the client a reason to need `roomAdmin`, this breaks
quietly** — the moderator-debater would be the only chair without it, and only in
two-person sittings. Keep privileged actions server-side.

---

## 4. The microphone

This section is the decision, so it states the rule, the code it implies, and the
three things it costs.

### 4.1 The rule: no change at all

`micPermissionTargets` (`lib/debate/mic-targets.ts`) filters to seats that are
claimed and **not the moderator seat**, then grants `canPublish` only to the side
whose turn it is. A moderator-debater's speaking seat is claimed and is not the
moderator seat, so it is already scheduled, identically to the opponent's.

**So `lib/debate/mic-targets.ts` needs no change, and that is the design, not an
accident of it.** The moderator *seat* keeps its always-on manual mic, and the
moderator-debater simply never occupies that seat in the room. The exemption exists
for a chair who is only a chair.

### 4.2 What it costs: they are muted during the opponent's time

During the opponent's segment they have `canPublish: false`, and permissions persist
until the next transition — so they are also muted in the **gap that follows** it.
They cannot introduce the next segment out loud, call time, or say "ready?".

This is what "constrained as the other speaker is constrained" means, and the rail
is what replaces the voice: Start, End, Repeat and the timer are all visible to
both people, so the debate advances by press rather than by announcement. In a
two-person sitting both participants can see the same clock, which is what makes
silent chairing workable at all.

Two moments are unaffected and worth knowing:

- **Before the first transition**, no permissions have been applied and the token's
  own grant stands, so both mics are live. A spoken welcome and topic introduction
  works normally — right up until the first Start.
- **Cross-examination** carries `activeSpeakerRole: 'both'`, so both are live.

### 4.3 Pause is carved out, and its default depends on who is in the room

`applyPauseMicPermissions` revokes **both debaters** whatever the segment is, and
its own comment explains why the moderator is exempt from it:

> "The moderator is not touched either way: a pause is not silence, and the one
> person who should be explaining is the one who can still be heard."

Under §4.1 a moderator-debater's mic lives on a debating seat, so today's pause
would **mute the person who paused** — the chair stops the debate to deal with
something and is silenced by their own press, with no way back to a microphone
except Resume, which undoes the thing they just did.

Chris, on a two-person debate:

> "carve out pause — during a pause both people can speak"

and on a three-person one:

> "in a 3 person, just the moderator can speak, but they can turn on the other
> two. Not default to removing their voices."

**So the default differs by who is in the room, and the moderator can override it
either way (§4.4).**

| | three people | two people |
|---|---|---|
| chair holds a debating seat | no | yes |
| on pause | moderator audible, debaters muted — today's behaviour | both debaters audible: open floor |
| moderator can then | turn either debater **on** | turn the opponent **off** |

The two rows are the same rule seen from both sides: **a pause always leaves the
chair audible, and never leaves them alone by accident.** In a three-person debate
the chair's voice is on the moderator seat, which pause has always left alone, so
muting the debaters costs the chair nothing. In a two-person debate the chair's
voice is on a *debating* seat, so the same mute would silence the person who
pressed pause — which is why that case opens the floor instead.

The branch is exactly one question, asked of the rows already in hand:

```ts
export async function applyPauseMicPermissions(
  debateId: string,
  segmentId: string,
  paused: boolean,
): Promise<void> {
  if (!paused) return applySegmentMicPermissions(debateId, segmentId);
  // ... same segment / speaker / room reads as today ...

  // 🔴 Does the chair debate? If so their microphone is on a debating seat,
  // and revoking the debaters would silence whoever just pressed Pause. Open
  // the floor instead: `micPermissionTargets(seats, 'both')` already yields
  // canPublish: true for every claimed debating seat, so this is the CX rule
  // reused rather than a new one.
  //
  // With a chair who only chairs, nothing changes: their seat is exempt from
  // this function already, so muting both debaters leaves exactly the one
  // person who should be explaining. §4.4 is how they bring the others back.
  const chair = speakerRows.find(s => s.role === 'moderator')?.user_id ?? null;
  const chairDebates =
    chair !== null && speakerRows.some(s => s.role !== 'moderator' && s.user_id === chair);

  const open = micPermissionTargets(speakerRows, 'both');
  const targets = chairDebates ? open : open.map(t => ({ ...t, canPublish: false }));
  await applyTargets(debateRows[0].livekit_room_name, targets);
}
```

Resume restores the segment's own rule in both cases, unchanged.

🔴 **Three-person debates keep today's behaviour exactly**, which is the point of
branching rather than opening the floor for everyone. An earlier draft of this spec
opened it unconditionally and would have changed how every existing debate pauses —
wider than this project should reach.

### 4.4 The moderator can turn a debater's microphone on or off

This control does not exist today and is in scope for this project.

**What exists now:** `TileControls` is self-mute only, on your own tile. No
moderator control reaches anyone else's microphone, and `app/api` has no
mic route at all — permissions are set by the server and only by the server, on
segment transitions, on pause and resume, and on bonus exhaustion. "They can turn
on the other two" is therefore a new control, a new route, and a new authorization
decision.

**Scope: while a segment is paused.** That is the case Chris named, it is where the
control has an unambiguous meaning, and it keeps the blast radius off the running
clock. Offering it mid-speech would let a moderator break turn-taking silently, and
§4.1 just finished deciding that turn-taking is enforced. Widening it later is one
guard and a line of copy.

**The route.** `PATCH /api/debates/[debateId]/mic`, body
`{ speakerId: uuid, canPublish: boolean }`, `runtime = 'nodejs'`.

🔴 Three conditions, all in the SQL, because the pool bypasses RLS:

1. the caller holds the **moderator seat** on *this* debate — the seat test, not
   just the `listening_moderator` role, which says only that they may moderate
   something;
2. the target seat is a **debating seat on this debate** — a moderator may not
   aim this at a seat in someone else's sitting;
3. the debate's current segment is **`paused`**.

Any of them failing is a 409 with one message, the way the schedule route answers
"not yours", "no such debate" and "already started" identically rather than
confirming what exists.

**The control.** A mic button on each debater's tile, visible to the moderator and
only while paused, reading the seat's current permission. It reuses `MicIcon` and
the one-press rule `TileControls` documents: *"A control named for an action
performs that action on one press."* It is not a menu.

🔴 **A manual grant does not survive the next transition.** Resume calls
`applySegmentMicPermissions`, which recomputes from the schedule and overwrites
whatever was set by hand. That is correct — the schedule is the authority once the
clock runs again — but it must be said in the interface, or a moderator will turn
someone on, resume, and watch it undo itself with no explanation. The copy belongs
on the control, not in a tooltip.

### 4.5 What pause costs the record

🔴 **Pause speech is transcribed, and against the paused segment.** The
transcription worker subscribes to published tracks, not to the clock, and
`deepgram-connection.ts` stamps each row with `segment_id`. So whatever is said
during a pause enters the record attributed to the segment that was stopped. That
is accepted for v1 — the record being honest about what was said in the room is
the product's whole premise — but it is the first time the transcript can contain
speech that was never part of a speech, and if it proves untidy the fix is to stop
the worker's writes while a segment is paused, not to re-mute the room.

---

## 5. The surface

Chris chose one merged surface, with the speaking seat primary. **It already
exists**, and that is the pleasant surprise of this project.

PR #157 replaced the moderator's tabbed panel with the one cockpit. `CockpitShell`
takes `viewerRole: 'affirmative' | 'negative' | 'moderator'` and renders the
controls from a separately-computed `isModerator`; `advanceSlot` keys Start, Repeat
and Pause on `isModerator` and uses `viewerRole` only to choose a label. The
combination this feature needs — a debater's `viewerRole` with a moderator's
authority — is already representable. Nothing produces it today.

### 5.1 The one line that has to change

`components/debate/DebateRoom.tsx`:

```ts
const mySeat = speakers.find(s => s.id === speakerId) ?? null;
const viewerRole = mySeat?.role ?? 'moderator';
const isModerator = mySeat?.role === 'moderator';   // <- this
```

`mySeat` is resolved from the **join link**, which is right and whose comment
already says why: *"one account can hold two seats in a debate, and the floor
belongs to a seat."* But `isModerator` is then derived from that same seat, so a
chair who joined on their speaking link loses Start, Repeat, Pause and End debate —
the entire rail.

Authority belongs to **holding** the moderator seat, not to having joined on it:

```ts
// 🔴 Not `mySeat.role`: a moderator who is also debating joins on their
// speaking seat (§3.1) and must keep the rail. The floor still belongs to the
// seat they joined on — only the authority is the account's.
const isModerator = speakers.some(s => s.role === 'moderator' && s.user_id === userId);
```

This closes a gap between code and comment that already exists:
`advance-slot.ts` documents `isModerator` as *"the seat is held"* — the account-level
reading — while `DebateRoom` implements the join-link reading. They agree today
only because nobody has held both.

### 5.2 The label defect this exposes

`advanceSlot` picks the end label as
`viewerRole === 'moderator' ? 'End segment' : "I'm finished"`.

For a moderator-debater ending **their own** segment, `"I'm finished"` is right. For
the same person ending a **paused opponent's** segment — which `isModerator` lets
them do — it also says `"I'm finished"`, which is wrong: they are not finished,
their opponent is being stopped. The label should follow whose segment it is, not
who is looking:

```ts
const endingOwnSegment = running.speaker_id != null && running.speaker_id === mySpeakerId;
label: endingOwnSegment ? "I'm finished" : 'End segment',
```

This is correct for ordinary chairs too (they never hold the running seat, so they
keep `End segment`) and for ordinary speakers (who can only ever end their own).

### 5.3 What stays fixed

🔴 **The 4-state timer visual is identical.** Normal / warning / red_mode /
expired must look the same on every surface — and this is not a new surface, it is
the existing one in a state it has not been in before. It renders the same
component with the same state.

---

## 6. Role resolution and routing

`resolveParticipantRole` is **unchanged**. It returns `moderator` for anyone holding
a moderator seat, and that precedence was set deliberately in PR #117 after heap
order silently decided someone's role.

That is safe here because it answers a different question from the one the surface
asks. The role says *what authority this account has in this debate*. The surface
is chosen by the **seat the join link named**, which `DebateRoom` already does. A
moderator-debater opening their speaker link gets the cockpit as a debater (§5) and
the rail from `isModerator` (§5.1); the role never has to grow a fourth case, and
no consumer of `UserRole` has to learn one — which is how #100 failed.

One new pure function beside it, for the places that need to know a chair is also
debating:

```ts
/** The side a moderator also speaks for, if any. Null for an ordinary chair. */
export function moderatorSide(
  seats: readonly SpeakerSeat[],
  userId: string | null,
): 'affirmative' | 'negative' | null
```

`useUserRole` returns it alongside the role.

---

## 7. What the audience sees

Nothing new. The observer page lists two sides with their display names, and the
moderator-debater's side carries their name like any speaker's. The transcript
attributes their words to that side (§3.1).

No badge and no "moderator is also debating" notice in v1. If it turns out to
matter for perceived fairness, it is a copy change on a page that already has the
data.

---

## 8. Invariants

The banking equalities hold unchanged, **per seat**:

```
bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used)
    = 60 + SUM(banked_seconds)
prep_time_seconds  + SUM(prep_pool_seconds_used)
    = 240
```

A moderator-debater's **speaking seat** satisfies both exactly as any speaker's
does. Their **moderator seat** satisfies both trivially, every term zero and the
pools untouched at 60 and 240, because every charging path keys on the segment's
speaker.

🔴 **Do not "tidy" this by zeroing an unused moderator seat's pools.** The check is
per seat; a moderator seat with `bonus_time_seconds = 0` and no `banked_seconds`
breaks the equality, and it would then report a real-looking accounting fault on
every debate ever run.

New invariant, from §2.3:

```
No user holds both 'affirmative' and 'negative' in the same debate.
```

---

## 9. Open questions

### 9.1 Claiming a side after creation

Out of scope, and the mic is why. Claiming flips a seat from unclaimed to claimed,
which changes what `micPermissionTargets` returns at the next transition — a state
change in the middle of a running clock. It wants its own design. Creation-time
only.

### 9.2 If the moderator-debater drops

A three-person debate that loses its chair still has two speakers, so the watcher
sees 2 and the debate survives. A two-person debate that loses its chair drops to
**one**, and one person in a room is not abandoned — the other is sitting there
waiting. The watcher's rule is "empty of speakers and moderator", so a count of 1
keeps it alive and the idle clock takes over. Right outcome, no code change; it
belongs in the verification runbook.

### 9.3 Pause — decided, not open

Resolved in §4.3 and §4.4: the pause default branches on whether the chair holds a
debating seat, and the moderator can override it in either direction. Recorded here
because an earlier draft opened the floor unconditionally, which would have changed
how **every existing three-person debate** pauses. It does not: a chair who only
chairs sees exactly today's behaviour, and the only new thing in their sitting is
the control in §4.4.

### 9.4 Attribution of chairing speech

With one identity, everything they say lands on their speaking seat — including
whatever chairing they do while their own mic is live. Under §4 that window is
small (before the first Start, during their own segment, during CX), so the
mis-attribution is much narrower than it would have been with an always-on mic.
Accepted for v1. The fix, if ever needed, is segment-aware attribution, not a
second identity.

---

## 10. Test plan

Unit, all pure, beside existing tests:

1. `micPermissionTargets` schedules a chair-held speaking seat **exactly like**
   the opponent's — muted on the opponent's segment, live on its own, live on CX.
   This asserts the decision; it is the regression guard against someone later
   "fixing" the chair's mute as a bug.
2. `micPermissionTargets` is unchanged for an ordinary three-person debate (all
   existing cases still pass).
3. `moderatorSide` returns the side for a dual-seated chair; `null` for an ordinary
   chair, a speaker, and `userId === null`.
4. `resolveParticipantRole` still returns `moderator` for a dual-seated user
   (PR #117 behaviour, asserted on purpose).
5. `isModerator` in `DebateRoom` is true for a chair joined on their speaking seat,
   and false for a speaker who holds no moderator seat.
6. `advanceSlot` labels: own running segment → `"I'm finished"`; opponent's paused
   segment with `isModerator` → `'End segment'`; ordinary chair → `'End segment'`.
7. `createDebate` with `moderatorSide: 'affirmative'` writes the creator's `user_id`
   on two rows, leaves `negative` unclaimed, and gives all three distinct
   `livekit_identity` values.
8. `POST /api/debates` rejects a `moderatorSide` outside the two sides.
9. `applyPauseMicPermissions` with `paused: true`, **chair who only chairs**:
   revokes both debating seats and never targets the moderator seat — today's
   behaviour, asserted as a regression guard.
10. `applyPauseMicPermissions` with `paused: true`, **chair who also debates**:
    grants both debating seats `canPublish: true`, so the person who pressed Pause
    is not silenced by their own press.
11. Resume restores the segment's rule in both cases, and a cross-examination
    resumes with both live.
12. `PATCH /api/debates/[debateId]/mic` (§4.4): 409 when the caller holds no
    moderator seat on this debate, when the target seat belongs to another debate,
    and when no segment is paused — all with the same message. 200 flips the one
    seat and touches no other.

Sitting, in the verification runbook:

13. Two browsers, one debate, chair on affirmative. Run all seven segments. Assert
    the chair is muted through the negative constructive and the gap after it, live
    through their own segments and CX, and that the rail advances the debate
    throughout.
14. Chair closes their tab mid-debate. Assert the debate is **not** cancelled while
    the remaining speaker sits in the room (§9.2).
15. Both leave. Assert the watcher ends it within its grace window and
    `teardownDebateMedia` releases egress, the Mux stream and the transcription
    worker.
16. Transcript spot-check: the chair's constructive is attributed to the
    affirmative seat, not the moderator seat.

---

## Summary of changes

| File | Change |
|---|---|
| `lib/debate/create.ts` | `moderatorSide` input; set `user_id` on the chosen side |
| `app/api/debates/route.ts` | accept and validate `moderatorSide` |
| `app/moderator/new/CreateDebateForm.tsx` | checkbox, side choice, name field swap |
| `components/debate/DebateRoom.tsx` | `isModerator` from the account's seats, not the joined seat (§5.1) |
| `lib/debate/advance-slot.ts` | end label follows whose segment it is (§5.2) |
| `lib/debate/user-role.ts` | add `moderatorSide`; `resolveParticipantRole` unchanged |
| `hooks/useUserRole.ts` | return `moderatorSide` |
| `lib/debate/mic-control.ts` | pause default branches on whether the chair debates (§4.3); three-person debates unchanged |
| `app/api/debates/[debateId]/mic/route.ts` | **new** — moderator turns a debater's mic on or off while paused (§4.4) |
| `components/debate/` tile controls | **new** — the moderator's per-debater mic button, paused only (§4.4) |
| `lib/debate/mic-targets.ts` | **no change** — the chair is scheduled like any debater (§4.1) |
| `components/debate/cockpit/*` | **no change** — the surface already composes (§5) |
| **no migration** | the schema already allows it |
