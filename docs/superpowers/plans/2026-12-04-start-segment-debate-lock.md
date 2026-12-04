# A finished debate cannot be restarted — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop `listening.start_segment` writing `debates.status = 'live'` over a debate that is already `completed` or `cancelled`.

**Architecture:** One `CREATE OR REPLACE` migration adds a `FOR UPDATE` read of the debate row near the top of `start_segment` — after the authorization check, before the segment lock — and raises when the debate is finished. The refusal is worded so the route's existing exception-to-status regex maps it to 409. No TypeScript changes: the gate belongs in the SQL, because the service-role pool bypasses RLS.

**Tech Stack:** PostgreSQL / plpgsql, Supabase migrations, vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-start-segment-debate-lock-design.md`

## Global Constraints

- `CREATE OR REPLACE FUNCTION`, **never** `DROP FUNCTION` — a DROP takes the June 2026 revokes (`20260617000000`) with it and re-grants `EXECUTE` to `PUBLIC`.
- The migration defines **only** `listening.start_segment`. It creates no new function, so it needs no `REVOKE` block.
- Every string literal in the migration is ASCII (`[\x20-\x7E]`). 🔴 and em-dashes are fine in comments; the API apply transliterates, and inside a literal that silently rewrites an error message into one the route maps to 500.
- `SECURITY DEFINER` and `SET search_path = ''`, unchanged from the current definition.
- The migration filename follows the version the apply stamps, not a round number (CLAUDE.md). Task 1 uses a provisional name; Task 2 renames it to the stamp.
- **No change to `app/api/debates/[debateId]/segments/[segmentId]/route.ts`.** The two new messages are worded to match its existing `/cannot (end|start) that segment|invalid sequence|not found/i` pattern.
- Exact new message texts, verbatim:
  - `Cannot start that segment: the debate is %`
  - `Debate % not found`
- Branch from `origin/master` (`git fetch origin && git switch -c start-segment-debate-lock origin/master`). The default branch is `master`; there is no `main`.

## Review Focus

1. **A `scheduled` debate's first Start.** The ordinary path. The guard must admit `scheduled`, and the trailing `UPDATE … SET status = 'live', actual_start = COALESCE(actual_start, NOW())` must still run. Task 1 tests it.
2. **`actual_start` on every subsequent Start.** It must stay `COALESCE(actual_start, NOW())`. A rewrite to a bare `NOW()` resets a live debate's start time, and every derived clock with it. Task 1 tests it.
3. **The prep-speaker path.** A speaker pressing "I'm ready" reaches this RPC through the `prep_speaker_id` branch of the authorization check, not as a moderator. The debate guard must sit *after* that whole check so a speaker is refused for the same reason and with the same status as a moderator. Task 1 tests the ordering.
4. **A missing debate row.** `SELECT … INTO` on no rows leaves NULL, and `NULL NOT IN (...)` is NULL, not true — so without an explicit NULL branch a missing debate falls straight through the guard. Task 1 tests it.
5. **A refusal the route maps to 500.** Any `RAISE EXCEPTION` in this function whose text matches neither `/not authorized/i` nor the conflict pattern puts raw Postgres text on the moderator's rail mid-debate. Task 1 tests *every* message the function can raise, not only the two new ones.

---

### Task 1: The guard, and the test that pins it

**Files:**
- Create: `lib/debate/start-segment-debate-lock.test.ts`
- Create: `supabase/migrations/20261204120000_debate_must_be_live_to_start_a_segment.sql` (provisional name — Task 2 renames it)
- Read for reference: `lib/debate/banking-sql.test.ts` (the source-reading pattern), `supabase/migrations/20261203215435_bank_unused_segment_time.sql` (the current `start_segment` definition to copy forward)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: the migration file path, which Task 2 applies and renames.

🔴 **How the test finds its target, and why that matters.** `banking-sql.test.ts` locates "the newest file defining function X". This test uses the same helper, keyed on `start_segment` — so it reads **whichever migration most recently defines the function**. Today that is the banking migration, which has no debate guard, so the test is RED before the new file exists and GREEN after. The property this buys is the point: if anyone later replaces `start_segment` without the debate lock, this test goes red automatically. That is why it re-asserts the banking migration's own guards too — those assertions travel with the definition instead of staying pinned to a superseded file.

- [ ] **Step 1: Write the failing test**

`lib/debate/start-segment-debate-lock.test.ts`. Copy `sourceDefining`, `definitionOf`, `bodyOf`, `stripComments` and `codeOf` from `lib/debate/banking-sql.test.ts`, with `SOURCES = [path.join(REPO, 'supabase/migrations')]` only — there is no staging directory for this one. `const MIGRATION = sourceDefining('start_segment'); const SQL = MIGRATION.sql;`

```ts
const CODE = codeOf('start_segment');

// The route's mapping, pinned on both sides.
const NOT_AUTHORIZED = /not authorized/i;
const CONFLICT = /cannot (end|start) that segment|invalid sequence|not found/i;
const ROUTE_SRC = readFileSync(
  path.join(REPO, 'app/api/debates/[debateId]/segments/[segmentId]/route.ts'), 'utf8');

