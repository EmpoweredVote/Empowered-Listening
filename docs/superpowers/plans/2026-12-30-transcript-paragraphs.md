# Transcript Paragraphs (#217) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A long speaker card in the observer transcript renders as several paragraphs instead of one unbroken block, without any row losing its own id or time.

**Architecture:** One new pure module, `lib/transcript/paragraphs.ts`, exports the break rule: given a card's rows it returns groups of those rows. `buildTranscriptRenderItems` keeps accumulating rows flat as it merges a speaker's consecutive lines, then makes one final pass that replaces each card's `parts` with `paragraphs`. `TranscriptEntry` renders one `<p>` per group, with the row `<span>`s inside unchanged — so the DOM contract `TranscriptSelectionPopup` depends on survives untouched.

**Tech Stack:** TypeScript, React 19, vitest (+ jsdom for the component test), Tailwind v4.

**Spec:** `docs/superpowers/specs/2026-12-30-transcript-paragraphs-design.md`

## Global Constraints

- **Word floor is 45.** Exported as a named constant; no other number is hard-coded.
- **A paragraph closes when both** the floor is reached **and** the row just added ends a sentence. If the card has no sentence terminator anywhere, the floor alone breaks it.
- **A trailing group below half the floor folds back** into the group before it.
- **Breaks fall only at row boundaries.** A row is never split; nothing inside a row has a time.
- 🔴 **A paragraph is a group of rows, never a re-joined string.** Every row keeps its own `id` and `debateTimeMmss`, and `TranscriptSelectionPopup` resolves an anchor with `closest('[data-transcript-entry-id]')` (#132, #133).
- 🔴 **v1 reads no timestamp at all.** Neither `ended_at` nor `spoken_at` may appear in `paragraphs.ts`. The pause break is deferred until after the next sitting.
- Out of scope: #223, the moderator correction view, the PDF export.
- Branch is `transcript-paragraphs-217`, already cut from `origin/master`. Work lands by PR; never push to `master`.
- `npm run lint`, `npm test` and `npm run build` must all pass before the PR.
- ⚠ `app/preview/paragraphs/` is an untracked throwaway spike. **Never `git add -A` on this branch** — stage files by name.

## Review Focus

Five things the spec implies that the obvious tests would miss. Each has a test, in the task that owns the code.

1. **A single row longer than the floor must not be split** — rows reach 57 words, and a split row has no time of its own. (Task 1)
2. **A card below the floor must stay one paragraph** — the two cross-examinations are 45 small cards that already read correctly and must not change. (Task 1, Task 2)
3. **A card with no terminator anywhere must still break** — 282 of the 471 rows in production are unpunctuated, i.e. three of the four sittings. (Task 1)
4. **An empty or whitespace-only row must not produce an empty paragraph or drop a row** — a zero-word row still carries an id a note may anchor to. (Task 1)
5. **A row with no persisted id must survive grouping** — live broadcast rows have `id: undefined` and must still render a time with no anchor. (Task 2)

---

### Task 1: The break rule

**Files:**
- Create: `lib/transcript/paragraphs.ts`
- Test: `lib/transcript/paragraphs.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `export const PARAGRAPH_WORD_FLOOR = 45;`
  - `export function groupIntoParagraphs<T extends { text: string }>(rows: T[], wordFloor?: number): T[][]`

The generic is deliberate: the rule needs only `text`, and staying generic lets it return `TranscriptPart[][]` to Task 2 without a cast, and keeps this test file free of ids and times it does not exercise.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from 'vitest';
import { groupIntoParagraphs, PARAGRAPH_WORD_FLOOR } from './paragraphs';

const row = (text: string, id?: string) => ({ id, text });
/** `n` words, no terminator. */
const words = (n: number, id?: string) => row(Array(n).fill('word').join(' '), id);
/** `n` words, ending a sentence. */
const sentence = (n: number, id?: string) => row(`${Array(n).fill('word').join(' ')}.`, id);
const shape = (groups: { text: string }[][]) => groups.map(g => g.length);

describe('groupIntoParagraphs', () => {
  it('uses a word floor of 45', () => {
    expect(PARAGRAPH_WORD_FLOOR).toBe(45);
  });

  it('keeps a card under the floor as one paragraph', () => {
    expect(shape(groupIntoParagraphs([sentence(10), sentence(10)]))).toEqual([2]);
  });

  it('breaks after the row that reaches the floor and ends a sentence', () => {
    expect(shape(groupIntoParagraphs([sentence(20), sentence(30), sentence(30)])))
      .toEqual([2, 1]);
  });

  it('waits past the floor for a row that ends a sentence', () => {
    expect(shape(groupIntoParagraphs([words(50), sentence(10), sentence(30)])))
      .toEqual([2, 1]);
  });

  it('never splits a single row, however long', () => {
    expect(shape(groupIntoParagraphs([sentence(200)]))).toEqual([1]);
  });

  it('breaks on the floor alone when the card has no terminator anywhere', () => {
    expect(shape(groupIntoParagraphs([words(30), words(30), words(30)]))).toEqual([2, 1]);
  });

  it('folds a tail under half the floor back into the paragraph before it', () => {
    expect(shape(groupIntoParagraphs([sentence(50), sentence(10)]))).toEqual([2]);
  });

  it('leaves a tail at half the floor or more as its own paragraph', () => {
    expect(shape(groupIntoParagraphs([sentence(50), sentence(23)]))).toEqual([1, 1]);
  });

  it('returns no paragraphs for no rows', () => {
    expect(groupIntoParagraphs([])).toEqual([]);
  });

  it('keeps an empty or whitespace-only row without making a paragraph of it', () => {
    const groups = groupIntoParagraphs([row('   ', 'a'), sentence(50, 'b'), row('', 'c')]);
    expect(shape(groups)).toEqual([3]);
  });

  it('keeps every row, in order, exactly once', () => {
    const rows = Array.from({ length: 12 }, (_, i) => sentence(20, `row-${i}`));
    const flat = groupIntoParagraphs(rows).flat();
    expect(flat.map(r => r.id)).toEqual(rows.map(r => r.id));
  });

  it('takes an explicit floor', () => {
    expect(shape(groupIntoParagraphs([sentence(10), sentence(10)], 10))).toEqual([1, 1]);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run lib/transcript/paragraphs.test.ts`
Expected: FAIL — `Failed to resolve import "./paragraphs"`.

- [ ] **Step 3: Implement `groupIntoParagraphs` in `lib/transcript/paragraphs.ts`**

Two module-private helpers, then one pass:

- a word count: the trimmed text split on whitespace, empty pieces dropped;
- an ends-a-sentence test: the trimmed text matched against `/[.!?]["')\]]*$/`, so a closing quote or bracket after the terminator still counts.

Before walking, decide once whether any row in the card ends a sentence; if none does, the sentence condition is dropped for the whole card. Walk the rows in order, accumulating a group and its word count, and close the group after a row when the accumulated count is at or above `wordFloor` **and** the sentence condition holds. Close whatever is open at the end. Then, if there is more than one group and the last one's word count is below `wordFloor / 2`, concatenate it onto the one before it.

Give the module a docblock saying what it is for, that a group is a group of rows and never a re-joined string, and 🔴 that it reads no timestamp — the pause break is deferred to after the next sitting (#217), and `ended_at` is unused here on purpose.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run lib/transcript/paragraphs.test.ts`
Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add lib/transcript/paragraphs.ts lib/transcript/paragraphs.test.ts
git commit -m "The paragraph break rule for a speaker card (#217)"
```

---

### Task 2: Cards carry paragraphs, and the card renders them

The type change crosses four files at once, so they move together: a commit that changed only `render-items.ts` would not build.

**Files:**
- Modify: `lib/transcript/render-items.ts` (the `RenderItem` entry variant, and the end of `buildTranscriptRenderItems`)
- Modify: `components/transcript/TranscriptEntry.tsx`
- Modify: `components/transcript/TranscriptPanel.tsx:294-302`
- Modify: `app/preview/viewer/page.dev.tsx:119-122`
- Test: `lib/transcript/render-items.test.ts`, `components/transcript/TranscriptEntry.test.tsx`

**Interfaces:**
- Consumes: `groupIntoParagraphs` from Task 1.
- Produces: the entry variant of `RenderItem` becomes
  `{ type: 'entry'; speakerId: string; debateTimeMmss: string; spokenAt: string; paragraphs: TranscriptPart[][] }`
  — `parts` is **replaced**, not kept alongside, so there is one source of truth.
  `TranscriptEntryProps['entry']` becomes `{ speakerId: string; debateTimeMmss: string; paragraphs: TranscriptPart[][] }`.
  `TranscriptPart` itself is unchanged.

- [ ] **Step 1: Update `lib/transcript/render-items.test.ts`**

Add a helper `const rowsOf = (card: ...) => card.paragraphs.flat();` and route the four tests that read `parts` through it — the lone entry, the merged-rows-keep-their-ids regression from #132, the per-row times from #133, and the row with no database id. They keep testing exactly what they tested, and the last of them is Review Focus item 5. The three that read `cards(...).length` or `debateTimeMmss` are untouched. Then add three:

```ts
it('emits a long card as several paragraphs', () => {
  const long = Array.from({ length: 12 }, (_, i) =>
    entry({ id: `row-${i}`, text: `${Array(20).fill('word').join(' ')}.` }),
  );
  const [card] = cards(buildTranscriptRenderItems(long, [SEGMENT]));
  expect(card.paragraphs.length).toBeGreaterThan(1);
});

it('keeps every row of a long card, in order', () => {
  const long = Array.from({ length: 12 }, (_, i) =>
    entry({ id: `row-${i}`, text: `${Array(20).fill('word').join(' ')}.` }),
  );
  const [card] = cards(buildTranscriptRenderItems(long, [SEGMENT]));
  expect(card.paragraphs.flat().map(p => p.id)).toEqual(long.map(e => e.id));
});

it('leaves a short card as a single paragraph', () => {
  const items = buildTranscriptRenderItems(
    [entry({ id: 'row-1', text: 'short.' }), entry({ id: 'row-2', text: 'also short.' })],
    [SEGMENT],
  );
  expect(cards(items)[0].paragraphs).toHaveLength(1);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run lib/transcript/render-items.test.ts`
Expected: FAIL — `paragraphs` does not exist on the entry item.

- [ ] **Step 3: Make `buildTranscriptRenderItems` emit paragraphs**

Keep the merge loop exactly as it is, accumulating flat rows — it is the thing that already decides what a card is. Give the loop a local working type that holds `parts`, and end the function with one pass that maps each entry item's `parts` through `groupIntoParagraphs` into `paragraphs`. Update the `RenderItem` docs so they say a card is a list of paragraphs, each a list of rows, and keep the existing "Append, never flatten" comment with its #132 reference where it is.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run lib/transcript/render-items.test.ts`
Expected: PASS.

- [ ] **Step 5: Update `components/transcript/TranscriptEntry.test.tsx`**

`renderCard` takes `paragraphs: TranscriptPart[][]` and passes it straight through. Wrap the existing arrays in the four anchor tests in one more array — they are about one paragraph and stay that way. Replace `still reads as one block of speech` with these two:

```ts
it('renders a short card as a single paragraph', () => {
  const el = renderCard([[
    { id: ROW_1, text: 'first part', debateTimeMmss: '00:05' },
    { id: ROW_2, text: 'second part', debateTimeMmss: '07:31' },
  ]]);

  expect(el.querySelectorAll('p')).toHaveLength(1);
  expect(el.querySelector('p')?.textContent).toBe('first part second part');
});

it('renders one paragraph per group, each row keeping its own anchor', () => {
  const el = renderCard([
    [{ id: ROW_1, text: 'first part', debateTimeMmss: '00:05' }],
    [{ id: ROW_2, text: 'second part', debateTimeMmss: '07:31' }],
  ]);

  expect(el.querySelectorAll('p')).toHaveLength(2);
  expect(attrs(el, 'data-transcript-entry-id')).toEqual([ROW_1, ROW_2]);
  expect(attrs(el, 'data-transcript-entry-time')).toEqual(['00:05', '07:31']);
});
```

- [ ] **Step 6: Run to verify they fail**

Run: `npx vitest run components/transcript/TranscriptEntry.test.tsx`
Expected: FAIL — one `<p>` is rendered where two are expected.

- [ ] **Step 7: Render the paragraphs in `components/transcript/TranscriptEntry.tsx`**

The heading `<div>` is unchanged and still rendered once. Below it, a `<div className="space-y-2">` holding one `<p className="text-sm text-slate-100 leading-snug">` per group. The `<span>` inside is exactly today's — the same key expression, the same `data-transcript-entry-time`, the same `isUuid` guard on `data-transcript-entry-id`, and the same `{idx > 0 ? ' ' : ''}` separator, where `idx` is now the row's index **within its paragraph** so a paragraph never opens with a space. Key each `<p>` the way the span is keyed: the first row's id, falling back to `${entry.speakerId}-${firstRow.debateTimeMmss}-${pIdx}`.

Update the component docblock: the last line currently says the rows are inline spans "so the card still reads as one paragraph of speech". That is the behaviour being changed — say instead that the rows are inline spans inside the paragraph they fall in, so a card reads as several paragraphs while each row stays separately addressable, and point at `lib/transcript/paragraphs.ts` for the rule.

- [ ] **Step 8: Run to verify they pass**

Run: `npx vitest run components/transcript/TranscriptEntry.test.tsx`
Expected: PASS.

- [ ] **Step 9: Update the two call sites**

Both build the `entry` prop inline and key off the first row. In `TranscriptPanel.tsx` and in `app/preview/viewer/page.dev.tsx`, pass `paragraphs: item.paragraphs` and key off `item.paragraphs[0]?.[0]?.id ?? idx`. Nothing else in either file changes — the interim block, the moderator filter and the segment headers are untouched.

- [ ] **Step 10: Run the whole gate**

Run: `npm run lint && npm test && npm run build`
Expected: all three pass. A type error in either call site means Step 9 was missed somewhere.

- [ ] **Step 11: Commit**

```bash
git add lib/transcript/render-items.ts lib/transcript/render-items.test.ts components/transcript/TranscriptEntry.tsx components/transcript/TranscriptEntry.test.tsx components/transcript/TranscriptPanel.tsx app/preview/viewer/page.dev.tsx
git commit -m "Break a long speaker card into paragraphs (#217)"
```

---

### Task 3: Check it against the real card, then delete the spike

No test in this repo can see layout, so the last claim is a measurement by hand. The throwaway spike at `app/preview/paragraphs/` already holds the 189 real rows of the 2026-12-29 sitting, including the 598-word constructive, and needs no database.

**Files:** none tracked. This task commits nothing.

- [ ] **Step 1: Point the spike at the shipped rule**

In `app/preview/paragraphs/page.dev.tsx`, make the `'sentence'` branch of `paragraphsOf` call `groupIntoParagraphs` from `@/lib/transcript/paragraphs` with the floor from the `minWords` knob, instead of its own local "break every N sentences" rule. Column B then shows what will ship, on real rows.

- [ ] **Step 2: Read the real card**

Start the dev server, open `http://localhost:3000/preview/paragraphs`, pick segment 1, set **Min paragraph** to 45, and read column B.
Expected: about 10 paragraphs across the 598-word constructive, the shortest near 39 words and the longest near 100, and no one-line paragraph.
If it differs by more than a paragraph or two, stop and report the numbers rather than tuning the floor — the floor is the spec's value and changing it is Chris's call.

- [ ] **Step 3: Keep the numbers for the PR body**

Write down the paragraph count and the shortest and longest paragraph for segment 1, and the same for segment 3 (253 words) and segment 7 (300 words). They go in the PR under what was measured.

- [ ] **Step 4: Delete the spike and stop the server**

```bash
git status --short
rm -rf "app/preview/paragraphs"
git status --short
```
Expected: `app/preview/paragraphs/` appears as untracked in the first listing and is gone from the second, and no tracked file is modified by this step. Then stop the dev server.

---

## Landing

Open the PR against `master` with `superpowers:finishing-a-development-branch`. The body carries the measurements from Task 3, states that #217 v1 uses `ended_at` for nothing and why, and notes that the pause break and #223 both stay open.
