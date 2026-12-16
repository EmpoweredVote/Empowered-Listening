import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const query = vi.fn();

// Arrow-wrapped: a vi.mock factory is hoisted above `query`'s declaration, so
// anything it evaluates eagerly would read an uninitialised binding.
vi.mock('@/lib/db/pool', () => ({
  pool: { query: (...args: unknown[]) => query(...args) },
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
}));

import { startPrep, endPrep } from './transitions';

// ---------------------------------------------------------------------------
// The prep migration, read from source.
//
// Every rule this task adds — who may start a prep, which pool a debit comes
// out of, what a retake refunds, who holds EXECUTE — lives in plpgsql, because
// the app connects as `postgres` through `getPool()` and bypasses RLS. A rule
// that is only in TypeScript is not a rule. So the assertions below read the
// SQL that will be applied, the way `prep-owner.test.ts` does.
//
// 🔴 Two locations, on purpose. Applying to the shared production instance is
// the controller's call and had not happened when these were written, and a
// migration's filename has to follow the version the apply assigns
// (CLAUDE.md), so the SQL is staged outside `supabase/migrations/` until then.
// The search below prefers the applied file and falls back to the staging
// copy, so nothing here needs editing when the apply moves it.
//
// 🔴 And the caveat `prep-owner.test.ts` carries applies here too: this pins
// what the *file* says, not what the database does. `pg_proc.proacl` and
// `prosrc` read back after the apply are the other half, and belong to the
// apply.
// ---------------------------------------------------------------------------

const REPO = path.resolve(__dirname, '../..');

// The applied tree is searched first and staging is the fallback, and only one
// function is ever looked up this way: `start_prep`, which exactly one
// migration defines — this one. So before the apply the lookup falls through to
// staging, after the apply it finds the committed file, and in both cases it
// lands on the same migration. Everything else this file asserts is read out of
// *that* text, never looked up separately, which is what keeps the amended
// `repeat_segment` from being confused with the deployed one it replaces.
const SOURCES = [
  path.join(REPO, 'supabase/migrations'),
  path.join(REPO, '.superpowers/sdd/2026-12-03-between-segment-prep'),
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
  throw new Error(
    `No SQL source defines listening.${fn}. Looked in:\n  ${SOURCES.join('\n  ')}`,
  );
}

/**
 * Whether a function already exists in the applied tree — i.e. whether a
 * definition of it in the new migration is a replacement or a creation. Only a
 * creation gets Postgres's default `EXECUTE` grant to PUBLIC, and only a
 * creation therefore needs a revoke.
 *
 * 🔴 The migration under test is excluded from its own baseline, by the path
 * `sourceDefining` read it from. Without that, the day this file is applied and
 * committed into `supabase/migrations/` it starts answering its own question:
 * every function it creates reads as already applied, `created` collapses to
 * empty, and the revoke guard passes by having nothing left to check. The
 * exclusion is by path rather than by filename or version so that it holds
 * whether the migration is still in staging or sitting in the applied tree
 * beside the ones it is being compared against.
 */
function alreadyApplied(fn: string): boolean {
  const self = prepMigrationSource().file;
  const dir = path.join(REPO, 'supabase/migrations');
  if (!existsSync(dir)) return false;
  // Only migrations that sort *before* this one are its baseline. A later
  // migration that replaces one of the functions this file created (#163
  // replaced `charge_prep`) says nothing about whether this file created it.
  const selfName = path.basename(self);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .filter((f) => f < selfName)
    .map((f) => path.join(dir, f))
    .filter((f) => f !== self)
    .some((f) => definitionOf(fn).test(readFileSync(f, 'utf8')));
}

/** The migration this task produces, found by the function only it creates. */
function prepMigrationSource(): { file: string; sql: string } {
  return sourceDefining('start_prep');
}

function prepMigration(): string {
  return prepMigrationSource().sql;
}