it('reads the debate row under FOR UPDATE', () => {
  expect(CODE).toMatch(/SELECT status INTO v_debate_status/);
  expect(CODE).toMatch(/FROM listening\.debates\s+WHERE id = p_debate_id\s+FOR UPDATE/);
});

it('admits exactly scheduled and live, and refuses anything else', () => {
  expect(CODE).toMatch(/v_debate_status NOT IN \('scheduled', 'live'\)/);
  expect(CODE).toMatch(/RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;/);
});

it('refuses a debate row that is not there, rather than falling through', () => {
  // `NULL NOT IN (...)` is NULL, not true, so the guard above does not catch it.
  expect(CODE).toMatch(/v_debate_status IS NULL/);
  expect(CODE).toMatch(/RAISE EXCEPTION 'Debate % not found', p_debate_id;/);
});

it('takes the debate lock after the authorization check and before the segment lock', () => {
  const authRaise  = CODE.indexOf("RAISE EXCEPTION 'Not authorized");
  const debatesRead = CODE.indexOf('listening.debates');
  const firstLock  = CODE.indexOf('FOR UPDATE');
  const segmentRead = CODE.indexOf('SELECT sequence_order');
  expect(authRaise).toBeGreaterThan(-1);
  expect(authRaise).toBeLessThan(debatesRead);   // a non-moderator gets 403, not 409
  expect(debatesRead).toBeLessThan(firstLock);   // the first lock taken is the debate row's
  expect(firstLock).toBeLessThan(segmentRead);   // debates -> segments, matching endDebate
});

it('maps every refusal it can raise to a 403 or a 409, never a 500', () => {
  expect(ROUTE_SRC).toContain(
    '/cannot (end|start) that segment|invalid sequence|not found/i');
  const raises = [...CODE.matchAll(/RAISE EXCEPTION '((?:[^']|'')*)'/g)].map(m => m[1]);
  expect(raises.length).toBeGreaterThanOrEqual(6);
  for (const msg of raises) {
    expect(NOT_AUTHORIZED.test(msg) || CONFLICT.test(msg)).toBe(true);
  }
});

it('still sets the debate live, and still coalesces actual_start', () => {
  // 🔴 A bare NOW() here resets a live debate's start time and every clock
  // derived from it.
  expect(CODE).toMatch(
    /UPDATE listening\.debates\s+SET status = 'live', actual_start = COALESCE\(actual_start, NOW\(\)\)/);
});

it('carries forward every guard the banking migration established', () => {
  // These travel with the definition, not with the file that first wrote them.
  expect(CODE).toMatch(/v_target_status <> 'upcoming'/);
  expect(CODE).toMatch(/RAISE EXCEPTION 'Cannot start that segment: it is %'/);
  expect(CODE).toMatch(/id <> p_segment_id/);
  expect(CODE).toMatch(/listening\.charge_segment_overrun/);
  expect(CODE).toMatch(/listening\.bank_unused_segment_time/);
  expect(CODE).toMatch(/listening\.charge_prep/);
  const read = CODE.slice(CODE.indexOf('SELECT sequence_order'));
  expect(read.indexOf('FOR UPDATE')).toBeLessThan(read.indexOf("v_target_status <> 'upcoming'"));
});

