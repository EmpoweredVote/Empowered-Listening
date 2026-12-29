# Run sheet: the transcript-and-playback sitting

**Status:** ready to run. **Written:** 2026-12-29, against `master`.

Everything merged since **2026-12-14** has never been in front of a human in a
live debate. That is eight functional PRs, two of them on trial by explicit
decision. This sitting is for those, plus the two things that have been waiting
on a sitting for longer: issue **#69** and issue **#209**.

It is not the Phase 5 three-person sitting. That one has its own runbook —
`.planning/phases/05-notes/05-UAT-RUNBOOK.md`, sections 2 and 4 — and its
choreography is not repeated here. If three people are available, run this
sheet first and that runbook second, in the same debate.

---

## 1. What has never been seen live

| PR | What it changed | What would show a problem |
|---|---|---|
| #194 (#138) | Rows end on `UtteranceEnd`, not `speech_final` | Rows breaking mid-clause, or one enormous row |
| #193 | `smart_format` + `punctuate` on, **on trial** | Spoken figures rewritten as digits in a way that misquotes a speaker |
| #202 (#151) | Observer transcript, timeline and note stamps held to the video | Words on screen before the mouth says them, or a transcript that never arrives |
| #200 | The 15s utterance cap armed on a wall clock | A row spanning a mute, stamped before it |
| #196 | A reconnect no longer runs two sockets into one buffer | Doubled words after a network blip |
| #198 (#163) | The moderator can pause a running prep | Prep charged to somebody while paused |
| #197 / #199 | The rebuttal checklist follows the seat, not the tier | A speaker without a checklist, or an observer with one |
| #191 | In a two-person debate the chair keeps the final say | A witness ending the cross-examination they are being questioned in |

Plus **#69**, six checks of PR #58 that no sitting has ever run, and **#209**,
which this sitting exists to measure.

---

## 2. How many people

| | Seats | Adds |
|---|---|---|
| **A** | 1 — chair who also debates, plus an observer tab | #69 · #194 · #193 · #200 · #202 · #209 |
| **B** | 2 — chair who debates, plus an opponent | A, plus #191, real cross-examination, two Deepgram streams at once |
| **C** | 3 — B plus a signed-in non-participant | B, plus the four Phase 5 observer checks and #197/#199 |

**B is the recommendation.** One person cannot hold a cross-examination, and a
single speaker gives #209 and #194 the easiest possible audio — one voice, no
overlap — which is not the case either was written for.

A debate needs two speaker names at creation, so under A the second seat is
simply never claimed and that side's segments run to silence. That is fine for
every clock check.

---

## 3. Pre-flight — alone, about ten minutes

Do this before anyone else is on a call. The 17 November attempt died in its
first five minutes with two people waiting.

1. **The deploy is current.** The probe from this PR must be in it, or #209
   gets nothing. Check Render shows a `deploy_ended` for a commit at or after
   the merge of the probe — not a green CI run, not a 200 from the health
   endpoint.
2. **Create a NEW debate** at `/moderator/new`. Production holds old ones with
   the tester seated on all three, which is what blocks the non-participant
   checks under C. Take a side if you are running size A or B.
3. **Open the observer page** `/debates/<debateId>` in a second browser.
4. **Start segment 1, say three or four sentences, and confirm three things:**
   - transcript lines arrive on the observer page;
   - the video area plays rather than showing *"This debate is running without
     video"* — if it shows that, open the **LiveKit** dashboard first, not Mux
     (`words without a picture` is the signature of a refused egress);
   - the Render logs carry `[deepgram:ordering]` lines.
5. **Repeat that segment** to clear the pre-flight speech off the record, or
   accept it as part of the transcript.

If the video area shows the placeholder, **stop and fix it before continuing.**
Half of what this sitting is for is #202, and #202 does nothing without video:
the offset arms only when there is a live HLS URL, so without one the page is
exactly the page it was before and the check is vacuous.

---

## 4. Hazards

