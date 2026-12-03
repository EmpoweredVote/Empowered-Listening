# Between-Segment Prep Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the gap between segments a property of the debate chosen at creation, and make prep a resource a debater claims, spends, and can run out of.

**Architecture:** Prep state lives on the *upcoming* segment's row — approach A from the spec. `status = 'upcoming'` plus a non-null `prep_started_at` is the new reader rule for "prep is running", which frees `status = 'paused'` to mean what it will now only mean: the moderator pressed Pause. Two new counters on the segment row record what each prep cost, kept apart from `bonus_seconds_used` so a retake cannot refund prep. Mid-speech prep is deleted and its emergency-stop job is taken over by a moderator-only Pause that mutes the debaters and stops transcript attribution.

**Tech Stack:** Next.js 16 App Router · React 19 · TypeScript · Tailwind v4 · Zustand · `pg` · Postgres `SECURITY DEFINER` RPCs · LiveKit · Deepgram · Vitest · Node 22

**Spec:** `docs/superpowers/specs/2026-12-03-between-segment-prep-design.md`

## Global Constraints

- 🔴 **A newly created Postgres function grants `EXECUTE` to `PUBLIC` by default.** Every new `listening.*` function in this plan must carry `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, authenticated;` in the same migration. Migration `20260617000000` revoked the existing set after a June 2026 IDOR audit; a new function without a revoke reopens it.
- 🔴 **Changing an existing function uses `CREATE OR REPLACE`, never `DROP` + `CREATE`** — a drop takes the revokes with it. Dropping a function that is *not* being recreated is safe and is what this plan does to the two old prep functions.
- 🔴 **Name each migration after the version the apply assigns**, not a round number. Apply first, then name the file.
- 🔴 **The service-role pool bypasses RLS**, so every authorisation rule goes in the SQL body, not in a policy.
- 🔴 **Timers are server-authoritative.** Clients render; they never enforce. Under 200ms variance across clients.
- 🔴 **Every path that changes a segment's `end_time` must re-arm the expiry timer** (`lib/debate/expiry-registry.ts`).
- 🔴 **`lib/debate/segments.ts` is canonical.** Do not re-derive the LD schedule anywhere else.
- 🔴 **jsdom has no layout engine.** No test here can see a layout defect; `scripts/measure-cockpit/` is the real-browser rig, and it must be rebuilt before it is run.
- 🔴 **Never run an unfiltered aggregate on the big tables in production** — the instance is shared (ev-cto decision 0038).
- `@testing-library/react` is **not** a dependency. Component tests use `// @vitest-environment jsdom` + `createRoot` + `act`, and mock `@/lib/auth/client-session`, not `global.fetch`.
- Setting values are exactly `'none'`, `'moderator'`, `'prep'`. Column default `'prep'`; existing rows backfilled to `'moderator'`.
- Prep windows exist before segments 2–7 only. Never before `affirmative_constructive`.
- Prep pool is `debate_speakers.prep_time_seconds` (240); bonus pool is `bonus_time_seconds` (60).
- Invariants, per debater: `bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used) = 60` and `prep_time_seconds + SUM(prep_pool_seconds_used) = 240`.

## Review Focus

1. **A prep that outlives a deploy.** `prep_started_at` is hours old when prep finally ends. The charge must clamp to what is in each pool and forgive the overspend, or both invariants become inequalities. *Task 3.*
2. **An unclaimed seat owns the coming window.** `debate_speakers.user_id` is NULL until a seat is claimed, so no browser can take that prep. No control may be offered to the wrong person, nothing may crash, and the moderator's grant must still work. *Tasks 2, 7.*
3. **A debate set to `moderator` or `none` must have no prep on any path** — no control rendered, and `listening.start_prep` refuses even when called directly with a valid moderator. *Tasks 3, 7.*
4. **A repeat after a prep.** `repeat_segment` refunds `bonus_seconds_used`; it must leave both prep counters untouched, or a retake hands back bonus seconds the debater spent thinking. *Task 3.*
5. **Pause during a cross-examination.** CX segments carry `speaker_id IS NULL` and both mics live. Pause must revoke both, and resume must restore `both` rather than one side. *Task 5.*

---

## File Structure

