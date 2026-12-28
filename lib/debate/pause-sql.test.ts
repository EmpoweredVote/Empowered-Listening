import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const query = vi.fn();

// Arrow-wrapped: a vi.mock factory is hoisted above `query`'s declaration.
vi.mock('@/lib/db/pool', () => ({
  pool: { query: (...args: unknown[]) => query(...args) },
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
}));

import { pauseSegment, resumeSegment } from './transitions';

// ---------------------------------------------------------------------------
// The pause migration, read from source.
//
// Pause is moderator-only and costs nobody anything, and both halves of that
// are plpgsql: the app connects as `postgres` through `getPool()` and bypasses
// RLS, so a rule that is only in TypeScript is not a rule. These assertions
// read the SQL that will be applied, the way `prep-sql.test.ts` does. They pin
// what the *file* says, not what the database does; `pg_proc.proacl` and
// `prosrc` read back after the apply are the other half.
//
// 🔴 Two locations, on purpose. Applying to the shared instance is the
// controller's call, and a migration's filename follows the version the apply
// assigns (CLAUDE.md), so the SQL is staged outside `supabase/migrations/`
// until then. The applied tree is searched first and staging is the fallback.
// ---------------------------------------------------------------------------

const REPO = path.resolve(__dirname, '../..');
const SOURCES = [
  path.join(REPO, 'supabase/migrations'),
  path.join(REPO, '.superpowers/sdd/2026-12-03-between-segment-prep'),
];

function definitionOf(fn: string): RegExp {
  return new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'i');
}

/** The newest file, applied tree first and then staging, that defines `fn`. */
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

/** The migration under test, found by the function only it creates. */
function pauseMigrationSource(): { file: string; sql: string } {
  return sourceDefining('pause_segment');
}

function pauseMigration(): string {
  return pauseMigrationSource().sql;
}

/**
 * Whether `fn` exists in the applied tree *outside* the migration under test.
 *
 * 🔴 Excluded by the path the migration was read from. Once the controller
 * applies and commits this file into `supabase/migrations/`, a scan that
 * includes it finds its own definitions, every function reads as already
 * applied, `created` collapses to empty and the revoke guard goes green by
 * having nothing left to check. The non-empty assertion below is what makes
 * that visible.
 */
function alreadyApplied(fn: string): boolean {
  const self = pauseMigrationSource().file;
  const dir = path.join(REPO, 'supabase/migrations');
  if (!existsSync(dir)) return false;
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => path.join(dir, f))
    .filter((f) => f !== self)
    .some((f) => definitionOf(fn).test(readFileSync(f, 'utf8')));
}

function bodyOf(sql: string, fn: string): string {
  const start = new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'gi');
  const starts = [...sql.matchAll(start)];
  if (starts.length === 0) throw new Error(`This SQL does not define listening.${fn}`);
  const after = sql.slice(starts[starts.length - 1].index);
  const end = after.indexOf('$$;');
  if (end === -1) throw new Error(`Could not find the end of listening.${fn}`);
  return after.slice(0, end);
}

/** SQL with `--` comments removed, so a comment that names a rule is not mistaken for code. */
function code(sql: string): string {
  // 🔴 `split(/\r?\n/)`, not `split('\n')`: on a CRLF checkout the latter
  // leaves `\r` at the end of every line, and `--.*$` cannot reach past it
  // (`.` does not match `\r`; `$` without `m` is end-of-string), so nothing
  // is stripped and these assertions read prose as SQL. See the test above.
  return sql.split(/\r?\n/).map((l) => l.replace(/--.*$/, '')).join('\n');
}

/**
 * 🔴 The comment stripper has to survive a CRLF checkout.
 *
 * `.` does not match `\r`, and `$` without the `m` flag matches only
 * end-of-string, so `/--.*$/` applied to lines from `split('\n')` strips
 * nothing at all when the working tree has CRLF endings. Every assertion that
 * reads `CODE` then matches the file's prose as well as its SQL — which is
 * how `grants EXECUTE to nobody` came to fail on the very comment that says
 * no GRANT is in the file (Windows only, 2026-12-16).
 *
 * Written with explicit `\r\n` so it fails on a LF checkout too: on CI, where
 * the bug cannot reproduce, this is the only thing holding the line.
 */
