# Utterance End Column (#217 / #223) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record when each transcript utterance ended, so #217 can break a paragraph on silence and #223 can show crosstalk overlap.

**Architecture:** A nullable `ended_at timestamptz` on `listening.transcript_entries`, derived in the live transcription path as `spoken_at + (last word's end - first word's start)` from Deepgram's stream-relative word offsets. The offsets ride on each `FinalChunk` and are reduced at `UtteranceBuffer.flush`; a missing, non-finite or negative measurement becomes NULL rather than an error, because `writeUtterance` swallows insert failures and a lost row is permanent. Renderers are out of scope.

**Tech Stack:** TypeScript, Next.js 16 route handlers, `pg` via `getPool()`, Vitest, Supabase (production instance `kxsdzaojfaibhuzmclfq`).

**Spec:** `docs/superpowers/specs/2026-12-29-utterance-end-column-design.md`

## Global Constraints

- Branch from `origin/master`: `git fetch origin && git switch -c utterance-end-column origin/master`. The default branch is `master`; there is no `main`.
- **Work lands by PR. Do not merge — Chris merges.**
- Every string literal in the migration SQL is ASCII (`\x20-\x7E`). Applying through the Supabase API transliterates non-ASCII.
- The migration's version is whatever the apply stamps; the filename follows it. Staged at `.superpowers/sdd/2026-12-29-utterance-end-column/add_transcript_ended_at.sql` until then.
- Nothing is claimed in `steward.migration_slots` — that allocator serves EV-Accounts integer slots, not Listening timestamps.
- `mcp__supabase-local` is **production**. Only Task 5 writes to it, and only on Chris's go-ahead.
- `spoken_at` and `debate_time_mmss` are not touched by any task.
- Do not change where a row ends: `UtteranceEnd` stays the boundary, `MAX_UTTERANCE_MS` stays 15s.

## Review Focus

Input classes the spec implies but that no task's happy path exercises. Each has a test, in the task named.

1. **`words` present but an empty array** — a real Deepgram shape for a silent commit. Must fall back to the message's own `start`/`duration`, not index `[-1]` and produce `undefined`. *(Task 1)*
2. **Offsets that run backwards** — last chunk's `end` below first chunk's `start`, which a socket swap mid-buffer or a malformed message could produce. Must yield NULL, never an `ended_at` before `spoken_at`. *(Task 2)*
3. **A mixed buffer** — some chunks carry offsets and the first or last does not. Must yield NULL rather than measuring from whichever chunk happened to have one. *(Task 2)*
4. **Non-finite offsets** — `NaN` or `Infinity` off a malformed message. Must yield NULL, not an `Invalid Date` in the insert. *(Tasks 1 and 2)*
5. **A zero-length utterance** — one chunk whose first word start equals its last word end. `ended_at` equals `spoken_at`, which the CHECK permits; it must not collapse to NULL. *(Task 2)*

---

### Task 1: Read Deepgram's word offsets off one `Results` message

