# Cockpit Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the controls that advance a debate out of a tabbed panel and onto the segment rail, as one state-driven slot that changes owner with the floor.

**Architecture:** A pure function decides what the slot shows from debate, segment, seat and viewer state; a thin component renders that decision and owns the press bookkeeping. Prep and ending the debate move to the two other pieces of permanent chrome — the bonus-pools row and the footer. `ModeratorPanel` and `RunOfShowZone` are then deleted, and every seat's third zone is `NotesPanel`.

**Tech Stack:** Next.js 16 (App Router) · React 19 · TypeScript · Tailwind v4 · Zustand · `pg` · Vitest (jsdom via `// @vitest-environment jsdom`, `createRoot` + `act`) · Postgres `SECURITY DEFINER` RPCs

**Spec:** `docs/superpowers/specs/2026-12-02-cockpit-controls-design.md`

## Global Constraints

- **`canEndSegment` (`lib/debate/end-segment-authz.ts`) is the authority on who may end a segment.** Call it; never re-derive the rule.
- **The slot's moderator column is driven by the seat**, matching today's panel. A seat without the `listening_moderator` role will 403. Knowingly accepted in the spec.
- **Timers are server-authoritative.** Clients render, they never enforce. `serverNow()` from `lib/debate/clock.ts`, never `Date.now()`.
- **One tick.** `CockpitShell` owns the single 200ms interval and passes computed values down. Nothing added here starts an interval.
- **🔴 The take is not the segment.** `listening.repeat_segment` reuses the row id and rewrites `actual_start`, so any control that remembers a press keys on `` `${segment.id}#${segment.actual_start}` ``, not on the id.
- **🔴 `CREATE OR REPLACE`, never `DROP` + `CREATE`** for `start_prep_time` and `end_prep_time`. Neither signature changes. A `DROP` takes the ACL with it and re-grants `EXECUTE` to `PUBLIC`, reopening the June 2026 IDOR that `20260617000000` closed.
- **🔴 Name the migration after the version the apply assigns**, not a round number (CLAUDE.md).
- **🔴 `bonus_time_seconds + SUM(bonus_seconds_used) = 60`.** `start_prep_time` charges through `listening.charge_segment_overrun` before pausing. Nothing in this plan may move or remove that call.
- **PostgREST exposes only `public`.** All access via `getPool()` route handlers or the `listening` RPCs. Client EXECUTE on those RPCs stays revoked.
- **`export const runtime = 'nodejs'`** on any route importing `pg`.
- **Desktop only.** The narrow case is 1024×768, not a phone.
- **`@testing-library/react` is not a dependency.** Component tests use `// @vitest-environment jsdom`, `createRoot` and `act`.
- **Branch:** `feat/cockpit-controls`, already created from `origin/master` with the design doc committed.

## Review Focus

1. **A debate cancelled mid-sitting still has `upcoming` segments.** `abandon-watch` cancels the debate row, not the segments, so a slot keyed on "is there a next upcoming segment?" offers `Start NC` on a dead debate — and the route starts it. Covered in Task 1.
2. **A moderator who reloads during prep.** Today the only record of whose prep is running is browser state, so the reload debits whichever speaker the client then names. Covered in Task 3.
3. **A repeat is a new take.** After `repeat_segment` the row id is unchanged, so a spent press must not stay spent. Covered in Task 2.
4. **One account holding two seats.** `canEndSegment` matches by seat id, so the slot must not offer "I'm finished" for the seat that does not hold the floor. Covered in Task 1.
5. **The header grows on a page that is exactly one viewport tall.** No test in this repo can see it. Covered in Task 7, by measurement.

---

### Task 1: The slot's decision, as a pure function

**Files:**
- Create: `lib/debate/advance-slot.ts`
- Test: `lib/debate/advance-slot.test.ts`

**Interfaces:**
- Consumes: `canEndSegment` from `lib/debate/end-segment-authz.ts`; `LD_SEGMENTS` from `lib/debate/segments.ts`.
- Produces:

```ts
export type SlotAction =
  | { kind: 'start'; segmentId: string; label: string }   // label: `Start ${abbreviation}`
  | { kind: 'end'; segmentId: string; label: string };    // label: role-aware, see below

export interface AdvanceSlotInput {
  debateStatus: 'scheduled' | 'live' | 'completed' | 'cancelled' | null;
  segments: DebateSegmentRow[];           // from store/debateStore
  speakers: EndSegmentSeat[];             // from end-segment-authz
  userId: string | null;
  viewerRole: 'affirmative' | 'negative' | 'moderator';
  isModerator: boolean;                   // holds the moderator SEAT
}

export interface SlotDecision {
  action: SlotAction | null;
  /** Moderator only. The running take, else the one that just ended. */
  repeat: { segmentId: string; label: string } | null;   // label: `Repeat ${abbreviation}`
}

export function advanceSlot(input: AdvanceSlotInput): SlotDecision;
```

