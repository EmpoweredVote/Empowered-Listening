# #243 items 1 and 2 — paragraph time marks and jump-to-source

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A quiet time mark on each new paragraph of a long speech, and a click on a rebuttal item's timestamp that scrolls the transcript to the line it quotes and lights it.

**Architecture:** Two pure modules carry the decisions — `paragraph-times.ts` answers which paragraphs show a mark, `reveal.ts` owns the cross-panel event — and the three components that draw or listen stay thin. The jump travels as a window event because the checklist and the transcript are siblings on all four surfaces; that also makes `CockpitShell`'s "unfold the zone" a second subscriber rather than a prop chain.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Tailwind v4, Zustand, Vitest + jsdom, `@dnd-kit`.

**Spec:** `docs/superpowers/specs/2027-01-01-243-transcript-times-jump-and-subnotes-design.md`

**Scope:** Items 1 and 2 only. Item 3 (sub-notes) needs production DDL and is deferred — §7.3 of the spec, and nothing in this plan touches `listening.notes`, the notes API, the store or the PDF.

## Global Constraints

- **TDD.** Every test is watched fail for the right reason before the code exists. A test that passes on first run is a broken test, not a finished task.
- **Green locally before every commit:** `npm test`, `npm run lint`, `npx tsc --noEmit`.
- **The one pre-existing `tsc` error is in the untracked `app/preview/crosstalk/`** (`page.dev.tsx`, TS2322). It is not ours and is not fixed here. `npx tsc --noEmit` is expected to report exactly that one error and nothing else.
- 🔴 **Never `git add -A`.** Name every path in every commit. `app/preview/crosstalk/` is Chris's untracked mockup and must never be staged.
- **Branch:** `243-transcript-times-jump-subnotes`, already cut from `origin/master` at `7ef0dd6`, already carrying the design doc at `1024c71`. Do not re-branch.
- **Reveal colour:** the wash is `bg-amber-400/10`; row text stays `text-slate-100`. 🔴 Never `text-amber-400` on a row — that token is `ROLE_COLORS.negative`.
- **The time-mark gap is 60 seconds**, exported as `PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS` so the sitting can retune it.
- **Highlight duration is 2500ms**, exported as `REVEAL_HIGHLIGHT_MS`.
- **Do not make `lib/transcript/*` import `lib/notes/*`.**
- Vitest component tests follow the existing idiom: `// @vitest-environment jsdom`, `createRoot` + `act`, no Testing Library.
- 🔴 **Do not touch #223, #219, #231 or #242.** #223 is designed but not approved; #242 needs #231 first. None of them is in scope and none is blocked by this work.
- A dev server may already be on port 3000 — check before starting another.
- The repo is public, and a speaker slot id (`?s=<uuid>`) **is the capability to claim that seat**. Nothing carrying one goes into a test fixture, a commit, an issue or a PR. The uuids in these tests are invented row ids, which is safe; a real slot id is not.

## Review Focus

Five cases the spec implies that no task's happy path would reach. Each has its test assigned to the task that owns the code.

1. **A second reveal lands while the first is still lit** — the first timer must not clear the second's highlight early. Task 6.
2. **The panel unmounts with a highlight timer pending** — no state update after unmount. Task 6.
3. **A reveal whose id is in no rendered row** — nothing moves, and follow-live is left exactly as it was, whether on or off. Task 6.
4. **A quoted note with a `source_transcript_entry_id` but a null `debate_time_mmss`** — the jump must still be reachable, and its label must not read "at null". Task 4.
5. **Minutes past 99** — `debate_time_mmss` is `\d{1,3}:\d{2}`, so a long debate produces `100:05`. Task 1.

---

## File structure

