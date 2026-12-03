import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// The banking migration, read from source.
//
// Every rule this adds — what half of the unused time is, which paths bank and
// which deliberately do not, what a retake takes back, who holds EXECUTE —
// lives in plpgsql, because the app connects as `postgres` through `getPool()`
// and bypasses RLS. A rule that is only in TypeScript is not a rule.
//
// 🔴 Two locations, on purpose, exactly as `prep-sql.test.ts` does it.
// Applying to the shared production instance is Chris's call, and a
// migration's filename has to follow the version the apply assigns (CLAUDE.md),
// so the SQL is staged outside `supabase/migrations/` until then. The search
// prefers the applied tree and falls back to staging, so nothing here needs
// editing when the apply moves the file.
//
// 🔴 And the same caveat: this pins what the *file* says, not what the database
// does. `pg_proc.proacl` and `prosrc` read back after the apply are the other
// half, and belong to the apply.
// ---------------------------------------------------------------------------

const REPO = path.resolve(__dirname, '../..');

const SOURCES = [
  path.join(REPO, 'supabase/migrations'),
  path.join(REPO, '.superpowers/sdd/2026-12-03-automatic-prep-and-banking'),
];

/** A CREATE (OR REPLACE) of `fn` — a GRANT, REVOKE or DROP naming it is not a definition. */
function definitionOf(fn: string): RegExp {
  return new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'gi');
}

/** The text of the newest file, across both locations, that defines `fn`. */
function sourceDefining(fn: string): { file: string; sql: string } {
  for (const dir of SOURCES) {
    if (!existsSync(dir)) continue;
    const defining = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => definitionOf(fn).test(readFileSync(path.join(dir, f), 'utf8')));
    if (defining.length > 0) {
      const file = path.join(dir, defining[defining.length - 1]);
      return { file, sql: readFileSync(file, 'utf8') };
    }
  }
  throw new Error(`No SQL source defines listening.${fn}. Looked in:\n  ${SOURCES.join('\n  ')}`);
}

/** This migration: the one that defines the function only it creates. */
const MIGRATION = sourceDefining('bank_unused_segment_time');
const SQL = MIGRATION.sql;

