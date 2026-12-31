# Transcript Panel Full Load (#236) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `TranscriptPanel` shows every row of a debate on a reload, instead of the oldest fifty.

**Architecture:** `GET /api/debates/[debateId]/transcript` serves the whole debate when the caller sends no `limit`, matching the moderator review route and the PDF export, which both already query this table with no `LIMIT`. `limit` and `before` keep working for anyone who passes them. The panel then merges that snapshot with whatever broadcast rows arrived while it was in flight, rather than replacing them.

**Tech Stack:** Next.js 16 route handler (`runtime = 'nodejs'`, `pg` via `getPool()`), React 19 client component, Vitest (+ jsdom for the panel).

**Spec:** `docs/superpowers/specs/2026-12-30-transcript-panel-full-load-design.md`

## Global Constraints

- **Read path only.** No migration, no schema change, no change to the broadcast path, the delay line (#151), paragraph rendering (#217) or anything in #223.
- **The route is anonymous by design** — the transcript is a public civic record. The existing debate-existence gate stays exactly as it is; the service-role pool bypasses RLS, so any gate lives in the SQL.
- **`export const runtime = 'nodejs'`** stays on the route: `pg` requires it.
- **The query stays filtered by `debate_id`.** Bounded by the fixed Lincoln-Douglas format; this is not an unfiltered aggregate.
- **`MAX_LIMIT` is 200** and still clamps an explicit `limit`.
- 🔴 **Utterance identity is `(speaker_id, spoken_at)`, never `id`** — a broadcast row's id is the synthetic `speakerId-spokenAt` from `finalEntryToRow`; the database row's is a uuid.
- Branch `transcript-full-load-236`, off `origin/master`. Never `git add -A`; `app/preview/crosstalk/` must never be staged.

## Review Focus

Input classes the spec implies that no task's happy path would exercise. Each has its test added to the task that owns the code.

1. **`limit` that cannot be used** (`limit=0`, `limit=abc`) — must fall back to *all rows*, not to one row and not to a 500. The old `parseInt(...) || DEFAULT_LIMIT` landed these on 50, so there is no prior behaviour to preserve. → Task 1.
2. **`before` sent with no `limit`** — must still filter to rows older than the cursor and return *all* of them, not fifty. → Task 1.
3. **A debate with no transcript rows** — `{ entries: [] }` and a 200, not a 404; the 404 belongs to a missing debate. → Task 1.
4. **The same utterance in both the snapshot and the broadcast** — one line on screen, not two. This is the duplicate the merge key exists to prevent. → Task 2.
5. **A broadcast row that is older than rows already shown** — the merged list stays ordered by `spoken_at`, so a late arrival does not land at the bottom out of order. → Task 2.

---

### Task 1: The route serves the whole debate

**Files:**
- Modify: `app/api/debates/[debateId]/transcript/route.ts`
- Test: `app/api/debates/[debateId]/transcript/route.test.ts` (create — the route has no test today)

**Interfaces:**
- Consumes: `getPool()` from `@/lib/db/pool`; the existing `TranscriptEntryRow` interface, unchanged.
- Produces: `GET(req, { params })` with the same response shape as today, `{ entries: TranscriptEntryRow[] }`. `MAX_LIMIT` stays exported-in-spirit at 200; `DEFAULT_LIMIT` is removed.

- [ ] **Step 1: Write the failing tests**

Mock the pool the way `app/api/debates/[debateId]/notes/export/route.test.ts` does (`vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }))`), with the debate-existence query answered by table name so the fixtures cannot shift onto the wrong statement. Capture the SQL and the parameter array of the `transcript_entries` query.

```ts
describe('GET /api/debates/[debateId]/transcript', () => {
  it('asks for every row when no limit is given', async () => {
    await GET(request(), params());
    expect(transcriptSql()).not.toMatch(/LIMIT/i);
    expect(transcriptParams()).toEqual([DEBATE_ID, null]);
  });

  it('still caps an explicit limit at MAX_LIMIT', async () => {
    await GET(request('?limit=5000'), params());
    expect(transcriptSql()).toMatch(/LIMIT/i);
    expect(transcriptParams()).toEqual([DEBATE_ID, null, 200]);
  });

  it('honours an explicit limit below the cap', async () => {
    await GET(request('?limit=10'), params());
    expect(transcriptParams()).toEqual([DEBATE_ID, null, 10]);
  });

  // Review Focus 1
  it.each(['?limit=0', '?limit=abc', '?limit=-3'])(
    'falls back to every row for an unusable limit (%s)', async (qs) => {
      await GET(request(qs), params());
      expect(transcriptSql()).not.toMatch(/LIMIT/i);
    });

  // Review Focus 2
  it('filters on before and still returns every matching row', async () => {
    await GET(request('?before=2026-12-29T17:13:00.000Z'), params());
    expect(transcriptSql()).not.toMatch(/LIMIT/i);
    expect(transcriptParams()).toEqual([DEBATE_ID, '2026-12-29T17:13:00.000Z']);
  });

  // Review Focus 3
  it('returns an empty list for a debate with no rows', async () => {
    // transcript query answers { rows: [] }
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ entries: [] });
  });

  it('404s for a debate that does not exist', async () => {
    // debates query answers { rows: [] }
    expect((await GET(request(), params())).status).toBe(404);
  });

  it('orders oldest first and keeps the no-store header', async () => {
    const res = await GET(request(), params());
    expect(transcriptSql()).toMatch(/ORDER BY\s+te\.spoken_at ASC/i);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run "app/api/debates/[debateId]/transcript/route.test.ts"`
Expected: FAIL — the no-limit cases see a `LIMIT $3` and a three-element parameter array.

- [ ] **Step 3: Rewrite the limit handling in `route.ts`**

Parse `limit` into `number | null`: `null` when the parameter is absent, unparseable, or less than 1; otherwise `Math.min(MAX_LIMIT, parsed)`. Delete `DEFAULT_LIMIT`. Build the statement so the `LIMIT` clause and its `$3` parameter are both present only when that value is non-null — keep the parameter list honest rather than passing a sentinel. Leave the debate gate, the `before` predicate, the `ORDER BY`, the selected columns and the `Cache-Control` header untouched.

- [ ] **Step 4: Rewrite the route's doc comment**

The header comment currently documents `limit (optional integer, default 50, max 200)`. Say what it does now: no `limit` returns the debate in full; `limit` caps at 200; `before` is unchanged. Add the *reason* an uncapped query is correct here — a reader who finds one wants it in the file: the two siblings (`app/api/moderator/debates/[debateId]/transcript/route.ts`, `app/api/debates/[debateId]/notes/export/route.ts`) already do this, the query is filtered by `debate_id`, and a debate is bounded by the format. Name #236 and the 189-row sitting.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run "app/api/debates/[debateId]/transcript/route.test.ts"`
Expected: PASS, all cases.

- [ ] **Step 6: Commit**

```bash
git add "app/api/debates/[debateId]/transcript/route.ts" "app/api/debates/[debateId]/transcript/route.test.ts"
git commit -m "Serve the whole transcript when no limit is given (#236)"
```

---

### Task 2: The panel merges the snapshot instead of replacing it

**Files:**
- Create: `lib/transcript/merge-entries.ts`
- Create: `lib/transcript/merge-entries.test.ts`
- Modify: `components/transcript/TranscriptPanel.tsx:108-124` (the snapshot `useEffect`)
- Test: `components/transcript/TranscriptPanel.test.tsx` (add cases)

**Interfaces:**
- Consumes: `TranscriptEntryRow` from `@/app/api/debates/[debateId]/transcript/route`; the route from Task 1, which now returns every row.
- Produces: `mergeEntries(existing: TranscriptEntryRow[], incoming: TranscriptEntryRow[]): TranscriptEntryRow[]` — union keyed on `(speaker_id, spoken_at)`, `incoming` winning a collision, sorted ascending by `spoken_at`.

- [ ] **Step 1: Write the failing helper tests**

`lib/transcript/merge-entries.test.ts`, in the style of its neighbours in `lib/transcript/`:

```ts
describe('mergeEntries', () => {
  it('keeps a broadcast row the snapshot does not contain', () => { /* existing [live], incoming [] -> [live] */ });

  // Review Focus 4
  it('does not duplicate an utterance that arrived both ways', () => {
    // existing: the broadcast shape, id `spk-aff-<iso>`, confidence_score null
    // incoming: the DB shape, id 'te-7', same speaker_id and spoken_at
    // -> one entry, id 'te-7'
  });

  it('prefers the database row on a collision', () => { /* ... expect confidence_score from incoming */ });

  // Review Focus 5
  it('orders the result by spoken_at, not by arrival', () => {
    // existing holds a later row; incoming holds an earlier one
  });

  it('returns the snapshot unchanged when nothing has arrived yet', () => { /* existing [] */ });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run lib/transcript/merge-entries.test.ts`
Expected: FAIL — `mergeEntries` is not defined.

- [ ] **Step 3: Implement `mergeEntries` in `lib/transcript/merge-entries.ts`**

Pure, no React, same rationale as its neighbours — put it in the module docblock: this is where a mapping gets got wrong silently. 🔴 Document the key there too: `(speaker_id, spoken_at)` and *why* `id` is wrong, citing `final-entry.ts`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run lib/transcript/merge-entries.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing panel test**

In `components/transcript/TranscriptPanel.test.tsx`. The existing `beforeEach` stubs `fetch` with an immediately-resolved empty snapshot; these cases need a snapshot whose promise the test resolves by hand, so a `final` can be delivered through `sync.onFinal` while the load is still in flight.

```ts
describe('TranscriptPanel snapshot load', () => {
  it('keeps a line that arrived while the snapshot was loading', () => {
    // deferred fetch; mount; sync.onFinal(live line); resolve with a snapshot
    // that does not contain it; expect both the snapshot line and the live line
  });

  it('shows an utterance once when it is in the snapshot and the broadcast', () => {
    // same utterance via sync.onFinal and in the resolved snapshot
    // -> its text appears exactly once in the panel
  });
});
```

- [ ] **Step 6: Run it to verify it fails**

Run: `npx vitest run components/transcript/TranscriptPanel.test.tsx`
Expected: FAIL on the first case — `setEntries(data.entries)` replaces, so the live line is gone.

- [ ] **Step 7: Use `mergeEntries` in the snapshot effect**

In the `.then(data => ...)` of the mount effect, replace `setEntries(data.entries)` with the functional form merging `data.entries` into the previous state. Leave the error path, the `useEffect` dependency array and everything below it alone. Add a short comment naming #236: the response is now the whole debate, so the in-flight window is wider than it was.

- [ ] **Step 8: Run the panel tests to verify they pass**

Run: `npx vitest run components/transcript/TranscriptPanel.test.tsx`
Expected: PASS, including the pre-existing cases — the delay-line and interim-expiry tests must be untouched.

- [ ] **Step 9: Commit**

```bash
git add lib/transcript/merge-entries.ts lib/transcript/merge-entries.test.ts components/transcript/TranscriptPanel.tsx components/transcript/TranscriptPanel.test.tsx
git commit -m "Merge the transcript snapshot instead of replacing it (#236)"
```

---

### Task 3: Whole-suite verification

**Files:** none changed unless something fails.

- [ ] **Step 1: Run the three CI commands**

Run: `npm run lint`, then `npm test`, then `npm run build`.
Expected: all three pass — `.github/workflows/ci.yml` runs exactly these after `npm ci`.

- [ ] **Step 2: Confirm the untracked mockup is still untracked**

Run: `git status --short`
Expected: `?? app/preview/crosstalk/` and nothing else unstaged. It is a throwaway and must never be staged.

- [ ] **Step 3: Push and open the PR**

Base `master`, head `transcript-full-load-236`. The body states the row counts (189, 151, 66, 65), why raising the default was rejected, why the cursor could not have paged backwards as written, and that the merge-key fix is a call made during planning rather than a request.

---

## Notes for the implementer

- **Do not merge PR #235 (#217)**, and do not touch #219, #231 or #223.
- A dev server may already be listening on port 3000 — check before starting another, and remember a reaped background shell can leave a vite orphan still serving.
- `npm test` is the suite CI runs; `npx vitest run <path>` is for the per-task loop.
