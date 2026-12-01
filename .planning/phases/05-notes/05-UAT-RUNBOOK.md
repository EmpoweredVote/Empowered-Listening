---
status: ready to run
phase: 05-notes
source: [05-UAT.md]
created: 2026-11-19
updated: 2026-12-01
against_commit: b8e111e
supersedes: the 2026-11-19 revision written against 33f5c2d
---

# Three-person verification sitting — runbook

Everything still open in `05-UAT.md` is open for the same reason: **it needs more
than one human.** One sitting with three people in three different seats closes
all of it. This is the plan for that sitting.

Read the "Pre-flight" section before the other two are on a call. The 17 November
attempt died in its first five minutes with two people waiting, and the only
defence against that is one person proving the path alone first.

> **This revision replaces the one written on 19 November against `33f5c2d`.**
> Nine PRs have landed since, and the previous revision told you to expect
> several things that are now fixed. If you have a printout or a tab open from
> the old one, throw it away — §5, §6 and §7 were the worst of it, and acting on
> them would have three people filing closed issues as findings. §10 lists every
> change.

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

Two more are worth taking in the same sitting now that the code behind them has
landed, and they cost nothing extra once seven segments are running anyway:

| Check | What it needs | Why now |
|---|---|---|
| **B2** (new) | a segment left to expire on its own | PR #76 moved expiry to the server. Nothing has watched it fire in a real debate |
| **B3** (new) | two segments by the same speaker, both overrunning | PR #75 made the bonus pool deplete. The pool must not refill between segments |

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

### Each speaker runs two tabs

This is the detail most likely to derail the sitting, so settle it before the
debate starts rather than during it:

- **Tab A — the speaker room**, `/join/speaker/<debateId>?s=<speakerId>`.
  Microphone, timer, the debate itself.
- **Tab B — the observer page**, `/debates/<debateId>`. This is where the
  transcript, the notes panel and the **rebuttal checklist** live. The speaker
  room does not have them.

Checks 4, 6 and 7 all happen in Tab B while the other person is speaking in Tab A.

🔴 **If video works this time, Tab B will play the other speaker's audio and
feed it straight back into Tab A's microphone.** The old runbook promised the two
tabs would not echo; that promise rested on the Mux pipeline being dead, and it
may not be any more (§5). **Mute Tab B, or wear headphones.** An echo loop also
poisons R1, which is the most valuable result in the sitting.

---

## 3. Pre-flight — Chris, alone, ~10 minutes

Do this **before** anyone else is on the call. Every step here is a step that has
already failed once.

1. **Health.** `https://listening.empowered.vote/api/health` returns 200 — and
   now reports the commit that is serving. Confirm it matches `origin/master`
   (`git rev-parse origin/master`). At the time of writing both are `b8e111e`.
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

### Phase A — seats and roles (covers checks 1, 3)

1. Chris sends each speaker their own link. Each opens it, signs in, lands in the
   room. Confirm in the moderator panel that both seats show as claimed.
2. Each speaker opens **Tab B**, `/debates/<debateId>`, and mutes it.
3. **Check 1** — each speaker sees "Rebuttal checklist" above "Other notes" in
   Tab B. *Both* speakers, not just one.
4. **Check 3** — Chris opens `/debates/<debateId>` too and sees a flat "Notes"
   list, no checklist, no "+ Rebuttal" on hover.

### Phase B — the signed-in observer (covers checks 2, 5)

This needs one signed-in account with **no seat on this debate**. Two ways,
either is fine:

- a fourth person signs in and opens `/debates/<debateId>`, or
- a speaker signs in on a second account, or
- **cheapest:** anyone signed in opens an *old* debate they have no seat on —
  `d72df79a-2bf5-400c-b134-fdb50b8d454a` works and needs no fixture. The notes
  panel behaves the same on a completed debate.

5. **Check 2** — one flat notes list. No "Rebuttal checklist" heading, no
   "+ Rebuttal" on hover.
6. **Check 5 (observer half)** — select text in a transcript line. **No popup.**
   The moderator half already passed on 18 Nov; repeat it here anyway, it costs
   ten seconds.

### Phase C — the debate (covers checks 7, R1, B1, B2, B3, R2)

7. Chris starts segment 1 (Affirmative Constructive). **Watch what happens to
   video** — see §5. The transcription worker starts either way.
8. **Affirmative talks for ~60–90 seconds in full sentences**, with natural
   pauses. Not single words, not a monologue without breath. This is the R1
   evidence: `endpointing: 500` decides where one transcript row ends and the
   next begins, and only real speech tests it.
9. **Check 7** — while the affirmative is still speaking, the **negative** selects
   text in a transcript line **in Tab B as it arrives** and adds it to the
   checklist. Expected: the note is created and there is **no 400 in the
   console.** The ❝ quote marker may be absent on a live-arriving line — that is
   correct, not a failure.
10. **Watch the transcript panel as it fills.** This is R1's real answer. Rows
    should read as sentences or clauses. If they come out as single words again,
    the grouping fix did not take and the sitting's most important result is
    already in. **Screenshot the panel either way** — that is the artefact that
    settles `endpointing`.
11. Chris ends segment 1, starts segment 2, and so on through all seven. Each
    speaker says a sentence or two in their own segments so every segment has
    transcript rows attributed to the right seat.