- 🔴 **Headphones, or mute the observer tab.** The observer page plays the
  room's audio while the cockpit mic is open in the same room. It will howl.
- 🔴 **`IDLE_WATCH=0` is the mid-sitting escape hatch, not `ABANDON_WATCH=0`.**
  The idle clock runs inside the abandon watcher's pass, so turning off the
  wider switch silently stops the narrower one — the half that has twice cost
  a month's media budget.
- 🔴 **Do not leave the clock stopped for ten minutes** while debugging. The
  idle clock warns at ten and ends the debate two minutes later.
- 🔴 **Do not re-apply either `user_id = NULL` fixture from `05-UAT.md`.**
  Since migration `20261211023845` that is indistinguishable from an account
  deletion and the revert each fixture recorded now raises `check_violation`.
  To free a seat, delete the speaker row and insert a fresh one.

---

## 5. Order of play

Run the debate normally. The checks below are things to do *inside* it, not a
separate script. Four of them are deliberate provocations and want planning —
they are marked ⚡.

### Segment 1 — constructive

- **#69 / B1 — the clock through the transition.** Let the segment run past its
  clock and into bonus. Watch normal → amber → red → expired → bonus on the
  cockpit's `CockpitHeader` clock, the active box in `SegmentRail`, and **both**
  boxes in `BonusPools`. One 200ms tick drives all of them, so **two readouts
  disagreeing on the same screen is the failure.** The idle speaker's pool must
  not move.
- **#69 — no client ends a segment.** With the Network tab open in **both**
  browsers, **zero** `POST /api/debates/<id>/segments/<id>` carrying
  `{"action":"end"}`. The server ends it. One such POST is a regression.
- **#202 — the observer is behind, by a measured amount.** Put the cockpit and
  the observer page side by side. The observer's `SegmentTimeline` countdown
  should read **later** than the cockpit clock by five to thirty seconds, and
  the gap should be steady rather than drifting. At page load it starts at a
  provisional **10s** and corrects once the player reports a program date.
  🔑 **Write the steady-state number down.** It is the only reading that
  decides `latency_mode` — see "Record it" below.
- **#202 — words land with the mouth.** The thing no test can check. Watch the
  observer tab and say a distinctive sentence. The line should appear as the
  recorded lips say it, not before.
- **#194 / #193 — read the rows.** Transcript rows should end where a sentence
  ends, not mid-clause. Fragments like `to what` or `me yes` are the #138
  defect returning. Say a figure out loud — *"twenty five percent"*, a date, a
  dollar amount — and check what the row stores: `smart_format` rewrites those
  into digits, and whether that is acceptable is the trial #193 left open.

### ⚡ Segment 2 — the mute

- **#200 — mute mid-segment.** Speak a sentence, **mute the mic mid-sentence**,
  wait **twenty seconds**, unmute, and speak again. Expected: the first part is
  released as its own row about 15 seconds after it started, stamped at its own
  time. The failure the wall clock fixed is both halves joined into one row
  stamped before the mute. LiveKit keeps the publication up through a mute, so
  nothing calls `stop()` — this is the only way to exercise it.

### ⚡ Cross-examination — the chair's final say

- **#191 — two people only.** During the CX where the **chair is the witness**,
  the chair still holds the End button. That is deliberate: a two-person sitting
  has one chair, and stripping their control mid-CX would leave a debate nobody
  can end. Confirm it is there; do not file it.
- **Confirm the questioner's control** on the other CX: Negative ends the first,
  Affirmative ends the second, the moderator may end either, and the **witness
  cannot**.

### ⚡ Prep — the pause

- **#198 — pause a running prep**, leave it paused for about a minute, resume,
  and let it run out. The prep clock must not advance while paused, the pool
  must be charged only for the running time, and the force-end must move forward
  by the pause.

### ⚡ Last segment — trailing off, for #209

This is the one #209 asked for and the reason the probe exists.

- **Trail off mid-sentence.** Start a sentence, slow down, and stop without
  finishing it — the pattern that makes Deepgram fire `UtteranceEnd` while
  words may still be uncommitted.