**Created**
- `lib/debate/prep-window.ts` — who may take prep before a given segment, and whether a window is open at all.
- `lib/debate/prep-charge.ts` — the pure arithmetic the prep RPC implements: elapsed seconds split across the two pools, clamped.
- `app/api/debates/[debateId]/pause/route.ts` — pause and resume.
- Three migrations, named after their applied versions.

**Modified**
- `lib/debate/segments.ts` — `prepOwnerRole` on each `LDSegment`.
- `lib/debate/create.ts`, `app/api/debates/route.ts`, `app/moderator/new/CreateDebateForm.tsx` — the setting.
- `lib/debate/transitions.ts` — wrappers for the new RPCs; the two old prep wrappers deleted.
- `lib/debate/expiry-registry.ts` — prep force-end timers and their boot re-arm.
- `lib/debate/advance-slot.ts`, `components/debate/cockpit/AdvanceSlot.tsx` — the prep controls.
- `lib/debate/timer-state.ts`, `components/debate/cockpit/CockpitShell.tsx`, `CockpitHeader.tsx` — the prep clock and the red treatment.
- `store/debateStore.ts`, both snapshot routes — the new fields and the new reader rule.
- `lib/transcription/deepgram-connection.ts` — attribution narrowed to `active`.
- `lib/debate/mic-control.ts` — pause/resume mic targets, and the stale moderator comment corrected.
- `app/api/debates/[debateId]/prep/route.ts` — rewritten for between-segment prep.

**Deleted**
- `components/debate/cockpit/PrepControls.tsx` and its test — mid-speech prep's surface.

---

### Task 1: The setting

**Files:**
- Create: `supabase/migrations/<applied-version>_record_the_gap_between_segments.sql`
- Modify: `lib/debate/create.ts`, `app/api/debates/route.ts:14-19`, `app/moderator/new/CreateDebateForm.tsx`, `store/debateStore.ts`
- Test: `lib/debate/create.test.ts`, `app/moderator/new/CreateDebateForm.test.tsx`

**Interfaces:**
- Produces: `export type BetweenSegments = 'none' | 'moderator' | 'prep'` from `@/lib/debate/segments`; `CreateDebateInput.betweenSegments?: BetweenSegments`; `DebateRow.between_segments: BetweenSegments`.

- [ ] **Step 1: Write the failing tests**

```ts
// lib/debate/create.test.ts
test('a debate records the gap setting it was created with', /* asserts the INSERT carries $N = 'none' */);
test('a debate created without a setting records prep', /* the default travels from the column, not the caller */);

// app/moderator/new/CreateDebateForm.test.tsx  (jsdom, createRoot + act)
test('offers all three gaps and preselects prep time', ...);
test('posts the chosen gap', /* select 'No downtime', submit, assert body.betweenSegments === 'none' */);
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/create.test.ts app/moderator/new/CreateDebateForm.test.tsx`
Expected: FAIL — `betweenSegments` is not a property of `CreateDebateInput`.

- [ ] **Step 3: Write the migration**

```sql
ALTER TABLE listening.debates
  ADD COLUMN between_segments text NOT NULL DEFAULT 'prep'
  CHECK (between_segments IN ('none','moderator','prep'));

-- Every debate that exists ran under the moderator's call. A completed debate
-- must not retroactively claim prep windows nobody was offered.
UPDATE listening.debates SET between_segments = 'moderator' WHERE created_at < NOW();
```

Apply it through the Supabase API, then **name the file after the version the apply assigned.**

- [ ] **Step 4: Add `BetweenSegments` to `lib/debate/segments.ts`, thread it through `createDebate` and the POST body schema (`z.enum(['none','moderator','prep']).optional()`), and add the radio group to the form**

The three labels, verbatim from the spec: `No downtime — the next segment starts the moment the last one ends`, `Moderator's call — the gap is as long as the moderator takes`, `Prep time — the next speaker may claim prep from their own pool`.

- [ ] **Step 5: Run the tests, then the suite**