it('strips a comment from a CRLF line, not only an LF one', () => {
  expect(code('SELECT 1; -- no GRANT here\r\nSELECT 2;')).not.toMatch(/\bGRANT\b/i);
});

describe('the pause migration', () => {
  /**
   * A file nobody can execute until the controller applies it has to at least
   * parse. A function body closed with `$;` instead of `$$;` leaves Postgres
   * reading everything up to the next `$$` as one string, and this suite once
   * passed such a file because `bodyOf` only looks for the next `$$;` and says
   * nothing about the ones that never closed. So the dollar-quote delimiters
   * are checked as structure: every `AS $$` is closed by a `$$;` before the
   * next one opens, and the delimiters balance.
   */
  describe('structure', () => {
    it('closes every dollar-quoted body it opens, in order', () => {
      const sql = code(pauseMigration());

      // Every `$$` token, in order, labelled by what it is. An opener is the
      // `AS $$` of a function header; a closer is a `$$` that ends a statement.
      const tokens = [...sql.matchAll(/(AS\s+)?\$\$(;)?/gi)].map((m) => ({
        text: m[0],
        opens: m[1] !== undefined,
        closes: m[2] !== undefined && m[1] === undefined,
      }));

      const openers = tokens.filter((t) => t.opens).length;
      expect(openers, 'the migration opens no function body').toBeGreaterThan(0);
      expect(tokens.length, 'the number of $$ delimiters is odd, so one is unbalanced').toBe(openers * 2);

      // Strictly alternating: open, close, open, close.
      tokens.forEach((t, i) => {
        if (i % 2 === 0) expect(t.opens, `delimiter ${i + 1} (${t.text}) should open a body`).toBe(true);
        else expect(t.closes, `delimiter ${i + 1} (${t.text}) should close a body with $$;`).toBe(true);
      });

      // A lone `$;` is the typo that motivated this test.
      expect(sql).not.toMatch(/^\s*\$;/m);
    });
  });

  describe.each(['pause_segment', 'resume_segment'])('%s', (fn) => {
    /**
     * The moderator's alone. Matched on the seat's role AND the caller's
     * user_id within this debate; a NULL caller matches nothing because `=`
     * against NULL is NULL, not true.
     */
    it('authorises the moderator and nobody else', () => {
      const body = code(bodyOf(pauseMigration(), fn));
      expect(body).toMatch(/ds\.role\s*=\s*'moderator'/i);
      expect(body).toMatch(/ds\.user_id\s*=\s*p_caller_user_id/i);
      expect(body).toMatch(/ds\.debate_id\s*=\s*p_debate_id/i);
      expect(body).not.toMatch(/prep_speaker_id|ds\.id\s*=/i);
      const guard = /IF\s+NOT\s+EXISTS\s*\(/i.exec(body);
      expect(guard, `${fn} has no authorisation guard`).not.toBeNull();
      expect(body.slice(guard!.index, guard!.index + 600)).toMatch(/RAISE\s+EXCEPTION\s+'Not authorized/i);
    });

    /**
     * 🔴 Pause costs nobody. The whole reason it is a separate act from prep
     * is that a debater who loses ninety seconds to somebody else's dead
     * microphone must not pay for it out of their own pool.
     */
    it('charges no pool and no prep counter for the pause itself', () => {
      const body = code(bodyOf(pauseMigration(), fn));
      expect(body).not.toMatch(/charge_prep/i);
      expect(body).not.toMatch(/UPDATE\s+listening\.debate_speakers/i);
      expect(body).not.toMatch(/\bbonus_time_seconds\b/i);
      expect(body).not.toMatch(/\bprep_time_seconds\b/i);
      expect(body).not.toMatch(/prep_(pool|bonus)_seconds_used/i);
    });

    it('runs with an empty search_path as a SECURITY DEFINER', () => {
      const body = bodyOf(pauseMigration(), fn);
      expect(body).toMatch(/SECURITY\s+DEFINER/i);
      expect(body).toMatch(/SET\s+search_path\s*=\s*''/i);
    });
  });

  describe('pause_segment', () => {
    it('only pauses a running segment, and refuses anything else', () => {
      const body = code(bodyOf(pauseMigration(), 'pause_segment'));
      const guard = /IF\s+[^;]*v_segment\.status\s*(<>|!=)\s*'active'[^;]*THEN\s+RAISE\s+EXCEPTION/i.exec(body);
      expect(guard, 'pause_segment does not refuse a segment that is not active').not.toBeNull();
    });

    it('snapshots end_time - NOW(), nulls end_time and sets paused', () => {
      const body = code(bodyOf(pauseMigration(), 'pause_segment'));
      expect(body).toMatch(/paused_remaining_seconds\s*=\s*v_remaining/i);
      expect(body).toMatch(/v_remaining\s*:=[^;]*end_time\s*-\s*NOW\(\)/i);
      expect(body).toMatch(/end_time\s*=\s*NULL/i);
      expect(body).toMatch(/status\s*=\s*'paused'/i);
    });

    /**
     * 🔴 Pause stops a clock, so it charges through charge_segment_overrun —
     * BEFORE it pauses. A paused segment charges 0 by that function's own rule,
     * so a pause-then-End would otherwise erase the bonus seconds already
     * spoken. The call must precede the UPDATE that changes status and nulls
     * end_time, and the seconds are accumulated, never assigned.
     */
    it('charges the overrun through charge_segment_overrun before it pauses', () => {
      const body = code(bodyOf(pauseMigration(), 'pause_segment'));
      const charged = body.search(/v_used\s*:=\s*listening\.charge_segment_overrun\(\s*p_segment_id\s*\)/i);
      expect(charged, 'pause_segment never charges the overrun').toBeGreaterThan(-1);
      const update = body.search(/UPDATE\s+listening\.debate_segments/i);
      expect(update).toBeGreaterThan(-1);
      expect(charged, 'the charge must run before the UPDATE that pauses').toBeLessThan(update);
      expect(body.slice(update)).toMatch(
        /bonus_seconds_used\s*=\s*COALESCE\(\s*bonus_seconds_used\s*,\s*0\s*\)\s*\+\s*v_used/i,
      );
      expect(body).not.toMatch(/bonus_seconds_used\s*=\s*v_used/i);
    });

    it('resume charges nothing at all', () => {
      const body = code(bodyOf(pauseMigration(), 'resume_segment'));
      expect(body).not.toMatch(/charge_segment_overrun|_seconds_used/i);
    });

    /**
     * The snapshot is clamped. The overrun is settled at pause time (above), so
     * a negative remainder would put end_time back in the past on resume and
     * charge the same seconds a second time.
     */
    it('clamps the snapshot at zero', () => {
      const body = code(bodyOf(pauseMigration(), 'pause_segment'));
      expect(body).toMatch(/v_remaining\s*:=\s*GREATEST\(\s*0\s*,[^;]*end_time\s*-\s*NOW\(\)/i);
    });

    /** A pause is unbounded: no cap, no timer, no auto-resume. */
    it('sets no deadline of its own', () => {
      const body = code(bodyOf(pauseMigration(), 'pause_segment'));
      expect(body).not.toMatch(/prep_time_end_time|pg_sleep/i);
    });
  });

  describe('resume_segment', () => {
    it('only resumes a paused segment that has a snapshot', () => {
      const body = code(bodyOf(pauseMigration(), 'resume_segment'));
      expect(body).toMatch(/v_segment\.status\s*(<>|!=)\s*'paused'/i);
      expect(body).toMatch(/v_segment\.paused_remaining_seconds\s+IS\s+NULL/i);
      expect(body).toMatch(/RAISE\s+EXCEPTION/i);
    });

    it('restores end_time from the snapshot, clears it and returns to active', () => {
      const body = code(bodyOf(pauseMigration(), 'resume_segment'));
      expect(body).toMatch(/end_time\s*=\s*NOW\(\)\s*\+\s*\(\s*v_segment\.paused_remaining_seconds\s*\|\|\s*' seconds'\s*\)::interval/i);
      expect(body).toMatch(/paused_remaining_seconds\s*=\s*NULL/i);
      expect(body).toMatch(/status\s*=\s*'active'/i);
    });
  });

  describe('permissions', () => {
    it('revokes pause_segment and resume_segment from PUBLIC, anon, authenticated and service_role', () => {
      // Comment-stripped: a commented-out REVOKE must not satisfy these.
      const sql = code(pauseMigration());

      // Not "every CREATE FUNCTION": `CREATE OR REPLACE` on a function that does
      // not already exist creates it, default PUBLIC grant and all. Take every
      // definition and subtract the genuine replacements, which is a fact about
      // the applied tree rather than about how the statement is spelled.
      const defined = [...sql.matchAll(
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+listening\.([a-z_]+)\s*\(/gi,
      )].map((m) => m[1]);
      const created = defined.filter((fn) => !alreadyApplied(fn));

      // Without this the guard can pass by having nothing left to check.
      expect(created.length, 'the migration creates no new function').toBeGreaterThan(0);
      expect([...created].sort()).toEqual(['pause_segment', 'resume_segment']);
      expect([...defined].sort()).toEqual(['pause_segment', 'resume_segment']);

      for (const fn of created) {
        const revokes = [...sql.matchAll(
          new RegExp(`REVOKE\\s+(ALL|EXECUTE)[^;]*\\blistening\\.${fn}\\s*\\([^;]*;`, 'gi'),
        )].map((m) => m[0]);
        expect(revokes.length, `listening.${fn} is never revoked`).toBeGreaterThan(0);
        const revoked = revokes.join(' ');
        for (const grantee of ['PUBLIC', 'anon', 'authenticated', 'service_role']) {
          expect(revoked, `listening.${fn} is not revoked from ${grantee}`)
            .toMatch(new RegExp(`\\b${grantee}\\b`));
        }
      }
    });

    it('grants nothing back', () => {
      const grants = pauseMigration().split('\n').filter((l) => /^\s*GRANT\s/i.test(l));
      expect(grants).toEqual([]);
    });
  });

  describe('what it leaves alone', () => {
    it('does not redefine any charge function', () => {
      expect(code(pauseMigration())).not.toMatch(/FUNCTION\s+listening\.charge_/i);
    });
  });
});

describe('the wrappers that reach it', () => {
  const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
  const SEGMENT = '11111111-1111-4111-8111-111111111111';
  const MOD = '33333333-3333-4333-8333-333333333333';

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [{ id: SEGMENT, status: 'paused' }] });
  });

  it('pauseSegment sends the debate, the segment and the caller', async () => {
    const row = await pauseSegment({ debateId: DEBATE, segmentId: SEGMENT, moderatorUserId: MOD });
    expect(row).toEqual({ id: SEGMENT, status: 'paused' });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/listening\.pause_segment\(\$1, \$2, \$3\)/);
    expect(params).toEqual([DEBATE, SEGMENT, MOD]);
  });

  it('resumeSegment sends the debate, the segment and the caller', async () => {
    await resumeSegment({ debateId: DEBATE, segmentId: SEGMENT, moderatorUserId: MOD });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/listening\.resume_segment\(\$1, \$2, \$3\)/);
    expect(params).toEqual([DEBATE, SEGMENT, MOD]);
  });

  it('neither wrapper writes a speaker pool of its own', async () => {
    await pauseSegment({ debateId: DEBATE, segmentId: SEGMENT, moderatorUserId: MOD });
    await resumeSegment({ debateId: DEBATE, segmentId: SEGMENT, moderatorUserId: MOD });
    for (const [sql] of query.mock.calls as [string, unknown[]][]) {
      expect(sql).not.toMatch(/UPDATE\s+listening\.debate_speakers/i);
    }
  });
});