/** The body of a definition, from its header to the closing `$$;`. */
function bodyOf(sql: string, fn: string): string {
  const starts = [...sql.matchAll(definitionOf(fn))];
  if (starts.length === 0) throw new Error(`This SQL does not define listening.${fn}`);
  const after = sql.slice(starts[starts.length - 1].index);
  const end = after.indexOf('$$;');
  if (end === -1) throw new Error(`Could not find the end of listening.${fn}`);
  return after.slice(0, end);
}

/** The body that performs the prep charge, wherever the migration puts it. */
function chargeBody(): string {
  return bodyOf(prepMigration(), 'charge_prep');
}

describe('the prep migration', () => {
  describe('the charge', () => {
    /**
     * 🔴 The mistake this exists to catch was specified into the previous prep
     * migration and caught in review: the owner read placed *after* the UPDATE
     * that clears `prep_speaker_id` reads its own NULL. Here the consequence is
     * worse than last time — last time it fell through to the caller's id, and
     * here there is no caller to fall through to, so a prep would be charged to
     * nobody and both pools would stay full.
     *
     * The assertion is on evaluation order, not on text: whichever variable the
     * debit targets must be assigned above the statement that clears the column
     * it came from.
     */
    it('resolves the owner before the statement that clears it', () => {
      const body = chargeBody();

      const cleared = body.search(/prep_speaker_id\s*=\s*NULL/i);
      expect(cleared, 'the charge never clears prep_speaker_id').toBeGreaterThan(-1);

      const debit = /UPDATE\s+listening\.debate_speakers[\s\S]*?WHERE\s+id\s*=\s*([^;]+);/i.exec(body);
      expect(debit, 'the charge no longer debits a speaker').not.toBeNull();

      const target = debit![1].trim();
      expect(target, 'the debit must target a variable captured before the clear')
        .toMatch(/^[a-z_][a-z0-9_]*$/i);

      const assigned = new RegExp(`\\b${target}\\s*:=`).exec(body);
      expect(assigned, `${target} is never assigned`).not.toBeNull();
      expect(assigned!.index, `${target} is assigned after prep_speaker_id is cleared`)
        .toBeLessThan(cleared);
    });

    /**
     * Review Focus 1, in SQL. Elapsed seconds are not the charge: a prep that
     * outlived a deploy has hours of them and 240 + 60 seconds to take. Each
     * debit is clamped against its own pool, and the bonus debit takes only
     * what the pool could not cover.
     */
    it('clamps each debit against its own pool rather than trusting elapsed time', () => {
      const body = chargeBody();
      expect(body).toMatch(/v_from_pool\s*:=\s*LEAST\(\s*v_elapsed\s*,\s*GREATEST\(/i);
      expect(body).toMatch(/v_from_bonus\s*:=\s*LEAST\(\s*v_elapsed\s*-\s*v_from_pool\s*,\s*GREATEST\(/i);
    });

    /** Clock skew must not hand a debater seconds back. */
    it('never charges a negative number of seconds', () => {
      expect(chargeBody()).toMatch(/v_elapsed\s*:=\s*GREATEST\(\s*0\s*,/i);
    });

    /**
     * 🔴 Accumulated, never assigned. A second prep before one segment adds to
     * what the first cost; assignment would quietly erase it, and the counters
     * are what makes the feature legible after the debate.
     */
    it('accumulates into the counters rather than assigning', () => {
      const body = chargeBody();
      expect(body).toMatch(/prep_pool_seconds_used\s*=\s*COALESCE\(prep_pool_seconds_used,\s*0\)\s*\+\s*v_from_pool/i);
      expect(body).toMatch(/prep_bonus_seconds_used\s*=\s*COALESCE\(prep_bonus_seconds_used,\s*0\)\s*\+\s*v_from_bonus/i);
      expect(body).not.toMatch(/prep_pool_seconds_used\s*=\s*v_from_pool/i);
      expect(body).not.toMatch(/prep_bonus_seconds_used\s*=\s*v_from_bonus/i);
    });

    /** The prep spill has its own counter. Writing it into `bonus_seconds_used` is Review Focus 4's bug. */
    it('keeps the prep spill out of the overrun counter a retake refunds', () => {
      expect(chargeBody()).not.toMatch(/\bbonus_seconds_used\b/i);
    });

    /** Prep runs on an `upcoming` segment and leaves it upcoming; the segment starts separately. */
    it('does not move the segment out of upcoming', () => {
      expect(chargeBody()).not.toMatch(/SET[\s\S]*?\bstatus\s*=/i);
    });
  });

  describe('start_prep', () => {
    /**
     * Review Focus 3. `none` and `moderator` have no prep on any path, and the
     * UI gate is a rendering decision — this is the one that binds, because the
     * pool bypasses RLS.
     */
    it('refuses a debate whose between_segments is not prep', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      const guard = /v_between\s+IS\s+DISTINCT\s+FROM\s+'prep'/i.exec(body);
      expect(guard, 'start_prep does not test the debate\'s between_segments setting').not.toBeNull();
      expect(body.slice(guard!.index, guard!.index + 300)).toMatch(/RAISE\s+EXCEPTION/i);
    });

    /**
     * A cancelled debate keeps its `upcoming` segment rows, so without this a
     * seat could still spend a prep pool on a debate that is over. Matches the
     * guard `advanceSlot` already applies on the client, which is a rendering
     * decision; this one binds.
     */
    it('refuses a debate that is neither scheduled nor live', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      const guard = /v_debate_status\s+NOT\s+IN\s*\(\s*'scheduled'\s*,\s*'live'\s*\)/i.exec(body);
      expect(guard, 'start_prep does not test the debate\'s status').not.toBeNull();
      expect(body.slice(guard!.index, guard!.index + 300)).toMatch(/RAISE\s+EXCEPTION/i);
    });

    /**
     * Prep is for the gap between segments; a live segment means the gap is not
     * open, and without this the owner of the *next* segment's window could
     * take prep while the current speaker is still talking — mid-speech prep
     * through the back door.
     *
     * Locate the guard, then assert what it does: that it fires on EXISTS and
     * not on NOT EXISTS, and that firing raises. Merely finding the status list
     * somewhere in the body would pass on a guard inverted to permit exactly
     * the case it is written to refuse.
     */
    it('refuses while a segment is running', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      const guard = /IF\s+(NOT\s+)?EXISTS\s*\(\s*SELECT[\s\S]{0,300}?status\s+IN\s*\(\s*'active'\s*,\s*'paused'\s*\)[\s\S]{0,100}?\)\s*THEN/i
        .exec(body);
      expect(guard, 'start_prep has no guard on a running segment').not.toBeNull();
      expect(guard![1], 'the guard is inverted: it refuses only when NO segment is running')
        .toBeUndefined();
      expect(body.slice(guard!.index, guard!.index + 400)).toMatch(/RAISE\s+EXCEPTION/i);
    });

    /** Only the next segment's prep window is open, never a later one's. */
    it('refuses a segment that is not the lowest-ordered upcoming one', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      expect(body).toMatch(/MIN\(sequence_order\)/i);
    });

    /** Restarting would reset prep_started_at and forgive everything already spent. */
    it('refuses a segment whose prep is already running', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      expect(body).toMatch(/prep_started_at\s+IS\s+NOT\s+NULL/i);
    });

    /**
     * 🔴 The seat is matched on `debate_speakers.id`, never `user_id`: one
     * account can hold two seats in a test debate, and matching on the account
     * would authorise the wrong seat's prep. The caller's *identity* is still
     * `user_id`, which is the only thing a token resolves to.
     */
    it('matches the owning seat on debate_speakers.id, never on user_id', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      expect(body).toMatch(/\bds\.id\s*=\s*p_speaker_id/i);
      expect(body).not.toMatch(/user_id\s*=\s*p_speaker_id/i);
    });

    /** The owning role comes from the segment, not from whoever asked. */
    it('derives the prep owner from the segment type and refuses any other seat', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      expect(body).toMatch(/CASE\s+v_segment\.segment_type/i);
      expect(body).toMatch(/cross_examination_by_neg'\s+THEN\s+'negative'/i);
      expect(body).toMatch(/cross_examination_by_aff'\s+THEN\s+'affirmative'/i);
      // No prep before the Affirmative Constructive — the debate has not started.
      expect(body).toMatch(/affirmative_constructive'\s+THEN\s+NULL/i);
    });

    /** The force-end timer reads this as the hard floor: both pools, and nothing beyond. */
    it('writes a prep_time_end_time one pool-plus-bonus away', () => {
      const body = bodyOf(prepMigration(), 'start_prep');
      expect(body).toMatch(/prep_started_at\s*=\s*NOW\(\)/i);
      expect(body).toMatch(/prep_speaker_id\s*=\s*p_speaker_id/i);
      expect(body).toMatch(/prep_time_end_time\s*=\s*v_prep_floor/i);
      expect(body).toMatch(/v_prep_floor\s*:=\s*NOW\(\)\s*\+\s*\(\s*\(?\s*v_pool\s*\+\s*v_bonus/i);
    });
  });

  describe('end_prep', () => {
    /** One charge, in one place, called by every path that stops a prep clock. */
    it('charges through the shared rule rather than inline', () => {
      const body = bodyOf(prepMigration(), 'end_prep');
      expect(body).toMatch(/listening\.charge_prep\(\s*p_segment_id\s*\)/i);
      expect(body).not.toMatch(/UPDATE\s+listening\.debate_speakers/i);
    });

    /** Authorisation is the moderator or the seat whose prep is running — matched on id. */
    it('authorises the moderator or the running prep\'s own seat', () => {
      const body = bodyOf(prepMigration(), 'end_prep');
      expect(body).toMatch(/ds\.role\s*=\s*'moderator'/i);
      expect(body).toMatch(/ds\.id\s*=\s*v_prep_owner/i);
      expect(body).toMatch(/ds\.user_id\s*=\s*p_caller_user_id/i);
    });
  });

  describe('start_segment', () => {
    /**
     * 🔴 CREATE OR REPLACE, never DROP + CREATE: a drop takes the revokes of
     * 20260617000000 with it and re-grants EXECUTE to PUBLIC, which is the June
     * 2026 IDOR reopened.
     */
    it('is replaced in place, so its revokes survive', () => {
      const sql = prepMigration();
      expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+listening\.start_segment\s*\(/i);
      expect(sql).not.toMatch(/DROP\s+FUNCTION[^;]*listening\.start_segment/i);
    });

    /** Widening must not narrow: the moderator clause stays, and stays first. */
    it('keeps the moderator clause ahead of the widening', () => {
      const body = bodyOf(prepMigration(), 'start_segment');
      const moderator = body.search(/ds\.role\s*=\s*'moderator'/i);
      const widened = body.search(/prep_speaker_id/i);
      expect(moderator).toBeGreaterThan(-1);
      expect(widened).toBeGreaterThan(-1);
      expect(moderator).toBeLessThan(widened);
    });

    /** Not "any speaker": only the owner of a prep that is actually running now. */
    it('widens only to the owner of a prep that is currently running', () => {
      const body = bodyOf(prepMigration(), 'start_segment');
      expect(body).toMatch(/prep_started_at\s+IS\s+NOT\s+NULL/i);
    });

    /**
     * Starting the segment stops the prep clock just as surely as `I'm ready`
     * does. A fourth path that stops a clock without charging breaks the
     * invariant silently.
     */
    it('charges any prep still running on the segment it starts', () => {
      expect(bodyOf(prepMigration(), 'start_segment'))
        .toMatch(/listening\.charge_prep\(\s*p_segment_id\s*\)/i);
    });
  });

  describe('repeat_segment', () => {
    /**
     * A prep running on segment N is not stopped by a retake of N-1. Without
     * this the clock runs through the whole re-do and the debater pays for
     * every second of somebody else's second take — up to their entire pool
     * and 60 seconds of bonus, with no path by which they get it back.
     *
     * The charge comes before the refund, which also keeps every charge's
     * locks in segment-then-speaker order.
     */
    it('charges a live prep before it refunds anything', () => {
      const body = bodyOf(prepMigration(), 'repeat_segment');

      const charged = body.search(/listening\.charge_prep\(/i);
      expect(charged, 'repeat_segment never charges a running prep').toBeGreaterThan(-1);

      // It must find the prep wherever in the debate it is running, not only
      // on the segment being repeated: the usual case is a retake of N-1 while
      // the prep for N is live.
      const scan = body.slice(0, charged);
      expect(scan).toMatch(/debate_id\s*=\s*p_debate_id[\s\S]*?prep_started_at\s+IS\s+NOT\s+NULL/i);

      const refunded = body.search(/bonus_time_seconds\s*=\s*bonus_time_seconds\s*\+\s*v_refund/i);
      expect(refunded, 'repeat_segment no longer refunds the overrun').toBeGreaterThan(-1);
      expect(charged, 'the prep charge must run before the refund').toBeLessThan(refunded);
    });

    /**
     * Review Focus 4, unchanged by the above. `repeat_segment` refunds
     * `bonus_seconds_used` so a discarded take costs nothing; it must never
     * refund prep, because the thinking happened and the debater had the
     * benefit of it. Charging an elapsed prep on a *different* segment gives
     * nothing back, so stopping the clock and refunding it are not the same
     * act — and the counters stay untouched here either way.
     */
    it('never touches the prep counters itself', () => {
      const body = bodyOf(prepMigration(), 'repeat_segment');
      expect(body).not.toMatch(/prep_pool_seconds_used|prep_bonus_seconds_used/i);
    });

    /** 🔴 Replaced in place: a drop would take the revokes of 20260617000000 with it. */
    it('is replaced in place, so its revokes survive', () => {
      const sql = prepMigration();
      expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+listening\.repeat_segment\s*\(/i);
      expect(sql).not.toMatch(/DROP\s+FUNCTION[^;]*listening\.repeat_segment/i);
    });

    /** The moderator's alone, as it has always been. Widening it is nobody's job here. */
    it('is still the moderator\'s alone', () => {
      const body = bodyOf(prepMigration(), 'repeat_segment');
      expect(body).toMatch(/role\s*=\s*'moderator'/i);
      expect(body).not.toMatch(/prep_speaker_id/i);
    });
  });

  describe('what the migration leaves alone', () => {
    /**
     * 🔴 `charge_segment_overrun` stays byte-identical. The invariant
     * `bonus_time_seconds + SUM(bonus_seconds_used) = 60` depends on its three
     * callers; this task adds a fourth kind of debit beside it, not inside it.
     */
    it('does not touch charge_segment_overrun', () => {
      expect(prepMigration()).not.toMatch(/FUNCTION\s+listening\.charge_segment_overrun/i);
    });
  });

  describe('the old prep functions', () => {
    /** Mid-speech prep is removed. Prep now hangs on the segment it is prep for. */
    it('drops both, and creates no replacement for either', () => {
      const sql = prepMigration();
      expect(sql).toMatch(/DROP\s+FUNCTION[^;]*listening\.start_prep_time\s*\(/i);
      expect(sql).toMatch(/DROP\s+FUNCTION[^;]*listening\.end_prep_time\s*\(/i);
      expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+listening\.start_prep_time\s*\(/i);
      expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+listening\.end_prep_time\s*\(/i);
    });
  });

  describe('permissions', () => {
    /**
     * 🔴 A newly created Postgres function grants EXECUTE to PUBLIC by default.
     * Migration 20260617000000 revoked the existing set after a June 2026 audit
     * found these RPCs callable by `anon` over POST /rest/v1/rpc/<fn> while
     * trusting a caller-supplied user id — an IDOR. A new function without a
     * revoke reopens exactly that.
     */
    it('revokes every function it newly creates from PUBLIC, anon and authenticated', () => {
      const sql = prepMigration();

      // 🔴 Not "every CREATE FUNCTION". `CREATE OR REPLACE` on a function that
      // does not already exist creates it, default PUBLIC grant and all, and a
      // test that only looked for the bare `CREATE FUNCTION` spelling would
      // wave exactly that through — the one thing it exists to catch. So: take
      // every definition, and subtract the ones that are genuinely
      // replacements, which is a fact about the applied tree, not about how
      // the statement is spelled.
      const defined = [...sql.matchAll(
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+listening\.([a-z_]+)\s*\(/gi,
      )].map((m) => m[1]);
      const replacing = defined.filter(alreadyApplied);
      const created = defined.filter((fn) => !alreadyApplied(fn));

      expect(created.length, 'the migration creates no new function').toBeGreaterThan(0);
      // Stated outright so that the partition failing silently is itself a
      // failure: these two are amended in place and keep the ACLs they have.
      expect(replacing.sort()).toEqual(['repeat_segment', 'start_segment']);

      for (const fn of created) {
        const revokes = [...sql.matchAll(
          new RegExp(`REVOKE\\s+(ALL|EXECUTE)[^;]*\\blistening\\.${fn}\\s*\\([^;]*;`, 'gi'),
        )].map((m) => m[0]);
        expect(revokes.length, `listening.${fn} is never revoked`).toBeGreaterThan(0);
        const revoked = revokes.join(' ');
        for (const grantee of ['PUBLIC', 'anon', 'authenticated']) {
          expect(revoked, `listening.${fn} is not revoked from ${grantee}`)
            .toMatch(new RegExp(`\\b${grantee}\\b`));
        }
      }
    });

    /** Client EXECUTE stays revoked; no GRANT rides along. */
    it('grants nothing back', () => {
      const grants = prepMigration().split('\n').filter((l) => /^\s*GRANT\s/i.test(l));
      expect(grants).toEqual([]);
    });
  });

  /**
   * The wrappers' half of the contract. The RPCs above refuse to be steered by
   * a caller-supplied speaker id; these pin that no such id is on its way.
   */
  describe('the wrappers that reach them', () => {
    const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
    const SEGMENT = '11111111-1111-4111-8111-111111111111';
    const SEAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const CALLER = '33333333-3333-4333-8333-333333333333';

    beforeEach(() => {
      query.mockReset();
      query.mockResolvedValue({ rows: [{ id: SEGMENT, status: 'upcoming' }] });
    });

    it('startPrep sends the named seat and the caller, and nothing else', async () => {
      await startPrep({ debateId: DEBATE, segmentId: SEGMENT, speakerId: SEAT, callerUserId: CALLER });
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).toMatch(/listening\.start_prep\(\$1, \$2, \$3, \$4\)/);
      expect(params).toEqual([DEBATE, SEGMENT, SEAT, CALLER]);
    });

    /**
     * 🔴 Three parameters, and no seat among them. Whose prep is running was
     * decided at prep start and written on the segment, so there is nothing
     * here for a caller to name — which is what makes the reload bug of
     * migration 20261203000622 unexpressible rather than merely fixed.
     */
    it('endPrep names no speaker at all', async () => {
      await endPrep({ debateId: DEBATE, segmentId: SEGMENT, callerUserId: CALLER });
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).toMatch(/listening\.end_prep\(\$1, \$2, \$3\)/);
      expect(params).toEqual([DEBATE, SEGMENT, CALLER]);
    });

    /** Neither wrapper moves a pool itself; the RPCs are the only writers. */
    it('neither wrapper writes a speaker pool of its own', async () => {
      await startPrep({ debateId: DEBATE, segmentId: SEGMENT, speakerId: SEAT, callerUserId: CALLER });
      await endPrep({ debateId: DEBATE, segmentId: SEGMENT, callerUserId: CALLER });
      for (const [sql] of query.mock.calls as [string, unknown[]][]) {
        expect(sql).not.toMatch(/UPDATE\s+listening\.debate_speakers/i);
      }
    });
  });
});