**Files:**
- Create: `lib/transcription/word-timings.ts`
- Test: `lib/transcription/word-timings.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `interface WordTimings { startSec: number | null; endSec: number | null }` and `export function wordTimingsOf(message: unknown): WordTimings`.

This is the probe's `committedEndOf` shape, restored and widened to both ends. See `8b8b5ad:lib/transcription/utterance-ordering.ts` for the original and its reasoning. Offsets are stream-relative seconds and reset on every socket; nothing here knows or cares, because an utterance never spans a socket.

- [ ] **Step 1: Write the failing tests**

```ts
describe('wordTimingsOf', () => {
  it('reads the first word start and the last word end', () => {
    expect(wordTimingsOf(results([{ start: 1.2, end: 1.5 }, { start: 1.6, end: 2.4 }])))
      .toEqual({ startSec: 1.2, endSec: 2.4 });
  });

  // The last word is the honest commit point: a final's window can run past
  // its own last word, so start+duration would count silence as speech.
  it('prefers the last word end over the message window', () => {
    const msg = { start: 1.0, duration: 3.0, channel: { alternatives: [{ words: [{ start: 1.2, end: 2.4 }] }] } };
    expect(wordTimingsOf(msg).endSec).toBe(2.4);
  });

  it('falls back to the message window when there are no words', () => {
    expect(wordTimingsOf({ start: 1.0, duration: 3.0, channel: { alternatives: [{ words: [] }] } }))
      .toEqual({ startSec: 1.0, endSec: 4.0 });
  });

  it('falls back when the alternative carries no words key at all', () => {
    expect(wordTimingsOf({ start: 2.0, duration: 0.5, channel: { alternatives: [{}] } }))
      .toEqual({ startSec: 2.0, endSec: 2.5 });
  });

  it('reports nulls when neither words nor a window are present', () => {
    expect(wordTimingsOf({ type: 'Results' })).toEqual({ startSec: null, endSec: null });
  });

  it('rejects non-finite offsets', () => {
    expect(wordTimingsOf(results([{ start: NaN, end: Infinity }])))
      .toEqual({ startSec: null, endSec: null });
  });

  it('rejects a non-numeric offset without throwing', () => {
    expect(wordTimingsOf(results([{ start: '1.2' as never, end: null as never }])))
      .toEqual({ startSec: null, endSec: null });
  });
});
```

`results(words)` is a local helper returning `{ type: 'Results', is_final: true, channel: { alternatives: [{ words }] } }`.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run lib/transcription/word-timings.test.ts`
Expected: FAIL — `wordTimingsOf` is not exported.

- [ ] **Step 3: Implement `wordTimingsOf(message: unknown): WordTimings` in `lib/transcription/word-timings.ts`**

Narrow `message` through an inline shape the way `committedEndOf` did, rather than a type assertion that trusts it. Each end resolves independently: a message may give a usable start and no usable end.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx vitest run lib/transcription/word-timings.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add lib/transcription/word-timings.ts lib/transcription/word-timings.test.ts
git commit -m "Read Deepgram word offsets off a Results message (#217, #223)"
```

---

### Task 2: Carry the offsets through the buffer and measure the utterance

**Files:**
- Modify: `lib/transcription/utterance-buffer.ts`
- Test: `lib/transcription/utterance-buffer.test.ts`

**Interfaces:**
- Consumes: Task 1's `WordTimings` field names (`startSec`, `endSec`).
- Produces: `FinalChunk` gains `startSec: number | null` and `endSec: number | null`, both required properties. `Utterance` gains `endedAt: Date | null`.

Required-and-nullable, not optional: the connection is the only producer, and the compiler should refuse a call site that forgets. The existing test helper gains two `null` defaults, which leaves every current test exercising the unmeasured path — keep it that way rather than retrofitting offsets onto them.

The measurement runs over the chunks that **survived `CONFIDENCE_FLOOR`**, the same chunks `startedAt` and `text` already come from.

- [ ] **Step 1: Write the failing tests**

Add two `null` defaults to the existing `chunk()` helper, then:

```ts
describe('utterance end', () => {
  it('measures the end from the word offsets, not the clock', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('since', 0, { startSec: 10.0, endSec: 10.4 }));
    buffer.add(chunk('you are home', 900, { startSec: 10.5, endSec: 12.5 }));
    const u = buffer.flush()!;
    // startedAt is the first chunk's arrival; the span is 2.5s of audio.
    expect(u.endedAt!.getTime() - u.startedAt.getTime()).toBe(2500);
  });

  it('leaves the end unmeasured when no chunk carried offsets', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('no timings', 0));
    expect(buffer.flush()!.endedAt).toBeNull();
  });

  it('leaves the end unmeasured when the first chunk has no start', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('a', 0, { startSec: null, endSec: 1.0 }));
    buffer.add(chunk('b', 500, { startSec: 1.1, endSec: 2.0 }));
    expect(buffer.flush()!.endedAt).toBeNull();
  });

  it('leaves the end unmeasured when the last chunk has no end', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('a', 0, { startSec: 1.0, endSec: 1.4 }));
    buffer.add(chunk('b', 500, { startSec: 1.5, endSec: null }));
    expect(buffer.flush()!.endedAt).toBeNull();
  });

  it('refuses a span that runs backwards rather than preceding spoken_at', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('a', 0, { startSec: 9.0, endSec: 9.5 }));
    buffer.add(chunk('b', 500, { startSec: 0.1, endSec: 0.4 }));
    expect(buffer.flush()!.endedAt).toBeNull();
  });

  it('refuses a non-finite span', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('a', 0, { startSec: 1.0, endSec: Infinity }));
    expect(buffer.flush()!.endedAt).toBeNull();
  });

  it('keeps a zero-length span rather than discarding it', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('mm', 0, { startSec: 4.2, endSec: 4.2 }));
    const u = buffer.flush()!;
    expect(u.endedAt!.getTime()).toBe(u.startedAt.getTime());
  });

  it('measures across the surviving chunks, ignoring ones below the floor', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('hiss', 0, { confidence: 0.01, startSec: 0.0, endSec: 0.2 }));
    buffer.add(chunk('real words', 300, { startSec: 1.0, endSec: 3.0 }));
    const u = buffer.flush()!;
    expect(u.endedAt!.getTime() - u.startedAt.getTime()).toBe(2000);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run lib/transcription/utterance-buffer.test.ts`
Expected: FAIL — `endedAt` does not exist on `Utterance`. Every pre-existing test in the file must still pass.

- [ ] **Step 3: Add the fields and the measurement**

`FinalChunk` and `Utterance` gain the properties above. `flush()` computes the span from the first surviving chunk's `startSec` and the last surviving chunk's `endSec`, and returns `endedAt: null` unless both are finite numbers and the span is `>= 0`. Round the span to whole milliseconds before adding it to `startedAt`.

Extend the `Utterance.startedAt` docblock with a sibling paragraph for `endedAt`: what it is derived from, that NULL means unmeasured, and that it exists for #217's silence gap and #223's overlap.

- [ ] **Step 4: Run the whole file and confirm it passes**

Run: `npx vitest run lib/transcription/utterance-buffer.test.ts`
Expected: PASS — the 8 new tests plus all pre-existing ones.

- [ ] **Step 5: Commit**

```bash
git add lib/transcription/utterance-buffer.ts lib/transcription/utterance-buffer.test.ts
git commit -m "Measure an utterance's span from its word offsets (#217, #223)"
```

---

### Task 3: The migration, staged, with its text pinned

**Files:**
- Create: `.superpowers/sdd/2026-12-29-utterance-end-column/add_transcript_ended_at.sql`
- Test: `lib/transcription/ended-at-sql.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: column `listening.transcript_entries.ended_at timestamptz NULL`; constraint `transcript_entries_ended_at_not_before_spoken_at`.