/** The body of one function in this migration, from its CREATE to its `$$;`. */
function bodyOf(fn: string): string {
  const m = definitionOf(fn).exec(SQL);
  if (!m) throw new Error(`This migration does not define listening.${fn}`);
  const rest = SQL.slice(m.index);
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

describe('the banking migration', () => {
  it('creates bank_unused_segment_time and revokes it from PUBLIC and the three roles', () => {
    expect(SQL).toMatch(
      /CREATE (OR REPLACE )?FUNCTION listening\.bank_unused_segment_time\(p_segment_id uuid\)/,
    );
    // 🔴 `OR REPLACE` does not spare it the revokes. A function that did not
    // exist before is still newly created, and a newly created function grants
    // EXECUTE to PUBLIC by default.
    // 🔴 A new Postgres function grants EXECUTE to PUBLIC by default, and a
    // default-privileges grant in this schema hands service_role EXECUTE on a
    // newly created one. Both revokes, or the June 2026 IDOR reopens.
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION listening\.bank_unused_segment_time\(uuid\) FROM PUBLIC;/,
    );
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION listening\.bank_unused_segment_time\(uuid\) FROM anon, authenticated, service_role;/,
    );
  });

  it('is SECURITY DEFINER with an empty search_path, like every sibling', () => {
    const body = bodyOf('bank_unused_segment_time');
    expect(body).toMatch(/SECURITY DEFINER/);
    expect(body).toMatch(/SET search_path = ''/);
  });

  it('replaces the three existing functions, and never drops one', () => {
    // 🔴 A DROP takes the revokes of 20260617000000 with it and re-grants
    // EXECUTE to PUBLIC. None of these signatures changes, so none needs one.
    for (const fn of ['end_segment', 'start_segment', 'repeat_segment']) {
      expect(SQL).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION listening\\.${fn}\\(`));
    }
    expect(SQL).not.toMatch(/DROP\s+FUNCTION/i);
  });

  it('halves and floors: the banking arithmetic divides by 2 under a FLOOR', () => {
    const code = codeOf('bank_unused_segment_time');
    expect(code).toMatch(/FLOOR\s*\(/i);
    expect(code).toMatch(/\/\s*2/);
  });

  it('guards banking on an active segment with a speaker, a deadline, and time still on it', () => {
    const code = codeOf('bank_unused_segment_time');
    expect(code).toMatch(/status\s*<>\s*'active'/);
    expect(code).toMatch(/speaker_id IS NULL/);
    expect(code).toMatch(/end_time IS NULL/);
    expect(code).toMatch(/paused_remaining_seconds IS NOT NULL/);
    // The mirror of charge_segment_overrun's `NOW() <= end_time`: banking is
    // the branch below the deadline, charging the branch above it.
    expect(code).toMatch(/NOW\(\)\s*>=\s*v_prior\.end_time/);
  });

  it('banks only below the deadline and charges overrun only above it', () => {
    // 🔴 Mutually exclusive by construction, so exactly one of the pair can
    // ever return a non-zero number for one stop of one clock. Read off the
    // two guards rather than asserted twice.
    const bank = codeOf('bank_unused_segment_time');
    const charge = readFileSync(
      path.join(REPO, 'supabase/migrations/20261122021912_charge_every_path_that_ends_a_segment.sql'),
      'utf8',
    );
    expect(bank).toMatch(/NOW\(\)\s*>=\s*v_prior\.end_time/);
    expect(charge).toMatch(/NOW\(\)\s*<=\s*v_prior\.end_time/);
  });

  it('takes its locks segment first, then speaker', () => {
    // Every caller of charge_segment_overrun and charge_prep uses this order,
    // so a bank racing a charge inside one debate cannot deadlock.
    const code = codeOf('bank_unused_segment_time');
    const segmentLock = code.indexOf('listening.debate_segments');
    const speakerLock = code.indexOf('listening.debate_speakers');
    expect(segmentLock).toBeGreaterThan(-1);
    expect(speakerLock).toBeGreaterThan(segmentLock);
    expect(code).toMatch(/FOR UPDATE/);
  });

  it('credits the pool and accumulates the segment counter, never assigning it', () => {
    const code = codeOf('bank_unused_segment_time');
    expect(code).toMatch(/bonus_time_seconds\s*=\s*COALESCE\(bonus_time_seconds, 0\)\s*\+\s*v_banked/);
    expect(code).toMatch(/banked_seconds\s*=\s*COALESCE\(banked_seconds, 0\)\s*\+\s*v_banked/);
  });

  it('adds banked_seconds as NOT NULL DEFAULT 0, so every existing row reads zero', () => {
    expect(SQL).toMatch(
      /ALTER TABLE listening\.debate_segments\s+ADD COLUMN (IF NOT EXISTS )?banked_seconds integer NOT NULL DEFAULT 0/,
    );
  });

  it('banks from end_segment and from start_segment, and never from pause_segment', () => {
    // 🔴 pause_segment stops a clock without completing a segment: it stores
    // the whole unused remainder in paused_remaining_seconds and resume_segment
    // hands it back as a fresh end_time. Crediting half of it as well pays the
    // speaker twice per pause, without limit.
    expect(codeOf('end_segment')).toMatch(/listening\.bank_unused_segment_time/);
    expect(codeOf('start_segment')).toMatch(/listening\.bank_unused_segment_time/);
    expect(SQL).not.toMatch(/CREATE OR REPLACE FUNCTION listening\.pause_segment/);
  });

  it('refuses to start a segment that is already active', () => {
    // 🔴 Without this, banking is mintable by pressing Start twice. The
    // completion loop sweeps *every* active segment, including its own target,
    // and the sequence guard passes for one — an active segment is not
    // completed, so `max_completed + 1` is still itself. So a second start
    // banks half the remaining clock, completes the row, and the UPDATE below
    // re-activates it with a fresh full clock. A 7-minute NC restarted at 0s
    // banks 210 seconds, and again on the next press.
    //
    // The rail never offers it — advanceSlot only shows `start` when nothing
    // is running — but the route takes any moderator's token, and the prep
    // force-end racing a moderator's Start reaches it too. Restarting a
    // running take is what `repeat_segment` is for, and that one refunds.
    const code = codeOf('start_segment');
    expect(code).toMatch(/v_target_status/);
    // 🔴 `<> 'upcoming'`, not `= 'active'`. A *paused* target passes an
    // active-only test, passes the sequence check, banks nothing in the loop,
    // and the UPDATE at the bottom throws away `paused_remaining_seconds` and
    // grants a whole fresh allocation -- so 400 seconds spoken, paused, and
    // restarted can be ended at once for half of 420.
    expect(code).toMatch(/v_target_status\s*<>\s*'upcoming'/);
    expect(code).toMatch(/RAISE EXCEPTION 'Cannot start that segment: it is %'/);
  });

  it('takes the status it guards on under a row lock', () => {
    // 🔴 Under READ COMMITTED every statement takes a fresh snapshot, so a
    // status read without FOR UPDATE does not serialize: two concurrent starts
    // on one row both see `upcoming`, both pass, and the second's loop -- a
    // later statement, so a later snapshot -- sees the row the first made
    // active and banks half its clock. Every sibling guard in this family
    // (charge_segment_overrun, charge_prep, bank_unused_segment_time) re-checks
    // status *under* its own FOR UPDATE, which is why they are safe.
    const code = codeOf('start_segment');
    const read = code.slice(code.indexOf('SELECT sequence_order'));
    const guard = read.indexOf("v_target_status <> 'upcoming'");
    const lock = read.indexOf('FOR UPDATE');
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(guard);
  });

  it('never lets the completion loop bank the segment being started', () => {
    // Belt to the brace above, and correct on its own terms: the loop exists
    // to finish the *previous* segment, which is never the target.
    expect(codeOf('start_segment')).toMatch(/id\s*<>\s*p_segment_id/);
  });

  it('is re-runnable: the new function is CREATE OR REPLACE', () => {
    // A migration whose version is missing from supabase_migrations reads as
    // pending and is re-run (CLAUDE.md). A plain CREATE aborts the push on
    // 42723 rather than no-opping.
    expect(SQL).toMatch(/CREATE OR REPLACE FUNCTION listening\.bank_unused_segment_time/);
  });

  it('still completes the debate when the last segment is ended twice', () => {
    // 🔴 The idempotent `completed` branch must not swallow the debate-row
    // flip. performSegmentEnd tears down the egress, Mux and the worker only
    // when it reads debates.status = 'completed', so pressing End again on the
    // final segment is a repair path, and an early return kills it.
    const code = codeOf('end_segment');
    const completed = code.slice(code.indexOf("v_prior.status = 'completed'"));
    const ret = completed.indexOf('RETURN v_prior;');
    const flip = completed.indexOf('listening.debates');
    expect(flip).toBeGreaterThan(-1);
    expect(flip).toBeLessThan(ret);
  });

  it('charges a running prep from end_segment', () => {
    // The rest of issue #159: end_segment was the last RPC that could take a
    // segment out of prep for free.
    expect(codeOf('end_segment')).toMatch(/listening\.charge_prep/);
  });

  it('keeps charge_segment_overrun in all three, and does not redefine it', () => {
    // 🔴 It is what holds the bonus invariant. Moving or dropping a call is
    // how that breaks silently.
    expect(codeOf('end_segment')).toMatch(/listening\.charge_segment_overrun/);
    expect(codeOf('start_segment')).toMatch(/listening\.charge_segment_overrun/);
    expect(SQL).not.toMatch(/FUNCTION listening\.charge_segment_overrun/);
  });

  it('refuses an upcoming segment in end_segment and no-ops on a completed one', () => {
    const code = codeOf('end_segment');
    // 🔴 The guard cannot simply raise on anything that is not active:
    // performSegmentEnd documents itself as safe to run twice, and a client
    // End and the expiry timer can both reach it.
    expect(code).toMatch(/v_prior\.status = 'upcoming'/);
    expect(code).toMatch(/RAISE EXCEPTION/);
    expect(code).toMatch(/v_prior\.status = 'completed'/);
    expect(code).toMatch(/RETURN v_prior;/);
  });

  it('claws back with LEAST against the pool, never GREATEST(0, pool - banked)', () => {
    // 🔴 Banked seconds can leave the pool before the retake — as overrun, or
    // as prep spill in a later gap the same debater owns — and a clamped
    // subtraction then forgives the unpayable remainder while zeroing the
    // counter, so the left-hand side of the invariant keeps a term the
    // right-hand side has thrown away.
    const code = codeOf('repeat_segment');
    expect(code).toMatch(/LEAST\(\s*v_banked/);
    expect(code).not.toMatch(/GREATEST\(0, COALESCE\(bonus_time_seconds, 0\) - v_banked\)/);
  });

  it('reduces banked_seconds by what it recovered rather than zeroing it', () => {
    // A benefit already taken is not refunded — the same rule that stops a
    // retake refunding prep.
    expect(codeOf('repeat_segment')).toMatch(
      /banked_seconds\s*=\s*COALESCE\(v_banked, 0\)\s*-\s*v_recovered/,
    );
  });

  it('still refunds bonus_seconds_used and zeroes it on a retake', () => {
    const code = codeOf('repeat_segment');
    expect(code).toMatch(/bonus_time_seconds = bonus_time_seconds \+ v_refund/);
    expect(code).toMatch(/bonus_seconds_used = 0/);
  });

  it('keeps every string literal ASCII, so an apply cannot rewrite a message', () => {
    // 🔴 Applying through the Supabase API transliterates non-ASCII: the
    // deployed start_segment and repeat_segment differ from their migration
    // files only because an em-dash in a comment became `--`. Harmless in
    // prose. Inside a literal it would silently rewrite an error message, and
    // a refusal matching none of a route's patterns comes back as a 500 with
    // raw server text on the rail, in a live debate.
    // Comments first: prose is full of apostrophes, and every one of them
    // would otherwise open a "literal" that runs to the next apostrophe.
    const literals = stripComments(SQL).match(/'(?:[^']|'')*'/g) ?? [];
    const nonAscii = literals.filter((l) => /[^\x20-\x7E]/.test(l));
    expect(nonAscii).toEqual([]);
  });
});