| File | Responsibility |
|---|---|
| Create `lib/transcript/paragraph-times.ts` | Which paragraphs show a time mark, and which mark. Pure. |
| Create `lib/transcript/paragraph-times.test.ts` | Task 1's tests. |
| Create `lib/transcript/reveal.ts` | The reveal event: name, payload type, emit, subscribe. Pure apart from `window`. |
| Create `lib/transcript/reveal.test.ts` | Task 3's tests. |
| Create `components/notes/RebuttalChecklist.test.tsx` | Task 4's tests. The component has none today. |
| Modify `components/transcript/TranscriptEntry.tsx` | Draws the marks (Task 2); takes `revealedEntryId` and draws the wash (Task 5). |
| Modify `components/transcript/TranscriptEntry.test.tsx` | Tasks 2 and 5. |
| Modify `components/notes/RebuttalChecklist.tsx` | The `@mm:ss ❝` becomes a jump button (Task 4). |
| Modify `components/transcript/TranscriptPanel.tsx` | Subscribes, unfilters, releases follow-live, scrolls, holds `revealedId` (Task 6). |
| Modify `components/transcript/TranscriptPanel.test.tsx` | Task 6. |
| Modify `components/debate/cockpit/CockpitShell.tsx` | Opens a folded transcript zone on a reveal (Task 7). |
| Modify `components/debate/cockpit/CockpitShell.test.tsx` | Task 7. |

---

### Task 1: The paragraph time-mark rule

**Files:**
- Create: `lib/transcript/paragraph-times.ts`
- Test: `lib/transcript/paragraph-times.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  export const PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS = 60;
  export function paragraphTimeMarks(
    paragraphs: { debateTimeMmss: string }[][],
    headingMmss: string,
    minGapSeconds?: number,
  ): (string | null)[];
  ```
  One entry per paragraph, in order: the `mm:ss` to draw, or `null`.

- [ ] **Step 1: Write the failing tests** in `lib/transcript/paragraph-times.test.ts`, following the style of `lib/transcript/paragraphs.test.ts` (a small `p = (...times) => times.map(t => ({ debateTimeMmss: t }))` helper; build each card as an array of those).

  ```
  it('exports a gap of 60 seconds')
      expect(PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS).toBe(60)

  it('never marks the first paragraph, whose time is the heading')
      paragraphTimeMarks([p('00:05')], '00:05')            → [null]

  it('marks a paragraph a full minute after the heading')
      paragraphTimeMarks([p('00:05'), p('01:05')], '00:05') → [null, '01:05']

  it('does not mark a paragraph under the gap')
      paragraphTimeMarks([p('00:05'), p('00:50')], '00:05') → [null, null]

  it('measures the next gap from the last mark, not from the heading')
      // 00:05 heading; 01:05 marks; 01:50 is 105s from the heading but
      // only 45s from the mark, so it stays quiet; 02:05 marks again.
      paragraphTimeMarks([p('00:05'), p('01:05'), p('01:50'), p('02:05')], '00:05')
          → [null, '01:05', null, '02:05']

  it('reads the gap from the first row of a paragraph')
      paragraphTimeMarks([p('00:05'), p('01:05', '01:30')], '00:05') → [null, '01:05']

  it('handles minutes past 99')            // Review Focus 5
      paragraphTimeMarks([p('99:30'), p('100:35')], '99:30') → [null, '100:35']

  it('marks nothing when every row shares a time')
      paragraphTimeMarks([p('00:05'), p('00:05')], '00:05') → [null, null]

  it('skips an unparseable time without moving the comparison point')
      // 'x' shows nothing and does not become the new baseline, so 01:05
      // is still measured against the 00:05 heading and marks.
      paragraphTimeMarks([p('00:05'), p('x'), p('01:05')], '00:05')
          → [null, null, '01:05']

  it('marks nothing when a time goes backwards')
      paragraphTimeMarks([p('01:05'), p('00:30')], '01:05') → [null, null]

  it('accepts an overridden gap')
      paragraphTimeMarks([p('00:05'), p('00:35')], '00:05', 30) → [null, '00:35']

  it('returns one entry per paragraph')
      // length equality on a 5-paragraph card

  it('returns an empty array for no paragraphs')
  ```

- [ ] **Step 2: Run to verify they fail**

  Run: `npx vitest run lib/transcript/paragraph-times.test.ts`
  Expected: FAIL — cannot resolve `./paragraph-times`.