it('replaces start_segment, defines nothing else, and drops nothing', () => {
  expect(SQL).toMatch(/CREATE OR REPLACE FUNCTION listening\.start_segment\(/);
  const defs = [...SQL.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(\S+?)\s*\(/gi)]
    .map(m => m[1]);
  expect(defs).toEqual(['listening.start_segment']);
  expect(SQL).not.toMatch(/DROP\s+FUNCTION/i);
});

it('is SECURITY DEFINER with an empty search_path', () => {
  const body = bodyOf('start_segment');
  expect(body).toMatch(/SECURITY DEFINER/);
  expect(body).toMatch(/SET search_path = ''/);
});

it('keeps every string literal ASCII, so an apply cannot rewrite a message', () => {
  const literals = stripComments(SQL).match(/'(?:[^']|'')*'/g) ?? [];
  expect(literals.filter(l => /[^\x20-\x7E]/.test(l))).toEqual([]);
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npx vitest run lib/debate/start-segment-debate-lock.test.ts`
Expected: FAIL. The newest definition is the banking migration's, which has no `v_debate_status`, so the first four cases and the `raises.length` assertion are red. The "carries forward" and "SECURITY DEFINER" cases pass against the old file — that is correct, they are regression pins, not the thing under construction.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261204120000_debate_must_be_live_to_start_a_segment.sql`. Copy the `CREATE OR REPLACE FUNCTION listening.start_segment(...)` block from `supabase/migrations/20261203215435_bank_unused_segment_time.sql` verbatim — every existing comment and guard — and make exactly two changes:

1. Add `v_debate_status text;` to the `DECLARE` block.
2. Insert this between the authorization `END IF;` and the `SELECT sequence_order … FOR UPDATE`:

```sql
  SELECT status INTO v_debate_status
  FROM listening.debates
  WHERE id = p_debate_id
  FOR UPDATE;

  IF v_debate_status IS NULL THEN
    RAISE EXCEPTION 'Debate % not found', p_debate_id;
  END IF;

  IF v_debate_status NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;
  END IF;
```

Open the file with a header comment covering: what the race is (the trailing UPDATE resurrects a `completed` or `cancelled` debate into `live`, with its media already torn down); why the route guard in PR #167 narrows but cannot close it (`d.status` is read on a different statement and a different snapshot from the RPC); why the lock is `FOR UPDATE` rather than a bare read (READ COMMITTED takes a fresh snapshot per statement); why the order is debates → segments (it matches `endDebate`, which updates `listening.debates` before `settleClocks` touches segments, and no other `listening` function locks the debates row at all); and why the two messages are worded as they are (the route's regex, and a 500 with raw server text on the rail).

Add no `REVOKE` block: `start_segment` already exists, so `CREATE OR REPLACE` does not re-grant `EXECUTE` to `PUBLIC`.

- [ ] **Step 4: Run the test and watch it pass**

Run: `npx vitest run lib/debate/start-segment-debate-lock.test.ts`
Expected: PASS, all cases.

- [ ] **Step 5: Run the whole suite, lint and build**

Run: `npm test` then `npm run lint` then `npm run build`
Expected: all green. `banking-sql.test.ts` still passes — its `start_segment` assertions read `bank_unused_segment_time`'s file, which this task does not touch.

- [ ] **Step 6: Commit**

```bash
git add lib/debate/start-segment-debate-lock.test.ts supabase/migrations/20261204120000_debate_must_be_live_to_start_a_segment.sql
git commit -m "A debate that is over cannot be started again"
```

---

### Task 2: Apply it, and name the file after the apply

**Files:**
- Rename: `supabase/migrations/20261204120000_debate_must_be_live_to_start_a_segment.sql` → `supabase/migrations/<stamped-version>_debate_must_be_live_to_start_a_segment.sql`
- Modify: `CLAUDE.md`

**Interfaces:**
- Consumes: the migration file from Task 1.
- Produces: the deployed function, and the final filename.

🔴 This task writes to the shared production instance (`kxsdzaojfaibhuzmclfq`). The change is a `CREATE OR REPLACE` of one function and is reversible by replacing it back; it is a pure tightening, refusing only what the route already refuses with a 409.

- [ ] **Step 1: Apply the migration**

Use `mcp__supabase-local__apply_migration` (this is the *live* Supabase, despite the server's name) with `name: "debate_must_be_live_to_start_a_segment"` and the file's SQL verbatim.
Expected: success, no error.

- [ ] **Step 2: Read back the version the apply stamped**

Use `mcp__supabase-local__list_migrations`, or:
```sql
SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 3;
```
Expected: the newest row is `debate_must_be_live_to_start_a_segment` with a `202612…` version. Record it.

- [ ] **Step 3: Verify the deployed function, not just the file**

```sql
SELECT pg_get_functiondef(p.oid) AS src
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'listening' AND p.proname = 'start_segment';
```
Expected: `prosrc` contains `v_debate_status`, `FOR UPDATE` on `listening.debates`, and both new messages **spelled exactly as the file spells them**. 🔴 This is the half the source test cannot see: the apply transliterates non-ASCII, so read the two literals character for character. Comment text differing (em-dashes arriving as `--`) is expected and cosmetic.

Also confirm the privileges did not change:
```sql
SELECT proacl FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'listening' AND p.proname = 'start_segment';
```
Expected: no grant to `PUBLIC`, `anon`, `authenticated` or `service_role`.

- [ ] **Step 4: Rename the file to the stamped version**

```bash
git mv supabase/migrations/20261204120000_debate_must_be_live_to_start_a_segment.sql \
       supabase/migrations/<stamped-version>_debate_must_be_live_to_start_a_segment.sql
```

- [ ] **Step 5: Add the convention to CLAUDE.md**

In the "Debate rules that are fixed" section, after the bonus-pool bullet, add a short bullet: a path that writes `listening.debates.status` reads that row `FOR UPDATE` first and refuses a `completed` or `cancelled` debate — `start_segment` is the one that does, because its trailing `UPDATE … SET status = 'live'` was unconditional and would resurrect a debate whose media had already been torn down; the route guard narrows that race and only the SQL closes it. Name the lock order (debates → segments → speakers, matching `endDebate`) and the rule that every `RAISE EXCEPTION` in that family must match the route's 403/409 patterns or it reaches the rail as a 500.

- [ ] **Step 6: Run the suite and commit**

Run: `npm test`
Expected: green — the test globs the migrations directory, so the rename is transparent to it.

```bash
git add CLAUDE.md supabase/migrations
git commit -m "Name the migration after the version the apply stamped"
```

---

## Finish

Use superpowers:finishing-a-development-branch.
