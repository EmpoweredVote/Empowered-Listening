# Speaker Cockpit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put a speaker's transcript, notes and rebuttal checklist — and a moderator's run of show — on the page they are already on, so neither needs a second tab.

**Architecture:** `DebateRoom` already mounts the LiveKit room for both `/join/speaker/[debateId]` and `/join/moderator/[debateId]`. Its `InnerRoom` body is replaced with a full-height three-zone shell that holds the existing `TranscriptPanel` and `NotesPanel` beside the LiveKit tiles. Every decision the shell makes — which panels are open, what the frame's colour is, what each bonus pool reads, what the segment rail shows — is a pure function in `lib/debate/`, tested without a DOM; the components render those answers. `/debates/[debateId]` is not touched.

**Tech Stack:** Next.js 16 App Router · React 19 · TypeScript · Tailwind v4 · Zustand · `@livekit/components-react` · Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-02-speaker-cockpit-design.md`

## Global Constraints

- **Timers are server-authoritative.** Every clock derives from the server's `end_time` / `actual_start` via `serverNow()` (`lib/debate/clock.ts`). Never `Date.now()`, never a countdown seeded at mount.
- **`bonus_time_seconds + SUM(bonus_seconds_used) = 60`.** Anything stopping a segment clock charges through `listening.charge_segment_overrun`. The speaker's End goes through `listening.end_segment` and nowhere else.
- **A cross-examination segment has `speaker_id = NULL`** and charges no pool.
- **No HLS player on this page, ever.** The video grid is LiveKit only.
- **The service-role pool bypasses RLS.** New authorisation goes in the SQL function, and the route passes the *caller's* id for the function to judge.
- **Client identity is `userIdFromToken(token)`** (`external_id` first, then `sub`); server identity is `verifyToken(bearer).userId`.
- **`export const runtime = 'nodejs'`** stays on any route touching `pg`.
- **Component tests use `// @vitest-environment jsdom` + `createRoot` + `act` from `react`.** No `@testing-library/react` — it is not a dependency.
- **Never run `npm install` or `npm update`.** A `package-lock.json` regenerated on Windows fails CI.
- **Branch from `origin/master`; work lands by PR.** The branch for this plan is `feat/speaker-cockpit`.
- **Desktop only.** `middleware.ts` already gates `/join/(speaker|moderator)/*`; add nothing.

## Review Focus

Five conditions the spec implies that no single task's tests fully exercise. Each has its test pinned to the task that owns the code.

1. **An unclaimed seat** (`debate_speakers.user_id` and `livekit_identity` null). On 2026-12-02 one of these threw from `applySegmentMicPermissions` and the debate recorded nothing. The rail, the pools and the stage must all render around it. → Tasks 3, 7.
2. **A segment `paused` for prep.** `end_time` is in the past while paused, so a naive read puts the frame in `expired` during prep. → Task 1.
3. **No active segment at all** — debate `scheduled`, or `completed`, or between segments. Clock, rail and pools must render an empty state rather than throw. → Tasks 1, 3, 4.
4. **A reload mid-segment.** The panel override is tagged with the segment it was made for, so a reload derives the default and never restores a stale override. → Task 2.
5. **A completed debate opened at `/join/speaker/…`.** Nothing is endable; the End control must be absent, not merely disabled-looking. → Task 5.

---

### Task 1: One timer state, shared by the clock and the frame

`computeState` is a private function inside `SegmentTimer.tsx`. The cockpit frame needs the same answer, and two copies would drift.

**Files:**
- Create: `lib/debate/timer-state.ts`
- Create: `lib/debate/timer-state.test.ts`
- Modify: `components/debate/SegmentTimer.tsx` (delete the local `computeState`, import instead)

**Interfaces:**
- Produces: `export type SegmentTimerState = 'normal' | 'warning' | 'red_mode' | 'expired'` and
  `export function segmentTimerState(input: { remainingMs: number; totalMs: number; segmentStatus?: 'upcoming' | 'active' | 'completed' | 'paused' | null }): SegmentTimerState`

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { segmentTimerState } from './timer-state';

const TOTAL = 360_000; // AC, 6 minutes