The test reads the SQL from two locations, preferring `supabase/migrations/` and falling back to staging, exactly as `lib/debate/banking-sql.test.ts` does — so nothing in it needs editing when Task 5 moves the file. Copy that file's `SOURCES` / `existsSync` structure and its ASCII test wholesale, including `stripComments` (prose apostrophes would otherwise open a literal that runs to the next one).

- [ ] **Step 1: Write the failing tests**

```ts
// Anchored on the column, not on the whole file: the comment prose is free to
// contain the words "not null" and "default", and a bare /NOT NULL/ would also
// match the ADD COLUMN IF NOT EXISTS on the line above.
it('adds a nullable ended_at and nothing else to the table', () => {
  expect(SQL).toMatch(/ADD COLUMN IF NOT EXISTS ended_at\s+timestamptz/i);
  expect(SQL).not.toMatch(/ended_at\s+timestamptz[^;]*\bNOT\s+NULL\b/i);
  expect(SQL).not.toMatch(/ended_at\s+timestamptz[^;]*\bDEFAULT\b/i);
  // 471 rows across four sittings, and both readers walk an ordered list.
  expect(SQL).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i);
});

// A row that fails to insert is gone from the record: writeUtterance swallows
// its error. The check must permit the unmeasured case, which is every
// historical row and every future row Deepgram gave no offsets for.
it('permits a NULL end and refuses one before spoken_at', () => {
  expect(SQL).toMatch(/CHECK\s*\(\s*ended_at IS NULL OR ended_at >= spoken_at\s*\)/i);
  expect(SQL).toMatch(/transcript_entries_ended_at_not_before_spoken_at/);
});

it('documents the column', () => {
  expect(SQL).toMatch(/COMMENT ON COLUMN listening\.transcript_entries\.ended_at/i);
});

it('keeps every string literal ASCII, so an apply cannot rewrite it', () => {
  const literals = stripComments(SQL).match(/'(?:[^']|'')*'/g) ?? [];
  expect(literals.filter((l) => /[^\x20-\x7E]/.test(l))).toEqual([]);
});

// Realtime already carries the column: the table is REPLICA IDENTITY FULL and
// already in the publication (20260423000000). Re-adding it would error.
it('does not touch the publication or the replica identity', () => {
  expect(SQL).not.toMatch(/ALTER PUBLICATION|REPLICA IDENTITY/i);
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run lib/transcription/ended-at-sql.test.ts`
Expected: FAIL — no SQL source found in either location.

