# Idle Debate Watch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A debate where nothing has happened for ten minutes asks whether anyone is still there, and ends itself two minutes later if nobody answers.

**Architecture:** A derived idle clock inside `lib/debate/abandon-watch.ts`, which already polls every live debate every 30 seconds and already ends debates through `endDebate`. Each tick asks the database whether the debate has a running clock; ten quiet minutes writes `listening.debates.idle_warning_expires_at`, and the row — not the in-memory clock — is the authority when the cancel fires. Pure rules split into `lib/debate/idle-rules.ts`, the same split `abandon-rules.ts` already has.

**Tech Stack:** TypeScript, vitest, `pg` through `getPool()`, Next.js App Router route handlers, Zustand, React 19.

**Spec:** `docs/superpowers/specs/2026-12-04-idle-debate-watch-design.md`

## Global Constraints

- **Branch `idle-debate-watch`, already cut from `origin/master`.** Work lands by PR, never a direct push. The default branch is `master`.
- **`IDLE_GRACE_MS = 10 * 60_000`. `IDLE_WARNING_MS = 2 * 60_000`.**
- **Busy means a clock is running and is not absurdly overdue.** A segment: `status = 'active' AND now() < actual_start + (allocated_seconds * 2) * interval '1 second'`. Prep: `status = 'upcoming' AND prep_started_at IS NOT NULL AND now() < prep_started_at + (480) * interval '1 second'` (twice `LD_PREP_TIME_SECONDS`).
- 🔴 **Gated off outside production,** on its own `IDLE_WATCH` switch — `1` on anywhere, `0` off in production, unset means production only. Never `ABANDON_WATCH`: this one needs nothing but the database, so a local checkout against the shared instance would cancel real sittings.
- 🔴 **Never an unfiltered scan.** Every query stays filtered to one debate id or to `d.status = 'live'` (ev-cto decision 0038).
- 🔴 **The service-role pool bypasses RLS,** so every gate is in the SQL.
- 🔴 **Migration filename follows the version the apply assigns,** and no string literal may contain non-ASCII (CLAUDE.md).
- 🔴 **Clients render, they never enforce.** The countdown is `idle_warning_expires_at - serverNow()`.
- CI runs `npm ci`, `npm run lint`, `npm test`, `npm run build`. All four must pass.
- 🔴 **Do not regenerate `package-lock.json`** — a Windows regeneration fails CI.

## Review Focus

Five conditions the spec implies that a happy-path test would miss. Each has its test named in the task that owns the code.

1. **A press of "We're still here" landing inside the watcher's pass.** The pass awaits `countParticipants` per debate before reaching the idle decision, so a cancel decided from the map it read beforehand would overtake an answer — cancelling a debate somebody just said they were in. The design's anti-goal, by accident. Task 4.
2. **A boot with a stale deadline on a live debate.** The quiet clock is in memory and the column is not, so without a boot clear every cockpit of a quiet debate renders an already-expired countdown, and the guarded cancel fires on the first tick against a deadline from before the deploy. Task 4.
3. **The gate defaults off in a local checkout.** Backwards here cancels a real sitting from somebody's laptop. Task 4.
4. **A segment stuck `active` long past its deadline.** `SEGMENT_EXPIRY=0`, exhausted retries, or a missing moderator id. The motivating case: it must read quiet, not busy. Task 1 and Task 3.
5. **`still-here` from someone who is not in this debate**, including a seat whose `user_id` is NULL. Must be refused, by SQL rather than by a policy. Task 5.

---

### Task 0: commit the design

**Files:**
- Commit: `docs/superpowers/specs/2026-12-04-idle-debate-watch-design.md`
- Commit: `docs/superpowers/plans/2026-12-04-idle-debate-watch.md` (this plan)

- [ ] **Step 1: Confirm the branch is current**

Run: `git rev-parse --abbrev-ref HEAD && git fetch origin -q && git log --oneline origin/master -1`
Expected: `idle-debate-watch`, cut from current `origin/master`.

- [ ] **Step 2: Commit both documents**

```bash
git add docs/superpowers/
git commit -m "A debate nobody is running should not run all night: the design"
```

---

### Task 1: the idle rules

**Files:**
- Create: `lib/debate/idle-rules.ts`
- Test: `lib/debate/idle-rules.test.ts`

Pure, free of `pg`, the LiveKit SDK and `server-only`, so it unit-tests directly — the same split as `abandon-rules.ts` and `teardown-rules.ts`.