- [ ] **Step 3: Implement `paragraphTimeMarks` in `lib/transcript/paragraph-times.ts`**

  A single forward pass holding `lastMarkSeconds`, seeded from `headingMmss`. Parse with a local `mmssToSeconds` — four lines, mirroring the private one in `lib/notes/align-notes-to-transcript.ts`; 🔴 do not import it, `lib/transcript` must not depend on `lib/notes`. An unparseable heading seeds `lastMarkSeconds` as "no baseline yet", in which case the first parseable paragraph becomes the baseline silently rather than marking.

  Write the module docstring in the house style: say what it decides, why 60 (Chris's "every minute or so"; paragraphs arrive every 25–60s so a mark on each would be ten on the measured 598-word constructive), and 🔴 that this module reads times while `paragraphs.ts` deliberately does not — the break rule and the label rule are separate and the pause signal belongs to the other one.

- [ ] **Step 4: Run to verify they pass**

  Run: `npx vitest run lib/transcript/paragraph-times.test.ts`
  Expected: PASS, 13 tests.

- [ ] **Step 5: Commit**

  ```bash
  git add lib/transcript/paragraph-times.ts lib/transcript/paragraph-times.test.ts
  git commit -m "A paragraph carries its time when a minute has passed (#243)"
  ```

---

### Task 2: `TranscriptEntry` draws the marks

**Files:**
- Modify: `components/transcript/TranscriptEntry.tsx`
- Test: `components/transcript/TranscriptEntry.test.tsx`

**Interfaces:**
- Consumes: `paragraphTimeMarks`, `PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS` from Task 1.
- Produces: each drawn mark is a `<span data-paragraph-time="mm:ss">`, so tests and Task 5 can find one without matching on text.

- [ ] **Step 1: Write the failing tests** in the existing `components/transcript/TranscriptEntry.test.tsx`, reusing its `renderCard(paragraphs, headingTime)` helper and its `attrs()` reader.

  ```
  it('draws no mark on the first paragraph')
      // renderCard with one paragraph at the heading time
      expect(attrs(el, 'data-paragraph-time')).toEqual([])

  it('draws a mark on a paragraph a minute later')
      expect(attrs(el, 'data-paragraph-time')).toEqual(['01:05'])
      expect(el.textContent).toContain('01:05')

  it('keeps the mark out of every transcript-entry span')   // the #101/#133 guard
      // for each [data-transcript-entry-id] node:
      //   expect(node.querySelector('[data-paragraph-time]')).toBeNull()
      // and the mark's own closest('[data-transcript-entry-id]') is null

  it('makes the mark unselectable')
      expect(markEl.className).toContain('select-none')
  ```

- [ ] **Step 2: Run to verify they fail**

  Run: `npx vitest run components/transcript/TranscriptEntry.test.tsx`
  Expected: FAIL — `data-paragraph-time` nodes not found.

- [ ] **Step 3: Implement in `TranscriptEntry`**

  Call `paragraphTimeMarks(entry.paragraphs, entry.debateTimeMmss)` once per render, above the map. Inside each `<p>`, when the mark is non-null, render it as the first child, before the row spans and outside all of them:

  ```tsx
  <span data-paragraph-time={mark} className="mr-1.5 select-none font-mono text-xs text-slate-500">
    {mark}
  </span>
  ```

  Extend the component docstring: the mark's tone, and 🔴 why it is `select-none` — a selection starting on it resolves both `closest('[data-transcript-entry-id]')` and `closest('[data-transcript-entry-time]')` to null in `TranscriptSelectionPopup`, filing the note with no anchor and no time, which is #101 and #133 again.

- [ ] **Step 4: Run to verify they pass**

  Run: `npx vitest run components/transcript/TranscriptEntry.test.tsx`
  Expected: PASS, including every pre-existing case in the file.

- [ ] **Step 5: Commit**

  ```bash
  git add components/transcript/TranscriptEntry.tsx components/transcript/TranscriptEntry.test.tsx
  git commit -m "Draw the paragraph time, quietly and unselectably (#243)"
  ```

---

### Task 3: The reveal event

**Files:**
- Create: `lib/transcript/reveal.ts`
- Test: `lib/transcript/reveal.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```ts
  export const TRANSCRIPT_REVEAL_EVENT = 'transcript:reveal';
  export const REVEAL_HIGHLIGHT_MS = 2500;
  export interface TranscriptRevealDetail { entryId: string }
  export function requestTranscriptReveal(entryId: string): void;
  export function onTranscriptReveal(fn: (d: TranscriptRevealDetail) => void): () => void;
  ```
  `onTranscriptReveal` returns its own unsubscribe. Tasks 6 and 7 both subscribe.

- [ ] **Step 1: Write the failing tests** in `lib/transcript/reveal.test.ts` (`// @vitest-environment jsdom`).

  ```
  it('delivers an emitted id to a subscriber')
  it('delivers to every subscriber')                    // two listeners, both called
  it('stops delivering after unsubscribe')
  it('refuses a non-uuid and emits nothing')
      requestTranscriptReveal('speaker-aff-2026-12-31T19:00:00.000Z')  → listener not called
  it('refuses an empty string')
  it('accepts an uppercase uuid')                       // UUID_RE in TranscriptEntry is /i
  ```

- [ ] **Step 2: Run to verify they fail**

  Run: `npx vitest run lib/transcript/reveal.test.ts`
  Expected: FAIL — cannot resolve `./reveal`.

- [ ] **Step 3: Implement in `lib/transcript/reveal.ts`**

  `CustomEvent` on `window`, matching the `notes:focus-input` idiom already in `NotesPanel`. Guard both ends against `typeof window === 'undefined'`, because every page in this app renders per request (audit F6-03) and these modules are imported server-side. Reuse the same uuid shape as `TranscriptEntry`'s `UUID_RE`.

  Docstring: 🔴 why the uuid gate exists — a broadcast row carries a synthetic `${speakerId}-${spokenAt}` id, which is neither a row anyone can link to nor a safe attribute-selector value.

- [ ] **Step 4: Run to verify they pass**

  Run: `npx vitest run lib/transcript/reveal.test.ts`
  Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

  ```bash
  git add lib/transcript/reveal.ts lib/transcript/reveal.test.ts
  git commit -m "One typed way to ask the transcript to reveal a line (#243)"
  ```

---

### Task 4: The rebuttal item's timestamp becomes the jump

**Files:**
- Modify: `components/notes/RebuttalChecklist.tsx` (`RebuttalItemBody`)
- Create: `components/notes/RebuttalChecklist.test.tsx`

**Interfaces:**
- Consumes: `requestTranscriptReveal` from Task 3.
- Produces: nothing other tasks read.

- [ ] **Step 1: Write the failing tests** in a new `components/notes/RebuttalChecklist.test.tsx`. Seed `useNotesStore.setState({ notes: [...], checkedIds: {} })` directly and render `<RebuttalChecklist debateId="d" token="t" />`; reset the store in `afterEach`. Stub `fetch` so no drag/demote path makes a request.

  ```
  it('renders the time as plain text when the note quotes nothing')
      // source_transcript_entry_id: null, debate_time_mmss: '02:05'
      expect(container.querySelector('button[data-jump-to-entry]')).toBeNull()
      expect(container.textContent).toContain('02:05')

  it('renders the time as a button when the note quotes a line')
      expect(btn.getAttribute('aria-label')).toBe('Jump to the transcript at 02:05')

  it('labels the button without a time when the note has none')   // Review Focus 4
      // source_transcript_entry_id set, debate_time_mmss: null
      expect(btn.getAttribute('aria-label')).toBe('Jump to the quoted line')

  it('emits a reveal for the quoted entry when clicked')
      // subscribe with onTranscriptReveal, click, assert detail.entryId
  ```

- [ ] **Step 2: Run to verify they fail**

  Run: `npx vitest run components/notes/RebuttalChecklist.test.tsx`
  Expected: FAIL — no `button[data-jump-to-entry]`.

- [ ] **Step 3: Implement in `RebuttalItemBody`**

  When `note.source_transcript_entry_id` is non-null, wrap the existing `@mm:ss` span and the `❝` glyph in one `<button type="button" data-jump-to-entry={id}>` that calls `requestTranscriptReveal(id)`. Keep the existing faded styling on the time and the amber on the glyph; add a hover affordance. When it is null, the markup is exactly what it is today.

  `aria-label`: `` `Jump to the transcript at ${note.debate_time_mmss}` `` when there is a time, `'Jump to the quoted line'` when there is not.

  🔴 Leave `RebuttalItemBody`'s `dragging` branch alone: the same component renders inside `DragOverlay`, and a button in the drag preview is inert but harmless. Drag is bound to the `⠿` handle only and `PointerSensor` has a 4px activation constraint, so the new button does not fight the sort.

- [ ] **Step 4: Run to verify they pass**

  Run: `npx vitest run components/notes/RebuttalChecklist.test.tsx`
  Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

  ```bash
  git add components/notes/RebuttalChecklist.tsx components/notes/RebuttalChecklist.test.tsx
  git commit -m "A rebuttal's timestamp is the way back to the line (#243)"
  ```

---

### Task 5: `TranscriptEntry` lights the revealed row

**Files:**
- Modify: `components/transcript/TranscriptEntry.tsx`
- Test: `components/transcript/TranscriptEntry.test.tsx`

**Interfaces:**
- Consumes: nothing new.
- Produces: `TranscriptEntry` gains an optional prop `revealedEntryId?: string | null`. Task 6 passes it.

- [ ] **Step 1: Write the failing tests.** Extend `renderCard` with an optional third argument for `revealedEntryId`.

  ```
  it('washes the revealed row in gold')
      expect(rowEl(ROW_2).className).toContain('bg-amber-400/10')

  it('leaves every other row alone')
      expect(rowEl(ROW_1).className).not.toContain('bg-amber-400')

  it('keeps the revealed row neutral text')       // the ROLE_COLORS.negative clash
      expect(rowEl(ROW_2).className).not.toContain('text-amber-400')

  it('washes nothing when no row is revealed')
  ```

- [ ] **Step 2: Run to verify they fail**

  Run: `npx vitest run components/transcript/TranscriptEntry.test.tsx`
  Expected: FAIL — no `bg-amber-400/10` on the row.

- [ ] **Step 3: Implement in `TranscriptEntry`**

  Add the optional prop; on each row span, append `bg-amber-400/10 rounded-sm transition-colors` when `part.id === revealedEntryId`. Body text stays `text-slate-100` from the `<p>`.

  Comment it: a wash and not a ring, because a row is an inline span and a ring on a span wrapping three lines draws three boxes; and 🔴 gold on the background only — `text-amber-400` is `ROLE_COLORS.negative` in this very file, so amber body text inside an Affirmative card would read as the wrong speaker.

- [ ] **Step 4: Run to verify they pass**

  Run: `npx vitest run components/transcript/TranscriptEntry.test.tsx`
  Expected: PASS.

- [ ] **Step 5: Commit**

  ```bash
  git add components/transcript/TranscriptEntry.tsx components/transcript/TranscriptEntry.test.tsx
  git commit -m "Light the row a rebuttal points at (#243)"
  ```

---

### Task 6: `TranscriptPanel` answers a reveal

**Files:**
- Modify: `components/transcript/TranscriptPanel.tsx`
- Test: `components/transcript/TranscriptPanel.test.tsx`

**Interfaces:**
- Consumes: `onTranscriptReveal`, `REVEAL_HIGHLIGHT_MS` (Task 3); `revealedEntryId` on `TranscriptEntry` (Task 5).
- Produces: nothing other tasks read.

- [ ] **Step 1: Write the failing tests** in `components/transcript/TranscriptPanel.test.tsx`, in a new `describe('TranscriptPanel reveal')`. Use the file's existing `deferSnapshot()` / `dbRow()` helpers to get rows carrying real uuids — `sendFinal` produces synthetic ids and no `data-transcript-entry-id`, so it cannot be the fixture here. jsdom has no `scrollIntoView`: stub it in `beforeEach` with `vi.spyOn(Element.prototype, 'scrollIntoView')` (or assign a `vi.fn()` where the spy finds nothing to replace).

  ```
  it('scrolls the quoted row into view')
      // snapshot with a uuid row; requestTranscriptReveal(id); flush
      expect(scrollIntoView).toHaveBeenCalled()

  it('washes the quoted row')
      expect(container.querySelector(`[data-transcript-entry-id="${ID}"]`).className)
          .toContain('bg-amber-400/10')

  it('releases follow-live so the next line does not drag the reader away')
      // after the reveal, the "Back to live ↓" button is on screen
      expect(container.textContent).toContain('Back to live')

  it('clears the wash after REVEAL_HIGHLIGHT_MS')
      advance(REVEAL_HIGHLIGHT_MS + 50) → className no longer contains bg-amber-400/10

  it('keeps the second of two reveals lit')                    // Review Focus 1
      // reveal A; advance(REVEAL_HIGHLIGHT_MS - 500); reveal B;
      // advance(600) — past A's original deadline — B is still washed

  it('turns the moderator back on to reach a moderator line')
      // snapshot holds one moderator row and one speaker row; click
      // "Hide moderator"; reveal the moderator row's id;
      // expect its text back on screen and the row washed

  it('does nothing for an id that is in no row')               // Review Focus 3
      // a uuid not in the snapshot
      expect(scrollIntoView).not.toHaveBeenCalled()
      expect(container.textContent).not.toContain('Back to live')

  it('does not update state after unmount')                    // Review Focus 2
      // reveal, unmount, advance past REVEAL_HIGHLIGHT_MS;
      // assert console.error was not called (spy it)
  ```

- [ ] **Step 2: Run to verify they fail**

  Run: `npx vitest run components/transcript/TranscriptPanel.test.tsx`
  Expected: FAIL — `scrollIntoView` never called.

- [ ] **Step 3: Implement in `TranscriptPanel`**

  Add `const [revealedId, setRevealedId] = useState<string | null>(null)` and `const [pendingReveal, setPendingReveal] = useState<string | null>(null)`.

  Subscribe in an effect with `onTranscriptReveal`. The handler, in order:

  1. `entries.find(e => e.id === detail.entryId)`. Not found → return, touching nothing. 🔴 Including follow-live: a jump that drops the reader out of live and moves nothing is worse than one that does nothing.
  2. If that entry's speaker is the moderator and `showModerator` is false, `setShowModerator(true)`.
  3. `isFollowingLiveRef.current = false; setIsFollowingLive(false)`.
  4. `setPendingReveal(id)`.

  Resolve the scroll in a `useLayoutEffect` keyed on `pendingReveal`, not in the handler — step 2 may have just unhidden the moderator and the row does not exist until React re-renders. The effect queries `scrollRef.current`, calls `scrollIntoView({ block: 'center', behavior: 'smooth' })`, sets `revealedId`, clears `pendingReveal`.

  A separate effect keyed on `revealedId` owns the fade: one `setTimeout` of `REVEAL_HIGHLIGHT_MS`, cleared in its own cleanup — which is what both re-arms it for a second reveal and cancels it on unmount.

  Pass `revealedEntryId={revealedId}` to `TranscriptEntry`.

  Comment the ordering rule and the "do nothing, change nothing" rule as 🔴, and record that the observer delay needs no handling here: the checklist is speaker-only and the snapshot is not delayed, so a persisted row is always present (spec §7.2).

- [ ] **Step 4: Run to verify they pass**

  Run: `npx vitest run components/transcript/TranscriptPanel.test.tsx`
  Expected: PASS, including every pre-existing case.

- [ ] **Step 5: Commit**

  ```bash
  git add components/transcript/TranscriptPanel.tsx components/transcript/TranscriptPanel.test.tsx
  git commit -m "The transcript answers a reveal, and stays where it lands (#243)"
  ```

---

### Task 7: A folded cockpit zone opens itself

**Files:**
- Modify: `components/debate/cockpit/CockpitShell.tsx`
- Test: `components/debate/cockpit/CockpitShell.test.tsx`

**Interfaces:**
- Consumes: `onTranscriptReveal` (Task 3); the existing `setZoneOpen(name, open)` callback in `CockpitShell`.
- Produces: nothing.

- [ ] **Step 1: Write the failing test** in `components/debate/cockpit/CockpitShell.test.tsx`, reusing the file's `seedSegment` harness. Panels default to open, so fold first by clicking the zone's chevron (`aria-label="Collapse Transcript"`).

  ```
  it('opens a folded transcript zone when a line is revealed')
      // fold via the chevron; assert the zone's data-collapsed is 'true';
      // act(() => requestTranscriptReveal(SOME_UUID));
      // assert data-collapsed is 'false'

  it('leaves an open transcript zone open')
  ```

- [ ] **Step 2: Run to verify it fails**

  Run: `npx vitest run components/debate/cockpit/CockpitShell.test.tsx`
  Expected: FAIL — `data-collapsed` stays `'true'`.

- [ ] **Step 3: Implement in `CockpitShell`**

  One effect: `useEffect(() => onTranscriptReveal(() => setZoneOpen('transcript', true)), [setZoneOpen])`. `setZoneOpen` is already a `useCallback`.

  🔴 Comment why this exists: a folded zone is *mounted, clipped and `inert`* (`h-0 w-0 overflow-hidden opacity-0`), so `querySelector` and `scrollIntoView` both succeed against a zero-size box and the speaker sees nothing change — on the main debater surface. This is the payoff of the window event: a second consumer is a subscription, not a prop chain.

  Note the reveal fires unconditionally here, including for an id the panel will not find. Opening the zone in that case is the right failure: the speaker asked to see the transcript.

- [ ] **Step 4: Run to verify they pass**

  Run: `npx vitest run components/debate/cockpit/CockpitShell.test.tsx`
  Expected: PASS, including every pre-existing case.

- [ ] **Step 5: Commit**

  ```bash
  git add components/debate/cockpit/CockpitShell.tsx components/debate/cockpit/CockpitShell.test.tsx
  git commit -m "Unfold the transcript when it is asked to show a line (#243)"
  ```

---

### Task 8: Whole-suite green, then the PR

**Files:** none changed unless something is red.

- [ ] **Step 1: Full suite**

  Run: `npm test`
  Expected: PASS. 🔴 A red run on Windows is real — the CRLF problem in the SQL-text tests was fixed in #201.

- [ ] **Step 2: Lint**

  Run: `npm run lint`
  Expected: clean.

- [ ] **Step 3: Types**

  Run: `npx tsc --noEmit`
  Expected: exactly one error, `app/preview/crosstalk/page.dev.tsx` TS2322, pre-existing and untracked. Any other error is ours.

- [ ] **Step 4: Build**

  Run: `npm run build`
  Expected: success. This is the fourth thing CI runs and the one most likely to catch a client/server import mistake in `reveal.ts`.

- [ ] **Step 5: Push and open the PR**

  ```bash
  git push -u origin 243-transcript-times-jump-subnotes
  ```

  PR body: the three behaviours, the calls made in the design doc, and that item 3 of #243 is deferred because it needs production DDL. Long body, per repo convention. Close with the attribution line.

- [ ] **Step 6: Verify CI the long way**

  🔴 `gh pr view --json statusCheckRollup` lies. Take `headRefOid`, find the run whose `headSha` matches, poll `gh run view <id>` until `completed`, then read the **per-step** conclusions — a skipped job is not a passing one. `master` is `strict: true`, so if it moved: *Update branch*, wait for a fresh green run on the new head, then merge.

---

## Self-review

**Spec coverage.** §7.1 → Tasks 1, 2. §7.2 emitter → Task 4; listener, ordering, moderator unfilter, not-found → Task 6; highlight → Task 5; folded zone → Task 7. §7.3 is out of scope by instruction and has no task. §8's builder-choice items are left open in Task 1 step 3 (`mmssToSeconds` duplicated, with the reason) and Task 5 step 3 (tint). §9's test table maps onto Tasks 1–7; its sub-note rows are deferred with item 3.

**Review Focus.** All five have a named test: 1 and 2 and 3 in Task 6, 4 in Task 4, 5 in Task 1.

**Type consistency.** `paragraphTimeMarks` / `PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS` (Task 1) are consumed under those names in Task 2. `requestTranscriptReveal` / `onTranscriptReveal` / `REVEAL_HIGHLIGHT_MS` / `TRANSCRIPT_REVEAL_EVENT` (Task 3) are consumed under those names in Tasks 4, 6, 7. `revealedEntryId` is the prop name in both Task 5 and Task 6. `data-paragraph-time` and `data-jump-to-entry` are each written once and read once.

**Ordering.** Tasks 1–2 and 3–7 are independent chains; 4, 5, 6 and 7 all depend on 3, and 6 depends on 5 for the prop. Task 2 must land before Task 5 — both edit `TranscriptEntry` and its test file.
