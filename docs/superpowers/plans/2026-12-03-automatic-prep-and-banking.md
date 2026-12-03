# Automatic Prep and Banking Time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prep starts on its own when a segment ends and cascades into the next segment, and half of a segment's unused time joins its speaker's bonus pool.

**Architecture:** Part A is pure TypeScript — a new pure decision module (`gapPlan`) drives `performSegmentEnd`, the expiry registry's prep force-end starts the segment instead of waiting, and two controls come off the rail. No migration. Part B is one migration adding `banked_seconds` and `listening.bank_unused_segment_time`, replacing `end_segment`, `start_segment` and `repeat_segment`, and folding in the `end_segment` half of issue #159.

**Tech Stack:** Next.js 16 App Router, TypeScript, vitest, `pg` against Supabase Postgres (`listening` schema), plpgsql `SECURITY DEFINER` RPCs.

**Spec:** `docs/superpowers/specs/2026-12-03-automatic-prep-and-banking-design.md`

## Global Constraints

- **Two PRs, in order.** Part A (Tasks 1–6) lands before Part B (Tasks 7–10) starts. Branch each from `origin/master`: `git fetch origin && git switch -c <branch> origin/master`. The default branch is `master`; there is no `main`. Work lands by PR, never a direct push.
- 🔴 **Stop and ask Chris before the migration is applied** (Task 8). Applying goes to the shared production instance.
- 🔴 **Name the migration file after the version the apply assigns**, never a round number. It is staged in `.superpowers/sdd/2026-12-03-automatic-prep-and-banking/` until then, the way `2026-12-03-between-segment-prep` was.
- 🔴 **`CREATE OR REPLACE` for `end_segment`, `start_segment`, `repeat_segment`. Never `DROP`** — a drop takes the revokes of `20260617000000` with it and re-grants `EXECUTE` to `PUBLIC`.
- 🔴 **Every new function gets `REVOKE ALL ... FROM PUBLIC` and `FROM anon, authenticated, service_role`.** A new Postgres function grants `EXECUTE` to `PUBLIC` by default.
- 🔴 **`export const runtime = 'nodejs'`** on any route importing `pg`, `@livekit/rtc-node` or `@react-pdf/renderer`.
- **Server-authoritative timers.** Clients render; they never enforce.
- **Banking is `FLOOR(remaining / 2)`** — half, never all, rounding down.
- CI runs `npm ci`, `npm run lint`, `npm test`, `npm run build`. All four must pass.
- 🔴 **Do not regenerate `package-lock.json`** — a Windows regeneration fails CI.

## Review Focus

Five conditions the spec implies that the happy-path tests would miss. Each has its test named in the task that owns the code.

1. **The coming window has no owner seat** — `prepWindow` returns null when the owning role has no row. `gapPlan` must answer `start`, not `wait`, or the debate stalls between segments forever. (Task 1)
2. **The last segment ends** — there is no segment 8. `gapPlan` must answer `wait` rather than reaching for a next row. (Task 1)
3. **The debate has no moderator `user_id`** — nothing can act as the moderator, so no prep and no segment can start. `performSegmentEnd` must log and return, never throw: the segment has already ended and the clients have already been told. (Task 2)
4. **`startPrep` is refused by the RPC** (a race, a cancelled debate, a pool emptied between the read and the call). `performSegmentEnd` must swallow it the way the `none` advance already swallows a failed start. (Task 2)
5. **A segment ends past its deadline** — overrun and banking are mutually exclusive branches of one question. `bank_unused_segment_time` must return 0 whenever `charge_segment_overrun` returns non-zero, and vice versa. (Task 7)

---

# Part A — automatic prep

Branch: `auto-prep`.

### Task 0: branch, and commit the design

**Files:**
- Commit: `docs/superpowers/specs/2026-12-03-automatic-prep-and-banking-design.md` (new)
- Commit: `docs/superpowers/specs/2026-12-03-between-segment-prep-design.md` (amended in place)
- Commit: `docs/superpowers/plans/2026-12-03-automatic-prep-and-banking.md` (this plan)