**Interfaces:**
- Produces:
  ```ts
  export const IDLE_GRACE_MS = 10 * 60_000;
  export const IDLE_WARNING_MS = 2 * 60_000;

  /** The "quiet since" timestamp, given the previous one and this tick. */
  export function nextQuietSince(
    previous: number | null,
    busy: boolean | null,
    nowMs: number,
  ): number | null;

  /** Should this tick write a warning deadline? */
  export function shouldWarnIdle(args: {
    quietSinceMs: number | null;
    warningExpiresAtMs: number | null;
    nowMs: number;
  }): boolean;

  /** The deadline a warning written now would carry. */
  export function idleWarningDeadline(nowMs: number): Date;
  ```
  `busy` is `null` when the database could not be asked. 🔴 It must hold the previous value rather than start or clear a clock, exactly as `nextEmptySince` treats a `null` participant count: a failed lookup is not evidence of a quiet debate, and treating it as one would warn and then cancel every live debate during a database blip.

- [ ] **Step 1: Write the failing tests**

```ts
describe('nextQuietSince', () => {
  it('starts the clock on the first quiet tick');          // null, false -> nowMs
  it('holds the clock while it stays quiet');              // T0, false -> T0
  it('clears the clock the moment something runs');        // T0, true -> null
  it('holds whatever it had when the database cannot be asked'); // T0, null -> T0
  it('does not start a clock from an unknown answer');     // null, null -> null
});

describe('shouldWarnIdle', () => {
  it('says nothing before the grace window is up');        // quiet for IDLE_GRACE_MS - 1
  it('warns once the grace window is up');                 // quiet for IDLE_GRACE_MS
  it('does not warn again while a warning stands');        // warningExpiresAtMs in future
  it('never warns on a debate with no quiet clock');       // quietSinceMs null
});

describe('idleWarningDeadline', () => {
  it('is IDLE_WARNING_MS past now');
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- lib/debate/idle-rules.test.ts`
Expected: FAIL — `idle-rules` has no such export.

- [ ] **Step 3: Implement the module**