- Do it **four or five times**, with pauses of different lengths.
- If two people are present, **both speak over each other** once. Overlap is
  what defeats endpointing's voice-activity detector and is why `UtteranceEnd`
  was adopted.

### End of debate

- Let the last segment expire on the server rather than ending it by hand, so
  the expiry path closes the debate.
- **§10.14 / §10.15, last, if the group is willing to walk out.** The chair
  closes their tab — the debate must **not** be cancelled while the opponent is
  still sitting there. Then both leave, and the abandon watcher ends it within
  about two minutes.

---

## 6. After the sitting

### #209 — read the logs first

In the Listening service's Render logs:

    [deepgram:ordering] summary

One line per speaker. It reads:

    N boundaries, M early, max lag X.XXXs

- **M = 0 on every speaker** → the ordering holds. `UtteranceEnd` never
  arrived before the finals that commit its own words. Close #209, delete
  `FinalChunk.speechFinal`, `lib/transcription/utterance-ordering.ts` and its
  wiring, and say so on the issue.
- **M > 0** → the defect is real. The per-boundary lines say by how much:

      [deepgram:ordering] ... last_word_end=3.100 committed_to=2.400 lag=0.700 early=yes

  `lag` is the seconds of speech the flush wrote a row without. The remedy is
  in `speechFinal`'s own comment in `utterance-buffer.ts`. Paste the early
  lines into #209 before changing anything.
- **No `[deepgram:ordering]` lines at all** → the deploy predates the probe, or
  the worker never attached. The sitting did not measure #209. Say so rather
  than reading the absence as a clean result.

🔑 `lag` is logged on **every** boundary, early or not. The `early` flag uses a
50ms tolerance; if that looks wrong once there is real data, the verdict can be
retaken from the logs at another threshold without sitting again.

### #202 — one query, filtered

Take a note as the observer during a live segment, then read it back for that
one debate and check `debate_time_mmss` matches the playhead you were watching,
not the wall clock. **Filter by `debate_id`** — this instance is shared and on
a daily Disk IO budget.

### Record it

- Sitting results go in `.planning/phases/05-notes/05-UAT.md`, as sittings 1 to
  3 are recorded.
- `.planning/STATE.md` gets the summary, and the 2026-12-16 entry naming
  **three unmeasured things** gets its answers: the `UtteranceEnd` ordering,
  how far behind the live rail now falls, and whether punctuated interim
  results make the rail churn.
- **#69** closes only if all six of its boxes passed. Partial is partial; the
  issue has been wrongly believed closable once already.
- **#193's trial** gets a verdict: keep `smart_format`, or fall back to
  `punctuate` alone, which changes no words.
- **#151's option 2** — `latency_mode: 'low'` instead of `'reduced'` on the
  Mux live stream — gets its verdict from the offset written down in the
  segment 1 check.
  🔑 **This sitting runs on `'reduced'`, unchanged, by decision** (*Chris*,
  2026-12-29). Changing it first would have measured the new setting instead
  of the one that ships, and the question is how long a real observer waits
  today. Option 2 narrows that gap rather than hiding it, so it stays worth
  doing — but it is a decision to take **after** the reading, not before.

  A rough guide for reading the number: toward **five seconds** the delay is
  already tolerable and `'low'` buys little against the risk of a less stable
  stream. Toward **twenty or thirty** the observer is waiting half a minute to
  hear a rebuttal, and that is the case option 2 exists for.

### If video failed

Say which happened, and check the **LiveKit** dashboard first. The runbook's
section 5 told readers to check Mux, and was corrected on 2026-12-10 after
LiveKit threw `Too Many Requests: egress minutes exceeded` while Mux was
healthy throughout. That particular cause is gone — the Scale plan lifted the
60-minute Build cap on 2026-12-14 — but the diagnostic order stands.

The other cause of a missing picture is `HlsPlayer` mounting only when the
status is `live` and `mux_playback_id` is non-null, and never re-evaluating. A
refresh fixes that one. The Render log line tells them apart.