Run: `npx vitest run` — Expected: PASS, no other file red.

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(prep): one setting for the gap between segments"
```

---

### Task 2: Who may take prep

**Files:**
- Create: `lib/debate/prep-window.ts`, `lib/debate/prep-window.test.ts`
- Modify: `lib/debate/segments.ts`
- Test: `lib/debate/segments.test.ts`

**Interfaces:**
- Consumes: `BetweenSegments` (Task 1).
- Produces:
  ```ts
  // lib/debate/segments.ts — on every LDSegment
  prepOwnerRole: 'affirmative' | 'negative' | null;

  // lib/debate/prep-window.ts
  export interface PrepWindow {
    segmentId: string;
    ownerRole: 'affirmative' | 'negative';
    /** null when that seat is unclaimed — the moderator may still grant it. */
    ownerSpeakerId: string | null;
    ownerUserId: string | null;
  }
  export function prepWindow(input: {
    betweenSegments: BetweenSegments;
    segments: DebateSegmentRow[];
    speakers: DebateSpeakerRow[];
  }): PrepWindow | null;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
// segments.test.ts
test('prep belongs to whoever drives the coming segment', () => {
  expect(LD_SEGMENTS.map(s => s.prepOwnerRole)).toEqual([
    null, 'negative', 'negative', 'affirmative', 'affirmative', 'negative', 'affirmative',
  ]);
});
test('each side gets three prep windows', /* counts are 3 and 3 */);

// prep-window.test.ts
test('no window before the affirmative constructive', /* nothing started -> null */);
test('the window is the next upcoming segment when nothing is running', ...);
test('no window while a segment is running', ...);
test('no window when the setting is moderator', ...);      // Review Focus 3
test('no window when the setting is none', ...);           // Review Focus 3
test('an unclaimed owning seat gives a window with a null speaker id', ...); // Review Focus 2
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/prep-window.test.ts lib/debate/segments.test.ts`
Expected: FAIL — `prepOwnerRole` does not exist.

- [ ] **Step 3: Add `prepOwnerRole` to each of the seven `LD_SEGMENTS` entries, and implement `prepWindow`**

`prepOwnerRole` is **not** derivable from `activeSpeakerRole`: a cross-examination's is `'both'`, and its prep belongs to the side asking the questions. `cross_examination_by_neg → 'negative'`, `cross_examination_by_aff → 'affirmative'`, `affirmative_constructive → null`.

- [ ] **Step 4: Run them and watch them pass**

Run: `npx vitest run lib/debate/prep-window.test.ts lib/debate/segments.test.ts` — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(prep): the driver of a segment owns the prep before it"
```

---

### Task 3: Prep in SQL

**Files:**
- Create: `lib/debate/prep-charge.ts`, `lib/debate/prep-charge.test.ts`, `supabase/migrations/<applied-version>_prep_between_segments.sql`, `lib/debate/prep-sql.test.ts`
- Modify: `lib/debate/transitions.ts`, `store/debateStore.ts`
- Test: as above

**Interfaces:**
- Produces:
  ```ts
  export interface PrepCharge { fromPool: number; fromBonus: number }
  export function prepCharge(elapsedSeconds: number, poolSeconds: number, bonusSeconds: number): PrepCharge;

  // transitions.ts
  export async function startPrep(a: { debateId: string; segmentId: string; speakerId: string; callerUserId: string }): Promise<SegmentRow>;
  export async function endPrep(a: { debateId: string; segmentId: string; callerUserId: string }): Promise<SegmentRow>;
  ```
  New segment columns: `prep_started_at timestamptz NULL`, `prep_pool_seconds_used integer NOT NULL DEFAULT 0`, `prep_bonus_seconds_used integer NOT NULL DEFAULT 0`.

- [ ] **Step 1: Write the failing tests**

```ts
// prep-charge.test.ts
test('a prep inside the pool costs only the pool', () =>
  expect(prepCharge(90, 240, 60)).toEqual({ fromPool: 90, fromBonus: 0 }));
test('a prep past the pool spills into bonus', () =>
  expect(prepCharge(260, 240, 60)).toEqual({ fromPool: 240, fromBonus: 20 }));
test('a prep past both pools forgives the overspend', () =>   // Review Focus 1
  expect(prepCharge(99999, 240, 60)).toEqual({ fromPool: 240, fromBonus: 60 }));
test('an empty pool spends bonus from the first second', () =>
  expect(prepCharge(10, 0, 60)).toEqual({ fromPool: 0, fromBonus: 10 }));
test('a negative pool is treated as empty, never as credit', () =>
  expect(prepCharge(10, -5, 60)).toEqual({ fromPool: 0, fromBonus: 10 }));

// prep-sql.test.ts — reads the migration file, as lib/debate/prep-owner.test.ts does
test('end_prep resolves the owner before the UPDATE that clears it', ...);
test('start_prep refuses a debate whose between_segments is not prep', ...);  // Review Focus 3
test('repeat_segment is not modified to touch the prep counters', ...);       // Review Focus 4
test('end_prep clamps each debit with LEAST against its own pool', ...);
test('end_prep accumulates into the counters rather than assigning', /* += , so a second prep before one segment adds */);
test('every function the migration creates is revoked from PUBLIC, anon and authenticated', ...);
test('the migration drops the two old prep functions and creates no replacement for them', ...);
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/prep-charge.test.ts lib/debate/prep-sql.test.ts`
Expected: FAIL — `prepCharge` is not defined; the migration file does not exist.