describe('segmentTimerState', () => {
  it('is normal above a quarter of the allotment', () => {
    expect(segmentTimerState({ remainingMs: 120_000, totalMs: TOTAL, segmentStatus: 'active' })).toBe('normal');
  });

  it('warns at exactly a quarter left', () => {
    expect(segmentTimerState({ remainingMs: 90_000, totalMs: TOTAL, segmentStatus: 'active' })).toBe('warning');
  });

  it('goes red at exactly a tenth left', () => {
    expect(segmentTimerState({ remainingMs: 36_000, totalMs: TOTAL, segmentStatus: 'active' })).toBe('red_mode');
  });

  it('is expired at zero', () => {
    expect(segmentTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'active' })).toBe('expired');
  });

  /**
   * Review Focus 2. Prep freezes the clock with end_time already behind us.
   * Reading remaining as zero would paint the frame red through every prep.
   */
  it('is normal while the segment is paused for prep', () => {
    expect(segmentTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'paused' })).toBe('normal');
  });

  /** Review Focus 3. No segment running is not an expired segment. */
  it('is normal when no segment is active', () => {
    expect(segmentTimerState({ remainingMs: 0, totalMs: 0, segmentStatus: null })).toBe('normal');
  });

  it('is normal when the allotment is unknown, rather than dividing by zero', () => {
    expect(segmentTimerState({ remainingMs: 5_000, totalMs: 0, segmentStatus: 'active' })).toBe('normal');
  });
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run lib/debate/timer-state.test.ts`
Expected: FAIL — cannot resolve `./timer-state`.

- [ ] **Step 3: Implement `segmentTimerState` in `lib/debate/timer-state.ts`**

Thresholds are 25% and 10% of `totalMs`, matching the deployed behaviour exactly. `expired` requires `segmentStatus === 'active'`; anything else with no time left is `normal`. Document in the module header why `paused` is excluded, naming prep.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run lib/debate/timer-state.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Replace the copy in `SegmentTimer.tsx`**

Delete the local `computeState` and the `TimerState` type; import both from `lib/debate/timer-state`. Pass the active segment's `status` through so the `paused` case now applies there too. `STATE_CLASSES` and `data-timer-state` stay exactly as they are.

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: PASS, no new failures.

- [ ] **Step 7: Commit**

```bash
git add lib/debate/timer-state.ts lib/debate/timer-state.test.ts components/debate/SegmentTimer.tsx
git commit -m "refactor(debate): one timer-state rule for the clock and the frame"
```

---

### Task 2: Focus follows the floor

**Files:**
- Create: `lib/debate/cockpit-focus.ts`
- Create: `lib/debate/cockpit-focus.test.ts`

**Interfaces:**
- Consumes: `LD_SEGMENTS` and `LDSegmentType` from `lib/debate/segments.ts`; `UserRole` from `lib/debate/user-role.ts`.
- Produces:
  ```ts
  export interface PanelOverride { phaseKey: string; transcript: boolean | null; notes: boolean | null }
  export interface PanelState { transcript: boolean; notes: boolean }
  export function phaseKey(segmentId: string | null, segmentStatus: string | null): string;
  export function resolveCockpitPanels(input: {
    viewerRole: 'affirmative' | 'negative' | 'moderator';
    segmentType: LDSegmentType | null;
    segmentStatus: 'upcoming' | 'active' | 'completed' | 'paused' | null;
    activeSegmentId: string | null;
    override: PanelOverride | null;
  }): PanelState;
  ```

The override carries the **phase** it was made for — `phaseKey` is the segment id and the status together, so a new segment makes it stale and so does prep starting or ending on the same segment. Prep counts because what the speaker is doing changes completely: someone who collapsed their notes to concentrate should get them back when prep begins. Clearing is therefore automatic and the function stays pure, which is also what makes Review Focus 4 fall out for free — a reload with no override in memory derives the default.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { resolveCockpitPanels } from './cockpit-focus';

const base = {
  viewerRole: 'affirmative' as const,
  segmentStatus: 'active' as const,
  activeSegmentId: 'seg-1',
  override: null,
};

describe('resolveCockpitPanels', () => {
  it('folds both panels away while the floor is yours', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'affirmative_constructive' }))
      .toEqual({ transcript: false, notes: false });
  });

  it('opens both while the other side speaks', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'negative_constructive' }))
      .toEqual({ transcript: true, notes: true });
  });

  /** Cross-examination is answering, not writing. */
  it('opens only the transcript during cross-examination', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'cross_examination_by_neg' }))
      .toEqual({ transcript: true, notes: false });
  });

  it('opens both during prep', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'affirmative_rebuttal_1', segmentStatus: 'paused' }))
      .toEqual({ transcript: true, notes: true });
  });

  /** A moderator never holds the floor, so nothing should ever recede. */
  it('keeps both open for the moderator on the segment they are running', () => {
    expect(resolveCockpitPanels({ ...base, viewerRole: 'moderator', segmentType: 'affirmative_constructive' }))
      .toEqual({ transcript: true, notes: true });
  });

  /** Review Focus 3. */
  it('opens both when no segment is running', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: null, segmentStatus: null, activeSegmentId: null }))
      .toEqual({ transcript: true, notes: true });
  });

  it('honours an override made during this phase', () => {
    expect(resolveCockpitPanels({
      ...base,
      segmentType: 'affirmative_constructive',
      override: { phaseKey: phaseKey('seg-1', 'active'), transcript: true, notes: null },
    })).toEqual({ transcript: true, notes: false });
  });

  /** Review Focus 4. An override made three segments ago is not an opinion about this one. */
  it('ignores an override made during a different segment', () => {
    expect(resolveCockpitPanels({
      ...base,
      segmentType: 'affirmative_constructive',
      override: { phaseKey: phaseKey('seg-0', 'active'), transcript: true, notes: true },
    })).toEqual({ transcript: false, notes: false });
  });

  /**
   * Prep is a phase change even though the segment id has not moved. Someone
   * who collapsed their notes to concentrate gets them back to write with.
   */
  it('drops an override from the speaking phase when prep begins', () => {
    expect(resolveCockpitPanels({
      ...base,
      segmentType: 'affirmative_constructive',
      segmentStatus: 'paused',
      override: { phaseKey: phaseKey('seg-1', 'active'), transcript: false, notes: false },
    })).toEqual({ transcript: true, notes: true });
  });
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run lib/debate/cockpit-focus.test.ts`
Expected: FAIL — cannot resolve `./cockpit-focus`.

- [ ] **Step 3: Implement `phaseKey` and `resolveCockpitPanels` in `lib/debate/cockpit-focus.ts`**