Carry the module comment that says what quiet means and why a `null` answer holds rather than starts, citing the Review Focus 4 case: a segment can sit `active` for hours past its deadline, so busyness is decided in SQL against `actual_start + allocated_seconds * 2`, not by `status` alone.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm test -- lib/debate/idle-rules.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/idle-rules.ts lib/debate/idle-rules.test.ts
git commit -m "The rules for a debate nobody is running"
```

---

### Task 2: the column, and getting it to the client

**Files:**
- Create: `supabase/migrations/<version>_warn_before_ending_an_idle_debate.sql`
- Modify: `lib/debate/end-debate.ts` — clear the column in the status UPDATE
- Modify: `app/api/debates/[debateId]/snapshot/route.ts:17` — add the column to the debate SELECT
- Modify: `store/debateStore.ts:75-80` — add the field to `DebateRow`
- Test: `lib/debate/end-debate.test.ts` (existing file; add one case)

**Interfaces:**
- Produces: `listening.debates.idle_warning_expires_at timestamptz NULL`, and `DebateRow.idle_warning_expires_at: string | null`.

- [ ] **Step 1: Write the migration**

One `ALTER TABLE listening.debates ADD COLUMN IF NOT EXISTS idle_warning_expires_at timestamptz`. 🔴 Comments may carry em-dashes and 🔴; any `COMMENT ON` string stays ASCII. No index: every read is already by debate id or inside the watcher's `d.status = 'live'` filter.

- [ ] **Step 2: Write the failing test for the clear**

In `lib/debate/end-debate.test.ts`, one case: `it('clears any idle warning when the debate ends')` — asserts the status UPDATE's SQL contains `idle_warning_expires_at = NULL`. A row left holding a deadline after it ended would render a countdown on a finished debate for ever.

- [ ] **Step 3: Run it and watch it fail**

Run: `npm test -- lib/debate/end-debate.test.ts`
Expected: FAIL — the UPDATE does not mention the column.

- [ ] **Step 4: Apply the migration and wire the column through**

Apply through the Supabase API, then 🔴 rename the file to the version the apply stamped (CLAUDE.md). Add `idle_warning_expires_at` to the snapshot's debate SELECT and to `DebateRow`. The store comment at `snapshot/route.ts:18` explains why a column that is never selected arrives as `undefined` rather than null — the same trap applies here.

- [ ] **Step 5: Run the tests and watch them pass**

Run: `npm test -- lib/debate/end-debate.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations lib/debate/end-debate.ts app/api/debates store/debateStore.ts lib/debate/end-debate.test.ts
git commit -m "Somewhere to keep the deadline"
```

---

### Task 3: the watcher notices, and warns

**Files:**
- Modify: `lib/debate/abandon-watch.ts`
- Test: `lib/debate/abandon-watch.test.ts` (existing file; add a describe block)

**Interfaces:**
- Consumes: Task 1's rules, Task 2's column.
- Produces: `AbandonSweepResult` gains `warned: string[]` — debates this pass warned.

- [ ] **Step 1: Write the failing tests**

The existing file's mock shape is the pattern: `query` is a spy, so the busy predicate is asserted by the SQL the watcher sends and the rows it is handed back.

```ts
describe('the idle clock', () => {
  it('asks whether a clock is running in the same query as the seats');
  it('leaves a busy debate alone');
  // Review Focus 4
  it('reads a segment overdue by more than twice its length as quiet');
  it('warns once the debate has been quiet for the grace window');
  it('writes a deadline IDLE_WARNING_MS ahead and nudges clients');
  it('does not warn twice while a warning stands');
  it('clears the warning and the clock the moment a segment starts');
  it('starts no clock when the query fails');   // busy === null
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npm test -- lib/debate/abandon-watch.test.ts`
Expected: FAIL — the watcher has no idle clock.

- [ ] **Step 3: Extend the watcher's query and tick**

Add one correlated `EXISTS` to the existing `SELECT` so a tick still costs one query: a `busy` boolean built from the two predicates in Global Constraints. 🔴 The predicates belong next to the ones in `expiry-registry.ts` (`rescheduleActiveSegments`, `reschedulePendingPreps`) in spirit — read them from there rather than inventing a third spelling of "a clock is running".

Hold the quiet clock in the module the way `emptySince` is held, and prune it on the same pass that prunes `emptySince`, or a process that runs for weeks keeps an entry per debate ever seen.

One line in the module comment for the question a reader will ask: a `scheduled` debate is not timed, because `status` only becomes `live` in the same branch that bootstraps the Mux stream and the egress — so a `scheduled` debate holds nothing, and the existing `d.status = 'live'` filter already excludes it. On a warn: `UPDATE … SET idle_warning_expires_at = $2 WHERE id = $1 AND status = 'live'`, then `notifyDebateChanged(debateId, 'idle-warning')`. On a busy tick with a warning standing: clear the column and nudge.

- [ ] **Step 4: Run them and watch them pass**

Run: `npm test -- lib/debate/abandon-watch.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/abandon-watch.ts lib/debate/abandon-watch.test.ts
git commit -m "Ten quiet minutes is a question worth asking"
```

---

### Task 4: the watcher ends it, behind its own switch

**Files:**
- Modify: `lib/debate/abandon-watch.ts`
- Modify: `instrumentation.ts` — clear stale deadlines at boot
- Test: `lib/debate/abandon-watch.test.ts`

**Interfaces:**
- Consumes: Task 3's warning.
- Produces:
  ```ts
  export function shouldRunIdleWatch(
    env?: { NODE_ENV?: string; IDLE_WATCH?: string },
  ): boolean;
  /** Null any deadline left on a live debate by a previous process. */
  export function clearStaleIdleWarnings(): Promise<number>;
  ```
  `AbandonSweepResult` gains `idleEnded: string[]`.

- [ ] **Step 1: Write the failing tests**

```ts
describe('shouldRunIdleWatch', () => {
  // Review Focus 3
  it('runs on the deployed service');
  it('stays out of a local checkout by default');
  it('can be turned on deliberately, for a staging box');
  it('can be turned off deliberately, as an escape hatch');
  it('is not ABANDON_WATCH');   // ABANDON_WATCH=1 alone does not turn it on
});

describe('ending an idle debate', () => {
  it('ends it once the countdown has run out');
  it('does not end it while the countdown is still running');
  // Review Focus 1
  it('does not end one whose warning was cleared during the pass');
  it('ends through endDebate as cancelled, not by its own UPDATE');
  it('leaves the quiet clock empty for a debate it ended');
});

describe('clearStaleIdleWarnings', () => {
  // Review Focus 2
  it('nulls a deadline left on a live debate by a previous process');
  it('leaves a debate that is not live alone');
});
```

The race test is the one that matters: it resolves `countParticipants` only after clearing the warning, so the pass reaches its cancel decision holding a stale map.

- [ ] **Step 2: Run them and watch them fail**

Run: `npm test -- lib/debate/abandon-watch.test.ts`
Expected: FAIL — no `shouldRunIdleWatch`, no cancel.

- [ ] **Step 3: Implement the gate, the guarded cancel and the boot clear**

🔴 The cancel reads the row, not the map:

```sql
UPDATE listening.debates
   SET idle_warning_expires_at = NULL
 WHERE id = $1
   AND status = 'live'
   AND idle_warning_expires_at IS NOT NULL
   AND idle_warning_expires_at <= NOW()
RETURNING id
```

`endDebate(debateId, 'cancelled')` runs only if a row comes back. `endDebate` is guarded on `status IN ('scheduled','live')` alone and will not catch an answered warning, so nothing below this layer would.

`instrumentation.ts` calls `clearStaleIdleWarnings()` in the expiry block's own `try/catch`, beside `rescheduleActiveSegments` and `reschedulePendingPreps`, and only when `shouldRunIdleWatch()`.

- [ ] **Step 4: Record the new switch**

`IDLE_WATCH` is a new environment variable. Add a line to CLAUDE.md beside the `SEGMENT_EXPIRY` and `EGRESS_SWEEP` notes saying what the three states mean and that it is **not** `ABANDON_WATCH`. 🔴 Registering the name in ev-infra's `render.yaml` with `sync: false` is a separate PR in that repo (CLAUDE.md) — name it in this PR's body rather than doing it here.

- [ ] **Step 5: Run them and watch them pass**

Run: `npm test -- lib/debate/abandon-watch.test.ts && npm test`
Expected: PASS, whole suite green.

- [ ] **Step 6: Commit**

```bash
git add lib/debate/abandon-watch.ts lib/debate/abandon-watch.test.ts instrumentation.ts CLAUDE.md
git commit -m "And two minutes later, it ends"
```

---

### Task 5: saying you are still there

**Files:**
- Create: `app/api/debates/[debateId]/still-here/route.ts`
- Test: `app/api/debates/[debateId]/still-here/route.test.ts`

Follow the sibling routes for shape: `export const runtime = 'nodejs'`, `verifyToken(bearer)` for the caller id — 🔴 never `sub` off the payload (CLAUDE.md).

**Interfaces:**
- Consumes: Task 2's column.
- Produces: `POST /api/debates/[debateId]/still-here` → `204` on success, `409` when live with no warning standing, `403` for a non-participant, `401` for a bad token, `404` for an unknown debate.

- [ ] **Step 1: Write the failing tests**

```ts
describe('POST /still-here', () => {
  it('clears a standing warning for a speaker in this debate');
  it('clears a standing warning for the moderator');
  // Review Focus 5
  it('refuses somebody who is not in this debate');
  it('refuses a caller matching a seat whose user_id is NULL');
  it('refuses an unverifiable token');
  it('answers 409 when the debate is live but nothing is warning');
  it('nudges clients once it has cleared one');
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npm test -- app/api/debates/[debateId]/still-here/route.test.ts`
Expected: FAIL — no such route.

- [ ] **Step 3: Implement the route**

🔴 One guarded `UPDATE` through `getPool()`, participant check in the SQL, because the pool never consults an RLS policy:

```sql
UPDATE listening.debates d
   SET idle_warning_expires_at = NULL
 WHERE d.id = $1
   AND d.status = 'live'
   AND d.idle_warning_expires_at IS NOT NULL
   AND EXISTS (SELECT 1 FROM listening.debate_speakers s
                WHERE s.debate_id = d.id AND s.user_id = $2)
RETURNING d.id
```

A seat with a NULL `user_id` cannot match, which is correct — an unclaimed seat is nobody. Distinguish `403` from `409` with one follow-up read of the debate, so a non-participant and a participant-with-nothing-to-clear do not get the same answer. Then `notifyDebateChanged(debateId, 'idle-answered')`.

🔴 The route does not reset the watcher's in-memory quiet clock directly — it has no access to it, and it does not need one: the next tick sees no warning standing, and `shouldWarnIdle` writes a fresh deadline one grace window later. Say so in the route comment, or the next reader will look for the missing call.

- [ ] **Step 4: Run them and watch them pass**

Run: `npm test -- app/api/debates/[debateId]/still-here/route.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add app/api/debates
git commit -m "A way to say we are still here"
```

---

### Task 6: a cancelled debate cannot be restarted

**Files:**
- Modify: `app/api/debates/[debateId]/segments/[segmentId]/route.ts:195-217`
- Test: `app/api/debates/[debateId]/segments/[segmentId]/route.test.ts` (existing file)

Independent of the rest, and a bug this feature makes reachable: `listening.start_segment` ends with an unconditional `UPDATE listening.debates SET status = 'live'`, so a **Start** press already in flight when a cancel lands resurrects a debate whose media has just been released. The route's own pre-transition is guarded `WHERE status = 'scheduled'` and does not catch it. Unreachable under `abandon-watch` by construction, because the room was empty.

- [ ] **Step 1: Write the failing tests**

```ts
it('refuses to start a segment on a cancelled debate');   // 409
it('refuses to start a segment on a completed debate');   // 409
it('still starts one on a scheduled debate');             // regression guard
it('still starts one on a live debate');                  // regression guard
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npm test -- "app/api/debates/[debateId]/segments/[segmentId]/route.test.ts"`
Expected: FAIL — a cancelled debate starts a segment and goes back to `live`.

- [ ] **Step 3: Refuse early**

Add `d.status` to the `SELECT` at line 195 through a join on `listening.debates`, and refuse with `409` before the `action` switch when it is not `scheduled` or `live`. Before the switch, not inside the `start` branch: every action on a finished debate is a no-op at best.

- [ ] **Step 4: Run them and watch them pass**

Run: `npm test -- "app/api/debates/[debateId]/segments/[segmentId]/route.test.ts"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add "app/api/debates/[debateId]/segments/[segmentId]"
git commit -m "A debate that ended stays ended"
```

---

### Task 7: the check-in, on screen

**Files:**
- Create: `components/debate/cockpit/IdleCheckIn.tsx`
- Create: `components/debate/cockpit/idle-check-in-view.ts` — the pure view rule
- Modify: `components/debate/cockpit/CockpitShell.tsx` — render it
- Test: `components/debate/cockpit/idle-check-in-view.test.ts`
- Test: `components/debate/cockpit/IdleCheckIn.test.tsx`

All three seats reach `CockpitShell`, so one banner there reaches everybody, including `beforeKickoff` while `WaitingRoom` shows. Observers read `observer-snapshot` and are deliberately untouched.

**Interfaces:**
- Consumes: Task 2's `DebateRow` field, Task 5's route, `serverNow()` from `lib/debate/clock`.
- Produces:
  ```ts
  export interface IdleCheckInView {
    visible: boolean;
    /** Whole seconds left, floored at 0. */
    secondsLeft: number;
    /** True past the deadline: render "Ending now...", never a negative. */
    ending: boolean;
  }
  export function idleCheckInView(
    warningExpiresAt: string | null,
    nowMs: number,
  ): IdleCheckInView;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
describe('idleCheckInView', () => {
  it('is invisible with no deadline');
  it('counts down whole seconds toward the deadline');
  // Review Focus 2
  it('reads as ending, not negative, once the deadline has passed');
});

describe('IdleCheckIn', () => {
  it('says what happens and when');          // the copy, with the countdown in it
  it('posts to still-here when pressed');
  it('reports a refusal rather than pretending it worked');
  it('renders nothing when no warning stands');
});
```

The copy, from the spec: *"No one has started a segment for 10 minutes. This debate will end in 1:47."* Button: **"We're still here"**.

- [ ] **Step 2: Run them and watch them fail**

Run: `npm test -- components/debate/cockpit/`
Expected: FAIL — no such module.

- [ ] **Step 3: Implement the view rule and the component**

🔴 The countdown is `warningExpiresAt - serverNow()`, never `Date.now()` — `CockpitShell` already runs the single 200ms tick and the comment at `CockpitShell.tsx:28` says why. Call the route with `authFetch`.

- [ ] **Step 4: Run them and watch them pass**

Run: `npm test -- components/debate/cockpit/`
Expected: PASS

- [ ] **Step 5: Verify the whole gate**

Run: `npm test && npm run lint && npx tsc --noEmit && npm run build`
Expected: all four clean.

- [ ] **Step 6: Commit, push, open the PR**

```bash
git add components/debate/cockpit
git commit -m "Asking the room whether anyone is still there"
git push -u origin idle-debate-watch
gh pr create --base master --title "A debate nobody is running should not run all night" --body "..."
```

The PR body covers: the two incidents and why an outside moderator is the shape of the risk; what `abandon-watch` already closed and what it could not see; the busy predicate and why a stuck segment reads quiet; that a paused segment now counts as quiet and this knowingly overrides the unbounded-pause 🔴 in migration `20261203143903`; the `IDLE_WATCH` switch and that it needs registering in ev-infra; and the `start_segment` resurrection bug that Task 6 closes.