- [ ] **Step 3: Implement `prepCharge`**

`fromPool = min(elapsed, max(pool, 0))`, then `fromBonus = min(elapsed - fromPool, max(bonus, 0))`. Overspend beyond both is returned to nobody — that is what keeps the invariants equalities.

- [ ] **Step 4: Write the migration**

Columns as above, then:

- `listening.start_prep(p_debate_id uuid, p_segment_id uuid, p_speaker_id uuid, p_caller_user_id uuid) RETURNS listening.debate_segments` — refuses unless the debate's `between_segments = 'prep'`; refuses unless the segment is `upcoming` and is the lowest-ordered `upcoming` one; refuses unless `p_speaker_id` is the segment's prep owner; authorises the moderator **or** the owning seat, matched on `debate_speakers.id`, never `user_id`. Writes `prep_started_at = NOW()`, `prep_speaker_id = p_speaker_id`, and `prep_time_end_time = NOW() + (pool + bonus) seconds` as the hard floor the force-end timer reads.
- `listening.end_prep(p_debate_id uuid, p_segment_id uuid, p_caller_user_id uuid) RETURNS listening.debate_segments` — 🔴 **resolve the owner into a variable from `prep_speaker_id` BEFORE the `UPDATE … RETURNING * INTO`, which clears it.** Charges `prepCharge(NOW() - prep_started_at, pool, bonus)`, accumulating (`+=`) into both counters and debiting both speaker pools, then clears `prep_started_at`, `prep_speaker_id` and `prep_time_end_time`. The segment stays `upcoming`.
- `CREATE OR REPLACE` on `listening.start_segment` to widen its authorisation to **the owner of a prep currently running for that segment** — the moderator clause kept verbatim and first, so widening cannot narrow it — and to call `end_prep`'s charge if a prep is still open on the segment it starts.
- `DROP FUNCTION listening.start_prep_time(…); DROP FUNCTION listening.end_prep_time(…);`
- `REVOKE ALL ON FUNCTION listening.start_prep(…), listening.end_prep(…) FROM PUBLIC, anon, authenticated;`

Apply it, then name the file after the assigned version.

- [ ] **Step 5: Verify the deployed ACLs by hand before continuing**

Run a filtered query against `pg_proc.proacl` for the two new functions.
Expected: `{postgres=X/postgres}` on both — no `anon`, no `authenticated`, no bare `=X`.

- [ ] **Step 6: Replace the two prep wrappers in `transitions.ts` with `startPrep`/`endPrep`, and add the three columns to `DebateSegmentRow`**

Rewrite the `prep_speaker_id` doc comment: the reader rule is now `status === 'upcoming' && prep_started_at !== null`, and `paused` no longer means prep.

- [ ] **Step 7: Run the suite**

Run: `npx vitest run` — Expected: PASS except the prep route and `PrepControls`, which Tasks 4 and 7 replace. Record which, and do not patch them here.

- [ ] **Step 8: Commit**

```bash
git commit -m "feat(prep): prep hangs on the segment it is prep for"
```

---

### Task 4: The prep route and the force-end timer

**Files:**
- Modify: `app/api/debates/[debateId]/prep/route.ts`, `lib/debate/expiry-registry.ts`, `instrumentation.ts`
- Test: `lib/debate/expiry-registry.test.ts`, `app/api/debates/[debateId]/prep/route.test.ts`