The default comes from whether the viewer holds the floor, read off `LD_SEGMENTS.find(s => s.segmentType === segmentType)?.activeSpeakerRole` compared against `viewerRole`; `segmentStatus === 'paused'` is prep and takes the both-open default whatever the segment type. A non-null override field wins over the default, but only when `override.phaseKey === phaseKey(activeSegmentId, segmentStatus)`. Document the staleness rule in the module header, including why prep counts as a change of phase.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run lib/debate/cockpit-focus.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add lib/debate/cockpit-focus.ts lib/debate/cockpit-focus.test.ts
git commit -m "feat(cockpit): panels follow who holds the floor"
```

---

### Task 3: Both bonus pools, for everyone

Supersedes `BonusTimeDisplay`, which shows only the active speaker's pool and only to whoever renders it.

**Files:**
- Create: `lib/debate/bonus-pools.ts`
- Create: `lib/debate/bonus-pools.test.ts`
- Create: `components/debate/cockpit/BonusPools.tsx`
- Create: `components/debate/cockpit/BonusPools.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface BonusPool {
    speakerId: string;
    role: 'affirmative' | 'negative';
    displayName: string;
    poolSeconds: number;       // debate_speakers.bonus_time_seconds
    remainingSeconds: number;  // live, clamped to [0, poolSeconds]
    draining: boolean;         // this pool is the one the clock is eating
  }
  export function bonusPools(input: {
    speakers: Array<{ id: string; role: string; display_name: string; bonus_time_seconds: number }>;
    activeSegment: { speaker_id: string | null; status: string; end_time: string | null } | null;
    nowMs: number;
  }): BonusPool[];
  ```
  `BonusPools` component: `({ pools, mySpeakerId }: { pools: BonusPool[]; mySpeakerId: string | null })`.

- [ ] **Step 1: Write the failing rule tests**

```ts
import { describe, expect, it } from 'vitest';
import { bonusPools } from './bonus-pools';

const SPEAKERS = [
  { id: 'a', role: 'affirmative', display_name: 'Chris', bonus_time_seconds: 38 },
  { id: 'n', role: 'negative', display_name: 'Andrews', bonus_time_seconds: 22 },
  { id: 'm', role: 'moderator', display_name: 'Krishna', bonus_time_seconds: 0 },
];
const END = '2026-12-02T12:00:00.000Z';
const endMs = Date.parse(END);

describe('bonusPools', () => {
  it('returns both debaters and never the moderator', () => {
    const pools = bonusPools({ speakers: SPEAKERS, activeSegment: null, nowMs: endMs });
    expect(pools.map(p => p.role)).toEqual(['affirmative', 'negative']);
  });

  it('drains only the pool of whoever holds the floor', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: 'a', status: 'active', end_time: END },
      nowMs: endMs + 10_000,
    });
    expect(pools[0]).toMatchObject({ remainingSeconds: 28, draining: true });
    expect(pools[1]).toMatchObject({ remainingSeconds: 22, draining: false });
  });

  /** Global constraint: a CX segment has no speaker and charges no pool. */
  it('drains nothing during cross-examination', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: null, status: 'active', end_time: END },
      nowMs: endMs + 30_000,
    });
    expect(pools.map(p => p.remainingSeconds)).toEqual([38, 22]);
    expect(pools.some(p => p.draining)).toBe(false);
  });

  it('clamps a spent pool at zero rather than going negative', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: 'n', status: 'active', end_time: END },
      nowMs: endMs + 90_000,
    });
    expect(pools[1].remainingSeconds).toBe(0);
  });

  it('does not drain before the main clock has run out', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: 'a', status: 'active', end_time: END },
      nowMs: endMs - 20_000,
    });
    expect(pools[0]).toMatchObject({ remainingSeconds: 38, draining: false });
  });

  /** Review Focus 3. */
  it('reports the stored pools when no segment is active', () => {
    const pools = bonusPools({ speakers: SPEAKERS, activeSegment: null, nowMs: endMs });
    expect(pools.map(p => p.remainingSeconds)).toEqual([38, 22]);
  });

  /** Review Focus 1. An unclaimed seat is still a seat with a pool. */
  it('includes a seat nobody has claimed', () => {
    const unclaimed = [SPEAKERS[0], { ...SPEAKERS[1], display_name: '' }];
    expect(bonusPools({ speakers: unclaimed, activeSegment: null, nowMs: endMs })).toHaveLength(2);
  });
});
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run lib/debate/bonus-pools.test.ts`
Expected: FAIL — cannot resolve `./bonus-pools`.

- [ ] **Step 3: Implement `bonusPools` in `lib/debate/bonus-pools.ts`**

Affirmative first, then negative; moderator and panelist filtered out. `draining` requires an active segment whose `speaker_id` matches, with `nowMs` past `end_time`. Remaining is `poolSeconds − elapsedPastEndSeconds` for that one, clamped to `[0, poolSeconds]`, and `poolSeconds` for everyone else. The module header records why CX drains nothing, citing `charge_segment_overrun`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run lib/debate/bonus-pools.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Write the failing component test**

`components/debate/cockpit/BonusPools.test.tsx`, with `// @vitest-environment jsdom`, `createRoot` and `act`. Three tests:
- both pools render, each carrying `data-pool-role`;
- the viewer's own pool carries `data-mine="true"` and no other does;
- a pool at zero still renders, with text content `0:00` — it must not disappear.