- [ ] **Step 1: Branch from current `origin/master`**

```bash
git fetch origin && git switch -c auto-prep origin/master
```

🔴 Every time, not from a local `master`. A stale working directory committed onto current `master` produces no conflicts and silently reverts other people's fixes.

- [ ] **Step 2: Commit the three documents**

```bash
git add docs/superpowers/
git commit -m "Prep starts itself, and half of what you save is yours: the design"
```

The amendments to the prep design travel with the change that causes them, so a reader meeting §9 meets the amendment rather than the superseded ruling.

---

### Task 1: `gapPlan` — what the gap after a completed segment should do

**Files:**
- Create: `lib/debate/gap-plan.ts`
- Test: `lib/debate/gap-plan.test.ts`

**Interfaces:**
- Consumes: `prepWindow` from `lib/debate/prep-window.ts`; `DebateSegmentRow`, `DebateSpeakerRow` from `store/debateStore`; `BetweenSegments` from `lib/debate/segments.ts`.
- Produces:
  ```ts
  export type GapPlan =
    | { kind: 'prep'; segmentId: string; speakerId: string }
    | { kind: 'start'; segmentId: string; durationSeconds: number }
    | { kind: 'wait' };

  export function gapPlan(input: {
    betweenSegments: BetweenSegments;
    debateStatus: 'scheduled' | 'live' | 'completed' | 'cancelled' | null;
    segments: DebateSegmentRow[];
    speakers: DebateSpeakerRow[];
    /** The segment that just ended. Nothing at or below it is ever the target. */
    endedSequenceOrder: number;
  }): GapPlan;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
describe('gapPlan', () => {
  it('starts prep when the coming window\'s owner has prep pool left');
  it('starts prep when the prep pool is empty but bonus remains');
  it('starts the next segment when both the owner\'s pools are empty');
  it('starts the next segment under between_segments = "none"');
  it('waits under between_segments = "moderator"');
  // Review Focus 1
  it('starts the next segment when the coming window has no owner seat');
  // §1.4 — a claimed seat and an occupied seat are different things
  it('starts prep when the owner seat exists but its user_id is null');
  // Review Focus 2
  it('waits when the segment that ended was the last one');
  it('waits when the debate status is "cancelled"');
  it('waits when the debate status is "completed"');
  it('waits while another segment is active or paused');
  it('waits when a prep is already running on the next segment');
  it('never targets a segment at or below endedSequenceOrder');
});
```

Pools come off `DebateSpeakerRow.prep_time_seconds` and `.bonus_time_seconds`, each floored at zero independently before being summed — `Math.max(0, pool) + Math.max(0, bonus) > 0` is the `prep`/`start` test, which is exactly what `listening.start_prep` refuses on.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- lib/debate/gap-plan.test.ts`
Expected: FAIL — `gap-plan` has no such export.

- [ ] **Step 3: Implement `gapPlan` in `lib/debate/gap-plan.ts`**

Pure: no clock, no database, never throws; `{ kind: 'wait' }` is a real result. `durationSeconds` comes from the target row's `allocated_seconds`. The target is the lowest-ordered `upcoming` segment with `sequence_order > endedSequenceOrder`.

🔴 The debate-status test lives here, not in the caller: `'live'` only, never `!== 'completed'`. A `cancelled` debate keeps its `upcoming` rows and `start_segment` sets `status = 'live'` unconditionally, so a late end would resurrect a debate with no egress, no worker and nobody in the room. Carry that comment across from `performSegmentEnd`, which loses it.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm test -- lib/debate/gap-plan.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/gap-plan.ts lib/debate/gap-plan.test.ts
git commit -m "The gap after a segment decides itself"
```

---

### Task 2: `performSegmentEnd` acts on the plan, and the after-start sequence is extracted