🔴 **Repeat is decided here, not in the component.** Its target differs from
the primary action's in the state that matters most: once a segment completes,
the slot reads `Start NC` while Repeat still points at the take that just
ended. That is the moment a moderator most wants a retake, and it is the one
place the two controls disagree about their object — so it is a rule with a
test, not a prop assembled at the call site.

End labels, copied from today's `CockpitControls`: moderator `End segment`, affirmative and negative `I'm finished`.

- [ ] **Step 1: Write the failing tests**

```ts
it('offers the moderator the first segment before kickoff', ...)        // → {kind:'start', label:'Start AC'}
it('offers no start to a debater', ...)                                  // → null
it('offers the floor-holder their end', ...)                             // → {kind:'end', label:"I'm finished"}
it('offers the moderator an end while a segment runs', ...)              // → {kind:'end', label:'End segment'}
it('offers both debaters an end during cross-examination', ...)          // speaker_id === null
it('offers nothing to the seat that does not hold the floor', ...)       // one account, two seats → null
it('offers the next start once a segment completes', ...)                // → {kind:'start', label:'Start NC'}
it('offers nothing on a cancelled debate that still has upcoming segments', ...)  // Review Focus 1
it('offers nothing on a completed debate', ...)
it('offers nothing while a segment is paused for prep', ...)             // prep is ended on the pools row
it('offers the moderator a repeat of the running take', ...)             // → repeat: {label:'Repeat AC'}
it('still offers a repeat of the take that just ended', ...)             // slot says 'Start NC', repeat says 'Repeat AC'
it('offers no repeat to a debater', ...)
it('offers no repeat before any segment has started', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run lib/debate/advance-slot.test.ts`
Expected: FAIL — cannot resolve `./advance-slot`

- [ ] **Step 3: Implement `advanceSlot`**

Order of decision for `action`: `debateStatus` not `scheduled`/`live` → `null`. Active or paused segment → `paused` gives `null`, otherwise `canEndSegment(...)` decides whether to return an `end`. No active segment → the lowest `sequence_order` with `status === 'upcoming'`, moderator seat only, as a `start`; abbreviation from `LD_SEGMENTS`.

`repeat` is independent: moderator seat only, on a live debate, targeting the `active`/`paused` segment if there is one, otherwise the `completed` segment with the highest `sequence_order`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run lib/debate/advance-slot.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

---

### Task 2: `AdvanceSlot` — the control that renders the decision

**Files:**
- Create: `components/debate/cockpit/AdvanceSlot.tsx`
- Test: `components/debate/cockpit/AdvanceSlot.test.tsx`
- Read for reference, then delete in Task 6: `components/debate/cockpit/CockpitControls.tsx`

**Interfaces:**
- Consumes: `SlotAction` and `SlotDecision` from Task 1.
- Produces:

```tsx
export function AdvanceSlot(props: {
  debateId: string;
  action: SlotAction | null;
  /** `${segment.id}#${segment.actual_start}` — the take, not the segment. */
  takeKey: string | null;
  /** Moderator only; null hides it. The segment to repeat and its name. */
  repeat: { segmentId: string; label: string } | null;   // label: `Repeat ${abbreviation}`
}): JSX.Element;
```

🔴 **Carry `CockpitControls`'s press bookkeeping across unchanged** — it was written against two bugs found in review. A successful press stays spent for its take (re-arming inside the window between the 200 and the Realtime update produced a 403 beside a segment that had ended perfectly). A failed press re-arms, guarded both ways against a failure arriving after the debate moved on. Read that file before writing this one.

The slot renders no button when `action` is null but **keeps its width** — `min-w-[9rem]` or equivalent — so the rail beside it does not resize. `Repeat` is a quiet secondary; `AdvanceSlot` renders it beside the primary.

- [ ] **Step 1: Write the failing tests**

```tsx
it('renders the action label', ...)
it('posts end to the segment route and stays spent for that take', ...)
it('comes back for a repeat of the same segment id', ...)        // Review Focus 3: takeKey changes, id does not
it('re-arms after a failed press', ...)
it('posts start to the segment route for a start action', ...)
it('renders no button but reserves width when action is null', ...)
it('renders Repeat with the segment name when offered', ...)
```

Mock `@/lib/auth/client-session` (not `global.fetch`), as the existing `CockpitControls.test.tsx` does.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run components/debate/cockpit/AdvanceSlot.test.tsx`
- [ ] **Step 3: Implement `AdvanceSlot`**

`end` POSTs `{ action: 'end' }`, `start` POSTs `{ action: 'start' }`, `repeat` POSTs `{ action: 'repeat' }`, all to `/api/debates/${debateId}/segments/${segmentId}` via `authFetch`.

- [ ] **Step 4: Run to verify they pass**
- [ ] **Step 5: Commit**

---

### Task 3: Prep gets an owner (migration)

🔴 **This task applies SQL to the shared production instance `kxsdzaojfaibhuzmclfq`. Stop and get Chris's go-ahead before step 4.**

**Files:**
- Create: `supabase/migrations/<version assigned at apply>_record_whose_prep_is_running.sql`
- Modify: `app/api/debates/[debateId]/snapshot/route.ts` (the segment `SELECT`), `store/debateStore.ts` (`DebateSegmentRow`)
- Test: `lib/debate/prep-owner.test.ts`

**Interfaces:**
- Produces: `DebateSegmentRow.prep_speaker_id: string | null`, carried by the snapshot.

- [ ] **Step 1: Write the migration**

`ALTER TABLE listening.debate_segments ADD COLUMN prep_speaker_id uuid REFERENCES listening.debate_speakers(id)`, nullable.

`CREATE OR REPLACE FUNCTION listening.start_prep_time(uuid, uuid, uuid, uuid, integer)` — the deployed body from `20261122021912_charge_every_path_that_ends_a_segment.sql` with `prep_speaker_id = p_speaker_id` added to its `UPDATE`. **Copy the rest verbatim**, including the `charge_segment_overrun` call before the pause.

`CREATE OR REPLACE FUNCTION listening.end_prep_time(uuid, uuid, uuid, uuid)` — the deployed body from `20260421000001_speaker_room_rpcs.sql`, with the debit taking `COALESCE(v_segment.prep_speaker_id, p_speaker_id)` instead of `p_speaker_id`, and `prep_speaker_id = NULL` added to its `UPDATE`. The `COALESCE` covers a prep already running when this deploys.

No `GRANT`. `CREATE OR REPLACE` preserves the existing revokes.

- [ ] **Step 2: Write the failing test**

```ts
it('debits the speaker the segment says is prepping, not the one the caller names', ...)
```

Against `endPrepTime` in `lib/debate/transitions.ts` with a mocked pool, asserting the RPC is called such that a mismatched caller-supplied id cannot move the wrong pool. Review Focus 2.

- [ ] **Step 3: Run to verify it fails** — `npx vitest run lib/debate/prep-owner.test.ts`
- [ ] **Step 4: STOP. Ask Chris, then apply the migration** and rename the file to the version the apply assigned.
- [ ] **Step 5: Verify in the database**

```sql
select proacl from pg_proc where proname in ('start_prep_time','end_prep_time');
```
Expected: no `anon`, `authenticated` or `PUBLIC` entry on either.

- [ ] **Step 6: Add `prep_speaker_id` to the snapshot `SELECT` and to `DebateSegmentRow`**
- [ ] **Step 7: Run the suite** — `npx vitest run`
- [ ] **Step 8: Commit**

---

### Task 4: `PrepControls` on the bonus-pools row

**Files:**
- Create: `components/debate/cockpit/PrepControls.tsx`
- Modify: `components/debate/cockpit/CockpitHeader.tsx` (pools row)
- Test: `components/debate/cockpit/PrepControls.test.tsx`

**Interfaces:**
- Consumes: `DebateSegmentRow.prep_speaker_id` from Task 3; `BonusPool` from `lib/debate/bonus-pools.ts`.
- Produces:

```tsx
export function PrepControls(props: {
  debateId: string;
  pools: BonusPool[];
  speakers: DebateSpeakerRow[];       // for prep_time_seconds
  prepSpeakerId: string | null;       // from the active segment
  segmentActive: boolean;
  isModerator: boolean;
}): JSX.Element;
```

Lift the behaviour from `ModeratorPanel`'s `PrepButton`: one button per debater, POST `/api/debates/${debateId}/prep` with `{ action, speakerId }`, a shared busy guard so a double-press or both buttons cannot race.

🔴 **These buttons reserve their space rather than vanishing.** Prep is only startable while a segment is `active`, so an absent-not-disabled rule would add and remove buttons at every segment boundary and reflow the header — the thing `SegmentRail` reserves blank height to prevent. Non-moderators see the reserved space and the prep state, never the buttons.

- [ ] **Step 1: Write the failing tests**

```tsx
it('shows a start button per debater for the moderator', ...)
it('shows the running prep to a non-moderator without a button', ...)
it('offers end only on the speaker the segment says is prepping', ...)
it('reserves its height when no segment is active', ...)
it('refuses a second press while one is in flight', ...)
```

- [ ] **Step 2: Run to verify they fail**
- [ ] **Step 3: Implement `PrepControls` and render it in the pools row**
- [ ] **Step 4: Run to verify they pass**
- [ ] **Step 5: Commit**

---

### Task 5: `EndDebateControl` in the footer

**Files:**
- Create: `components/debate/cockpit/EndDebateControl.tsx`
- Test: `components/debate/cockpit/EndDebateControl.test.tsx`

**Interfaces:**
- Consumes: `pressEnd`, `endSucceeded` and `EndOutcome` from `lib/debate/end-debate-state.ts` — unchanged, both outcomes.
- Produces: `export function EndDebateControl(props: { debateId: string; isModerator: boolean }): JSX.Element | null;`

Lift from `ModeratorPanel`: both buttons, the shared state machine, the `window.confirm` text **verbatim**, and the `role="status"` line. The explanatory paragraph does not come: the confirm already says it.

- [ ] **Step 1: Write the failing tests**

```tsx
it('renders nothing for a non-moderator', ...)
it('finishes the debate on confirm', ...)
it('cancels the debate on confirm', ...)
it('does nothing when the confirm is declined', ...)
it('reports the outcome in a status line', ...)
```

- [ ] **Step 2: Run to verify they fail**
- [ ] **Step 3: Implement `EndDebateControl`**
- [ ] **Step 4: Run to verify they pass**
- [ ] **Step 5: Commit**

---

### Task 6: Wire it together and delete what it replaces

**Files:**
- Modify: `components/debate/cockpit/CockpitHeader.tsx` (slot at the end of the rail row), `components/debate/DebateRoom.tsx`, `components/debate/cockpit/CockpitShell.tsx` (footer slot, `asideLabel`)
- Delete: `components/debate/ModeratorPanel.tsx`, `components/debate/cockpit/RunOfShow.tsx`, `components/debate/cockpit/CockpitControls.tsx`, and their tests
- Test: `components/debate/DebateRoom.test.tsx`

**Interfaces:**
- Consumes: Tasks 1, 2, 4, 5.

`DebateRoom` computes the `advanceSlot` input and passes the action down; its run-of-show tab state goes. `asideLabel` is `Notes` for every seat and the aside is `NotesPanel` for every seat.

- [ ] **Step 1: Write the failing tests** (added to `DebateRoom.test.tsx`)

```tsx
it('gives the moderator a Notes panel and no tabs', ...)
it('puts the advance control in the header, not the footer', ...)   // [data-zone] / header containment
it('puts End debate in the footer for the moderator only', ...)
```

- [ ] **Step 2: Run to verify they fail**
- [ ] **Step 3: Wire the four components in and delete the three files**
- [ ] **Step 4: Run the full suite, lint and build**

Run: `npx vitest run && npm run lint && npm run build`
Expected: all green, no reference to the deleted modules.

- [ ] **Step 5: Commit**

---

### Task 7: Measure the header in a real browser

**Files:**
- Create: `scripts/measure-cockpit/fixture.html`, `scripts/measure-cockpit/run.mjs`, `scripts/measure-cockpit/README.md`

🔴 **No test in this repo can see a layout defect** — jsdom has no layout engine, and this task is the only check on the spec's fourth anti-goal.

🔴 **The fixture must link the compiled Tailwind stylesheet *and* `@livekit/components-styles`, in the order the app serves them, and put `lk-room-container` on the room element.** That ordering is the whole of PR #155: a fixture with only Tailwind reproduced nothing and would have cleared a page that was 13812px tall.

- [ ] **Step 1: Build the fixture** — the cockpit's DOM at its fullest: seven rail boxes, the slot, Repeat, both pools with prep buttons, the footer with End debate, and 200 transcript lines.
- [ ] **Step 2: Write `run.mjs`** — headless Edge (`--headless=new --dump-dom`), reading `document.documentElement.scrollHeight`, `window.innerHeight`, the footer's `getBoundingClientRect().bottom`, and the stage section's scroll height; printing JSON.
- [ ] **Step 3: Run at both sizes**

Run: `node scripts/measure-cockpit/run.mjs --size 1512x900 && node scripts/measure-cockpit/run.mjs --size 1024x768`
Expected: `PAGE_SCROLLS: false` and no stage overflow at both.

- [ ] **Step 4: Record the numbers in the README and commit**
