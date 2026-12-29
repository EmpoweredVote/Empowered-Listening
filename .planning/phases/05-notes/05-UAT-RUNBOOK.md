---
status: ready to run
phase: 05-notes
source: [05-UAT.md]
created: 2026-11-19
updated: 2026-12-02
against_commit: feat/speaker-cockpit (not yet on master)
supersedes: the 2026-12-01 revision written against b8e111e
---

# Three-person verification sitting — runbook

Everything still open in `05-UAT.md` is open for the same reason: **it needs more
than one human.** One sitting with three people in three different seats closes
all of it. This is the plan for that sitting.

Read the "Pre-flight" section before the other two are on a call. The 17 November
attempt died in its first five minutes with two people waiting, and the only
defence against that is one person proving the path alone first.

> **This revision replaces the one written on 1 December against `b8e111e`.**
> 🔴 **The two-tab setup it described no longer exists.** The speaker cockpit
> puts the transcript, the notes panel and the rebuttal checklist on the
> speaker's own page and the run of show on the moderator's, so nobody opens
> `/debates/<debateId>` any more except an observer. About a third of the old
> revision — the whole of its §2 "Each speaker runs two tabs", its echo warning,
> its Tab B hazard, and the placement of checks 4, 6, 7 and the export — told
> you to use a UI that is gone. If you have a printout from it, throw it away.
> §10 lists every change.
>
> The 2 December sitting (sitting 2 in `05-UAT.md`) already closed **B2 and
> B3** and re-confirmed transcript grouping and the Mux pipeline. 🔴 **It did
> not close B1** — this line said it had until 2026-12-11. What passed was the
> database half, now called `B0`; B1 is the on-screen transition and is still
> open, exactly as the check table below has always said. They are kept
> below because this sitting is the first one on the cockpit and the timer
> surfaces all moved, but a repeat pass on them is a confirmation, not a
> discovery. What is genuinely unexercised is checks **1, 2, 3, 5 (observer
> half), R2 and Export**, all of which need a third person — plus everything in
> §4a, which has never been run at all.

---

## 1. What this sitting is for

Six checks are open, and every one of them is blocked on people, not on code:

| Check | What it needs | Why it's still open |
|---|---|---|
| **2** | a signed-in non-participant | nobody available who wasn't in a seat |
| **5** (observer half) | same | same |
| **7** | a speaker selecting a line *as it arrives* | needs a live sitting |
| **R1** | a PDF exported from a debate recorded after `6bcd18d` | stored rows on `80110ad3` are word-level and no export can regroup them |
| **R2** | three tabs open through a whole debate | never run |
| **B1** | a segment running into bonus time | needs a live segment |

B2 and B3 — a segment left to expire on its own, and a bonus pool that does not
refill between segments — **passed on 2 December** and are repeated here only
because every timer surface moved into the cockpit. They cost nothing extra once
seven segments are running anyway.

**The cockpit itself has never been in front of anyone.** It is one commit old
and nothing on its branch had rendered in a browser before this sitting, so
these are new and they are the reason the sitting is worth holding again:

| Check | What it needs | Why it's new |
|---|---|---|
| **S1** (new) | a speaker pressing "I'm finished" on their own segment | #136. End-only; the moderator still starts the next one |
| **C1** (new) | every seat looking at the waiting room before kickoff | it used to be the moderator's alone |
| **C2** (new) | the moderator switching Run of show ↔ Notes with a note half typed | the moderator's notes used to live in a second tab |
| **C3** (new) | `V` / `T` / `N`, and folding a zone by its chevron | a folded zone must leave the tab order without losing what is typed in it |
| **C4** (new) | watching the panels fold as the floor changes hands | the behaviour the whole design rests on |
| **C5** (new) | the page after End debate | tiles, transcript and notes stay; "I'm finished" is gone |
| **C6** (new) | one speaker taking prep, with everyone watching their header | nothing has ever exercised prep on the cockpit, and prep has no server-side expiry |

R1 is still the one that matters most. PR #98 regroups transcript rows on
`speech_final` and moves `endpointing` from 10ms to 500ms, and **no unit test can
tell us whether 500ms puts the boundary where a reader expects it.** That is a
question about real speech. This sitting is the first and only evidence we will
get before deciding whether the knob is right.

---

## 2. Seats

Three humans, three seats, **and nobody holds two.**

| Seat | Person | Needs |
|---|---|---|
| Moderator | Chris | `listening_moderator` (held), desktop browser |
| Affirmative | Andrews *or* Ryan | any ev-accounts sign-in, desktop browser |
| Negative | the other one | same |
| Anonymous observer | a 4th browser window, signed out | nothing at all |
| Signed-in observer | see check 2 below | an account with no seat on this debate |

