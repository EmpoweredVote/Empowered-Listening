import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// The debate lock in `listening.start_segment`, read from source.
//
// `start_segment` ended with an unconditional
//
//     UPDATE listening.debates
//     SET status = 'live', actual_start = COALESCE(actual_start, NOW())
//     WHERE id = p_debate_id;
//
// so anything reaching the RPC wrote a `completed` or `cancelled` debate back
// to `live` — with its LiveKit room, Mux stream and Deepgram worker already
// torn down. The three callers most likely to hit it are the three we just
// built: the idle watcher's cancel, `endDebate`, and the segment expiry timer
// completing the final segment. Each races a moderator's in-flight Start.
//
// 🔴 The route guard added in #167 narrows this and cannot close it: `d.status`
// is read on one statement and the RPC runs on a later one, under a later
// snapshot. The pool bypasses RLS, so the gate goes in the SQL (CLAUDE.md).
//
// 🔴 This file reads **whichever migration most recently defines
// `start_segment`**, not a named file. That is the whole design: if someone
// later replaces the function without the debate lock, this goes red on its
// own. It is also why the banking migration's guards are re-asserted here —
// they travel with the definition instead of staying pinned to a file that has
// been superseded.
//
// 🔴 And the standing caveat: this pins what the *file* says. What the database
// runs is `prosrc`, read back after the apply, and that is the apply's half.
// ---------------------------------------------------------------------------

const REPO = path.resolve(__dirname, '../..');

const SOURCES = [path.join(REPO, 'supabase/migrations')];

/** A CREATE (OR REPLACE) of `fn` — a GRANT, REVOKE or DROP naming it is not a definition. */
function definitionOf(fn: string): RegExp {
  return new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'gi');
}

/** The text of the newest file, across both locations, that defines `fn`. */
function sourceDefining(fn: string): { file: string; sql: string } {
  for (const dir of SOURCES) {
    if (!existsSync(dir)) continue;
    // 🔴 Comments stripped before the match. This repo's migration headers
    // habitually quote SQL, and a later file quoting the CREATE in its header
    // would otherwise be selected as "the definition".
    const defining = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => definitionOf(fn).test(stripComments(readFileSync(path.join(dir, f), 'utf8'))));
    if (defining.length > 0) {
      const file = path.join(dir, defining[defining.length - 1]);
      return { file, sql: readFileSync(file, 'utf8') };
    }
  }
  throw new Error(`No SQL source defines listening.${fn}. Looked in:\n  ${SOURCES.join('\n  ')}`);
}

const MIGRATION = sourceDefining('start_segment');
const SQL = MIGRATION.sql;

/** The body of one function in this migration, from its CREATE to its `$$;`. */
function bodyOf(fn: string): string {
  // Comment-free for the same reason `sourceDefining` is: a header quoting the
  // CREATE would otherwise make `$$;` slice from the wrong place.
  const code = stripComments(SQL);
  const m = definitionOf(fn).exec(code);
  if (!m) throw new Error(`This migration does not define listening.${fn}`);
  const rest = code.slice(m.index);
  const end = rest.indexOf('$$;');
  if (end === -1) throw new Error(`Unterminated body for listening.${fn}`);
  return rest.slice(0, end);
}

/** Whole-line `--` comments removed. */
function stripComments(sql: string): string {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
}

/** Comments stripped, so a rule is never satisfied by prose describing it. */
function codeOf(fn: string): string {
  return stripComments(bodyOf(fn));
}

const CODE = codeOf('start_segment');

/**
 * The route's exception-to-status mapping, pinned on both sides.
 *
 * 🔴 Anything matching neither pattern comes back as a 500 with raw server
 * text on the moderator's rail, in a live debate. CLAUDE.md records that this
 * has happened here before, and it is why every literal in this family must
 * stay ASCII — the API apply transliterates, and inside a literal that
 * silently rewrites a message into one nothing matches.
 */
const NOT_AUTHORIZED = /not authorized/i;
const CONFLICT = /cannot (end|start) that segment|invalid sequence|not found/i;
const ROUTE_SRC = readFileSync(
  path.join(REPO, 'app/api/debates/[debateId]/segments/[segmentId]/route.ts'),
  'utf8',
);