**Interfaces:**
- Consumes: `startPrep`, `endPrep` (Task 3); `prepWindow` (Task 2).
- Produces: `export async function schedulePrepForceEnd(debateId: string, segmentId: string): Promise<void>`, `export function cancelPrepForceEnd(segmentId: string): void`, `export async function reschedulePendingPreps(): Promise<number>`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a prep force-end is armed when prep starts and cancelled when it ends', ...);
test('a prep whose floor is already past fires immediately rather than scheduling into the past', ...);
test('reschedulePendingPreps re-arms upcoming segments with a prep_started_at', ...);
test('nothing is armed when shouldRunSegmentExpiry is false', ...);
test('POST start refuses when the debate setting is not prep', /* 409 */);        // Review Focus 3
test('POST start refuses a caller who is neither the moderator nor the owner', /* 403 */);
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/expiry-registry.test.ts "app/api/debates/[debateId]/prep/route.test.ts"`
Expected: FAIL — `schedulePrepForceEnd` is not exported.

- [ ] **Step 3: Implement the prep timers, gated by the existing `shouldRunSegmentExpiry`, and call `reschedulePendingPreps` from `instrumentation.ts` beside `rescheduleActiveSegments`**

The force-end fires `endPrep` on the server's own authority, resolving the moderator's user id the way `expireSegment` already does. Reuse `armTimer`'s shape, including `unref()` and the cancel-immediately-before-arming rule, and keep prep timers in their own `Map` so a segment can never have one of each confused for the other.

- [ ] **Step 4: Rewrite the prep route for between-segment prep**

`action: 'start' | 'end'`. The segment is resolved by `prepWindow`, **not** by the current `status IN ('active','paused')` query, which looked for a running segment and will find none. Drop the `cancelSegmentExpiry`/`scheduleSegmentExpiry` calls — no segment clock is involved — and arm or cancel the prep timer instead. Keep `notifyDebateChanged`.

- [ ] **Step 5: Run the tests, then the suite**

Run: `npx vitest run` — Expected: PASS except `PrepControls`, which Task 7 deletes.

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(prep): a prep clock that cannot run forever"
```

---

### Task 5: Pause

**Files:**
- Create: `app/api/debates/[debateId]/pause/route.ts`, `supabase/migrations/<applied-version>_pause_a_running_segment.sql`
- Modify: `lib/debate/transitions.ts`, `lib/debate/mic-control.ts`, `lib/transcription/deepgram-connection.ts:122`
- Test: `lib/debate/pause-sql.test.ts`, `lib/debate/mic-control.test.ts`, `lib/transcription/deepgram-connection.test.ts`

**Interfaces:**
- Produces: `pauseSegment(a: { debateId; segmentId; moderatorUserId }): Promise<SegmentRow>`, `resumeSegment(...)`; `applyPauseMicPermissions(debateId: string, segmentId: string, paused: boolean): Promise<void>`.

- [ ] **Step 1: Write the failing tests**

```ts
test('pause revokes both speakers during a cross-examination', ...);        // Review Focus 5
test('resume restores both speakers during a cross-examination', ...);      // Review Focus 5
test('pause never touches the moderator, who publishes by design', ...);
test('a paused segment collects no transcript', /* the lookup is status = 'active' only */);
test('pause_segment and resume_segment are revoked from PUBLIC, anon and authenticated', ...);
test('resume re-arms the segment expiry against the restored end_time', ...);
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/pause-sql.test.ts lib/debate/mic-control.test.ts lib/transcription/deepgram-connection.test.ts`
Expected: FAIL — the migration and `applyPauseMicPermissions` do not exist.

- [ ] **Step 3: Write the migration**

`listening.pause_segment` snapshots `end_time - NOW()` into `paused_remaining_seconds`, nulls `end_time`, sets `status = 'paused'`, moderator-only, **charges nothing**. `listening.resume_segment` restores `end_time = NOW() + paused_remaining_seconds`, clears the snapshot, returns to `active`. Both carry their `REVOKE`. Apply, then name the file.

- [ ] **Step 4: Narrow the transcription lookup to `status = 'active'`, add `applyPauseMicPermissions`, and correct the stale comment in `mic-control.ts`**

The comment currently reads *"Moderator always canPublish = false (per mintToken grant)"*. The first clause is wrong — `lib/livekit/tokens.ts` grants `canPublish: input.role !== 'worker'` — and only *"we do not touch moderator permissions"* is true. Correct it; do not design around it.