**The one-seat rule still holds, but not for the reason the old runbook gave.**
That reason — `useUserRole` taking whichever row came back first (#100) — is
fixed. PR #117 resolves a viewer's role by **precedence**: moderator, then
affirmative or negative, then observer. So a dual-seated account is no longer
order-dependent; it is predictably a *moderator*, which is worse for this
sitting, because checks 1, 2 and 3 exist precisely to tell the three roles apart.
Hold two seats and you will watch a speaker render as a moderator and have no way
to tell a real failure from the seating. If a seat has to be faked, fake it with
a second account, never with a second tab.

Speakers need **no special role** — `POST /api/debates/[debateId]/token` asks only
for a valid token and an unclaimed seat. Only the moderator needs the grant.

### Each seat runs one tab — the cockpit

**This is the change that makes this revision necessary.** Until now a speaker
ran a debate out of two tabs and had to remember to mute the second one. That
is over: everything a speaker or a moderator needs is on the page their own
join link opens.

- **A speaker opens `/join/speaker/<debateId>?s=<speakerId>` and nothing else.**
  One page: the video tiles, the segment clock, both bonus pools, the live
  transcript, and their notes with the **rebuttal checklist** inside them.
- **The moderator opens `/join/moderator/<debateId>?s=<speakerId>` and nothing
  else.** Same page, except the third zone is tabbed **Run of show | Notes**,
  defaulting to Run of show — start, end, repeat, prep per speaker, end debate.
- **`/debates/<debateId>` is for observers only now.** The "Open transcript &
  notes ↗" link is gone from both rooms. A speaker or moderator who opens the
  observer page is doing something this sitting is not testing, and will hear
  themselves.

🔴 **Nobody in a seat opens the observer page.** That page plays the broadcast
stream, and if video is working it will feed the other speaker's audio into
your own microphone. The cockpit has no player and cannot echo — that is the
point of it. If someone in a seat opens `/debates/<debateId>` out of habit,
close it. An echo loop also poisons R1.

**What the cockpit does on its own, that nobody has watched it do:**

- Which panels are open follows **who holds the floor**. While you speak, the
  transcript and notes fold to vertical rails and the tiles widen. While the
  other side speaks, both come back. During cross-examination the transcript is
  open and the notes are folded. During prep both are open. Clicking a chevron
  overrides it until the next segment or prep boundary. **A zone that folds
  while you are typing in it hands focus to the video**, so the rest of the
  sentence does not land on the `V`/`T`/`N` shortcuts.
- **The header carries two clocks, and only one of them moves at a time.**
  Normally it is the segment clock, big. The moment a speaker takes prep that
  clock freezes and drops to a small grey line showing what it stopped at, and
  a blue **Prep** countdown takes the big slot. Nothing ends prep on the
  server — the moderator does — so that countdown is the only thing on any
  screen saying how much of the four minutes is left.
- **The rail's red elapsed figure means bonus time was spent**, not "ran longer
  than its allotment". A segment with prep taken inside it ran longer by the
  clock and shows it, in plain type, because prep costs the pool nothing.
- **A folded panel is still there.** It narrows to a labelled rail with a
  chevron; a half-typed note survives the fold. `V`, `T` and `N` jump to the
  video, the transcript and the third zone, and expand it first.
- **The whole frame is the buzzer** — plain, amber at 25% left, red at 10%,
  pulsing red past the deadline, on every seat at once.
- **Any tile but your own can be dropped** with the eye control at its
  top-left; it comes back as a chip above the stage. Your own tile keeps the
  only mic and camera control on the page and cannot be hidden.

---

## 3. Pre-flight — Chris, alone, ~10 minutes

Do this **before** anyone else is on the call. Every step here is a step that has
already failed once.

1. 🔴 **Health, and the right build.**
   `https://listening.empowered.vote/api/health` returns 200 and reports the
   commit that is serving.

   **This revision tests the speaker cockpit, which is on
   `feat/speaker-cockpit` and is not on `master`.** Confirm the serving commit
   is the head of that branch (`git rev-parse feat/speaker-cockpit`, or
   whatever commit its PR merged as, once it has merged).

   **If the deploy is `master` and the cockpit's PR has not merged, the sitting
   is off.** You would be looking at the two-tab build this runbook no longer
   describes: **S1 and every one of C1–C6 would fail**, not because anything is
   broken but because the code under test is not deployed, and checks 4, 6 and
   7 would be run in the wrong place. Three people would lose an evening to it.
   The quickest way to tell from the browser: open a speaker link and look for
   the "Open transcript & notes ↗" button under the tiles. **If it is there,
   that is the old build.** Stop and say so.
2. **Sign in and create a debate** at `/moderator/new`. If this 403s, stop — the
   moderator gate is the 17 Nov failure and nothing after it will work. (It reads
   `public.user_roles` rather than the token, so a WorkOS sign-in is fine;
   `854fbc06` is the backup moderator if your own account is the problem.)
3. **Confirm the share screen hands you three links** at
   `/moderator/<debateId>/share`. Treat them as private — whoever opens a speaker
   link first takes that seat, permanently.
4. **Open the observer page** `/debates/<debateId>` in a signed-out window. It
   should render without errors. Whether it shows a player or a placeholder is
   the open question in §5, not a pass condition here.
5. **Claim nothing.** Do not open either speaker link yourself. That is how all
   three seats ended up on one account last time.

**Sign-in changed on 28 November and this is the one that will bite a returning
tester.** The access token now lives in page memory only, handed over from the
accounts API's httpOnly cookie — it is no longer in `localStorage` under
`ev_token`, and a `#access_token=` in the address bar is stripped and ignored
(audit F6-04, F6-05). Anybody who kept a Listening tab open from the November
sittings is running a build that no longer exists. **Everyone hard-reloads every
Listening tab before the sitting starts.** If someone appears signed out for no
reason, that is the cause, and signing in again fixes it.

If step 2 or 3 fails, the sitting is off and the fix is a code change, not a
retry. Say so before people clear their calendars.

---

## 4. The sitting — order of play

Budget **45 minutes**. A full Lincoln-Douglas debate is 32 speaking minutes plus
prep; you are not going to talk for 32 minutes. **The moderator ends each segment
early** with "End segment" as soon as the check for that segment is done — except
for the one segment reserved for B1/B2, which is left to run out. All seven
segments still have to be *started and ended*; the transitions are what B1, B2
and R2 are testing, not the talking.

### Phase A — seats, roles and the cockpit itself (covers checks 1, 3, C1–C3)

1. Chris sends each speaker their own link. Each opens it, signs in, lands in the
   room. Confirm in the Run of show tab that both seats show as claimed.
2. **C1 (new) — the waiting room, and the ten minutes before kickoff.** Before
   anything starts, *every* seat sees the per-seat connected/waiting readout
   **inside the video area**, not only the moderator. Both panel zones are open
   beside it. As each person arrives their row flips to "Connected" on
   everyone's screen. This used to be the moderator's alone, which is why
   nobody else could tell whether the other side had turned up.

   🔴 **And, before anyone presses Start, each of the three answers all four:**
   - *Can you see yourself?* Your own tile is below the waiting-room card, with
     your name on the picture.
   - *Can you mute and unmute yourself?* The mic button is on your own tile, at
     its bottom-right. Nobody else's tile has one.
   - *Can you choose a camera and a microphone?* The caret beside the mic
     button opens the device pickers. Switch camera and watch the picture
     change.
   - *Did anything refuse?* A browser that would not hand over the microphone
     or the camera says so **on your own tile**, in words. If you see that
     message, say so now — this is the whole reason to check before kickoff
     rather than at the buzzer.

   This is the window where a device problem is cheap. It is also the check
   that catches a specific regression: the waiting room once replaced the
   tiles entirely, which took the only mic, camera and device picker in the
   app off the page until segment 1 started. **If you cannot find your own
   tile here, stop and say so** — it is not a cosmetic difference.
3. **Check 1** — each speaker sees "Rebuttal checklist" above "Other notes" in
   their **own** third zone. *Both* speakers, not just one. This is the check
   that proves the dual-issuer identity path resolved the seat; a speaker
   silently classified as an observer loses the checklist and sees no error.
4. **Check 3** — Chris switches the third zone to its **Notes** tab and sees a
   flat "Notes" list, no checklist, no "+ Rebuttal" on hover. Then switches
   back to Run of show. **Type half a note first and switch tabs twice** — it
   must still be there (C2).
5. **C3 (new) — the shortcuts and the folds.** On one speaker's page: press
   `T`, then `N`, then `V`; each jumps to that zone and expands it if it was
   folded. Click a chevron to fold the transcript, then click it back. Nothing
   below the fold is reachable by Tab while it is folded.

### Phase B — the signed-in observer (covers checks 2, 5)

This needs one signed-in account with **no seat on this debate**. Two ways,
either is fine:

- a fourth person signs in and opens `/debates/<debateId>`, or
- a speaker signs in on a second account, or
- ~~**cheapest:** anyone signed in opens an *old* debate they have no seat on —
  `d72df79a-2bf5-400c-b134-fdb50b8d454a` works and needs no fixture.~~
  🔴 **Gone.** That debate has been deleted, and checked on 2026-12-11
  production holds three debates in all, with the tester seated on every one
  of them. There is no debate left to open seatless, so use one of the two
  routes above. The claim that a completed debate behaves the same in the
  notes panel still holds — there is just nothing to try it on.

🔴 **Do not free a seat by emptying `user_id`.** Since migration
`20261211023845` that is indistinguishable from an account deletion: a trigger
renames the holder to "Deleted member", clears their credentials and locks the
seat against ever being claimed again. `05-UAT.md` has the full note.

6. **Check 2** — one flat notes list. No "Rebuttal checklist" heading, no
   "+ Rebuttal" on hover.
7. **Check 5 (observer half)** — select text in a transcript line. **No popup.**
   The moderator half already passed on 18 Nov; repeat it here anyway, it costs
   ten seconds.

### Phase C — the debate (covers checks 4, 6, 7, S1, C4, C5, C6, R1, B1, B2, B3, R2)

8. Chris starts segment 1 (Affirmative Constructive). **Watch what happens to
   video** — see §5. The transcription worker starts either way.
9. **C4 (new) — focus follows the floor, and the tiles stay on screen.** The
   moment segment 1 starts, the **affirmative's** transcript and notes zones
   fold to rails and their tiles widen; the **negative's** stay open; the
   **moderator's** stay open. Nobody's panels disappear — a folded one is a
   labelled rail with a chevron. This is the single most visible behaviour of
   the cockpit and nothing has watched it happen.

   🔴 **Tile sizing, at a cross-examination segment, on a 1440×900 screen.**
   This is the one condition that has to be checked at that size and at a CX,
   because that is where the stage is widest and the arithmetic is worst.
   **All three tiles must be visible at once without scrolling the stage** —
   no part of any tile below the fold, and no scrollbar on the video area.
   Check the same at 1920×1080 if someone has that screen. A featured tile
   that pushes the other two off the bottom means tile height is being
   derived from stage width again, and cross-examination is exactly when a
   debater needs to see the person questioning them. Also press `V` and then
   the arrow keys: if a scrollbar did appear, the arrows must move it.

   **And check who is in the big tile during each CX:** the affirmative must
   see the **negative** and the negative must see the **affirmative** — each
   debater looking at the other, not at themselves. The moderator sees the
   affirmative. This is the same check in both CX segments, and getting a
   mirror in either one is a failure.

   **The label and the controls must sit on the picture**, not in black space
   below it. The name at bottom-left and the mic at bottom-right belong to the
   video; whether they are actually on it at the size the stage really is has
   never been seen by anyone's eyes.

   **Dropping a feed — described in §2 and exercised nowhere until now.** One
   speaker clicks the eye at the **top-left of the moderator's tile**. That
   feed becomes a "Show Mo" chip above the stage and the remaining tiles take
   the space; clicking the chip brings it back. Then confirm **your own tile
   has no eye on it at all** — it carries the only mic and camera control on
   the page, and hiding it would strand you muted with no way back.

   **And one question the code cannot answer.** Ask each speaker, out loud,
   once their first segment is over: *"Did you want your checklist while you
   were speaking?"* The automatic fold is this branch's biggest open design
   bet — it is a default rather than a setting, and only a sitting can say
   whether it is the right one. Write down what they say, in their own words,
   even if the answer is "didn't notice".
10. **Affirmative talks for ~60–90 seconds in full sentences**, with natural
    pauses. Not single words, not a monologue without breath. This is the R1
    evidence: `endpointing: 500` decides where one transcript row ends and the
    next begins, and only real speech tests it.
11. **Checks 4, 6 and 7 — all three now happen on the speaker's own page**, in
    the transcript zone beside their video, while the other side is speaking.
    They passed in November in a second tab; **the transcript panel has moved,
    and they have never been run where they now live.** The **negative** does
    all three while the affirmative is still talking:
    - **Check 4** — select text in a settled transcript line. The floating
      "Add to rebuttal list" button appears near the selection. Confirm it is
      not clipped by the zone's edge — the zone is narrower than the observer
      page's panel was.
    - **Check 6** — add it. The note lands in the checklist in the **third
      zone on the same page**, with the ❝ marker, and no tab switch happens.
    - **Check 7** — repeat on a line **as it arrives**. The note is created and
      there is **no 400 in the console**. The ❝ marker may be absent on a
      live-arriving line — correct, not a failure. The known limitation stands:
      a chunk arriving mid-selection auto-scrolls the panel and dismisses the
      popup (see `05-UAT.md`, "Open, filed, not started").
12. **Watch the transcript panel as it fills.** This is R1's real answer. Rows
    should read as sentences or clauses. If they come out as single words again,
    the grouping fix did not take and the sitting's most important result is
    already in. **Screenshot the panel either way** — that is the artefact that
    settles `endpointing`.
13. **S1 (new) — the speaker ends their own segment (#136).** On one segment,
    **do not let Chris end it.** The speaker whose segment it is presses
    **"I'm finished"** in their own control bar. Watch for all of:
    - the control is **present only for the speaker whose segment is running**.
      The other speaker does not have it at all — not greyed out, absent. The
      moderator has it on every segment.
    - during a **cross-examination** segment **both** debaters have it.
    - the segment ends on every surface at once, and the moderator's Run of
      show moves on to offering the next segment's Start.
    - the pool arithmetic still holds — the charge goes through
      `listening.end_segment` and nowhere else. §8's SQL settles it afterwards.
    - **press it a second time, deliberately**, as soon as the first press has
      gone through. Nothing happens: the control stays spent, reading
      "Finishing…", until it disappears with the segment. **A red "Not
      authorized to end this segment" is a failure** — the segment ended
      perfectly and the message is about the second press, which is the worst
      possible thing to show someone who has just finished speaking.
14. **C6 (new) — prep. Nothing has ever exercised it on the cockpit.**
    Part-way **through** a segment, with the clock still counting down, Chris
    uses **Prep time** in the Run of show for **one** speaker.

    🔴 **Not at a segment boundary.** Prep pauses the segment that is running,
    so it needs one: between segments both Prep buttons are greyed out and
    `listening.start_prep_time` would refuse it anyway ("Cannot start prep:
    segment is not currently active"). **And start it before the buzzer**, not
    after — `start_prep_time` charges any overrun to the pool before it
    pauses, so prep taken on a segment that is already over its allotment does
    spend bonus time and does redden that rail box. Correct behaviour, and it
    would look exactly like a failure of the last bullet below.

    This is five separate things and they are all worth watching:
    - **Every seat's header, read out loud.** The big clock should now be a
      blue **Prep** countdown running down from 4:00, with the segment clock
      beside it, small and grey, frozen at whatever it stopped on. All three
      seats should report the same reading to within a second. 🔴 **A frozen
      segment clock with no prep countdown anywhere is a failure** — nothing
      ends prep on the server, so that countdown is the only thing telling
      Chris when to move on.
    - **The frame stays plain.** Prep is not an overrun: no amber, no red, no
      pulse, however far past the old deadline the wall clock is.
    - **The panels re-open, on the speaker taking prep.** Prep counts as a
      phase change, so a speaker who had folded a zone by hand gets it back
      when prep starts — **and again when prep ends**. Have that speaker fold
      their transcript *before* Chris starts prep, so there is something to
      watch come back. Check both boundaries; the second one is the one that
      is easy to forget.
    - **A speaker cannot end a prep-paused segment.** The speaker taking prep
      looks for "I'm finished": it should be **gone**, because their speaking
      time is not running. Chris still has "End segment". Then Chris presses
      **End prep** and the segment clock picks up from exactly where it froze.
    - Afterwards, when that segment finishes, **look at its box in the rail**.
      The elapsed figure includes the prep that was taken inside it, so it will
      read longer than the allotment — and it must be in **plain type, not bold
      red**, because prep cost nobody any bonus time. Both pools unchanged.
      (This is the bullet that depends on prep having been started while the
      clock was still counting down. If Chris started it after the buzzer,
      expect the opposite and say so.)
15. Chris ends the remaining segments, and so on through all seven. Each
    speaker says a sentence or two in their own segments so every segment has
    transcript rows attributed to the right seat.
16. **B1 and B2 together — pick one segment and do not end it.** Let the clock run
    all the way out. Two things are being watched at once:
    - **B1 (issue #69)** — the timer goes normal → warning → red → expired → bonus
      on **all four surfaces at once** (the moderator's cockpit, both speakers'
      cockpits, the observer page). On a cockpit the **whole frame** carries it,
      not just the clock: amber, then red, then a pulsing red past the deadline.
      The frame and the header clock must never disagree — they read the same
      state from the same tick. Looking for: duplicated state, a frozen timer,
      surfaces disagreeing. **One person should check it under
      `prefers-reduced-motion`** — the pulse must simply not exist there, with
      the static red frame still carrying the state.
    - **B2** — the segment **ends by itself**, on the server, at `end_time`
      plus whatever is left of that speaker's bonus pool. To prove it is really
      server-side, **Chris backgrounds the moderator tab** — switch to another
      application entirely — for the last thirty seconds. The segment must still
      end. (PASS on 2 December; this is a confirmation on the new surfaces.)
17. **B3 — the pool must not refill.** The speaker who overran in step 16
    overruns again in their *next* segment. Their second bonus window must be
    **shorter**, by roughly what the first overrun cost. A second full 60 seconds
    is the bug PR #75 fixed and would mean it regressed. **Both pools are now in
    the header of every seat (#148)** — watch the drained bar on the speaker who
    is not speaking too; it must not move, and during CX neither must. §8 has
    the SQL that settles it afterwards.
18. Chris opens the **Run of show** tab and clicks **End debate.** The wording
    at the point of action now names what it releases — the LiveKit egress, the
    Mux stream and the transcription worker. It reports success (#95 is closed),
    so you should see the state change rather than wondering.
19. **C5 (new) — the page after the end.** On a completed debate every seat
    still has tiles, transcript and notes; the segment rail is a complete record
    of what each segment cost; and **"I'm finished" is gone from every control
    bar** — absent, not greyed. Nothing is endable and nothing says it is.

### Phase D — the export (covers R1)

20. A speaker clicks **Export PDF** in the notes zone **of their own cockpit** —
    they no longer have the observer page open. The moderator exports from the
    **Notes** tab of their third zone.
21. **Open the PDF.** The question is whether it is *readable*: transcript lines
    that read as sentences, one speaker heading per utterance rather than per
    word, notes in debate-time order.
22. **A quoted note should now carry its `@ mm:ss` and sort with the transcript.**
    That is #101, fixed and backfilled (migration
    `20261120150208_backfill_quoted_note_times`). The old runbook told you to
    expect it broken and move on — if it *is* broken, that is a regression and a
    real finding.

### Phase E — console (covers R2)

23. **R2** — check the console on all three surfaces: the moderator's cockpit, a
    speaker's cockpit, and the anonymous observer window. It is three tabs on
    three machines now, not three tabs on one. Rolled-back writes log here, so an
    empty console is the result. Do this *during* the run, not after — a reload
    clears it.

---

## 5. Video: expected to work, and not a Phase 5 failure either way

**The November runbook said flatly that there would be no video.** On the
2 December sitting egress ran end to end on two complete debates: Mux went
`active` and left `ready` assets. So video is possible — but it is not the
default, and **neither outcome is a Phase 5 failure**:

🔴 **Correction, 2026-12-10.** This section used to say the blocker was
**Mux's** allowance "and not LiveKit's, which the previous two revisions both
misattributed". That correction was itself wrong, and it sent the reader to
the wrong dashboard. On the 10 December sitting LiveKit threw
`Too Many Requests: egress minutes exceeded` from `startRoomCompositeEgress`
while Mux was healthy throughout — no stream created, nothing orphaned.
**LiveKit's Build tier includes 60 transcode minutes per calendar month**, no
roll-over, and past them requests fail rather than billing overage. December's
first three days had already spent about 74. **Open the LiveKit dashboard
first when video fails**, and check the month's remaining minutes *before*
scheduling a sitting that needs video. See `05-UAT.md`, sitting 3.

🟢 **Update, 2026-12-14. The cap described above no longer exists.** The
LiveKit Startup Program was redeemed and the account is on the **Scale** plan
for a free year, so there are no transcode minutes to count before scheduling
and **video is available on any sitting**. Two things outlive the change:
**open the LiveKit dashboard first when video fails** — that is a diagnostic
order, not a consequence of the cap — and the free year is now a *billing
cliff* rather than a hard stop, because Scale makes every limit a soft
threshold with a card on file. See issue #185 and the 🔴 entry in `STATE.md`.

- **Egress succeeds.** The observer page plays the debate. Good news, and it
  turns this sitting into partial evidence for the "video under load" question in
  §9 — seven segments is further than the 17 November pipeline test went.
- **Egress still fails** with `429 resource_exhausted`. The observer page shows a
  placeholder. **The debate runs normally regardless** — WebRTC is unaffected and
  the transcription worker starts whether egress succeeds or not.

Either way, say which one happened in `05-UAT.md`. Phase 5 is notes, not video;
none of the open checks depend on a player, and **no cockpit check does either** —
a seat's tiles are LiveKit, not HLS, so a failed egress costs the observer
their stream and costs the people in the room nothing.

The orphan problem that used to follow a failed egress is fixed — see §6.

### Still deliberately out of scope

- **Voting and badges** — Phase 6, deferred by decision, not built. Badges do not
  exist in ev-accounts yet and the badge check is the premise of the vote gate.

---

## 6. Hazards during the run

- 🔴 **Nobody runs `next dev` against the shared instance while the sitting is
  live.** This is the new one, and it is the most dangerous thing in this
  document. Server-side segment expiry needs nothing but the database, and a
  local checkout already has it. `SEGMENT_EXPIRY` is unset in production, which
  means production-only — but set it to `1` on a laptop pointed at the shared
  instance and that laptop will start ending segments in the real debate. Same
  caveat for `ABANDON_WATCH`. If you want a local checkout open during the
  sitting, leave both off.
- 🔴 **Two minutes of an empty room cancels the debate.** `abandon-watch` polls
  LiveKit presence and cancels a `live` debate whose room has been empty of
  speakers and moderator for two minutes (PR #114). **Do not take a break with
  every cockpit closed.** Observers hold no LiveKit seat and will not keep it
  alive; an observer window open on `/debates/<debateId>` counts for nothing.
  Now that nobody in a seat keeps a second tab, "leave one tab open" means
  **leave one cockpit open** — closing it is the same as leaving the room.
- **Speaker links are capabilities.** First opener takes the seat and there is no
  un-claiming it without a database write.
- **Desktop only** for speaker and moderator. A phone gets the inline gate — it
  renders in place, it does not redirect.
- **Mux orphans — no longer expected.** PR #105 fixed the rollback to `delete()`
  a stream that never ingested, and #99 is closed. Check the Mux account
  afterwards anyway (§8); if orphans appear, the fix did not take and that is a
  finding rather than a cleanup chore.

---

## 7. Known issues — do not re-file

**Four of the five entries that used to be in this table are now closed.** If you
see one of these behave *badly*, that is a regression and worth filing; the point
of the table is no longer "expect this" but "this was fixed, say so if it isn't".

| # | What the old runbook told you to expect | Status now |
|---|---|---|
| #101 | a quoted note exports with no `@ mm:ss`, above the transcript | **CLOSED** — fixed and backfilled. Expect the timestamp (step 22) |
| #100 | role resolution is first-match, not highest-role | **CLOSED** — PR #117 resolves by precedence |
| #99 | orphaned Mux streams after each segment start | **CLOSED** — PR #105 deployed |
| #95 | "End debate" gives no feedback, so don't double-click | **CLOSED** — it reports success |
| #96 | PDF export 500s on a column that does not exist | **CLOSED** — PR #97 |
| #69 | this is B1 | **OPEN** — being tested here, assigned to chrisandrewsedu |

`#69` is the only one still open, and closing it is one of the reasons for the
sitting.

**Two more that are not bugs and must not be filed as findings:**

- **An `inform`-tier account cannot take a debater seat.** Debating needs a
  `connected` or `empowered` account (decided 2026-12-16, #154): opening a
  speaker share link on `inform` is refused with "A Connected account is
  needed to debate." That is the rule, not a finding. **Put both speakers on
  `connected` or above before the sitting.** A seat already held keeps working
  if the tier changes later; the check runs when the seat is claimed.
- **No speaker-side prep control.** Prep stays in the moderator's Run of show.
  `listening.start_prep_time` already authorises the target speaker, so it is
  available for the asking — deliberately not in this build.

---

## 8. After the sitting

1. Record every result in `05-UAT.md` against the check number, with the date and
   what was actually observed — not "PASS", but what you saw. **S1 and C1–C6 are
   new and have no rows there yet**; add them as a third sitting rather than
   editing sitting 2's results. B2 and B3 already have rows under sitting 2 —
   note the re-run against them rather than starting new ones. 🔴 **B1 does
   not**, though this line claimed it did until 2026-12-11: sitting 2's row is
   `B0`, the database half. B1 gets a first result, not a re-run.
2. **Settle B3 with SQL rather than by eye.** The invariant is
   `bonus_time_seconds + SUM(bonus_seconds_used) = 60` per speaker:

   ```sql
   SELECT s.role, s.display_name, s.bonus_time_seconds,
          COALESCE(SUM(g.bonus_seconds_used), 0) AS used,
          s.bonus_time_seconds + COALESCE(SUM(g.bonus_seconds_used), 0) AS should_be_60
     FROM listening.debate_speakers s
     LEFT JOIN listening.debate_segments g ON g.debate_id = s.debate_id
                                          AND g.speaker_id = s.id
    WHERE s.debate_id = '<debateId>'
    GROUP BY s.id, s.role, s.display_name, s.bonus_time_seconds;
   ```

   Anything other than 60 in the last column means a path stopped a segment's
   clock without charging through `listening.charge_segment_overrun`, which is
   exactly the silent failure CLAUDE.md warns about.
3. **Check the Mux account holds no leftover live streams.** With #105 deployed it
   should be empty. If it is not, the fix did not take — a finding, not a chore.
4. **Check no egress outlived the debate.** `teardownDebateMedia` should have
   released it at End debate; `sweepOrphanedEgress` only runs at the *next*
   segment start, so nothing will catch a leak until the next sitting. One ran
   6h18m here once.
5. Delete the test debate's leftovers if you don't want them in the record. The
   old test debates `db5b2241`, `d72df79a` and `80110ad3` still carry test notes.
6. If R1 reads badly — rows still choppy, or rows now running together across two
   speakers' turns — **`endpointing` is the knob**, and the evidence from this
   sitting is what sets it.
7. **Write `05-05-SUMMARY.md` and close Phase 5.** That is what this sitting is
   for. Update `STATE.md` in the same commit.

---

## 9. What we'll still need after this, regardless of outcome

This sitting closes Phase 5. It does not make Listening ready to put in front of
people. **Three of the five items that used to be on this list have since been
built** — what remains is shorter and more specific:

- **Video unverified end-to-end under load.** The pipeline was proven on
  2026-11-17, but never through a full seven-segment debate. If egress works
  today, this sitting is the first real evidence.
- **No cron for the egress sweep.** `sweepOrphanedEgress` still runs only when a
  segment starts, so an egress that outlives its debate is caught by the next
  debate and not before. `abandon-watch` (#114) narrows this a lot — it ends an
  abandoned debate and tears its media down — but it cannot see an egress whose
  debate row never said `live`.
- **Expiry timers and the abandon watcher are in memory on a single instance.**
  Both are re-armed at boot from `instrumentation.ts`, which covers a deploy. A
  second instance is not in scope today, and would need thought before it is.
- **`latency_mode`: `reduced` vs `low`** on the Mux live stream — open since
  03-01, not blocking, and this sitting may inform it if video runs.
- **Phase 6 (voting and badges) is deferred**, and deliberately so — the badge
  gate has no badges behind it yet.

**Closed since the 19 November revision**, and no longer things to plan for:
server-side segment auto-expire (#76), a bonus pool that persists and depletes
(#75), and the `/moderator/*` UI gate — which is now in `app/moderator/layout.tsx`
rather than middleware, **because middleware cannot see the token** and never
could. That is settled, not outstanding; see CLAUDE.md.

**Unblocked by the cockpit, and next:** the **observer delay (#151)**. The
transcript on `/debates/<debateId>` runs about ten seconds ahead of the video,
because Deepgram is faster than the HLS pipeline. The fix is to hold the
transcript back to match — which was impossible while speakers read that page
for their checklist. Now that nobody in a seat opens it, the delay can be
observer-only by construction. `/debates/<debateId>` is unchanged by this
branch, specifically so that work lands cleanly on it.

---

## 10. What changed in this revision

Against the 1 December revision, which was written at `b8e111e`. Every row here
exists because of the speaker cockpit (#136, #137, #148) unless it says otherwise.

| § | Then | Now |
|---|---|---|
| 1 | six open checks, plus B2 and B3 | B2 and B3 **passed on 2 December**; seven cockpit checks are new — **S1** and **C1–C6** |
| 2 | **"Each speaker runs two tabs"**, Tab A and Tab B | 🔴 **gone.** One tab per seat. The transcript, notes and rebuttal checklist are on the speaker's own page; the run of show is on the moderator's |
| 2 | "mute Tab B or wear headphones" | **nobody in a seat opens the observer page at all.** The cockpit has no player and cannot echo |
| 2 | — | what the cockpit does on its own: focus follows the floor, folded panels are rails, the frame is the buzzer, any tile but your own can be dropped |
| 4a | "Chris opens `/debates/<debateId>` too" (check 3) | the moderator's **Notes tab**, inside their own page |
| 4a | — | **C1** (waiting room for every seat), **C2** (a half-typed note survives a tab switch), **C3** (shortcuts and folds) |
| 4c | checks 4, 6, 7 "in Tab B" | all three **in the speaker's own transcript zone**, beside their video. The panel moved; they have never been run where they now live |
| 4c | — | **S1** — a speaker ends their own segment (#136). Present only for the seat whose segment is running; both debaters during CX |
| 4c | B1 on three surfaces, the timer only | **four** surfaces, and the **whole frame** carries the state. One pass under `prefers-reduced-motion` |
| 4c | B3 watched by eye on one pool | **both pools are in every header** (#148) — the idle one must not move, and neither must during CX |
| 4c | — | **C5** — after End debate the page stays useful and "I'm finished" is **absent**, not greyed |
| 4d | export "in the notes panel on `/debates/<debateId>`" | export from the speaker's **own** notes zone; the moderator from their **Notes** tab |
| 4e | R2 "three tabs" | three *surfaces* on three machines — there is no second tab to check |
| 6 | "Tab B does not count, only Tab A" | **leave one cockpit open**; closing it is leaving the room |
| 7 | five issues, four closed | plus two **non-bugs**: the `inform`-tier checklist gate (put both speakers on `connected` first) and the absent speaker-side prep control |
| 1, 4 | B2/B3 "new, never run" | both **PASS** (2 December, `05-UAT.md` sitting 2); repeated here only because the surfaces moved |
| 3 | "confirm the deploy matches `origin/master`… both are `b8e111e`" | 🔴 **wrong build.** `b8e111e` is what the *superseded* revision targeted; this one needs `feat/speaker-cockpit`. **The sitting is off if the deploy is master** — the "Open transcript & notes ↗" button under the tiles is how you tell |
| 4c | C4 watched the panels only | C4 also checks **tile sizing at 1440×900 during a CX** — all three tiles on screen with no stage scrollbar — and `V` then arrow keys |
| 5 | "**LiveKit's** transcode allowance was spent… reset ~1 Dec, which is today" | ~~it is **Mux's**~~ — 🔴 **this row was wrong, see §5.** It is LiveKit's: 60 transcode minutes a month on the Build tier, proven by the 10 December 429. The original claim was right and this "correction" broke it |

Four more rows, added after the whole-branch review on 2 December. Each one
closes a gap the reviewer found in this document rather than in the code: a
volunteer following it would not have exercised any of them.

| § | Then | Now |
|---|---|---|
| 4c | nothing anywhere said "take prep" | **C6** — prep, in full, taken **part-way through a segment with the clock still running**: the header's two clocks, the plain frame, the panels re-opening at *both* prep boundaries, a speaker who cannot end a prep-paused segment, and what the rail says about it afterwards |
| 4a | C1 checked the waiting-room readout | C1 also asks the four questions that matter before kickoff — **can you see yourself, mute yourself, pick a camera, and did anything refuse** — which is what catches the tiles going missing from the stage |
| 4c | dropping a feed was described in §2 and checked nowhere | C4 drops the moderator's feed, restores it from the chip, and confirms **your own tile has no eye on it** |
| 4c | "Did the panels fold?", which the code already answers | plus **"Did you want your checklist while you were speaking?"** — the branch's biggest open design bet, and only a sitting answers it |
