# Cockpit stage layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The cockpit stage features the debater who is *not* the viewer, fills the box it is
given on whichever axis has the room, and lets the viewer choose the arrangement and which feeds
they watch.

**Architecture:** Approach C from the design. Who is featured is decided in a pure module
(`stage-layout.ts`) fed one resolved value from `DebateRoom`; which axis the tiles divide is
decided by a container query in `app/globals.css`, with the threshold and both rule sets pinned by
a text guard because jsdom cannot see the paint. No `ResizeObserver`, no layout state, no
re-render on resize.

**Tech Stack:** Next.js 16 · React 19 · TypeScript · Tailwind v4 (`@custom-variant` / `@variant`,
CSS container queries) · vitest (+ jsdom for the component test) · Playwright, globally installed
and run by hand for the geometry and contrast measurements.

**Spec:** `docs/superpowers/specs/2026-12-30-stage-layout-design.md` — read it before Task 1. Four
things in it are Chris's decisions and are not to be reopened: approach C, the pause behaviour
(§1), the hidden-opponent fallback (§1), and keeping the viewer's own tile (Non-goals).

## Global Constraints

- **Branch `stage-layout-216`, off `origin/master`. Work lands by PR carrying the design doc. Do
  not merge.** #219 does not start until this lands, and nothing here may depend on it.
- **No test in this repo can see layout.** jsdom has no layout engine. Every rule that lives in
  CSS gets a text guard; every geometry claim gets a Playwright measurement, by hand.
- **Playwright must not become a dependency of this repo.** `npm test` is vitest only and nothing
  in `scripts/measure/` runs in CI. `scripts/measure/browser.mjs` already resolves it; use that.
- **A viewer's own tile can never be hidden**, and `stageLayout` enforces that itself rather than
  trusting its caller. Unchanged.
- **A seat nobody has claimed still gets a tile.** Unchanged.
- **The cockpit is unconditionally dark** (`bg-slate-950 text-slate-100`); it does not read the
  `dark` class. New chrome is measured for contrast through canvas, not regex.
- **Selected state keeps neutral text** — signal with border, ring or tint; text stays
  `text-slate-100`.
- **Do not change the 2:1 split**, do not crop the picture to fill the box (`object-contain` is
  deliberate), and do not hide the viewer's own tile.
- Every task ends with `npm run lint && npm test` green and a commit.

## Review Focus

Five things the spec implies that no task's own happy path exercises. Each has a test, named here
and placed in the task that owns the code.

1. **A viewer holding no readable seat** (`mySeatId: null`) during a live debate — the stage must
   still feature a debater, not crash and not flatten. → Task 1.
2. **Every seat but the viewer's hidden** — `featured` must be null and no dangling id may point
   at a tile that is not on the stage. → Task 1.