**Files:**
- Modify: `lib/debate/end-segment-flow.ts`
- Test: `lib/debate/end-segment-flow.test.ts`

**Interfaces:**
- Consumes: `gapPlan` (Task 1); `startPrep`, `startSegment` from `lib/debate/transitions.ts`; `schedulePrepForceEnd`, `scheduleSegmentExpiry`, `cancelPrepForceEnd` from `lib/debate/expiry-registry.ts`.
- Produces:
  ```ts
  /** Everything that must follow a segment the SERVER started. Never throws. */
  export async function afterServerSegmentStart(args: {
    debateId: string;
    segmentId: string;
    roomName: string | null;
  }): Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
it('starts the coming window\'s prep when gapPlan says prep');
it('arms the prep force-end after startPrep returns, never before');
it('notifies with "prep-start" after a prep starts');
it('starts the next segment when gapPlan says start');
it('does nothing further when gapPlan says wait');
// Review Focus 3
it('logs and returns when the debate has no moderator user_id');
// Review Focus 4
it('does not throw when startPrep is rejected by the RPC');
it('runs all four after-start steps when a server-started segment succeeds');
it('runs the remaining after-start steps when one of them throws');
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- lib/debate/end-segment-flow.test.ts`
Expected: FAIL

- [ ] **Step 3: Replace the `none` branch with `gapPlan`, and extract `afterServerSegmentStart`**

The existing `advanceToNextSegment` body splits: its SQL read of the next segment and its guards move into `gapPlan`'s inputs (one query for the debate's status and setting, its segments and its speakers), and its four trailing steps become `afterServerSegmentStart` — apply the mic permissions, arm the segment expiry, bootstrap transcription, notify — each still naming itself in its log line, none aborting the rest, and now also calling `cancelPrepForceEnd(segmentId)` after the start, for the reason the segments route gives: a start that failed leaves the prep running and the force-end is the only thing that will ever stop it.

🔴 Acting as the moderator is how the server already calls these RPCs. Read the moderator's `user_id` once and use it for both `startPrep` and `startSegment`. No moderator means log and return.

🔴 The segments route's own after-start block stays where it is. It bootstraps Mux and the LiveKit egress on first-segment start, and segment 1 is always a human press.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm test -- lib/debate/end-segment-flow.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/end-segment-flow.ts lib/debate/end-segment-flow.test.ts
git commit -m "Prep begins when the last segment ends"
```

---

### Task 3: pool exhaustion starts the segment

**Files:**
- Modify: `lib/debate/expiry-registry.ts` (`forceEndPrep`, ~line 397)
- Test: `lib/debate/expiry-registry.test.ts`

**Interfaces:**
- Consumes: `startSegment` from `lib/debate/transitions.ts`; `afterServerSegmentStart` (Task 2).

- [ ] **Step 1: Write the failing tests**

```ts
it('starts the segment when a prep runs out of both pools');
it('passes the segment\'s allocated_seconds as the duration');
it('runs the after-start sequence once the segment has started');
it('does nothing when the prep ended before the timer fired');
it('does nothing and logs when the debate has no moderator user_id');
it('retries on failure up to EXPIRY_MAX_ATTEMPTS, then gives up');
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- lib/debate/expiry-registry.test.ts`
Expected: FAIL

- [ ] **Step 3: Change `forceEndPrep` to call `startSegment`, then `afterServerSegmentStart`**

One call, exactly what `I'm ready` does: `listening.start_segment` charges the prep itself through `listening.charge_prep`, so nothing is spent for free. The existing re-read, the `shouldRunSegmentExpiry` gate, the retry budget and the `prepRetryAttempts` bookkeeping are unchanged. Widen the re-read to fetch `allocated_seconds` and the `livekit_room_name` the after-start sequence needs.