describe('the newest definition of listening.start_segment', () => {
  it('checks the debate before it touches a clock, and takes no lock to do it', () => {
    // The cheap refusal: a Start on a debate that is already over does no work
    // and charges nothing. It is a snapshot read, so it does NOT close the
    // race on its own — the guarded UPDATE at the bottom does that.
    // `listening.start_prep` reads the debate the same unlocked way.
    expect(CODE).toMatch(/SELECT status INTO v_debate_status/);
    expect(CODE).toMatch(/FROM listening\.debates\s+WHERE id = p_debate_id;/);
  });

  it('takes no FOR UPDATE on the debate row, and writes it after every lock', () => {
    // 🔴 This is the deadlock, and it is why the guard is a conditional write
    // rather than a lock. `listening.end_segment` takes `FOR UPDATE` on the
    // segment and then, in the same transaction, runs
    // `UPDATE listening.debates SET status = 'completed'` — an UPDATE takes a
    // row lock exactly as FOR UPDATE does, so end_segment is
    // segments -> debates.
    //
    // A debates-first lock here closes a cycle with it: a moderator's Start on
    // segment A would hold the debate row and then want segment B through the
    // completion loop, while the expiry timer ending B holds B and wants the
    // debate row. Postgres aborts one with SQLSTATE 40P01, whose message
    // `deadlock detected` matches neither of the route's patterns — so it
    // arrives as a 500 with raw server text on the moderator's rail, which is
    // the exact thing this work set out to prevent.
    //
    // Taking the debate row LAST, as end_segment does, means there is no cycle
    // to close.
    expect(CODE).not.toMatch(/listening\.debates[^;]*FOR UPDATE/);
    const lastLock = CODE.lastIndexOf('FOR UPDATE');
    expect(lastLock).toBeGreaterThan(-1);
    expect(CODE.indexOf('UPDATE listening.debates')).toBeGreaterThan(lastLock);
  });

  it('writes the debate row under a guard, and refuses when the guard matches nothing', () => {
    // 🔴 The race closer. Under READ COMMITTED an UPDATE that blocks on a
    // concurrently-updated row re-evaluates its WHERE against the new version
    // (EvalPlanQual), so a debate cancelled between the check above and this
    // statement matches nothing and `FOUND` is false. The RAISE then aborts
    // the transaction, so the charging, banking and activation above are all
    // rolled back — nothing is left half-done.
    //
    // The same idiom as `endDebate`'s guarded `status IN ('scheduled','live')`
    // write and the idle watcher's guarded cancel.
    expect(CODE).toMatch(
      /UPDATE listening\.debates\s+SET status = 'live', actual_start = COALESCE\(actual_start, NOW\(\)\)\s+WHERE id = p_debate_id AND status IN \('scheduled', 'live'\);/,
    );
    expect(CODE).toMatch(/IF NOT FOUND THEN/);
    // And the refusal has to name the status, which means re-reading it.
    const notFound = CODE.slice(CODE.indexOf('IF NOT FOUND THEN'));
    expect(notFound).toMatch(/RAISE EXCEPTION 'Cannot start that segment: the debate is %'/);
  });

  it('admits exactly scheduled and live, and refuses anything else', () => {
    expect(CODE).toMatch(/v_debate_status NOT IN \('scheduled', 'live'\)/);
    expect(CODE).toMatch(
      /RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;/,
    );
  });

  it('refuses a debate row that is not there, rather than falling through', () => {
    // 🔴 `SELECT ... INTO` on no rows leaves the variable NULL, and
    // `NULL NOT IN (...)` is NULL — not true — so the guard above does not
    // catch it. Defensive: the authorization check already fails first for a
    // debate with no speakers. It costs one line.
    expect(CODE).toMatch(/v_debate_status IS NULL/);
    expect(CODE).toMatch(/RAISE EXCEPTION 'Debate % not found', p_debate_id;/);
  });

  it('checks the debate after the authorization check, and before any clock stops', () => {
    const authRaise = CODE.indexOf("RAISE EXCEPTION 'Not authorized");
    const debatesRead = CODE.indexOf('SELECT status INTO v_debate_status');
    const firstCharge = CODE.indexOf('listening.charge_segment_overrun');

    // After auth, so a caller who is neither the moderator nor the speaker
    // whose prep is running gets 403, not a 409 that leaks whether the debate
    // ended.
    expect(authRaise).toBeGreaterThan(-1);
    expect(debatesRead).toBeGreaterThan(authRaise);

    // And before anything is charged or banked, so the ordinary refusal costs
    // no work at all. (The guarded write at the bottom is what makes the
    // refusal correct under a race; this one makes it cheap.)
    expect(firstCharge).toBeGreaterThan(debatesRead);
  });

  it('maps every refusal it can raise to a 403 or a 409, never a 500', () => {
    expect(ROUTE_SRC).toContain('/cannot (end|start) that segment|invalid sequence|not found/i');
    const raises = [...CODE.matchAll(/RAISE EXCEPTION '((?:[^']|'')*)'/g)].map((m) => m[1]);
    expect(raises.length).toBeGreaterThanOrEqual(6);
    for (const msg of raises) {
      expect(NOT_AUTHORIZED.test(msg) || CONFLICT.test(msg)).toBe(true);
    }
  });

  it('still sets the debate live, and still coalesces actual_start', () => {
    // 🔴 A bare NOW() here resets a live debate's start time on every Start,
    // and every clock derived from it with it.
    expect(CODE).toMatch(
      /UPDATE listening\.debates\s+SET status = 'live', actual_start = COALESCE\(actual_start, NOW\(\)\)/,
    );
  });

  it('carries forward every guard the banking migration established', () => {
    // 🔴 `<> 'upcoming'`, not `= 'active'`: a *paused* target passes an
    // active-only test, banks nothing in the loop, and the UPDATE at the bottom
    // throws away paused_remaining_seconds and writes a fresh full allocation.
    expect(CODE).toMatch(/v_target_status <> 'upcoming'/);
    expect(CODE).toMatch(/RAISE EXCEPTION 'Cannot start that segment: it is %'/);
    // The completion loop must never sweep the segment being started.
    expect(CODE).toMatch(/id <> p_segment_id/);
    expect(CODE).toMatch(/listening\.charge_segment_overrun/);
    expect(CODE).toMatch(/listening\.bank_unused_segment_time/);
    expect(CODE).toMatch(/listening\.charge_prep/);

    const read = CODE.slice(CODE.indexOf('SELECT sequence_order'));
    expect(read.indexOf('FOR UPDATE')).toBeLessThan(read.indexOf("v_target_status <> 'upcoming'"));
  });

  it('replaces start_segment, defines nothing else, and drops nothing', () => {
    // 🔴 A DROP takes the revokes of 20260617000000 with it and re-grants
    // EXECUTE to PUBLIC. The signature does not change, so none is needed —
    // and because the function already exists, OR REPLACE needs no revokes.
    expect(SQL).toMatch(/CREATE OR REPLACE FUNCTION listening\.start_segment\(/);
    const defs = [...SQL.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(\S+?)\s*\(/gi)].map(
      (m) => m[1],
    );
    expect(defs).toEqual(['listening.start_segment']);
    expect(SQL).not.toMatch(/DROP\s+FUNCTION/i);
  });

  it('is SECURITY DEFINER with an empty search_path, like every sibling', () => {
    const body = bodyOf('start_segment');
    expect(body).toMatch(/SECURITY DEFINER/);
    expect(body).toMatch(/SET search_path = ''/);
  });

  it('keeps every string literal ASCII, so an apply cannot rewrite a message', () => {
    // Comments first: prose is full of apostrophes, and every one of them would
    // otherwise open a "literal" that runs to the next apostrophe.
    const literals = stripComments(SQL).match(/'(?:[^']|'')*'/g) ?? [];
    expect(literals.filter((l) => /[^\x20-\x7E]/.test(l))).toEqual([]);
  });
});
