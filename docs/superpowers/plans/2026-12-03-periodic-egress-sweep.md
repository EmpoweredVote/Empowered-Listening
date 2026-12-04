# Periodic Egress Sweep Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the existing `sweepOrphanedEgress` on a timer, so an orphaned LiveKit egress is found within minutes instead of waiting for some other debate's first segment.

**Architecture:** One new module, `lib/debate/egress-sweep-watch.ts`, mirroring `lib/debate/abandon-watch.ts` line for line in shape: a module-scope `setInterval`, an env gate, a re-entrancy flag, `unref`'d. It calls `sweepOrphanedEgress()` unchanged. `instrumentation.ts` arms it at boot beside its two siblings.

**Tech Stack:** TypeScript, vitest, Next.js `instrumentation.ts` (Node runtime only).

**Spec:** `docs/superpowers/specs/2026-12-03-periodic-egress-sweep-design.md`

## Global Constraints

- **Branch `periodic-egress-sweep`, already cut from `origin/master`.** Work lands by PR, never a direct push. The default branch is `master`.
- 🔴 **Change nothing in `sweepOrphanedEgress`, `teardownDebateMedia` or `shouldStopEgress`.** This round schedules the existing sweep and does nothing else.
- 🔴 **Gated off outside production.** A local checkout points at the shared instance, so an ungated watcher would stop egresses belonging to a real sitting.
- **`EGRESS_SWEEP_POLL_MS = 5 * 60_000`.**
- **Out of scope, both still open on #158:** SDK timeouts (`EgressClient` has no `requestTimeout`) and the client-side timeout on `EndDebateControl`.
- CI runs `npm ci`, `npm run lint`, `npm test`, `npm run build`. All four must pass.
- 🔴 **Do not regenerate `package-lock.json`** — a Windows regeneration fails CI.

## Review Focus

Five conditions the spec implies that a happy-path test would miss. Each has its test named in Task 1.

1. **`sweepOrphanedEgress` throws** — LiveKit unreachable, or `lib/env.ts` never gave it credentials. The tick must swallow it and the interval must keep running; an unhandled rejection in a timer is a failed service, not a failed sweep.
2. **The gate defaults off** in a local checkout. Getting this backwards stops a real debate's egress from somebody's laptop.
3. **A pass outlasts the interval** — `listEgress` plus N teardowns can exceed five minutes. The next tick must do nothing rather than sweep concurrently.
4. **`startEgressSweep` called twice** — a double-arm would double the poll rate and leave an unreachable timer, the same failure `scheduleSegmentExpiry` guards against.
5. **A quiet sweep logs nothing.** 288 ticks a day that each say "swept 0" is a log nobody reads, which is how a real line gets missed.

---

### Task 0: commit the design

**Files:**
- Commit: `docs/superpowers/specs/2026-12-03-periodic-egress-sweep-design.md`
- Commit: `docs/superpowers/plans/2026-12-03-periodic-egress-sweep.md` (this plan)

- [ ] **Step 1: Confirm the branch is current**

Run: `git rev-parse --abbrev-ref HEAD && git fetch origin -q && git log --oneline origin/master -1`
Expected: `periodic-egress-sweep`, and its merge-base is current `origin/master`.

- [ ] **Step 2: Commit both documents**

```bash
git add docs/superpowers/
git commit -m "A sweep that nothing runs is not a backstop: the design"
```

---

### Task 1: the watcher

**Files:**
- Create: `lib/debate/egress-sweep-watch.ts`
- Test: `lib/debate/egress-sweep-watch.test.ts`

**Interfaces:**
- Consumes: `sweepOrphanedEgress()` from `lib/debate/teardown.ts`, returning `SweepResult { inspected: number; stopped: string[]; skipped: number; errors: string[] }`.
- Produces:
  ```ts
  export const EGRESS_SWEEP_POLL_MS = 5 * 60_000;
  export function shouldRunEgressSweep(
    env?: { NODE_ENV?: string; EGRESS_SWEEP?: string },
  ): boolean;
  /** One pass. Exported so tests drive it without fake timers, as abandon-watch does. */
  export function runEgressSweepPass(): Promise<SweepResult | null>;
  export function startEgressSweep(): void;
  export function stopEgressSweep(): void;
  ```
  `runEgressSweepPass` resolves `null` when a pass is already in flight, which is how the overlap guard is observed.

- [ ] **Step 1: Write the failing tests**

