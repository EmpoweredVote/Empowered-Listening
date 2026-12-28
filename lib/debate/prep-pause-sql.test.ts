import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const query = vi.fn();

// Arrow-wrapped: a vi.mock factory is hoisted above `query`'s declaration.
vi.mock('@/lib/db/pool', () => ({
  pool: { query: (...args: unknown[]) => query(...args) },
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
}));

import { pausePrep, resumePrep } from './transitions';

// ---------------------------------------------------------------------------
// The prep-pause migration (#163), read from source.
//
// This runs in CI, which has no database. It pins what the *file* says. What
// the functions *do* — pause, resume, and no second charged while paused, by
// every path that ends a paused prep — is `prep-pause-sql.int.test.ts`, which
// executes them against a scratch Postgres and is skipped here.
// ---------------------------------------------------------------------------

const MIGRATIONS = path.resolve(__dirname, '../../supabase/migrations');

function definitionOf(fn: string): RegExp {
  return new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'i');
}

/** The migration under test, found by the function only it creates. */
function migration(): { file: string; sql: string } {
  const defining = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => definitionOf('pause_prep').test(readFileSync(path.join(MIGRATIONS, f), 'utf8')));
  if (defining.length === 0) throw new Error('No migration defines listening.pause_prep');
  const file = path.join(MIGRATIONS, defining[defining.length - 1]);
  return { file, sql: readFileSync(file, 'utf8') };
}

/** SQL with `--` comments removed, so a comment that names a rule is not mistaken for code. */
function code(sql: string): string {
  // 🔴 `split(/\r?\n/)`, not `split('\n')`: on a CRLF checkout the latter
  // leaves `\r` at the end of every line, and `--.*$` cannot reach past it
  // (`.` does not match `\r`; `$` without `m` is end-of-string), so nothing
  // is stripped and these assertions read prose as SQL. See the test above.
  return sql.split(/\r?\n/).map((l) => l.replace(/--.*$/, '')).join('\n');
}

function bodyOf(sql: string, fn: string): string {
  const m = definitionOf(fn).exec(sql);
  if (!m) throw new Error(`This SQL does not define listening.${fn}`);
  const after = sql.slice(m.index);
  const end = after.indexOf('$$;');
  if (end === -1) throw new Error(`Could not find the end of listening.${fn}`);
  return after.slice(0, end);
}

const SQL = migration().sql;
const CODE = code(SQL);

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