- [ ] **Step 3: Write the migration**

`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, then `ADD CONSTRAINT` under a `DO $$ ... IF NOT EXISTS ... $$` guard so a re-run is a no-op (a migration whose version is missing from `schema_migrations` is re-run, and a bare `ADD CONSTRAINT` aborts the push on `42710`). Then `COMMENT ON COLUMN`. The comment says the value is `spoken_at` plus the utterance's measured audio span, and that NULL means unmeasured — ASCII only, no em-dash, no arrow.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx vitest run lib/transcription/ended-at-sql.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add .superpowers/sdd/2026-12-29-utterance-end-column/add_transcript_ended_at.sql lib/transcription/ended-at-sql.test.ts
git commit -m "Stage the ended_at migration and pin its text (#217, #223)"
```

---

### Task 4: Fill the column, and make it reachable

**Files:**
- Modify: `lib/transcription/deepgram-connection.ts`
- Modify: `app/api/debates/[debateId]/transcript/route.ts`
- Modify: `app/api/moderator/debates/[debateId]/transcript/route.ts`
- Test: `lib/transcription/deepgram-connection.test.ts`

**Interfaces:**
- Consumes: Task 1's `wordTimingsOf`, Task 2's `FinalChunk.startSec` / `.endSec` and `Utterance.endedAt`, Task 3's column name.
- Produces: `ended_at` as the insert's **$7, appended last**, so the existing `params[4]` assertions for `text` keep their index. The `final` broadcast payload gains `endedAt: string | null` (ISO). `TranscriptEntryRow` gains `ended_at: string | null`.

- [ ] **Step 1: Write the failing tests**

In `deepgram-connection.test.ts`. The existing `connectionHolding` helper builds `Results` messages with no `words`; give it an optional per-chunk timings argument so measured and unmeasured chunks can both be produced, leaving its current call sites unmeasured.

```ts
it('writes the measured end on the row', async () => {
  const { utteranceEnd } = await connectionHolding(
    { text: 'the other screen', words: [{ start: 5.0, end: 5.8 }] },
    { text: 'you are showing', words: [{ start: 5.9, end: 7.0 }] },
  );
  await utteranceEnd();

  const [, params] = query.mock.calls[0] as [string, unknown[]];
  const spokenAt = params[2] as Date, endedAt = params[6] as Date;
  expect(endedAt.getTime() - spokenAt.getTime()).toBe(2000);
});

it('writes a null end when Deepgram gave no offsets', async () => {
  const { utteranceEnd } = await connectionHolding({ text: 'no timings' });
  await utteranceEnd();
  const [, params] = query.mock.calls[0] as [string, unknown[]];
  expect(params[6]).toBeNull();
});

it('broadcasts the end alongside the text', async () => {
  const { utteranceEnd } = await connectionHolding({ text: 'hello', words: [{ start: 1.0, end: 2.0 }] });
  await utteranceEnd();

  const final = vi.mocked(sendBroadcast).mock.calls
    .flatMap(([msgs]) => msgs).find((m) => m.event === 'final')!;
  expect(typeof (final.payload as { endedAt: unknown }).endedAt).toBe('string');
});

it('broadcasts a null end rather than omitting it', async () => {
  const { utteranceEnd } = await connectionHolding({ text: 'hello' });
  await utteranceEnd();
  const final = vi.mocked(sendBroadcast).mock.calls
    .flatMap(([msgs]) => msgs).find((m) => m.event === 'final')!;
  expect((final.payload as { endedAt: unknown }).endedAt).toBeNull();
});
```