The `'prep-end'` notify is dropped: `afterServerSegmentStart` ends with `'segment-start'`, which is the truer event and the one clients act on.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm test -- lib/debate/expiry-registry.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/expiry-registry.ts lib/debate/expiry-registry.test.ts
git commit -m "An exhausted prep starts the segment rather than waiting"
```

---

### Task 4: `Take prep` and `Give prep` come off the decision

**Files:**
- Modify: `lib/debate/advance-slot.ts`
- Test: `lib/debate/advance-slot.test.ts`

**Interfaces:**
- Produces: `SlotAction.kind` narrows to `'start' | 'end' | 'ready'`; `SlotDecision` loses `grantPrep`; `SlotAction.spending` is removed.

- [ ] **Step 1: Write the failing tests**

```ts
it('offers no take_prep action when a prep window is open and unclaimed');
it('offers the moderator no grantPrep');
it('still offers "I\'m ready" to the owner while their prep runs');
it('still offers the moderator Start throughout a running prep');
it('still offers Repeat and Pause unchanged');
```

Delete the existing `take_prep` and `grantPrep` cases rather than inverting them.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- lib/debate/advance-slot.test.ts`
Expected: FAIL

- [ ] **Step 3: Remove `take_prep`, `grantPrep`, `prepBudgetOf` and the `prepStanding` import**

🔴 `prepStanding` and `prepPoolNamed` stay in `lib/debate/prep-charge.ts` — the cockpit clock and the observer timeline still call them, which was always why they were one copy. Only `advance-slot.ts` stops importing `prepStanding`; the label it built was its only use.