- [ ] **Step 5: Add the route, re-arming the segment expiry on resume**

- [ ] **Step 6: Run the suite**

Run: `npx vitest run` — Expected: PASS except `PrepControls`.

- [ ] **Step 7: Commit**

```bash
git commit -m "feat(debate): a pause that costs nobody anything"
```

---

### Task 6: The client learns about prep

**Files:**
- Modify: `app/api/debates/[debateId]/snapshot/route.ts`, `app/api/debates/[debateId]/observer-snapshot/route.ts`, `store/debateStore.ts`, `app/debates/[debateId]/SegmentTimeline.tsx`
- Test: both route tests, `store/debateStore.test.ts`, `app/debates/[debateId]/SegmentTimeline.test.tsx`

**Interfaces:**
- Produces: both snapshots carry `between_segments` on the debate and `prep_started_at`, `prep_pool_seconds_used`, `prep_bonus_seconds_used` on each segment.

- [ ] **Step 1: Write the failing tests**

```ts
test('the snapshot carries the gap setting', ...);
test('the snapshot carries prep state on the upcoming segment', ...);
test('the observer snapshot carries prep state too', /* an unexplained silent broadcast is worse */);
test('the observer timeline names whose prep is running', /* "Negative is taking prep" */);
```

- [ ] **Step 2: Run them and watch them fail** — Expected: FAIL, fields absent.

- [ ] **Step 3: Add the columns to both `SELECT`s and the store types**

- [ ] **Step 4: Render the prep state on the observer page**

`SegmentTimeline.tsx` computes its own progress and has no four-state treatment — that gap belongs to #151 and is **not** closed here. What this task adds is the one sentence an observer needs so that a stretch of nothing has a reason: whose prep is running, and how long is left of it. Without it a broadcast simply goes quiet.

- [ ] **Step 5: Run the suite** — Expected: PASS except `PrepControls`.

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(prep): the client can see whose prep is running"
```

---

### Task 7: The rail controls

**Files:**
- Modify: `lib/debate/advance-slot.ts`, `components/debate/cockpit/AdvanceSlot.tsx`, `components/debate/cockpit/CockpitHeader.tsx`, `components/debate/cockpit/CockpitShell.tsx`, `components/debate/DebateRoom.tsx`
- Delete: `components/debate/cockpit/PrepControls.tsx`, `components/debate/cockpit/PrepControls.test.tsx`
- Test: `lib/debate/advance-slot.test.ts`, `components/debate/cockpit/AdvanceSlot.test.tsx`

**Interfaces:**
- Consumes: `prepWindow` (Task 2), the new store fields (Task 6).
- Produces: `SlotAction` gains `{ kind: 'take_prep' }` and `{ kind: 'ready' }`; `SlotDecision` gains `grantPrep` and `pause`.

- [ ] **Step 1: Write the failing tests**

```ts
test('the window owner is offered Take prep between segments', ...);
test('the owner is offered I\'m ready while their prep runs', ...);
test('a debater who is not the owner is offered nothing', ...);
test('the moderator keeps Start while a prep runs', ...);
test('the moderator is offered Give prep when the owner has not taken theirs', ...);
test('no prep control appears when the setting is moderator or none', ...);   // Review Focus 3
test('the owner of an unclaimed seat is offered nothing, and the moderator still gets Give prep', ...); // Review Focus 2
test('the take key changes after a prep is force-ended, so Take prep is pressable again', ...);
```

That last one is the bug class Task 7 is most likely to reintroduce: `AdvanceSlot` spends a press per take key and never returns it, and a key that recurs leaves a dead button. Key prep controls on `${segment.id}#prep#${prep_pool_seconds_used}:${prep_bonus_seconds_used}#${prep_started_at ?? 'idle'}` — the counters only ever grow, so the key cannot return to a value the state machine has already spent.

- [ ] **Step 2: Run them and watch them fail** — Expected: FAIL, `take_prep` is not a `SlotAction` kind.

- [ ] **Step 3: Extend `advanceSlot` and render the new controls**

`I'm ready` posts prep `end` and then starts the segment — one press. `Give prep to <name>` sits in the quiet secondary stack beside `Repeat <segment>` and `Pause`.

- [ ] **Step 4: Delete `PrepControls` and its test, and remove it from `CockpitHeader`**