- [ ] **Step 6: Run it and watch it fail**

Run: `npx vitest run components/debate/cockpit/BonusPools.test.tsx`
Expected: FAIL — cannot resolve `./BonusPools`.

- [ ] **Step 7: Implement `BonusPools.tsx`**

Presentational only: it takes `pools` and `mySpeakerId` and renders. It does not read the store and it does not tick — the header owns the clock (Task 6). Each pool shows the speaker's name, `m:ss` remaining with `tabular-nums`, and a bar at `remainingSeconds / poolSeconds`.

- [ ] **Step 8: Run both test files and the full suite**

Run: `npm test`
Expected: PASS, no new failures.

- [ ] **Step 9: Commit**

```bash
git add lib/debate/bonus-pools.ts lib/debate/bonus-pools.test.ts components/debate/cockpit/BonusPools.tsx components/debate/cockpit/BonusPools.test.tsx
git commit -m "feat(cockpit): both bonus pools, visible to everyone (#148)"
```

---

### Task 4: The segment rail

**Files:**
- Create: `lib/debate/segment-rail.ts`
- Create: `lib/debate/segment-rail.test.ts`
- Create: `components/debate/cockpit/SegmentRail.tsx`
- Create: `components/debate/cockpit/SegmentRail.test.tsx`

**Interfaces:**
- Consumes: `LD_SEGMENTS` from `lib/debate/segments.ts`.
- Produces:
  ```ts
  export interface RailItem {
    segmentId: string;
    abbreviation: string;         // from LD_SEGMENTS
    displayName: string;          // from LD_SEGMENTS
    allocatedSeconds: number;
    elapsedSeconds: number | null; // completed only
    overran: boolean;
    phase: 'done' | 'now' | 'upcoming';
    side: 'affirmative' | 'negative' | 'both';
  }
  export function segmentRailItems(segments: Array<{
    id: string; segment_type: string; sequence_order: number;
    allocated_seconds: number; actual_start: string | null;
    actual_end: string | null; status: string;
  }>): RailItem[];
  ```
  `SegmentRail` component: `({ items }: { items: RailItem[] })`.

- [ ] **Step 1: Write the failing rule tests**

Cover, with the canonical abbreviations `AC / CX / NC / CX / 1AR / NR / 2AR`:
- a completed segment reports `elapsedSeconds` as `actual_end − actual_start`, rounded to whole seconds;
- a completed segment that ran past `allocated_seconds` has `overran: true`, and one that came in under has `overran: false`;
- the active segment has `phase: 'now'` and `elapsedSeconds: null` — the space under it stays empty so the row does not jump;
- an upcoming segment has `phase: 'upcoming'` and `elapsedSeconds: null`;
- a completed segment with a null `actual_start` reports `elapsedSeconds: null` rather than `NaN`;
- `displayName` for the two CX segments differs, so the two identical abbreviations can be told apart;
- items come back in `sequence_order`, whatever order the rows arrive in. **(Review Focus 3: an empty array in gives an empty array out.)**

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/segment-rail.test.ts`
Expected: FAIL — cannot resolve `./segment-rail`.

- [ ] **Step 3: Implement `segmentRailItems` in `lib/debate/segment-rail.ts`**

`abbreviation`, `displayName` and `side` (`activeSpeakerRole`) are looked up from `LD_SEGMENTS` by `segment_type` and never stored per row — the same rule `DesktopLayout` already follows. A `segment_type` with no entry is skipped rather than rendered blank.

- [ ] **Step 4: Run them and watch them pass**

Run: `npx vitest run lib/debate/segment-rail.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing component test**

`SegmentRail.test.tsx`, jsdom. Three tests:
- seven boxes render, each with `data-phase`;
- a `done` item renders its elapsed time as text and carries `data-overran` when it overran;
- each box exposes its full display name to assistive technology and on hover — assert the accessible name, not the tooltip's styling.

- [ ] **Step 6: Run it and watch it fail**

Run: `npx vitest run components/debate/cockpit/SegmentRail.test.tsx`
Expected: FAIL — cannot resolve `./SegmentRail`.

- [ ] **Step 7: Implement `SegmentRail.tsx`**

Presentational. Each box is focusable so the full name is reachable by keyboard, not hover alone. Reserve the elapsed line's height on every item so completing a segment does not reflow the header.

- [ ] **Step 8: Run the full suite**

Run: `npm test`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add lib/debate/segment-rail.ts lib/debate/segment-rail.test.ts components/debate/cockpit/SegmentRail.tsx components/debate/cockpit/SegmentRail.test.tsx
git commit -m "feat(cockpit): segment rail carrying what each segment cost (#137)"
```

---

### Task 5: A speaker ends their own segment (#136)

⚠️ **This task applies a migration to the shared production instance** (`kxsdzaojfaibhuzmclfq`, shared with Treasury Tracker, Essentials and Transparent Motivations). **Stop and get the user's explicit go-ahead before Step 5.** Steps 1–4 and 7 onward need no database access.

**Files:**
- Create: `lib/debate/end-segment-authz.ts`
- Create: `lib/debate/end-segment-authz.test.ts`
- Create: `supabase/migrations/<version assigned at apply>_widen_end_segment_to_the_speaker.sql`
- Modify: `app/api/debates/[debateId]/segments/[segmentId]/route.ts`

**Interfaces:**
- Produces:
  ```ts
  export function canEndSegment(input: {
    segment: { speaker_id: string | null; status: string } | null;
    speakers: Array<{ id: string; user_id: string | null; role: string }>;
    userId: string | null;
  }): boolean;
  ```
  `speakers[].id` is the `debate_speakers` row id, which is what a segment's `speaker_id` points at — matching on `user_id` alone would authorise the wrong person in a debate where one account holds two seats.
  One rule, two readers: the client decides whether to show the control, the route decides whether to accept the call, and the SQL function is the gate that actually binds.

- [ ] **Step 1: Write the failing authz tests**

```ts
import { describe, expect, it } from 'vitest';
import { canEndSegment } from './end-segment-authz';