`prepWindow` is still needed: it is what tells the owner from everyone else for `I'm ready`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm test -- lib/debate/advance-slot.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/advance-slot.ts lib/debate/advance-slot.test.ts
git commit -m "Nothing to claim: the prep controls come off the rail"
```

---

### Task 5: the rail renders one fewer control

**Files:**
- Modify: `components/debate/cockpit/AdvanceSlot.tsx`
- Modify: `components/debate/cockpit/CockpitHeader.tsx` (the `grantPrep` prop it passes down)
- Test: `components/debate/cockpit/AdvanceSlot.test.tsx`

**Interfaces:**
- Consumes: `SlotAction`, `SlotDecision` as narrowed in Task 4.

- [ ] **Step 1: Write the failing tests**

```ts
it('renders no grant-prep button');
it('posts "I\'m ready" to the segments route with action "start"');
it('keeps Repeat and Pause working against their own segments');
it('still holds one call at a time per segment across the remaining controls');
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- components/debate/cockpit/AdvanceSlot.test.tsx`
Expected: FAIL

- [ ] **Step 3: Remove the `grantPrep` prop, the `grant` presser, `GRANTING`, and the `take_prep` arm of `requestFor`**

`Presser` narrows to `'primary' | 'retake' | 'pause'`. **Builder's call** (spec §1.7): keep `PRIMARY_TONE` as a two-entry map or collapse it to one class — nothing sets `spending` any more, so every action falls to the green either way.

- [ ] **Step 4: Run the tests and watch them pass; then the full suite and the build**

Run: `npm test -- components/debate/cockpit/` then `npm test && npm run lint && npm run build`
Expected: PASS

🔴 jsdom has no layout engine. Two buttons coming off the rail changes its width — rebuild first, then run `scripts/measure-cockpit/` and confirm the header is unchanged.

- [ ] **Step 5: Commit**

```bash
git add components/debate/cockpit/
git commit -m "The rail loses the two controls prep no longer needs"
```

---

### Task 6: delete the prep route, and open the PR

**Files:**
- Delete: `app/api/debates/[debateId]/prep/route.ts`
- Delete: `app/api/debates/[debateId]/prep/route.test.ts`

- [ ] **Step 1: Prove nothing calls it**

Run: `grep -rn "}/prep" --include=*.ts --include=*.tsx app components lib store hooks`
Expected: no matches outside the route's own directory. If anything matches, stop and report it rather than deleting.

- [ ] **Step 2: Delete both files and run the full suite**

Run: `npm test && npm run lint && npm run build`
Expected: PASS. `listening.start_prep` and `listening.end_prep` stay in the database — only the HTTP surface goes.

- [ ] **Step 3: Commit and open the PR**

```bash
git add -A app/api/debates/\[debateId\]/prep
git commit -m "The prep route has no callers left"
git push -u origin auto-prep
gh pr create --base master --title "Prep begins on its own" --body "..."
```

The PR body covers: the cascade, the two controls removed, §9 of the prep design amended, and that the design doc and its amendments travel in this PR.

---

# Part B — Banking Time, and the rest of #159

Branch: `banking-time`, from `origin/master` **after Part A merges**.

### Task 7: the migration, staged and pinned by tests

**Files:**
- Create: `.superpowers/sdd/2026-12-03-automatic-prep-and-banking/bank_unused_segment_time.sql`
- Create: `lib/debate/banking-sql.test.ts`
- Modify: `lib/debate/transitions.ts` — `SegmentRow` gains `banked_seconds: number`

**Interfaces:**
- Produces: `listening.bank_unused_segment_time(p_segment_id uuid) RETURNS integer`; `listening.debate_segments.banked_seconds integer NOT NULL DEFAULT 0`.

- [ ] **Step 1: Write the failing tests**

`banking-sql.test.ts` follows `lib/debate/prep-sql.test.ts` exactly — same two-location `SOURCES` search (applied tree first, staging as fallback), same `definitionOf` regex, same `alreadyApplied` baseline so only *created* functions are required to carry revokes. Assertions:

```ts
it('creates bank_unused_segment_time and revokes it from PUBLIC and the three roles');
it('replaces end_segment, start_segment and repeat_segment with CREATE OR REPLACE, never DROP');
it('halves and floors: the banking arithmetic divides by 2 and uses FLOOR');
it('guards banking on status = active, a non-null speaker_id, a non-null end_time, a null paused_remaining_seconds, and NOW() < end_time');
// Review Focus 5
it('banks only below the deadline and charges overrun only above it');
it('calls bank_unused_segment_time from end_segment and from start_segment\'s completion loop');
it('does NOT call bank_unused_segment_time from pause_segment');
it('claws back with LEAST against the pool, not GREATEST(0, pool - banked)');
it('sets banked_seconds to v_banked - v_recovered in repeat_segment, not to 0');
it('raises on an upcoming segment in end_segment and no-ops on a completed one');
it('calls charge_prep from end_segment');
it('takes locks segment-first-then-speaker in bank_unused_segment_time');
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- lib/debate/banking-sql.test.ts`
Expected: FAIL — no SQL source defines `listening.bank_unused_segment_time`.

- [ ] **Step 3: Write the migration**

Five parts, in this order, in one file — spec §2.3 through §2.7 and Part 3 carry the exact arithmetic and the comments worth keeping:

1. `ALTER TABLE listening.debate_segments ADD COLUMN banked_seconds integer NOT NULL DEFAULT 0`, with a `COMMENT ON COLUMN`.
2. `CREATE FUNCTION listening.bank_unused_segment_time(uuid) RETURNS integer` — `SECURITY DEFINER`, `SET search_path = ''`, the six guards from §2.3, `FLOOR(EXTRACT(EPOCH FROM (end_time - NOW())) / 2)`, crediting `debate_speakers.bonus_time_seconds` and accumulating `debate_segments.banked_seconds`, locks segment-then-speaker. Both `REVOKE`s.
3. `CREATE OR REPLACE` `end_segment` — call `bank_unused_segment_time` beside `charge_segment_overrun`; `PERFORM listening.charge_prep(p_segment_id)`; the status guard from Part 3 (`upcoming` raises, `completed` returns the row untouched, `active` and `paused` proceed).
4. `CREATE OR REPLACE` `start_segment` — call `bank_unused_segment_time` inside the loop that completes a still-active segment.
5. `CREATE OR REPLACE` `repeat_segment` — the `LEAST` claw-back from §2.6, and `banked_seconds = v_banked - v_recovered` in the restarting `UPDATE`.

🔴 One migration, not three: `end_segment` banking without `repeat_segment` clawing back is the printing press, live, between two applies.

🔴 Everything below each replaced function's changed lines is the deployed `prosrc` verbatim. Drift in `charge_segment_overrun`'s call or in the accumulating `bonus_seconds_used` breaks the invariant silently.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm test -- lib/debate/banking-sql.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add .superpowers/sdd/2026-12-03-automatic-prep-and-banking/ lib/debate/banking-sql.test.ts lib/debate/transitions.ts
git commit -m "Half of what you did not use is yours to keep"
```