- [ ] **Step 5: Run the suite** — Expected: PASS, nothing red.

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(prep): claim your prep from the rail"
```

---

### Task 8: The prep clock and the red treatment

**Files:**
- Modify: `lib/debate/timer-state.ts`, `components/debate/cockpit/CockpitHeader.tsx`, `components/debate/cockpit/CockpitShell.tsx`
- Test: `lib/debate/timer-state.test.ts`, `components/debate/cockpit/CockpitHeader.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface PrepTimerInput { elapsedMs: number; poolMs: number; bonusMs: number }
  export function prepTimerState(input: PrepTimerInput): SegmentTimerState;
  export function pageTimerState(segment: SegmentTimerInput, prep: PrepTimerInput | null): SegmentTimerState;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
test('prep inside the pool is normal', ...);
test('prep spending bonus is expired, which is what paints the page red', ...);
test('an ordinary paused segment is still normal, so a pause does not light up', ...);
test('pageTimerState takes the more urgent of the two', ...);
test('the header shows the prep clock as the big readout when no segment is running', ...);
test('the prep clock counts down the pool and the bonus as one number', ...);
test('a paused debate says so in the header, not just by a stopped clock', ...);
```

The last one is a spec requirement, not a polish item: a pause is unbounded and
charges nobody, so nothing but the page stops a moderator forgetting one while
the egress bills. A frozen clock on its own reads as a broken clock.

- [ ] **Step 2: Run them and watch them fail** — Expected: FAIL, `prepTimerState` is not exported.

- [ ] **Step 3: Implement both functions and wire `pageTimerState` into the shell and the header**

🔴 The existing comment in `timer-state.ts` explains that a `paused` segment deliberately reads `normal`, so that prep did not paint the frame red. That reasoning still holds and `paused` now means *the moderator pressed Pause* — leave it. The red comes from the new, separate prep rule, not from widening `expired`.

The clock is one continuous countdown of `pool + bonus` remaining, turning red when it crosses into bonus — not two clocks and not a number that restarts.

- [ ] **Step 4: Run the suite** — Expected: PASS.

- [ ] **Step 5: Rebuild, then run the measurement rig**

Run: `npm run build && node scripts/measure-cockpit/run.mjs`
Expected: `PAGE_SCROLLS: false` at both sizes. jsdom cannot see a layout defect; this is the only thing that can.

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(prep): the page goes red when prep starts costing you"
```

---

### Task 9: Auto-advance under `none`

**Files:**
- Modify: `lib/debate/expiry-registry.ts`, `lib/debate/end-segment-flow.ts`
- Test: `lib/debate/expiry-registry.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
test('a debate set to none starts the next segment when one ends', ...);
test('a debate set to moderator or prep does not', ...);
test('the last segment ends the debate rather than advancing', ...);
test('segment 1 is never auto-started', /* nothing has happened to advance from */);
test('a failed auto-advance leaves the moderator Start reachable and does not retry forever', ...);
```

- [ ] **Step 2: Run them and watch them fail** — Expected: FAIL.

- [ ] **Step 3: Implement the advance inside `performSegmentEnd`'s caller path, reading `between_segments` first**

The server has no user to act as. Resolve the moderator's user id the way `expireSegment` already does and call `start_segment` as them. Auto-advance is a convenience: if it fails, log and stop — the moderator's `Start` is the backstop, and no boot recovery is built for a debate sitting between segments.

- [ ] **Step 4: Run the suite** — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(debate): no downtime advances the debate on the server"
```

---

## Self-review notes

- **Spec coverage.** §1 → Tasks 1, 9. §2 → Task 2. §3 → Tasks 3, 4. §4 → Task 8. §5 → Task 7. §6 → Tasks 5, 7. §7 → Task 3. §8 → Task 3. §9 → Tasks 3, 4. §10 → Tasks 3, 4, 7. §11 → Task 6.
- **Three migrations**, each applied before its file is named: the setting (Task 1), prep (Task 3), pause (Task 5). Task 3's is the one that must be reviewed hardest — it both creates functions needing `REVOKE` and drops two others.
- **Known red between tasks.** Task 3 breaks the prep route and `PrepControls`; Task 4 fixes the route, Task 7 deletes the component. Any other red is a real failure.