const SPEAKERS = [
  { id: 's-aff', user_id: 'u-aff', role: 'affirmative' },
  { id: 's-neg', user_id: 'u-neg', role: 'negative' },
  { id: 's-mod', user_id: 'u-mod', role: 'moderator' },
];
const active = { speaker_id: 's-aff', status: 'active' };

describe('canEndSegment', () => {
  it('lets the moderator end any segment', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-mod' })).toBe(true);
  });

  it('lets the speaker whose segment it is end it', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-aff' })).toBe(true);
  });

  it('does not let the other speaker end it', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-neg' })).toBe(false);
  });

  /** CX carries no speaker_id, and either side may call it done. */
  it('lets either debater end a cross-examination', () => {
    const cx = { speaker_id: null, status: 'active' };
    expect(canEndSegment({ segment: cx, speakers: SPEAKERS, userId: 'u-neg' })).toBe(true);
    expect(canEndSegment({ segment: cx, speakers: SPEAKERS, userId: 'u-aff' })).toBe(true);
  });

  it('does not let an observer end anything', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-nobody' })).toBe(false);
  });

  it('refuses an anonymous caller', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: null })).toBe(false);
  });

  /** Review Focus 5. Nothing is endable on a finished debate. */
  it('refuses a segment that is not active', () => {
    expect(canEndSegment({ segment: { speaker_id: 's-aff', status: 'completed' }, speakers: SPEAKERS, userId: 'u-mod' })).toBe(false);
    expect(canEndSegment({ segment: null, speakers: SPEAKERS, userId: 'u-mod' })).toBe(false);
  });

  /** Review Focus 1. An unclaimed seat has a null user_id and must not match a null caller. */
  it('does not match an unclaimed seat against a missing user id', () => {
    expect(canEndSegment({
      segment: active,
      speakers: [{ id: 's-neg', user_id: null, role: 'negative' }],
      userId: null,
    })).toBe(false);
  });
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/end-segment-authz.test.ts`
Expected: FAIL — cannot resolve `./end-segment-authz`.

- [ ] **Step 3: Implement `canEndSegment` in `lib/debate/end-segment-authz.ts`**

A null `userId` is always false, and a seat with a null `user_id` never matches. The rule is: segment is `active`, and the caller holds the moderator seat, or the seat whose `id` equals `segment.speaker_id`, or — when `speaker_id` is null — either the affirmative or negative seat. The module header must say that this is a *mirror* of the SQL gate for deciding what to render, and that the SQL is the gate that binds.

- [ ] **Step 4: Run them and watch them pass**

Run: `npx vitest run lib/debate/end-segment-authz.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: 🛑 Ask the user, then apply the migration**

Write `CREATE OR REPLACE FUNCTION listening.end_segment(p_debate_id uuid, p_segment_id uuid, p_caller_user_id uuid)` — the third parameter renamed from `p_moderator_user_id`, since it is no longer necessarily a moderator. **Only the authorisation block changes.** Copy the rest of the body verbatim from `supabase/migrations/20261122021912_charge_every_path_that_ends_a_segment.sql:142-196`, including the `FOR UPDATE`, the `charge_segment_overrun` call, the accumulating `bonus_seconds_used`, and the last-segment transition to `completed` — so the bonus invariant cannot drift between the two versions.

The new check passes when any of these holds for `p_caller_user_id` in this debate:
- a `debate_speakers` row with `role = 'moderator'` — the existing clause, kept;
- the `debate_speakers` row whose `id` equals the segment's `speaker_id`;
- when the segment's `speaker_id IS NULL`, any row with `role IN ('affirmative','negative')`.

Otherwise `RAISE EXCEPTION 'Not authorized: caller may not end this segment'`.

Add **no** column recording that a speaker rather than the clock ended it. #136 raises it; the answer is no, because it would cost a column, a migration, a snapshot field and a readout for a fact nothing reads. `actual_end` is already recorded.

Apply it through the Supabase API, then — per CLAUDE.md — read the version the apply stamped into `supabase_migrations.schema_migrations` and name the local file after exactly that, so `supabase db push` does not read it as pending and run it again.

- [ ] **Step 6: Verify the deployed function**

Run a `SELECT` of `pg_get_functiondef` for `listening.end_segment` and confirm the parameter is `p_caller_user_id` and the `charge_segment_overrun` call is still present.
Expected: both true.

- [ ] **Step 7: Widen the route for `end` only — role *or* seat**

In `app/api/debates/[debateId]/segments/[segmentId]/route.ts`: `start` and `repeat` keep `requireModeratorFromRequest` exactly as they are.

