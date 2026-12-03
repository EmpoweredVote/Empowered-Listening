import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const query = vi.fn();

// Arrow-wrapped: a vi.mock factory is hoisted above `query`'s declaration, so
// anything it evaluates eagerly would read an uninitialised binding.
vi.mock('@/lib/db/pool', () => ({
  pool: { query: (...args: unknown[]) => query(...args) },
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
}));

import { endPrepTime } from './transitions';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const SEGMENT = '11111111-1111-4111-8111-111111111111';
const MODERATOR = '33333333-3333-4333-8333-333333333333';
/** The seat whose prep clock is actually running. */
const PREPPING = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
/** The seat the client names after a reload — the other debater. */
const NAMED_BY_CALLER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

// ---------------------------------------------------------------------------
// The deployed SQL, read from the migration tree.
//
// Review Focus 2 is a bug whose fix lives in plpgsql: the wrapper below hands
// the RPC a caller-supplied speaker id, and only the RPC can refuse to be
// steered by it. A mocked pool can pin the wrapper's half of that contract;
// the RPC's half is pinned by resolving the debit's target out of the function
// body that will be applied. Together they say: the id the caller names cannot
// move a pool the segment did not nominate.
//
// 🔴 This pins what the migration *file* says, not what the database does. A
// body applied by hand, or a file edited after its apply, would pass here and
// still be wrong in production; the filename-follows-the-apply rule in
// CLAUDE.md is what keeps the two in step. The database-side checks — `proacl`
// on both functions and `pg_proc.prosrc` read back — belong to the apply, and
// are recorded in the task report.
// ---------------------------------------------------------------------------

const MIGRATIONS = path.resolve(__dirname, '../../supabase/migrations');

/** A CREATE (OR REPLACE) of `fn` — a GRANT or REVOKE naming it is not a definition. */
function definitionOf(fn: string): RegExp {
  return new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'gi');
}

/**
 * The newest migration file that defines `fn`.
 *
 * 🔴 Caveat: this takes lexicographic filename order for apply order. CLAUDE.md
 * says that is not universally true here — three older `listening` migrations
 * carry round-number versions that do not match what is deployed. It holds for
 * the files that define these two functions, all of which are stamped
 * timestamps, and it would break if a round-numbered file were ever added that
 * redefined them. The other half of that caveat is below: this test reads the
 * repo, not the database.
 */
function definingFile(fn: string): string {
  const defining = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => definitionOf(fn).test(readFileSync(path.join(MIGRATIONS, f), 'utf8')));
  if (defining.length === 0) throw new Error(`No migration defines listening.${fn}`);
  return defining[defining.length - 1];
}

/** The body of that definition, from its header to the closing `$$;`. */
function deployedBody(fn: string): string {
  const sql = readFileSync(path.join(MIGRATIONS, definingFile(fn)), 'utf8');
  const starts = [...sql.matchAll(definitionOf(fn))];
  const after = sql.slice(starts[starts.length - 1].index);
  const end = after.indexOf('$$;');
  if (end === -1) throw new Error(`Could not find the end of listening.${fn}`);
  return after.slice(0, end);
}

/** Split a comma-separated argument list, respecting parentheses. */
function splitArgs(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of inner) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(current); current = ''; continue; }
    current += ch;
  }
  out.push(current);
  return out;
}

/**
 * Evaluate an id-valued plpgsql expression against `env`, following local
 * `v_x := …;` assignments and COALESCE. Anything else is unknown on purpose:
 * a body that decides the pool some other way should fail loudly here rather
 * than be waved through.
 */
function resolveId(expr: string, env: Record<string, string | null>, body: string, depth = 0): string | null {
  const e = expr.trim();
  if (depth > 5) throw new Error(`Gave up resolving "${expr}"`);
  const coalesce = /^COALESCE\s*\(([\s\S]+)\)$/i.exec(e);
  if (coalesce) {
    for (const arg of splitArgs(coalesce[1])) {
      const value = resolveId(arg, env, body, depth + 1);
      if (value !== null) return value;
    }
    return null;
  }
  if (e in env) return env[e];
  const assigned = new RegExp(`\\b${e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:=\\s*([^;]+);`).exec(body);
  if (assigned) return resolveId(assigned[1], env, body, depth + 1);
  throw new Error(`end_prep_time debits "${e}", which this test cannot resolve to a speaker id`);
}

/** The debit the function performs against the speaker's prep pool. */
const DEBIT = /UPDATE\s+listening\.debate_speakers\s+SET\s+prep_time_seconds[\s\S]*?WHERE\s+id\s*=\s*([^;]+);/i;

/** A bare plpgsql identifier, as opposed to an inline expression. */
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/i;

function debit(body: string): { target: string; at: number } {
  const match = DEBIT.exec(body);
  if (!match) throw new Error('end_prep_time no longer has a prep_time_seconds debit');
  return { target: match[1].trim(), at: match.index };
}

/** Where the body nulls the column, or -1. */
function clearsOwnerAt(body: string): number {
  return body.search(/prep_speaker_id\s*=\s*NULL/i);
}