3. **A two-seat sitting** (a chair who debates, #214) — the opponent is featured and the rest row
   holds exactly one tile; with `mySeatId` null and one seat visible, the rest row must not render
   empty. → Task 1 and Task 5.
4. **A repeated segment**, where the segment with the latest `actual_start` is not the one with
   the highest `sequence_order`, and **a debate where nothing has started yet**. → Task 2.
5. **The picker's choices surviving a hide and a restore**, and the viewer's own feed toggle being
   unable to switch itself off. → Task 6.

---

## File structure

| File | Responsibility |
|---|---|
| `lib/debate/stage-layout.ts` (modify) | Who is featured, and in what order. `wide` retires; `live` arrives. |
| `lib/debate/floor-role.ts` (create) | "The floor now, or the most recent one", from the segment list. |
| `lib/debate/stage-axis.ts` (create) | The threshold, as a named constant, with the arithmetic that chose it. |
| `lib/debate/stage-axis-css.test.ts` (create) | The text guard: `globals.css` carries that threshold and both complete rule sets for all four stage classes. |
| `app/globals.css` (modify) | `@custom-variant stage-wide`, and the four stage classes with their two rule sets. |
| `components/debate/cockpit/CockpitStage.tsx` (modify) | The size container, the three arrangements, the centring fix, the picker. |
| `components/debate/DebateRoom.tsx` (modify) | Stops computing `wide`; resolves the floor and the debate's liveness. |
| `app/preview/stage/page.dev.tsx` (create) | Dev-only harness: the real shell, the real stage, preview seats. |
| `scripts/measure/stage-live.mjs` (create) | Measures the harness in Chromium: geometry, the pause invariant, contrast. |

---

### Task 1: Who is featured

**Files:**
- Modify: `lib/debate/stage-layout.ts`
- Test: `lib/debate/stage-layout.test.ts`

**Interfaces:**
- Produces: `stageLayout(input: { seats: Array<{ id: string; role: string }>; hidden: string[];
  mySeatId: string | null; floorRole: 'affirmative' | 'negative' | 'both' | null; live: boolean })
  : StageLayout`. `wide` is gone; `live` replaces it. `StageLayout` is unchanged in shape.
- Produces: `canHideSeat(seatId, mySeatId)` — unchanged.

The rule, which the whole task is: **the featured seat is a debater who is not the viewer, or
nobody.**

```ts
const others = shown.filter(s => isDebater(s.role) && s.id !== mySeatId);
const featuredSeat = others.find(s => s.role === floorRole) ?? others[0] ?? null;
```

One expression covers both branches of the spec's §1. A debater viewer has exactly one `other`, so
the floor is never consulted for them — which is the simplification §1 states plainly. A
non-debating moderator has two, and `floorRole` breaks the tie; `'both'` and `null` match no role,
so both fall to stage order, which is the affirmative, which is today's behaviour. The viewer is
excluded by construction, so "featuring the viewer" cannot be reached from here at all.

- [ ] **Step 1: Write the failing tests**

Replace the `wide` key in the test file's `layout()` helper with `live: true`, and replace the
three `wide`-dependent cases (`orders seats ... when wide`, `features the viewer during CX when
they have hidden the other debater`, `features the sole floor-holder even when that is the viewer,
outside CX`) with these. Keep every other existing case, changing only `wide: x` → `live: !x` where
it appears.

```ts
it('features the other debater while the viewer is the one speaking', () => {
  const l = layout({ live: true, floorRole: 'affirmative', mySeatId: 'a' });
  expect(l.featured).toBe('n');
  expect(l.visible).toEqual(['n', 'a', 'm']);
});

/**
 * A debater's stage does not consult the floor at all, so nothing the clock
 * does can move it. `floorRoleNow` keeps the value steady across a pause
 * (Task 2); this keeps it irrelevant across every value it could take.
 */
it('features the same seat for a debater whatever the floor says', () => {
  const featured = (floorRole: 'affirmative' | 'negative' | 'both' | null) =>
    layout({ live: true, floorRole, mySeatId: 'a' }).featured;
  expect([featured('affirmative'), featured('negative'), featured('both'), featured(null)])
    .toEqual(['n', 'n', 'n', 'n']);
});

it('breaks the tie to the floor-holder for a moderator who is not debating', () => {
  expect(layout({ live: true, floorRole: 'negative', mySeatId: 'm' }).featured).toBe('n');
  expect(layout({ live: true, floorRole: 'affirmative', mySeatId: 'm' }).featured).toBe('a');
});

it('falls to stage order for a moderator during CX and in a gap', () => {
  expect(layout({ live: true, floorRole: 'both', mySeatId: 'm' }).featured).toBe('a');
  expect(layout({ live: true, floorRole: null, mySeatId: 'm' }).featured).toBe('a');
});

it('features nobody when the viewer has hidden the other debater', () => {
  const l = layout({ live: true, floorRole: 'both', mySeatId: 'a', hidden: ['n'] });
  expect(l.featured).toBeNull();
  expect(l.visible).toEqual(['a', 'm']);
});

it('features nobody before kickoff, or once the debate is over', () => {
  expect(layout({ live: false, floorRole: null }).featured).toBeNull();
  expect(layout({ live: false, floorRole: 'affirmative' }).featured).toBeNull();
});

/** Review Focus 1 */
it('still features a debater for a viewer with no readable seat', () => {
  const l = layout({ live: true, floorRole: 'negative', mySeatId: null });
  expect(l.featured).toBe('n');
});

/** Review Focus 2 */
it('features nobody, and dangles no id, when no debater is left on the stage', () => {
  const l = layout({ live: true, floorRole: 'affirmative', mySeatId: 'm', hidden: ['a', 'n'] });
  expect(l.featured).toBeNull();
  expect(l.visible).toEqual(['m']);
});

/** Review Focus 3: two seats, the #214 shape. */
it('features the opponent in a two-seat sitting', () => {
  const seats = [{ id: 'a', role: 'affirmative' }, { id: 'n', role: 'negative' }];
  const l = layout({ seats, live: true, floorRole: 'affirmative', mySeatId: 'a' });
  expect(l.featured).toBe('n');
  expect(l.visible).toEqual(['n', 'a']);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run lib/debate/stage-layout.test.ts`
Expected: FAIL — `live` is not a known input and `wide` is still required.

- [ ] **Step 3: Change `stageLayout` in `lib/debate/stage-layout.ts`**

Swap `wide: boolean` for `live: boolean` in the input type. Keep the ordering, the
`canHideSeat` filter and the hidden list exactly as they are. Return early with `featured: null`
when `!live || shown.length === 0`. Otherwise use the two-line rule above, and return
`featuredSeat` as `null` rather than falling through to `shown[0]`.

Rewrite the module docblock. The paragraphs about a wide stage and about the floor-holder being
featured are now wrong; replace them with: featuring is on for the whole of a live debate; the
featured seat is the debater who is not the viewer; for a debater that does not change all debate,
and `floorRole` only ever breaks a non-debating moderator's tie; a hidden opponent flattens the
stage rather than handing the viewer a mirror (§1, *Chris, 2026-12-30*); featuring the moderator
instead was considered and dropped. Keep the three 🔴 paragraphs on the viewer's own tile, the
unclaimed seat, and the CX tie-break reasoning — the last now reads as the general rule rather
than a CX special case.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run lib/debate/stage-layout.test.ts`
Expected: PASS, every case.

- [ ] **Step 5: Commit**

```bash
git add lib/debate/stage-layout.ts lib/debate/stage-layout.test.ts
git commit -m "Feature the debater who is not the viewer (#216)"
```

---

### Task 2: The floor now, or the most recent one

**Files:**
- Create: `lib/debate/floor-role.ts`
- Test: `lib/debate/floor-role.test.ts`

**Interfaces:**
- Produces: `floorRoleNow(segments: FloorSegment[]): 'affirmative' | 'negative' | 'both' | null`
  and `interface FloorSegment { segment_type: LDSegmentType; sequence_order: number; actual_start:
  string | null }`. `DebateSegmentRow` is structurally assignable to `FloorSegment`.

Why a module and not three lines in `DebateRoom`: this is the value that must *not* move when a
clock stops, and that is the first anti-goal in the design. It gets a test.

The rule is one sentence with no branch on status: **the floor of the most recently started
segment** — the greatest `actual_start`, ties broken by the greatest `sequence_order` — mapped
through `LD_SEGMENTS`' `activeSpeakerRole`; `null` when no segment has started. An active segment
is necessarily the most recently started, so this reads the same value through a pause, a prep and
a gap, which is the whole point.

- [ ] **Step 1: Write the failing test**

```ts
const seg = (n: number, start: string | null) => ({
  segment_type: LD_SEGMENTS[n - 1].segmentType,
  sequence_order: n,
  actual_start: start,
});

it('is null before anything has started', () => {
  expect(floorRoleNow([seg(1, null), seg(2, null)])).toBeNull();
});

it('is the floor of the running segment', () => {
  expect(floorRoleNow([seg(1, '2026-12-30T10:00:00Z'), seg(2, null)])).toBe('affirmative');
});

it("is 'both' during a cross-examination", () => {
  expect(floorRoleNow([seg(1, '2026-12-30T10:00:00Z'), seg(2, '2026-12-30T10:06:00Z')])).toBe('both');
});

it('holds the last floor through a gap, a prep and a pause', () => {
  const after = [seg(1, '2026-12-30T10:00:00Z'), seg(2, '2026-12-30T10:06:00Z'), seg(3, null)];
  expect(floorRoleNow(after)).toBe('both');
});

/** Review Focus 4: a repeat restarts an earlier segment, so sequence order is not recency. */
it('follows actual_start, not sequence order, after a repeat', () => {
  const repeated = [
    seg(1, '2026-12-30T10:00:00Z'),
    seg(2, '2026-12-30T10:06:00Z'),
    seg(3, '2026-12-30T10:09:00Z'),
  ];
  repeated[1].actual_start = '2026-12-30T10:20:00Z'; // CX repeated after NC ran
  expect(floorRoleNow(repeated)).toBe('both');
});

it('breaks a tie on the same stamp by the later segment', () => {
  const t = '2026-12-30T10:00:00Z';
  expect(floorRoleNow([seg(1, t), seg(2, t)])).toBe('both');
});

it('ignores an unknown segment type rather than throwing', () => {
  expect(floorRoleNow([{ segment_type: 'nonsense' as never, sequence_order: 9, actual_start: '2026-12-30T10:00:00Z' }])).toBeNull();
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run lib/debate/floor-role.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write `lib/debate/floor-role.ts`**

A docblock saying what the value is for and, in 🔴, why it must not change when a clock stops:
pressing Pause would otherwise flip the stage from opponent-large to all-equal and resize every
tile at the moment the moderator is reaching for a per-seat microphone control, which is the
design's first anti-goal arriving through the new rule. Build the role lookup from `LD_SEGMENTS`
the way `DebateRoom` does today, and return `null` for a type the map does not hold.

- [ ] **Step 4: Run the test**

Run: `npx vitest run lib/debate/floor-role.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/debate/floor-role.ts lib/debate/floor-role.test.ts
git commit -m "The floor now, or the most recent one (#216)"
```

---

### Task 3: Wire the rule into the room

**Files:**
- Modify: `components/debate/DebateRoom.tsx` (the `floorRole` / `wide` block around lines 147–154,
  and the `<CockpitStage>` call around line 295)
- Modify: `components/debate/cockpit/CockpitStage.tsx` (props only)
- Test: `components/debate/cockpit/CockpitStage.test.tsx`

**Interfaces:**
- Consumes: `stageLayout` (Task 1), `floorRoleNow` (Task 2).
- Produces: `CockpitStageProps` with `live: boolean` in place of `wide: boolean`. `floorRole` keeps
  its type and changes meaning: it is now the floor **now or most recently**, not only an active
  segment's.

- [ ] **Step 1: Update the component test**

In `CockpitStage.test.tsx`, change the `render()` helper's `over` type from `{ wide?: boolean; ... }`
to `{ live?: boolean; floorRole?: ... }`, default `live` to `true`, and pass `live` instead of
`wide`. Update the two cases that pass `wide`, and add:

```ts
it('features the other debater, not the viewer, while the viewer speaks', () => {
  const el = render(SEATS, { live: true, floorRole: 'affirmative' });
  expect(el.querySelector('[data-stage]')!.getAttribute('data-featured-seat')).toBe('n');
});

it('features nobody before the debate is live', () => {
  const el = render(SEATS, { live: false, floorRole: null });
  expect(el.querySelector('[data-stage]')!.getAttribute('data-featured-seat')).toBeNull();
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run components/debate/cockpit/CockpitStage.test.tsx`
Expected: FAIL — `live` is not a prop.

- [ ] **Step 3: Change the props and the room**

In `CockpitStage.tsx`: replace `wide` with `live: boolean` in `CockpitStageProps` and in the
destructure, document it as "True only while `debates.status` is `'live'`", and pass it through to
`stageLayout`.

In `DebateRoom.tsx`: delete the `floorRole` and `wide` block and its comments, and replace with

```ts
const floorRole = floorRoleNow(Object.values(storeSegments));
```

documented as: resolved here, not in `stageLayout`, so the module stays pure and keyed on one value
— the same shape `advanceSlot` is fed. Pass `live={debateStatus === 'live'}` to `<CockpitStage>`
and drop `wide`. Remove the now-unused `SEGMENT_FLOOR` map and the `activeSegment` subscription if
nothing else reads them (grep before deleting; `activeSegment` may have other readers).

- [ ] **Step 4: Run the whole suite**

Run: `npm run lint && npm test`
Expected: PASS. No file may still mention `wide` in a stage context — confirm with
`grep -rn "wide" components/debate lib/debate | grep -vi "width"` returning nothing about the stage.

- [ ] **Step 5: Commit**

```bash
git add components/debate/DebateRoom.tsx components/debate/cockpit/CockpitStage.tsx components/debate/cockpit/CockpitStage.test.tsx
git commit -m "Retire the wide stage; feature through a live debate (#216)"
```

---

### Task 4: The threshold, the stylesheet, and the guard

**Files:**
- Create: `lib/debate/stage-axis.ts`
- Create: `lib/debate/stage-axis-css.test.ts`
- Modify: `app/globals.css`

**Interfaces:**
- Produces: `export const STAGE_WIDE_ASPECT_RATIO = '16/9'`. Nothing in the app imports it; the
  guard does. That is deliberate and the docblock says so.

⚠ **Three classes, not four, carry an inner container — and four class pairs in total.** The
design counted "four containers (outer and inner, equal and featured)". Equal mode has one grid,
not two, so the four things the guard pins are `.stage-featured-after`, `.stage-featured-before`,
`.stage-featured-rest` and `.stage-equal`, each in both rule sets. `.stage-featured-before` is the
picker's "small tiles first" arrangement (Task 6) and is written now so the whole stylesheet lands
in one reviewable piece.

- [ ] **Step 1: Write the failing guard**

`lib/debate/stage-axis-css.test.ts` reads `app/globals.css`, with a brace-matching `blockOf(css,
selector)` helper in the shape of `banking-sql.test.ts`'s `bodyOf`, and a `variantOf(block)` that
returns the `@variant stage-wide { … }` body inside a block.

```ts
it('declares the threshold once, and it is the one the module names', () => {
  expect(css).toContain(`@custom-variant stage-wide`);
  expect(blockOf(css, '@custom-variant stage-wide')).toContain(`min-aspect-ratio: ${STAGE_WIDE_ASPECT_RATIO}`);
  expect(css.match(/min-aspect-ratio/g)).toHaveLength(1);
});

it.each([
  ['.stage-featured-after',  'grid-template-rows: minmax(0, 2fr) minmax(0, 1fr)', 'grid-template-columns: minmax(0, 1fr)',
                             'grid-template-columns: minmax(0, 2fr) minmax(0, 1fr)', 'grid-template-rows: minmax(0, 1fr)'],
  ['.stage-featured-before', 'grid-template-rows: minmax(0, 1fr) minmax(0, 2fr)', 'grid-template-columns: minmax(0, 1fr)',
                             'grid-template-columns: minmax(0, 1fr) minmax(0, 2fr)', 'grid-template-rows: minmax(0, 1fr)'],
])('%s sets both axes in both rule sets', (sel, nA, nB, wA, wB) => { /* narrow = block minus variant */ });

/**
 * 🔴 The pairing, not the number, is what an earlier draft of the design got
 * backwards: the featured arrangement's small tiles divide the complement of
 * the featured region, so their axis is the inverse of the box's, while equal
 * tiles divide the whole box and follow it directly.
 */
it('runs the rest row and equal tiles in opposite directions', () => {
  expect(narrowOf('.stage-featured-rest')).toContain('grid-auto-flow: column');
  expect(wideOf('.stage-featured-rest')).toContain('grid-auto-flow: row');
  expect(narrowOf('.stage-equal')).toContain('grid-auto-flow: row');
  expect(wideOf('.stage-equal')).toContain('grid-auto-flow: column');
});

it('sets both implicit track sizes in both rule sets, so neither inherits a stale one', () => {
  for (const sel of ['.stage-featured-rest', '.stage-equal']) {
    for (const set of [narrowOf(sel), wideOf(sel)]) {
      expect(set).toContain('grid-auto-columns: minmax(0, 1fr)');
      expect(set).toContain('grid-auto-rows: minmax(0, 1fr)');
    }
  }
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run lib/debate/stage-axis-css.test.ts`
Expected: FAIL — `stage-axis.ts` is missing and `globals.css` declares no `stage-wide`.

- [ ] **Step 3: Write `lib/debate/stage-axis.ts`**

The constant, and a docblock carrying the arithmetic that chose it: with the 2:1 split fixed the
featured region is `2W/3 × H` in a column arrangement and `W × 2H/3` in a row, so featured width is
`min(2W/3, H·r)` against `min(W, 2H·r/3)` with `r = 16/9`; writing `a = W`, `b = H·r`, the column
arrangement wins exactly when `a > b` — the box being wider than 16:9. The same comparison with `n`
equal tiles crosses at the same place, so one threshold covers both arrangements and any number of
tiles. The 8px gap is ignored: it moves the true crossover by about 0.6% of a tile's width. Say
plainly that nothing imports this but the guard, and that the guard is the only thing in the suite
that can catch a half-edited stylesheet, because jsdom evaluates no container query.

- [ ] **Step 4: Write the stylesheet**

In `app/globals.css`, beside the existing `landscape:` / `portrait:` declarations:

```css
@custom-variant stage-wide {
  @container (min-aspect-ratio: 16/9) { @slot; }
}
```

Then the four classes, each with its default declarations and a `@variant stage-wide { … }` block,
exactly as the guard expects. Only the axis rules belong here; `display: grid`, `min-height: 0` and
the gap stay as Tailwind classes in the JSX.

If `@variant` does not compile under this Tailwind build, fall back to plain CSS — the same four
classes, with every wide rule inside one `@container (min-aspect-ratio: 16/9) { … }` block — and
adjust the guard's `variantOf` to read that block instead. The threshold must still appear exactly
once, and the `@custom-variant` is then dropped rather than left unused.

- [ ] **Step 5: Run the guard, and grep the built stylesheet**

Run: `npx vitest run lib/debate/stage-axis-css.test.ts` → PASS.
Run: `npm run build && grep -o "min-aspect-ratio[^)]*)" .next/static/css/*.css | sort -u`
Expected: at least one `min-aspect-ratio:16/9`. A green test over a stylesheet Tailwind silently
dropped proves nothing — this is the step that says the rule reached the bundle.

- [ ] **Step 6: Commit**

```bash
git add lib/debate/stage-axis.ts lib/debate/stage-axis-css.test.ts app/globals.css
git commit -m "The stage's axis threshold, and a guard on the stylesheet (#216)"
```

---

### Task 5: The size container, the arrangements, and the centring

**Files:**
- Modify: `components/debate/cockpit/CockpitStage.tsx`
- Test: `components/debate/cockpit/CockpitStage.test.tsx`

**Interfaces:**
- Consumes: the four classes from Task 4.
- Produces: the DOM every later task and the measurement script read —
  `[data-stage]` → optional chips row → `[data-stage-box]` (the size container) →
  `[data-stage-rows]` carrying one of `stage-featured-after` / `stage-featured-before` /
  `stage-equal`; in a featured arrangement, `[data-stage-rest]` carrying `stage-featured-rest`.

🔴 **The container wraps only the tile region.** A container query cannot style its own container,
so the class that flips has to sit on a child — and the box must exclude the chips row, or a row of
chips is enough to send the query the wrong way near 16:9. The chips row is an `auto` track in the
same grid today, so this is a real wrapper, not a formality.

- [ ] **Step 1: Write the failing tests**

```ts
const box = (el: HTMLElement) => el.querySelector('[data-stage-box]') as HTMLElement;

it('carries the size container around the tiles and not around the chips', () => {
  const el = render(SEATS, { live: true, floorRole: 'affirmative' });
  click(hideControl(el, 'm')!);
  expect(box(el).style.containerType).toBe('size');
  expect(box(el).querySelector('[data-restore-seat]')).toBeNull();
  expect(box(el).querySelector('[data-stage-rows]')).not.toBeNull();
});

it('is one DOM shape: a featured tile and one container for the rest', () => {
  const el = render(SEATS, { live: true, floorRole: 'affirmative' });
  const rows = el.querySelector('[data-stage-rows]')!;
  expect(rows.className).toContain('stage-featured-after');
  expect(rows.children).toHaveLength(2);
  expect(el.querySelector('[data-stage-rest]')!.className).toContain('stage-featured-rest');
});

it('uses the equal container when nothing is featured', () => {
  const el = render(SEATS, { live: false, floorRole: null });
  expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
  expect(el.querySelector('[data-stage-rest]')).toBeNull();
});

/** Review Focus 3: one tile left, so there is no rest row to render. */
it('renders no rest container when the featured tile is the only one showing', () => {
  const el = render([SEATS[0], SEATS[2]], { live: true, floorRole: 'affirmative', mySeatId: null });
  click(hideControl(el, 'a')!);
  expect(el.querySelector('[data-stage-rest]')).toBeNull();
  expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
});

it('centres each tile in its cell without an auto margin', () => {
  const el = render();
  const inner = tile(el, 'a')!.firstElementChild as HTMLElement;
  expect((tile(el, 'a') as HTMLElement).className).toContain('grid');
  expect(inner.className).toContain('self-center');
  expect(inner.className).not.toContain('m-auto');
});
```

(`render()` needs a `mySeatId` option for the fourth case; add it, defaulting to `'a'`.)

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run components/debate/cockpit/CockpitStage.test.tsx`
Expected: FAIL — no `[data-stage-box]`, no stage classes.

- [ ] **Step 3: Rebuild the component's markup**

- Add `[data-stage-box]` between the chips row and `[data-stage-rows]`:
  `className="relative grid min-h-0"`, `style={{ containerType: 'size', gridTemplateRows:
  'minmax(0, 1fr)' }}`. `relative` is for Task 6's button; it costs no track.
- `[data-stage-rows]` keeps `grid min-h-0 gap-2` and takes `stage-featured-after` when a seat is
  featured and `stage-equal` otherwise. Delete the inline `gridTemplateRows` and
  `gridTemplateColumns` — the axis now comes from the class — and delete the `columns(n)` helper
  with it. The tile count no longer reaches a stylesheet at all.
- The rest container becomes `<div data-stage-rest className="grid min-h-0 gap-2
  stage-featured-rest">`.
- The cell (`[data-seat-id]`) becomes `grid min-h-0 min-w-0`; the 16:9 box drops `m-auto` and gains
  `self-center`. Nothing else changes on it: `justify-self` must stay at its default `stretch`, or
  `width: auto` stops filling the cell and the tile collapses to zero.

Rewrite the docblock's height section. The height invariant is now stated for both axes: **every
track on the axis that is split is a `minmax(0, …)` fraction of the box, and the other axis is a
single `minmax(0, 1fr)` track**, so `featured + gap + rest = the box` whichever way the stage is
cut. Record, in 🔴, that the cell is a grid with `align-self: center` and nothing else, that
`margin: auto` had to go because an auto margin on a grid item disables stretch, and that
`place-items: center` and a centring flex column were both measured and both wrong — zero and 3:1
respectively (`scripts/measure/tile-fit.html`).

- [ ] **Step 4: Run the suite**

Run: `npm run lint && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components/debate/cockpit/CockpitStage.tsx components/debate/cockpit/CockpitStage.test.tsx
git commit -m "Give the stage a size container, both axes, and a centred tile (#216)"
```

---

### Task 6: The picker

**Files:**
- Modify: `components/debate/cockpit/CockpitStage.tsx`
- Test: `components/debate/cockpit/CockpitStage.test.tsx`

**Interfaces:**
- Consumes: `placeOverlay` from `lib/debate/overlay-placement.ts` — the portalled overlay's side is
  chosen, not assumed, for the same reason as `TileControls`: these tiles are near the top of the
  page.
- Produces: `export type StageArrangement = 'after' | 'before' | 'equal'`.

State is `useState` on `CockpitStage` beside `hiddenIds`: per debate, not persisted, **not reset
when the floor changes** — the same lifetime and the same reason as the hidden-feed list (#221).
`arrangement === 'equal'` overrides `layout.featured`; `data-featured-seat` reports what is
actually featured.

- [ ] **Step 1: Write the failing tests**

```ts
const picker = (el: HTMLElement) => el.querySelector('[data-stage-picker]') as HTMLButtonElement;
const option = (name: RegExp) => [...document.querySelectorAll('[data-stage-menu] button')]
  .find(b => name.test(b.getAttribute('aria-label') ?? '')) as HTMLButtonElement;

it('opens a popover from a Layout button on the stage', () => {
  const el = render();
  expect(document.querySelector('[data-stage-menu]')).toBeNull();
  click(picker(el));
  expect(document.querySelector('[data-stage-menu]')).not.toBeNull();
});

it('puts the small tiles before the featured one when asked', () => {
  const el = render(SEATS, { live: true, floorRole: 'affirmative' });
  click(picker(el)); click(option(/before/i));
  const rows = el.querySelector('[data-stage-rows]')!;
  expect(rows.className).toContain('stage-featured-before');
  expect(rows.firstElementChild!.getAttribute('data-stage-rest')).not.toBeNull();
});

it('flattens the stage when equal tiles are chosen, and reports nothing featured', () => {
  const el = render(SEATS, { live: true, floorRole: 'affirmative' });
  click(picker(el)); click(option(/same size/i));
  expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
  expect(el.querySelector('[data-stage]')!.getAttribute('data-featured-seat')).toBeNull();
});

it('hides and restores a feed from the picker', () => {
  const el = render();
  click(picker(el)); click(option(/Mod Name/));
  expect(tile(el, 'm')).toBeNull();
  click(option(/Mod Name/));
  expect(tile(el, 'm')).not.toBeNull();
});

/** Review Focus 5 */
it("keeps the arrangement across a hide and a restore, and cannot switch off the viewer's own feed", () => {
  const el = render(SEATS, { live: true, floorRole: 'affirmative' });
  click(picker(el)); click(option(/before/i));
  click(option(/Mod Name/)); click(option(/Mod Name/));
  expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-featured-before');
  expect(option(/Aff Name/).disabled).toBe(true);
  click(option(/Aff Name/));
  expect(tile(el, 'a')).not.toBeNull();
});

it('keeps the arrangement when the floor changes hands', () => {
  const el = render(SEATS, { live: true, floorRole: 'affirmative' });
  click(picker(el)); click(option(/same size/i));
  act(() => root!.render(<CockpitStage seats={SEATS} mySeatId="a" floorRole="negative" live />));
  expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run components/debate/cockpit/CockpitStage.test.tsx`
Expected: FAIL — no picker.

- [ ] **Step 3: Build the picker**

A `Layout` button, `data-stage-picker`, absolutely positioned `right-2 top-2 z-10` inside
`[data-stage-box]`, with `aria-haspopup="dialog"` and `aria-expanded`. It opens a popover
portalled to the body, `data-stage-menu`, positioned by `placeOverlay` measured from the button,
re-measured on `resize` and capturing `scroll`, closed by Escape (returning focus to the button)
and by a pointer-down outside the button or the menu — the same five pieces `TileControls` already
has; copy that shape rather than inventing a second one.

The popover holds two groups:

- **Arrangement** — three buttons in a `role="group"` labelled "Arrangement", each with a 24×24
  `aria-hidden` diagram of plain rectangles (a large block with two small ones after it, the same
  mirrored, three equal blocks) and `aria-pressed`. Diagrams, not words, because the words change
  meaning with the axis: "right" becomes "below" in a narrow stage. The accessible names carry the
  whole sentence:
  - `after` (default) — "Small tiles after the large one (to the right, or below)"
  - `before` — "Small tiles before the large one (to the left, or above)"
  - `equal` — "All tiles the same size"
- **Feeds** — one toggle per seat in role order, `aria-pressed` for shown, labelled
  `Show <name>` / `Hide <name>`. The viewer's own seat is listed and `disabled`, with the reason in
  words beneath it: its tile carries the only microphone and camera control on the page.

Colours come from what the cockpit already ships, so contrast is inherited rather than invented:
`bg-slate-800 text-slate-200` surfaces, `border-slate-700`, `text-slate-100` on the selected
option. 🔴 A selected option keeps neutral text and signals with a ring and a tint
(`bg-slate-700 ring-1 ring-blue-400`), never with coloured text.

The eye on each tile stays — it is the one-press path and the picker is the discoverable one — and
so do the restore chips, although they cost vertical space: a feed you forgot you hid is worse
than a row of chips.

- [ ] **Step 4: Run the suite**

Run: `npm run lint && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components/debate/cockpit/CockpitStage.tsx components/debate/cockpit/CockpitStage.test.tsx
git commit -m "A layout picker on the stage, with the feed toggles it surfaces (#216)"
```

---

### Task 7: The harness, and the measured pass

**Files:**
- Create: `app/preview/stage/page.dev.tsx`
- Create: `scripts/measure/stage-live.mjs`
- Modify: `docs/superpowers/specs/2026-12-30-stage-layout-design.md` (the measured table, if the
  live numbers differ from the fixture's)

**Interfaces:**
- Consumes: `playwright()` and `pageUrl()` from `scripts/measure/browser.mjs` — already written,
  already resolves a global install, and already says Playwright must not become a dependency.
- Consumes: `buildPreviewSnapshot` and the preview seats from `mocks/preview-debate.ts`.

🔴 **The existing rig measures a hand-written reproduction** (`scripts/measure/stage-cq.html`).
That is the design's record and stays as it is. This task measures the **shipped component and the
shipped stylesheet**, which is the only thing that can say the work landed.

- [ ] **Step 1: Write the harness page**

`app/preview/stage/page.dev.tsx`, `'use client'`, opening with the `⚠ LOCAL DEVELOPMENT ONLY`
header the other `.dev.tsx` pages carry. It seeds the real debate store from
`buildPreviewSnapshot` (as `/preview/viewer` does) and renders the **real `CockpitShell`** with the
**real `CockpitStage`** as its `stage`, plain placeholder nodes for `transcript`, `aside` and
`controls`, and `slot` from the real `advanceSlot`. Panel folding is the shell's own, so check 3
exercises the real control.

`SpeakerTile` needs a LiveKit context: wrap the page in `<LiveKitRoom connect={false} token=""
serverUrl="">`. If that refuses to mount without a token, provide a bare `Room` through
`RoomContext.Provider` from `livekit-client` instead. Either way the tiles read "Waiting...", which
is what the design expects of a harness.

A `PreviewBar` with four toggles, each reflected in a `data-*` attribute on the page root so the
script can set them: seats `3 | 2` (the #214 shape), status `live | scheduled | completed`, segment
`speech | CX | gap`, and clock `running | paused`. No new mock module: the preview seats and
snapshot already exist and already carry role labels rather than names.

- [ ] **Step 2: Write the measurement script**

`scripts/measure/stage-live.mjs`, run by hand against `npm run dev`:

```
npm run dev            # in one shell
node scripts/measure/stage-live.mjs          # in another
```

For each combination of {both panels folded, both open, transcript only, notes only} ×
{3 seats, 2 seats} × {speech, CX, gap} it reads back and prints: the stage box and its ratio, which
rule set won (`getComputedStyle` of `[data-stage-rest]` or `[data-stage-rows]` — `grid-auto-flow`),
`data-featured-seat`, and every tile's rect. It **fails loudly** on:

- a tile whose bottom exceeds the box's bottom by more than 0.5px (the below-the-fold anti-goal);
- a tile narrower than 200px in any measured box (the 200×112 face the design exists to prevent);
- `data-featured-seat` equal to the viewer's seat, in any combination;
- **the pause invariant** — take every rect with the clock running, flip the clock toggle to
  paused, take them again, and require them identical. This is check 7, and it is the one check
  that is about something *not* happening.

Then a contrast section: for the Layout button and every control in the open popover, composite
`color`, `background-color` and `opacity` up the ancestor chain onto a canvas, read the pixels back
with `getImageData`, and report the WCAG ratio. 🔴 Measured through canvas, not regex, and with
opacity multiplied in — an `opacity` on a group containing text is always a bug. Require ≥ 4.5:1
for text and ≥ 3:1 for the button's icon and the selected option's ring.

Its docblock repeats `browser.mjs`'s rule: nothing here runs in CI, `npm test` is vitest only, and
Playwright must not become a dependency.

- [ ] **Step 3: Run it, and read the output**

Run: `node scripts/measure/stage-live.mjs`
Expected: every combination printed, no failure raised. The two reference boxes should land near
the design's numbers — 1328×570 (ratio 2.33, wide) and 616×570 (ratio 1.08, narrow). If the live
chrome has changed height since the fixture was written, move the numbers in the design document's
"Measured, not estimated" table rather than leaving the two disagreeing.

- [ ] **Step 4: Look at it**

Open `/preview/stage` and walk checks 1 to 8 of the design by eye, including a panel toggled
mid-speech. Then record, in the PR body, the two judgements the harness **cannot** make, as
outstanding rather than green: whether a face is large enough to read, and whether the mute button
is large enough to press. A harness renders `SpeakerTile` with no participant and `TileControls`
only appears on the viewer's own tile, so those are a judgement at a sitting, from the measured
tile sizes.

- [ ] **Step 5: Commit, and open the PR**

```bash
git add app/preview/stage/page.dev.tsx scripts/measure/stage-live.mjs docs/superpowers/specs/2026-12-30-stage-layout-design.md
git commit -m "A live harness for the stage, and the measurements off it (#216)"
git push -u origin stage-layout-216
```

Open the PR against `master` carrying the design doc, the measured tables, the two outstanding
judgements, and — under "Follow-up" — the issue the design's non-goals ask for: hiding your own
tile, once `TileControls` has another home. **Do not merge.** Ask Chris before creating the
follow-up issue.

---

## Notes on what this must not quietly revise

Read each module's docblock before touching it. #214 (`redundantChairSeatIds`) decides how many
tiles the stage sees at all, and this design depends on it — a two-person sitting is two tiles
*because* of it. #221 (`cockpit-focus.ts`) is the precedent the picker's state follows: a viewer's
choice is not a per-segment opinion. #215 (`SegmentRail`) and #220 (`TranscriptPanel`) are not
touched here. The 2:1 split, `object-contain`, and `listening.end_segment`'s say over who may end a
segment are all out of scope.