For `end`, verify the token with `verifyToken` to get the caller's internal user id, then accept the call when **either** test passes:
- the caller holds the `listening_moderator` role — the same database check that runs today, so nothing a moderator can do today becomes easier. Reuse the gate rather than reimplementing it: export `hasModeratorRole(userId)` from `lib/auth/require-moderator.ts`, which is currently private;
- or `canEndSegment` returns true for the caller against this debate's seats.

On neither, answer **403** with `{ error: 'Not authorized to end this segment' }`. On either, pass the **caller's** id to `performSegmentEnd`, not a moderator's. Rename `performSegmentEnd`'s `moderatorUserId` parameter to `callerUserId` and thread it through `endSegment` to the renamed SQL parameter.

A 403 here must not be confused with the 401 that a bad token produces; keep `verifyToken`'s throw on the existing 401 path.

Everything downstream stays: `cancelSegmentExpiry` before, the re-arm in the catch, `teardownDebateMedia` on the last segment, `revokeSpeakerMics`, `notifyDebateChanged`.

- [ ] **Step 8: Run lint, the suite and the build**

Run: `npm run lint && npm test && npm run build`
Expected: all three PASS. The build is what catches the `performSegmentEnd` rename missing a call site — `lib/debate/expiry-registry.ts` also calls it.

- [ ] **Step 9: Commit**

```bash
git add lib/debate/end-segment-authz.ts lib/debate/end-segment-authz.test.ts supabase/migrations lib/debate/end-segment-flow.ts lib/debate/transitions.ts lib/auth/require-moderator.ts "app/api/debates/[debateId]/segments/[segmentId]/route.ts"
git commit -m "feat(debate): a speaker can end their own segment (#136)"
```

---

### Task 6: The cockpit shell

**Files:**
- Create: `components/debate/cockpit/CockpitShell.tsx`
- Create: `components/debate/cockpit/CockpitShell.test.tsx`
- Create: `components/debate/cockpit/CockpitHeader.tsx`

**Interfaces:**
- Consumes: `segmentTimerState` (Task 1), `resolveCockpitPanels` / `PanelOverride` (Task 2), `BonusPools` + `bonusPools` (Task 3), `SegmentRail` + `segmentRailItems` (Task 4).
- Produces:
  ```ts
  export function CockpitShell(props: {
    viewerRole: 'affirmative' | 'negative' | 'moderator';
    mySpeakerId: string | null;
    topic: string | null;
    stage: React.ReactNode;
    transcript: React.ReactNode;
    aside: React.ReactNode;        // NotesPanel, or RunOfShow for the moderator
    asideLabel: string;            // "Notes" | "Run of show"
    controls: React.ReactNode;
  }): JSX.Element;
  ```

`CockpitShell` owns the single 200ms tick and the override state; everything it renders is presentational. One tick, not four — four components each polling `serverNow()` is how clocks drift apart on one screen.

- [ ] **Step 1: Write the failing component tests**

jsdom. Five tests, each rendering `CockpitShell` inside a store seeded through `useDebateStore.setState`:
- during the viewer's own segment both zones carry `data-collapsed="true"`, and during the opponent's both carry `data-collapsed="false"`;
- clicking the transcript zone's toggle flips only that zone;
- the root element carries `data-timer-state` matching `segmentTimerState` for the seeded segment — assert `red_mode` for a segment with 10% left;
- the root carries `data-timer-state="expired"` once `end_time` is behind `serverNow()`, which is the frame's red state;
- **(Review Focus 3)** with no active segment the shell renders, both zones open, and `data-timer-state="normal"`.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run components/debate/cockpit/CockpitShell.test.tsx`
Expected: FAIL — cannot resolve `./CockpitShell`.

- [ ] **Step 3: Implement `CockpitHeader.tsx`**

Topic, `SegmentRail`, the segment clock in `m:ss` (`+m:ss` once past `end_time`), and `BonusPools`. It takes already-computed props; it reads no store and runs no interval.

- [ ] **Step 4: Implement `CockpitShell.tsx`**

Full-height flex column: header, a three-zone row, a control bar. The row is a CSS grid whose columns come from the resolved panel state — a collapsed zone becomes a fixed-width rail carrying its label and its toggle, never `display: none`, so it is always one click away. The root carries `data-timer-state` and the frame's colour derives from it; the `expired` pulse must be suppressed under `prefers-reduced-motion`.

Override state lives here as `PanelOverride | null` and is written on toggle with the current `activeSegmentId`; it is never cleared explicitly, because `resolveCockpitPanels` ignores a stale one.

- [ ] **Step 5: Run the tests and watch them pass**

Run: `npx vitest run components/debate/cockpit/CockpitShell.test.tsx`
Expected: PASS, 5 tests.

- [ ] **Step 6: Add the keyboard shortcuts**

Same convention as `DesktopLayout`: a letter per zone, bound on `document`, suppressed whenever the event target is an input, a textarea or a `contentEditable` element — without that guard a speaker typing a note jumps the focus out of it. A shortcut on a collapsed zone expands it first, then focuses it; a zone that is only focused while invisible is a trap. Add one test: pressing the transcript's letter while that zone is collapsed leaves it open and focused. The footer lists the bindings, as the observer page's does.

- [ ] **Step 7: Run the tests again**

Run: `npx vitest run components/debate/cockpit/CockpitShell.test.tsx`
Expected: PASS, 6 tests.

- [ ] **Step 8: Commit**

```bash
git add components/debate/cockpit/CockpitShell.tsx components/debate/cockpit/CockpitShell.test.tsx components/debate/cockpit/CockpitHeader.tsx
git commit -m "feat(cockpit): the three-zone shell and the frame that carries the clock"
```

---

### Task 7: The stage

**Files:**
- Create: `lib/debate/stage-layout.ts`
- Create: `lib/debate/stage-layout.test.ts`
- Create: `components/debate/cockpit/CockpitStage.tsx`
- Create: `components/debate/cockpit/CockpitStage.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface StageLayout {
    visible: string[];          // seat ids, featured first when featured is set
    hidden: string[];
    featured: string | null;    // null when the stage is wide
  }
  export function stageLayout(input: {
    seats: Array<{ id: string; role: string }>;
    hidden: string[];
    mySeatId: string | null;
    floorRole: 'affirmative' | 'negative' | 'both' | null;
    wide: boolean;              // true while the viewer holds the floor
  }): StageLayout;
  export function canHideSeat(seatId: string, mySeatId: string | null): boolean;
  ```

- [ ] **Step 1: Write the failing rule tests**

- seats come back in affirmative / moderator / negative order when the stage is wide, and `featured` is null;
- when narrow, whoever holds the floor is `featured` and first;
- during CX (`floorRole: 'both'`) a debater is featured, never the moderator;
- a hidden seat is in `hidden` and not in `visible`;
- hiding the featured seat promotes another to `featured` rather than leaving it dangling;
- hiding everything gives an empty `visible` and a null `featured`;
- **`canHideSeat` is false for the viewer's own seat** — it carries their microphone and camera controls — and true for everyone else's;
- **(Review Focus 1)** a seat nobody has claimed still appears, so the grid does not silently drop a tile.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/stage-layout.test.ts`
Expected: FAIL — cannot resolve `./stage-layout`.