/** Where the debit's target gets its value: its `:=`, or the debit itself if inline. */
function ownerReadAt(body: string): number {
  const { target, at } = debit(body);
  if (!IDENTIFIER.test(target)) return at;
  const assigned = new RegExp(`\\b${target}\\s*:=`).exec(body);
  return assigned ? assigned.index : at;
}

/**
 * Which `debate_speakers` row the deployed `end_prep_time` decrements.
 *
 * 🔴 This models evaluation order, and has to. The segment UPDATE ends in
 * `RETURNING * INTO v_segment`, so every read of `v_segment.prep_speaker_id`
 * *after* that statement sees the NULL it just wrote, not the owner recorded
 * at prep start. Resolving the expression without that rule scored the broken
 * body — an inline COALESCE moved below the UPDATE — as correct.
 */
function debitedSpeaker(segmentPrepSpeakerId: string | null, callerSpeakerId: string): string | null {
  const body = deployedBody('end_prep_time');
  const cleared = clearsOwnerAt(body);
  const staleByThen = cleared > -1 && ownerReadAt(body) > cleared;
  return resolveId(debit(body).target, {
    p_speaker_id: callerSpeakerId,
    'v_segment.prep_speaker_id': staleByThen ? null : segmentPrepSpeakerId,
  }, body);
}

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [{ id: SEGMENT, status: 'active', prep_speaker_id: null }] });
});

describe('whose prep is running', () => {
  /**
   * The headline. A moderator reloads mid-prep, loses the React state that was
   * the only record of whose prep it is, and the next "end prep" names the
   * wrong seat. The debit must follow the segment, not the request body.
   */
  it('debits the speaker the segment says is prepping, not the one the caller names', async () => {
    await endPrepTime({
      debateId: DEBATE,
      segmentId: SEGMENT,
      speakerId: NAMED_BY_CALLER,
      callerUserId: MODERATOR,
    });

    // The wrapper's half: one statement, the RPC, with the caller's id as $3
    // and nothing else the caller said reaching the database.
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/listening\.end_prep_time\(\$1, \$2, \$3, \$4\)/);
    expect(params).toEqual([DEBATE, SEGMENT, NAMED_BY_CALLER, MODERATOR]);

    // The RPC's half: given that call, against a segment whose prep belongs to
    // PREPPING, the pool that moves is PREPPING's.
    expect(debitedSpeaker(PREPPING, NAMED_BY_CALLER)).toBe(PREPPING);
  });

  /** The wrapper must not move a pool itself; the RPC is the only writer. */
  it('writes no speaker pool of its own', async () => {
    await endPrepTime({
      debateId: DEBATE, segmentId: SEGMENT, speakerId: NAMED_BY_CALLER, callerUserId: MODERATOR,
    });
    for (const [sql] of query.mock.calls as [string, unknown[]][]) {
      expect(sql).not.toMatch(/UPDATE\s+listening\.debate_speakers/i);
    }
  });

  /**
   * Prep already running when this deploys has no prep_speaker_id, and the
   * caller's id is the only one there is. That is what the COALESCE is for.
   */
  it('falls back to the caller when the segment names nobody', () => {
    expect(debitedSpeaker(null, NAMED_BY_CALLER)).toBe(NAMED_BY_CALLER);
  });

  /**
   * The owner has to be read before the segment UPDATE, which ends in
   * `RETURNING * INTO v_segment` and clears prep_speaker_id. Read after, the
   * COALESCE falls through to the caller every time — the bug intact, under a
   * migration claiming otherwise.
   */
  it('reads the owner before the update that clears it', () => {
    const body = deployedBody('end_prep_time');
    const cleared = clearsOwnerAt(body);
    expect(cleared, 'end_prep_time never clears prep_speaker_id').toBeGreaterThan(-1);

    // Unconditional on purpose. This assertion used to be wrapped in
    // `if (!/^COALESCE/i.test(target))`, which skipped it for exactly the
    // shape it exists to catch: an inline COALESCE sitting below the UPDATE,
    // reading the NULL that UPDATE just wrote and falling through to the
    // caller. The guard was silent on the one body it was written for.
    const { target } = debit(body);
    expect(target, 'the debit must target a variable captured before the clear')
      .toMatch(IDENTIFIER);
    const assigned = new RegExp(`\\b${target}\\s*:=`).exec(body);
    expect(assigned, `${target} is never assigned`).not.toBeNull();
    expect(assigned!.index, `${target} is assigned after prep_speaker_id is cleared`)
      .toBeLessThan(cleared);
  });

  /** Nothing to read at prep end unless prep start wrote it. */
  it('records the owner when prep starts', () => {
    expect(deployedBody('start_prep_time')).toMatch(/prep_speaker_id\s*=\s*p_speaker_id/);
  });

  /** The June 2026 revokes stay revoked: no GRANT rides along with the fix. */
  it('grants no client EXECUTE back', () => {
    const sql = readFileSync(path.join(MIGRATIONS, definingFile('end_prep_time')), 'utf8');
    const grants = sql.split('\n').filter((l) => /^\s*GRANT\s/i.test(l));
    expect(grants).toEqual([]);
  });
});