---

### Task 8: 🔴 apply the migration — ask first

**Files:**
- Move: the staged `.sql` into `supabase/migrations/<assigned-version>_bank_unused_segment_time.sql`

- [ ] **Step 1: Stop and ask Chris**

Show him the staged SQL. Do not apply without an explicit yes. This is the shared production instance — Treasury Tracker, Essentials and Transparent Motivations are on it.

- [ ] **Step 2: Apply, and read back the version the apply assigned**

- [ ] **Step 3: Rename the staged file to that version and move it into `supabase/migrations/`**

🔴 The filename follows the apply, never a round number: `supabase db push` matches local filenames against `supabase_migrations.schema_migrations`, and a file whose version is missing from that list reads as pending and is re-run.

- [ ] **Step 4: Verify the ACLs and the comment**

Read back `pg_proc.proacl` for all four functions: the new one and the three replaced ones must each be `{postgres=X/postgres}`. Confirm `COMMENT ON COLUMN listening.debate_segments.prep_speaker_id` — "NULL whenever no prep is running" — is now true, since the `end_segment` hole was its last counterexample.

- [ ] **Step 5: Run the tests and commit**

Run: `npm test -- lib/debate/banking-sql.test.ts` — it now reads the applied file rather than staging, and must still pass.

```bash
git add supabase/migrations/ && git rm -r --cached .superpowers/sdd/2026-12-03-automatic-prep-and-banking/
git commit -m "Banking, applied"
```

---

### Task 9: CLAUDE.md learns the new invariant

**Files:**
- Modify: `CLAUDE.md` — the "bonus pool actually depletes" block

- [ ] **Step 1: Update the invariant and the warning**

The two equalities become three terms and a right-hand side:

```
bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used)
    = 60 + SUM(banked_seconds)
prep_time_seconds  + SUM(prep_pool_seconds_used)                            = 240
```

The standing warning — "a fifth path that stops a clock without charging breaks the invariant silently" — becomes two questions: **does this path stop a clock** (charge), and **does it complete a segment** (bank). Name `pause_segment` as the path that answers yes to the first and no to the second, and say why.

Add a line to the known-gaps section: a bonus pool above 60 is real and extends how long the server will let a segment run, so a seven-minute overrun on a 2AR means reading `banked_seconds` before looking for a bug.

- [ ] **Step 2: Commit**

```bash
git add CLAUDE.md
git commit -m "The pool can grow now, and the note says so"
```

---

### Task 10: open the PR, and file the prep-pause issue

- [ ] **Step 1: Run everything**

Run: `npm test && npm run lint && npm run build`
Expected: PASS

- [ ] **Step 2: Push and open the PR**

```bash
git push -u origin banking-time
gh pr create --base master --title "Half of what you did not use is yours to keep" --body "..."
```

The body covers: the banking rule, the claw-back and why `LEAST`, the new invariant term, the `end_segment` half of #159 closed, and a note that the migration is already applied.

- [ ] **Step 3: File the known gap as an issue**

`gh issue create` for pausing a running prep — the hole in §6 of the prep design, the Start-then-Pause workaround, and what building it would take (a column for elapsed-so-far, both pause RPCs learning to act on an `upcoming` segment with `prep_started_at` set, and `charge_prep` measuring from a resumed `prep_started_at`). Reference #159's neighbours and this plan's spec.