- [ ] **Step 3: Implement `stageLayout` and `canHideSeat` in `lib/debate/stage-layout.ts`**

The module header records why your own tile cannot be hidden: `TileControls` lives on it, and it is the only microphone and camera control on the page.

- [ ] **Step 4: Run them and watch them pass**

Run: `npx vitest run lib/debate/stage-layout.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing component test**

jsdom. Three tests:
- one `SpeakerTile` renders per visible seat, and the hidden ones render as restore chips instead;
- clicking a tile's hide control moves that seat to a chip; clicking the chip brings it back;
- the viewer's own tile renders no hide control.

- [ ] **Step 6: Run it and watch it fail**

Run: `npx vitest run components/debate/cockpit/CockpitStage.test.tsx`
Expected: FAIL — cannot resolve `./CockpitStage`.

- [ ] **Step 7: Implement `CockpitStage.tsx`**

It renders the existing `SpeakerTile` unchanged — `TileControls`, the device picker and `MicIcon` are not touched by this plan. Hidden-seat state is `useState` here, per debate, not persisted.

- [ ] **Step 8: Run the full suite**

Run: `npm test`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add lib/debate/stage-layout.ts lib/debate/stage-layout.test.ts components/debate/cockpit/CockpitStage.tsx components/debate/cockpit/CockpitStage.test.tsx
git commit -m "feat(cockpit): a stage whose feeds you can drop"
```

---

### Task 8: The control bar and the moderator's run of show