Mock `@/lib/debate/teardown` with a `sweepOrphanedEgress` spy, following `abandon-watch.test.ts`'s arrow-wrapped `vi.mock` shape. Call `stopEgressSweep()` in `beforeEach` and `afterEach`.

```ts
describe('shouldRunEgressSweep', () => {
  it('runs on the deployed service');                       // NODE_ENV=production -> true
  it('stays out of a local checkout by default');           // NODE_ENV=development -> false
  it('can be turned on deliberately, for a staging box');   // EGRESS_SWEEP=1 -> true
  it('can be turned off deliberately, as an escape hatch'); // EGRESS_SWEEP=0, production -> false
});

describe('runEgressSweepPass', () => {
  it('calls the existing sweep and returns its result');
  // Review Focus 3
  it('runs one pass at a time when a tick outlasts the interval');
  // Review Focus 1
  it('resolves rather than throwing when the sweep fails');
  it('releases the in-flight flag after a failed pass');
  // Review Focus 5
  it('says nothing when a pass stopped no egress and hit no error');
  it('reports a pass that stopped an egress');
  it('reports a pass that hit errors');
});

describe('startEgressSweep', () => {
  // Review Focus 4
  it('arms one timer however many times it is called');
  // The spec's "first tick after one interval, not at boot": this watcher
  // holds no state a restart loses, so there is nothing to recover and a
  // quiet boot is worth the five minutes.
  it('does not sweep at boot, only once the first interval has elapsed');
  it('sweeps once per interval');
  it('does not hold the process open');   // timer.unref was called
  it('stops cleanly, and a stopped watcher never fires again');
});
```

The two logging tests spy on `console.warn`/`console.error` and assert call counts — silent on `{ stopped: [], errors: [] }`, loud otherwise. The timer tests use `vi.useFakeTimers()`; the pass tests call `runEgressSweepPass()` directly.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm test -- lib/debate/egress-sweep-watch.test.ts`
Expected: FAIL — `egress-sweep-watch` has no such export.

- [ ] **Step 3: Implement the module**

`'server-only'` at the top, as its siblings have. `shouldRunEgressSweep` is `shouldStartAbandonWatch`'s body with `EGRESS_SWEEP` in place of `ABANDON_WATCH`. `startEgressSweep` returns early when a timer exists, `unref`s the one it arms, and the interval body is `void runEgressSweepPass()`.

🔴 The `running` flag is released in a `finally`, or one thrown pass wedges the watcher for the life of the process.

Carry across the two notes `abandon-watch.ts` already makes, because they are as true here: **the clock is in memory**, and **this assumes one instance** — if the service is ever scaled, every instance runs its own watcher. Say why a sweep is safe to run twice anyway (`teardownDebateMedia` is re-runnable and `shouldStopEgress` refuses a `live` debate).

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm test -- lib/debate/egress-sweep-watch.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/egress-sweep-watch.ts lib/debate/egress-sweep-watch.test.ts
git commit -m "A timer for the sweep that had none"
```

---

### Task 2: arm it at boot, and open the PR

**Files:**
- Modify: `instrumentation.ts` — a third block, after the abandon watcher's

**Interfaces:**
- Consumes: `startEgressSweep`, `shouldRunEgressSweep`, `EGRESS_SWEEP_POLL_MS` (Task 1).

- [ ] **Step 1: Add the block**

Its own `try/catch` with its own log line, matching the two above it: a backstop that cannot start is a backstop lost, not a reason to refuse to serve. Log the interval in minutes on start, the way the abandon watcher logs its seconds.

- [ ] **Step 2: Verify the whole gate**

Run: `npm test && npm run lint && npx tsc --noEmit && npm run build`
Expected: all four clean.

🔴 No new route and no component changes, so `scripts/measure-cockpit/` is not implicated.

- [ ] **Step 3: Commit, push, open the PR**

```bash
git add instrumentation.ts
git commit -m "Arm the egress sweep at boot"
git push -u origin periodic-egress-sweep
gh pr create --base master --title "A sweep that nothing runs is not a backstop" --body "..."
```

The PR body covers: that `sweepOrphanedEgress` already existed and only fired when a segment started, which is the moment it is least needed; the five-minute interval against `SWEEP_GRACE_MS`; the production gate and why it is not optional; and that the SDK timeouts and the client timeout remain open on #158, with the ev-infra cron still worth building as the backstop that survives a deploy.