describe('the prep-pause migration', () => {
  it('closes every dollar-quoted body it opens', () => {
    const opens = CODE.match(/AS\s+\$\$/gi)?.length ?? 0;
    const closes = CODE.match(/^\s*\$\$;/gim)?.length ?? 0;
    expect(opens).toBe(3);
    expect(closes).toBe(opens);
  });

  /**
   * 🔴 "Keep the existing segment pause unchanged." This file must not
   * redefine either segment function, nor drop anything — a DROP takes the
   * revokes of 20260617000000 with it.
   */
  it('leaves pause_segment and resume_segment alone, and drops nothing', () => {
    expect(CODE).not.toMatch(definitionOf('pause_segment'));
    expect(CODE).not.toMatch(definitionOf('resume_segment'));
    expect(CODE).not.toMatch(/DROP\s+FUNCTION/i);
  });

  it('adds the column idempotently', () => {
    expect(CODE).toMatch(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+prep_paused_at\s+timestamptz/i);
  });

  /**
   * 🔴 CREATE OR REPLACE everywhere, so a re-run (a version missing from
   * `schema_migrations`) no-ops instead of aborting on 42723 — and a revoke
   * from PUBLIC and from every client role on each, because a function that
   * did not exist before is granted to PUBLIC however it was created.
   */
  describe.each(['charge_prep', 'pause_prep', 'resume_prep'])('%s', (fn) => {
    it('is CREATE OR REPLACE, SECURITY DEFINER, with an empty search_path', () => {
      expect(CODE).toMatch(new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'i'));
      const body = bodyOf(CODE, fn);
      expect(body).toMatch(/SECURITY\s+DEFINER/i);
      expect(body).toMatch(/SET\s+search_path\s*=\s*''/i);
    });

    it('is revoked from PUBLIC and from anon, authenticated and service_role, and granted to nobody', () => {
      expect(CODE).toMatch(new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+listening\\.${fn}\\([^)]*\\)\\s+FROM\\s+PUBLIC`, 'i'));
      expect(CODE).toMatch(
        new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+listening\\.${fn}\\([^)]*\\)\\s+FROM\\s+anon,\\s*authenticated,\\s*service_role`, 'i'),
      );
    });
  });

  it('grants EXECUTE to nobody', () => {
    expect(CODE).not.toMatch(/\bGRANT\b/i);
  });

  describe.each(['pause_prep', 'resume_prep'])('%s', (fn) => {
    it('authorises the moderator of this debate and nobody else', () => {
      const body = bodyOf(CODE, fn);
      expect(body).toMatch(/ds\.role\s*=\s*'moderator'/i);
      expect(body).toMatch(/ds\.user_id\s*=\s*p_caller_user_id/i);
      expect(body).toMatch(/ds\.debate_id\s*=\s*p_debate_id/i);
      // Not the prep's owner: a debater cannot stop their own clock.
      expect(body).not.toMatch(/prep_speaker_id|ds\.id\s*=/i);
    });

    /** 🔴 The pause costs nobody, and neither press charges anything. */
    it('charges no pool and no counter', () => {
      const body = bodyOf(CODE, fn);
      expect(body).not.toMatch(/charge_prep|charge_segment_overrun/i);
      expect(body).not.toMatch(/UPDATE\s+listening\.debate_speakers/i);
      expect(body).not.toMatch(/prep_(pool|bonus)_seconds_used/i);
      expect(body).not.toMatch(/\b(prep|bonus)_time_seconds\b/i);
    });

    it('locks the segment and touches no other table', () => {
      const body = bodyOf(CODE, fn);
      expect(body).toMatch(/FROM\s+listening\.debate_segments[\s\S]*?FOR\s+UPDATE/i);
      expect(body).not.toMatch(/listening\.debates\b/i);
    });

    /** Leaves the segment `upcoming`: only a speech is ever `paused`. */
    it('never changes the segment status', () => {
      expect(bodyOf(CODE, fn)).not.toMatch(/SET[^;]*\bstatus\s*=/i);
    });
  });

  it('pause_prep refuses a segment with no prep running, and a prep already paused', () => {
    const body = bodyOf(CODE, 'pause_prep');
    expect(body).toMatch(/v_segment\.status\s*<>\s*'upcoming'\s+OR\s+v_segment\.prep_started_at\s+IS\s+NULL/i);
    expect(body).toMatch(/v_segment\.prep_paused_at\s+IS\s+NOT\s+NULL\s+THEN\s+RAISE/i);
    expect(body).toMatch(/SET\s+prep_paused_at\s*=\s*NOW\(\)/i);
  });

  /**
   * The issue's own design: resume rewrites the start forward by the pause,
   * which keeps the charge arithmetic untouched — and moves the force-end
   * floor by the same interval.
   */
  it('resume_prep shifts the start and the floor by the pause, and clears the stamp', () => {
    const body = bodyOf(CODE, 'resume_prep');
    expect(body).toMatch(/v_paused\s*:=\s*GREATEST\(\s*interval\s*'0'\s*,\s*NOW\(\)\s*-\s*v_segment\.prep_paused_at\s*\)/i);
    expect(body).toMatch(/prep_started_at\s*=\s*prep_started_at\s*\+\s*v_paused/i);
    expect(body).toMatch(/prep_time_end_time\s*=\s*prep_time_end_time\s*\+\s*v_paused/i);
    expect(body).toMatch(/prep_paused_at\s*=\s*NULL/i);
  });

  /**
   * 🔴 The one place either pool is debited measures to the pause. Every
   * path that ends a prep — end_prep, start_segment, repeat_segment and
   * endDebate — goes through it, so this one change covers all four.
   */
  it('charge_prep measures elapsed time to the pause, not to NOW(), and clears the stamp', () => {
    const body = bodyOf(CODE, 'charge_prep');
    expect(body).toMatch(
      /v_elapsed\s*:=[\s\S]*?COALESCE\(\s*v_segment\.prep_paused_at\s*,\s*NOW\(\)\s*\)\s*-\s*v_segment\.prep_started_at/i,
    );
    expect(body).toMatch(/prep_paused_at\s*=\s*NULL/i);
    // The owner is still read before the UPDATE that clears it.
    const read = body.search(/v_prep_owner\s*:=\s*v_segment\.prep_speaker_id/i);
    const clear = body.search(/prep_speaker_id\s*=\s*NULL/i);
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(clear);
  });

  /**
   * 🔴 Each refusal has to reach the moderator as a 403 or a 409 — the pause
   * route's patterns — and has to be ASCII, because an API apply
   * transliterates non-ASCII inside a literal.
   */
  it('raises only messages the pause route maps, all ASCII', () => {
    const literals = [...CODE.matchAll(/RAISE\s+EXCEPTION\s+'((?:[^']|'')*)'/gi)].map((m) => m[1]);
    expect(literals.length).toBeGreaterThanOrEqual(6);
    for (const msg of literals) {
      expect(msg, msg).toMatch(/not authorized|cannot pause|cannot resume|not found/i);
      expect(/^[\x20-\x7e]*$/.test(msg), `non-ASCII in: ${msg}`).toBe(true);
    }
  });

  it('keeps every COMMENT ON string ASCII', () => {
    const comments = [...CODE.matchAll(/COMMENT\s+ON\s+[\s\S]*?IS\s+'((?:[^']|'')*)'/gi)].map((m) => m[1]);
    expect(comments.length).toBeGreaterThan(0);
    for (const c of comments) expect(/^[\x20-\x7e]*$/.test(c), c).toBe(true);
  });
});

describe('pausePrep / resumePrep', () => {
  beforeEach(() => query.mockReset());

  it('call the matching RPC with debate, segment and caller', async () => {
    query.mockResolvedValue({ rows: [{ id: 'seg' }] });
    await pausePrep({ debateId: 'd', segmentId: 's', moderatorUserId: 'u' });
    expect(query).toHaveBeenLastCalledWith('SELECT * FROM listening.pause_prep($1, $2, $3)', ['d', 's', 'u']);
    await resumePrep({ debateId: 'd', segmentId: 's', moderatorUserId: 'u' });
    expect(query).toHaveBeenLastCalledWith('SELECT * FROM listening.resume_prep($1, $2, $3)', ['d', 's', 'u']);
  });

  it('throw when the RPC returns no row', async () => {
    query.mockResolvedValue({ rows: [] });
    await expect(pausePrep({ debateId: 'd', segmentId: 's', moderatorUserId: 'u' })).rejects.toThrow(/no rows/);
    await expect(resumePrep({ debateId: 'd', segmentId: 's', moderatorUserId: 'u' })).rejects.toThrow(/no rows/);
  });
});

// Kept beside the SQL it mirrors, so the two are read together.
describe('the file exists where the apply will look for it', () => {
  it('lives in supabase/migrations', () => {
    expect(existsSync(migration().file)).toBe(true);
  });
});