`sendBroadcast` is currently mocked inline; import it from `@/lib/supabase/broadcast` and read it through `vi.mocked`.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run lib/transcription/deepgram-connection.test.ts`
Expected: FAIL — `params[6]` is `undefined` and the payload has no `endedAt`. Every pre-existing test in the file must still pass.

- [ ] **Step 3: Wire the connection**

In the `is_final` branch, call `wordTimingsOf(data)` and spread its `startSec`/`endSec` onto the `FinalChunk`. `writeUtterance` takes `endedAt` off the utterance, appends `ended_at` as the insert's last column and `$7` as its last parameter, and passes it to `broadcastFinal`, which adds `endedAt: endedAt?.toISOString() ?? null` to the payload.

- [ ] **Step 4: Add the column to both reads**

`app/api/debates/[debateId]/transcript/route.ts`: `te.ended_at` in the `SELECT` and `ended_at: string | null` on `TranscriptEntryRow`. `app/api/moderator/debates/[debateId]/transcript/route.ts`: `te.ended_at` in the `SELECT`. Neither route's ordering, cursor or gate changes.

- [ ] **Step 5: Run the full suite and the compiler**

Run: `npm test && npx tsc --noEmit && npm run lint && npm run build`
Expected: all four clean; the new tests pass and no pre-existing test regressed.

- [ ] **Step 6: Commit and open the PR**

```bash
git add lib/transcription/deepgram-connection.ts lib/transcription/deepgram-connection.test.ts \
        "app/api/debates/[debateId]/transcript/route.ts" \
        "app/api/moderator/debates/[debateId]/transcript/route.ts"
git commit -m "Write and serve the utterance end (#217, #223)"
git push -u origin utterance-end-column
gh pr create --base master
```

The PR body says which of #217's three routes was taken (carry the utterance end through to the row), that both issues stay open because the renderers are separate, and that the column is NULL for all 471 historical rows and cannot be backfilled. 🔴 **Do not merge.**

---

### Task 5: Apply to production, and let the apply name the file

**Files:**
- Delete: `.superpowers/sdd/2026-12-29-utterance-end-column/add_transcript_ended_at.sql`
- Create: `supabase/migrations/<version assigned by the apply>_add_transcript_ended_at.sql`

**Interfaces:**
- Consumes: Task 3's SQL, unchanged in content.
- Produces: the column, live.

🔴 The column must exist in production **before** the writer deploys, or every insert fails and `writeUtterance` swallows it — a sitting with no transcript at all. Same order as `20261211023845`. So this task runs after CI is green and before Chris merges.

- [ ] **Step 1: Ask Chris to confirm the apply**

Show the exact SQL. Do not proceed without an explicit yes.

- [ ] **Step 2: Apply through `mcp__supabase-local__apply_migration`**

Name: `add_transcript_ended_at`.

- [ ] **Step 3: Verify on the catalogue, not on the tool's success message**

Run, via `mcp__supabase-local__execute_sql`: a query against `information_schema.columns` for `ended_at` (expect one row, `is_nullable = YES`, `data_type = timestamp with time zone`), and one against `pg_constraint` for `transcript_entries_ended_at_not_before_spoken_at` (expect one row). Then read the stamped version out of `supabase_migrations.schema_migrations` — the newest row is the slot.

- [ ] **Step 4: Confirm the apply did not transliterate the comment**

Read `col_description` back for the column and compare it character-for-character with the staged file's comment text. A difference means a non-ASCII character got through Task 3's test.

- [ ] **Step 5: Move the file under the assigned version and commit**

```bash
git mv .superpowers/sdd/2026-12-29-utterance-end-column/add_transcript_ended_at.sql \
       supabase/migrations/<version>_add_transcript_ended_at.sql
```

Run `npx vitest run lib/transcription/ended-at-sql.test.ts` — it must still pass, now reading from the applied tree.

```bash
git commit -m "Apply ended_at as <version> (#217, #223)"
git push
```

- [ ] **Step 6: Report and hand back**

Report the assigned version, the two catalogue readings, and CI's state. Then stop: the merge is Chris's.