12. **B1 and B2 together — pick one segment and do not end it.** Let the clock run
    all the way out. Two things are being watched at once:
    - **B1 (issue #69)** — the timer goes normal → warning → red → expired → bonus
      on **all three surfaces at once** (moderator, both speakers, observer).
      Looking for: duplicated state, a frozen timer, surfaces disagreeing.
    - **B2 (new)** — the segment **ends by itself**, on the server, at `end_time`
      plus whatever is left of that speaker's bonus pool. To prove it is really
      server-side, **Chris backgrounds the moderator tab** — switch to another
      application entirely — for the last thirty seconds. The segment must still
      end. Under the old build this froze the debate for everyone; that is what
      PR #76 changed, and nothing has watched it fire in a real debate.
13. **B3 (new) — the pool must not refill.** The speaker who overran in step 12
    overruns again in their *next* segment. Their second bonus window must be
    **shorter**, by roughly what the first overrun cost. A second full 60 seconds
    is the bug PR #75 fixed and would mean it regressed. §8 has the SQL that
    settles it afterwards.
14. Chris clicks **End debate.** It reports success now (#95 is closed), so you
    should see the state change rather than wondering.

### Phase D — the export (covers R1)

15. A speaker clicks Export in the notes panel on `/debates/<debateId>`.
16. **Open the PDF.** The question is whether it is *readable*: transcript lines
    that read as sentences, one speaker heading per utterance rather than per
    word, notes in debate-time order.
17. **A quoted note should now carry its `@ mm:ss` and sort with the transcript.**
    That is #101, fixed and backfilled (migration
    `20261120150208_backfill_quoted_note_times`). The old runbook told you to
    expect it broken and move on — if it *is* broken, that is a regression and a
    real finding.

### Phase E — console (covers R2)

18. **R2** — check the console on all three tabs: moderator, a speaker, the
    observer. Rolled-back writes log here, so an empty console is the result.
    Do this *during* the run, not after — a reload clears it.

---

## 5. Video: genuinely unknown, and that is fine

**The old runbook said flatly that there would be no video.** LiveKit's transcode
allowance was spent, and it was due to reset "~1 Dec 2026" — which is today. So
one of two things will happen at the first segment start, and **neither is a
Phase 5 failure**:

- **Egress succeeds.** The observer page plays the debate. Good news, and it
  turns this sitting into partial evidence for the "video under load" question in
  §9 — seven segments is further than the 17 November pipeline test went.
- **Egress still fails** with `429 resource_exhausted`. The observer page shows a
  placeholder. **The debate runs normally regardless** — WebRTC is unaffected and
  the transcription worker starts whether egress succeeds or not.

Either way, say which one happened in `05-UAT.md`. Phase 5 is notes, not video;
none of the six open checks depend on a player.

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
  all three speaker-room tabs closed.** Observers hold no LiveKit seat and will
  not keep it alive — Tab B does not count, only Tab A. If you need a break
  mid-debate, leave one speaker room open.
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
| #101 | a quoted note exports with no `@ mm:ss`, above the transcript | **CLOSED** — fixed and backfilled. Expect the timestamp (step 17) |
| #100 | role resolution is first-match, not highest-role | **CLOSED** — PR #117 resolves by precedence |
| #99 | orphaned Mux streams after each segment start | **CLOSED** — PR #105 deployed |
| #95 | "End debate" gives no feedback, so don't double-click | **CLOSED** — it reports success |
| #96 | PDF export 500s on a column that does not exist | **CLOSED** — PR #97 |
| #69 | this is B1 | **OPEN** — being tested here, assigned to chrisandrewsedu |

`#69` is the only one still open, and closing it is one of the reasons for the
sitting.

---

## 8. After the sitting

1. Record every result in `05-UAT.md` against the check number, with the date and
   what was actually observed — not "PASS", but what you saw. **B2 and B3 are new
   and have no rows there yet** — add them under B1.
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

---

## 10. What changed in this revision

Against the 19 November revision, which was written at `33f5c2d`:

| § | Then | Now |
|---|---|---|
| 1 | six open checks | six, plus **B2** (server-side expiry) and **B3** (pool depletion), both newly testable |
| 2 | one-seat rule justified by #100 | #100 is fixed; the rule stands for a different reason — precedence makes a dual-seated account read as *moderator* and mask checks 1–3 |
| 2 | "the two tabs will not echo" | **they may now** — mute Tab B or wear headphones |
| 3 | — | sign-in moved out of `localStorage` into page memory (F6-04/F6-05); **hard-reload stale tabs** |
| 3 | health returns 200 | health also reports the serving commit — check it against `origin/master` |
| 4 | end every segment early | one segment is now **left to expire**, for B1 and B2 together |
| 4 | "End debate is silent, click once" | #95 closed — it reports success |
| 4 | expect #101 on the export, move on | #101 closed and backfilled — a missing `@ mm:ss` is now a **regression** |
| 5 | flatly no video, no recording | **unknown** — the allowance was due to reset today. Either outcome is fine for Phase 5 |
| 5 | bonus arithmetic and auto-expire held out of the build | both **merged** (#75, #76) and now under test |
| 6 | "the moderator's tab must stay open" | **false now** — #76 moved expiry to the server, and B2 deliberately tests that |
| 6 | expect ~7 Mux orphans | #105/#99 closed — orphans are now a finding |
| 6 | — | two new hazards: **no local dev against the shared instance**, and **two minutes of an empty room cancels the debate** (#114) |
| 7 | five open issues | **only #69 open**; the rest closed |
| 9 | five outstanding gaps | three built; the list is now video-under-load, the sweep cron, single-instance timers, `latency_mode`, Phase 6 |