**Files:**
- Create: `components/debate/cockpit/CockpitControls.tsx`
- Create: `components/debate/cockpit/CockpitControls.test.tsx`
- Create: `components/debate/cockpit/RunOfShow.tsx`
- Modify: `components/debate/ModeratorPanel.tsx` (strip the three clock displays; it becomes `RunOfShow`'s body)

**Interfaces:**
- Consumes: `canEndSegment` (Task 5).
- Produces:
  ```ts
  export function CockpitControls(props: {
    debateId: string;
    segmentId: string | null;
    canEnd: boolean;
  }): JSX.Element;
  export function RunOfShowZone(props: {
    debateId: string;
    tab: 'controls' | 'notes';
    onTabChange: (tab: 'controls' | 'notes') => void;
  }): JSX.Element;
  ```

Mic and camera stay on the viewer's own tile, where `TileControls` already is. Building a second device picker in the control bar would duplicate the work that shipped in #142/#146/#147, and it is why `canHideSeat` refuses your own tile.

- [ ] **Step 1: Write the failing component tests**

jsdom, with `fetch` stubbed. Three tests:
- with `canEnd: false` no End control is in the document at all — **(Review Focus 5)** not a disabled one;
- with `canEnd: true` the control renders and a click POSTs `{ action: 'end' }` to `/api/debates/<id>/segments/<segmentId>`;
- a non-OK response surfaces the server's `error` text rather than failing silently.

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run components/debate/cockpit/CockpitControls.test.tsx`
Expected: FAIL — cannot resolve `./CockpitControls`.

- [ ] **Step 3: Implement `CockpitControls.tsx`**

Calls through `authFetch`. The control reads as finishing rather than stopping — "I'm finished" — and the button is busy-guarded against a double click the way `ModeratorPanel`'s `segmentBusy` already is.

- [ ] **Step 4: Run them and watch them pass**

Run: `npx vitest run components/debate/cockpit/CockpitControls.test.tsx`
Expected: PASS, 3 tests.

- [ ] **Step 5: Implement `RunOfShow.tsx`**

Two exports in one file. `RunOfShow` is `ModeratorPanel`'s controls moved into a panel body: start / end / repeat, prep per speaker, end debate, cancel. Remove `SegmentTimer`, `PrepTimeDisplay` and `BonusTimeDisplay` from it — the header carries all three now. The destructive controls state at the point of action that ending releases the LiveKit egress, the Mux stream and the transcription worker.

`RunOfShowZone` wraps it in a two-tab panel, **Run of show | Notes**, defaulting to Run of show, with `NotesPanel` behind the second tab. Without the tab the moderator silently loses note-taking, which they have today in their second tab — and Task 9 removes the link to it. Both tab panels stay mounted so switching does not re-fetch notes or lose a half-typed one; hide the inactive one with the `hidden` attribute rather than unmounting.

Prep stays here and only here. A speaker-side prep control is explicitly out of scope for this plan.

- [ ] **Step 6: Add the tab test**

One test: switching to Notes and back leaves a value typed into the note input intact, proving the panel was hidden rather than unmounted.

- [ ] **Step 7: Run lint and the full suite**

Run: `npm run lint && npm test`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add components/debate/cockpit/CockpitControls.tsx components/debate/cockpit/CockpitControls.test.tsx components/debate/cockpit/RunOfShow.tsx components/debate/ModeratorPanel.tsx
git commit -m "feat(cockpit): finish your own segment, and the moderator's run of show"
```

---

### Task 9: Wire the cockpit into the room

**Files:**
- Modify: `components/debate/DebateRoom.tsx` (`InnerRoom`)
- Delete: `components/debate/BonusTimeDisplay.tsx`
- Modify or delete: `components/debate/SpeakerView.tsx`

**Interfaces:**
- Consumes: everything produced by Tasks 1–8.

- [ ] **Step 1: Replace `InnerRoom`'s body**

`CockpitShell` with `CockpitStage` as `stage`, `TranscriptPanel` as `transcript`, and — by role — `NotesPanel` or `RunOfShowZone` as `aside`. `TranscriptPanel` needs `speakers`, `segments`, `userRole` and `token`; build them the way `DesktopLayout` already does, from `useDebateStore` and `useUserRole`.

- [ ] **Step 2: Put the waiting room inside the stage, for every seat**

While `debate.status !== 'live'`, the stage zone renders `WaitingRoom` instead of the tiles. Two changes from today: it is no longer moderator-only — a speaker needs to know the other side has arrived as much as the moderator does — and it sits inside the stage zone rather than above the whole page. Add one test: with the store seeded `scheduled`, a speaker-role render shows the waiting room and both panel zones are open.

- [ ] **Step 3: Check the completed state**

With the store seeded `completed`, add one test asserting the page still renders tiles, transcript and notes, and that no End control is in the document. Nothing extra to build — `canEndSegment` already requires an active segment — but it is the Review Focus 5 condition and nothing else exercises it end to end.

- [ ] **Step 4: Delete the second-tab link**

Remove the "Open transcript & notes ↗" anchor. Nothing should send a speaker or a moderator to `/debates/[debateId]` any more.

- [ ] **Step 5: Settle `SpeakerView`**

Its job — telling the active speaker it is their turn, with a large clock — is now the header clock and the frame. Delete it and its render from `InnerRoom`. If anything is kept, it must not overlay a tile.

- [ ] **Step 6: Delete `BonusTimeDisplay.tsx`**

Task 8 removed its last call site. Confirm with a repo-wide search before deleting.

Run: `rg -n "BonusTimeDisplay" .`
Expected: no matches outside the file itself.

- [ ] **Step 7: Run lint, the suite and the build**

Run: `npm run lint && npm test && npm run build`
Expected: all three PASS.

- [ ] **Step 8: Rewrite the UAT runbook for one tab**

`.planning/phases/05-notes/05-UAT-RUNBOOK.md` is written around Tab A / Tab B, including "mute Tab B or wear headphones" and "Tab B does not keep the debate alive". This branch invalidates about a third of it, and shipping a runbook that describes a UI nobody has any more is how the next sitting derails. Re-plan checks 4, 6 and 7 against one tab, and replace the two-tab setup section with the cockpit's. Add a check for the speaker's own End, which nothing in the runbook covers.

- [ ] **Step 9: Commit**

```bash
git add components/debate/DebateRoom.tsx components/debate/SpeakerView.tsx components/debate/BonusTimeDisplay.tsx .planning/phases/05-notes/05-UAT-RUNBOOK.md
git commit -m "feat(cockpit): one page for a speaker, one for a moderator"
```

- [ ] **Step 10: Open the PR**

Body names the issues closed (#136, #137, #148), links the design doc and the mockup, and states that `/debates/[debateId]` is unchanged so the observer delay (#151) can land on it next.

---

## After the plan

- **#151, the observer delay.** The cockpit is its precondition — once no speaker reads the observer page, the transcript there can be held back to match the video. Separate design, separate plan.
- **The notes tier gate.** `NotesPanel` gates note-taking, and therefore the rebuttal checklist, on `tier === 'connected' | 'empowered'`. A speaker on the `inform` tier sees an upgrade prompt where their checklist should be. True today, unchanged by this plan, and contradicting the promise that the checklist is core speaker equipment. File it as its own issue.
- **A speaker-side prep control.** `listening.start_prep_time` already authorises the target speaker and `POST …/prep` already takes any caller's token, so this is available for the asking once the layout has had a sitting.
