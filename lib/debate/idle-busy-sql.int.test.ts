import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { lookup } from 'node:dns/promises';
import { CLOCK_RUNNING_SQL } from './idle-rules';
import { LD_PREP_TIME_SECONDS } from './segments';

/**
 * The one thing the idle watcher's unit tests cannot say: that Postgres agrees.
 *
 * Every other test of this feature hands `busy` to the rules as a boolean. The
 * predicate itself — the thing that decides whether a real sitting is running —
 * is only ever compared against a string. The bound could read `* 200` and
 * nothing but a literal in `abandon-watch.test.ts` would notice. So this one
 * executes `CLOCK_RUNNING_SQL` against the real schema, on both sides of both
 * arms' boundaries, and that is the whole of its job.
 *
 * 🔴 **It writes to the shared production instance**, which also serves Treasury
 * Tracker, Essentials and Transparent Motivations on a small compute size with a
 * daily Disk IO budget (ev-cto decision 0038). Three things make that
 * acceptable, and a change here must keep all three:
 *
 * 1. **Everything happens inside one transaction that is always rolled back.**
 *    Not insert-and-delete: a `ROLLBACK` in a `finally` cannot leave a row
 *    behind even if an assertion throws, the process is killed mid-run or the
 *    delete itself would have failed. No other session ever sees these rows.
 * 2. **Two rows, every query filtered by this debate's id.** Never an
 *    unfiltered read or aggregate (CLAUDE.md).
 * 3. **The debate is inserted `cancelled`, not `live`.** The predicate does not
 *    look at `debates.status`, so this costs nothing — and it means that even
 *    the impossible case of a committed row would be invisible to observers and
 *    to the production watcher, rather than a phantom live debate.
 *
 * **Gated by `IDLE_BUSY_SQL_TEST_URL`, which is also the connection string.**
 * Deliberately not a flag beside `DATABASE_TRANSACTION_POOLER_URL`: a gate that
 * can only be opened by someone typing a database URL cannot be opened by
 * accident in an environment that merely happens to have one configured. CI has
 * no credentials and a bare `npm test` skips this file entirely.
 *
 *     IDLE_BUSY_SQL_TEST_URL='postgresql://...' npx vitest run lib/debate/idle-busy-sql.int.test.ts
 *
 * **Better still, point it at a throwaway cluster** and touch nothing shared.
 * Anything with the two tables will do; `initdb` a scratch cluster, create
 * `listening.debates` and `listening.debate_segments` from
 * `supabase/migrations/20260420000000_create_listening_schema.sql` (drop the
 * `auth.users` references) plus the `paused_remaining_seconds`,
 * `prep_started_at`, `prep_paused_at` and `idle_warning_expires_at` columns, and pass
 * `?sslmode=disable`. That is how this was written and how both bounds were
 * shown to fail when widened to `* 200`.
 */

const CONNECTION = process.env.IDLE_BUSY_SQL_TEST_URL;

/** Obviously not a real debate, in case one ever escapes. */
const DEBATE = '0dd0dd00-dead-4ead-8ead-0dd0dd00dead';
const SEGMENT = '0dd0dd00-dead-4ead-8ead-0dd0dd005e65';
/** A 6-minute constructive, so the segment arm's bound is 12 minutes. */
const ALLOCATED_SECONDS = 360;

/** The predicate under test, asked of one row by id. Nothing else is read. */
const BUSY_SQL = `
  SELECT EXISTS (${CLOCK_RUNNING_SQL}) AS busy
    FROM listening.debates d
   WHERE d.id = $1`;

describe.skipIf(!CONNECTION)('CLOCK_RUNNING_SQL, against the database', () => {
  let pool: Pool;

  beforeAll(async () => {
    // An explicit IPv4 address, for the reason lib/db/pool.ts resolves one: the
    // OS may otherwise prefer an AAAA record the pooler does not answer on.
    // `lookup` rather than `resolve4` because this runs on developer machines,
    // where the configured resolver is often a local stub that refuses a direct
    // A query while the OS resolver answers it perfectly well.
    const url = new URL(CONNECTION!);
    const { address } = await lookup(url.hostname, { family: 4 });
    url.hostname = address;
    pool = new Pool({
      connectionString: url.toString(),
      // `?sslmode=disable` so this can be pointed at a throwaway local cluster
      // holding nothing but this schema, which is the better way to run it and
      // the one that touches no shared instance at all.
      ssl: url.searchParams.get('sslmode') === 'disable' ? false : { rejectUnauthorized: false },
      max: 1,
    });
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function busy(client: PoolClient): Promise<boolean> {
    const { rows } = await client.query<{ busy: boolean }>(BUSY_SQL, [DEBATE]);
    expect(rows).toHaveLength(1);
    return rows[0].busy;
  }

  it('reads a running clock as busy and an overdue one as quiet, on both arms', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO listening.debates (id, title, topic, format, pillar, scheduled_start, status)
         VALUES ($1, 'DELETE ME - idle predicate test', 'none', 'lincoln_douglas', 'connect', now(), 'cancelled')`,
        [DEBATE],
      );
      await client.query(
        `INSERT INTO listening.debate_segments
           (id, debate_id, segment_type, sequence_order, allocated_seconds, status)
         VALUES ($1, $2, 'affirmative_constructive', 1, $3, 'upcoming')`,
        [SEGMENT, DEBATE, ALLOCATED_SECONDS],
      );

      // Nothing has started: no segment, no prep.
      expect(await busy(client)).toBe(false);

      // --- the segment arm: now() < actual_start + allocated_seconds * 2 ---
      const setSegment = (secondsAgo: number) =>
        client.query(
          `UPDATE listening.debate_segments
              SET status = 'active',
                  prep_started_at = NULL,
                  paused_remaining_seconds = NULL,
                  actual_start = now() - make_interval(secs => $2)
            WHERE id = $1`,
          [SEGMENT, secondsAgo],
        );

      // A segment that started a minute ago is being run.
      await setSegment(60);
      expect(await busy(client)).toBe(true);

      // Inside twice its allotment, however generous the overrun.
      await setSegment(ALLOCATED_SECONDS * 2 - 60);
      expect(await busy(client)).toBe(true);

      // Past it: the November shape, a segment left 'active' for an hour with
      // nobody at the wheel. This is the case the whole feature exists for.
      await setSegment(3600);
      expect(await busy(client)).toBe(false);

      // And just past the bound, not only absurdly past it.
      await setSegment(ALLOCATED_SECONDS * 2 + 60);
      expect(await busy(client)).toBe(false);

      // A paused segment is quiet, whatever its clock says. Chris, 2026-12-04,
      // knowingly overriding the unbounded-pause note in 20261203143903.
      await setSegment(60);
      await client.query(
        `UPDATE listening.debate_segments SET paused_remaining_seconds = 120 WHERE id = $1`,
        [SEGMENT],
      );
      expect(await busy(client)).toBe(false);

      // --- the prep arm: now() < prep_started_at + LD_PREP_TIME_SECONDS * 2 ---
      const setPrep = (secondsAgo: number) =>
        client.query(
          `UPDATE listening.debate_segments
              SET status = 'upcoming',
                  actual_start = NULL,
                  paused_remaining_seconds = NULL,
                  prep_started_at = now() - make_interval(secs => $2)
            WHERE id = $1`,
          [SEGMENT, secondsAgo],
        );

      await setPrep(60);
      expect(await busy(client)).toBe(true);

      // The bound is derived, never typed: segments.ts is canonical (CLAUDE.md).
      await setPrep(LD_PREP_TIME_SECONDS * 2 - 60);
      expect(await busy(client)).toBe(true);

      await setPrep(LD_PREP_TIME_SECONDS * 2 + 60);
      expect(await busy(client)).toBe(false);

      // A prep the moderator has paused is quiet, as a paused segment is
      // (#163): the room is asked whether anyone is still there.
      await setPrep(60);
      await client.query(
        `UPDATE listening.debate_segments SET prep_paused_at = now() WHERE id = $1`,
        [SEGMENT],
      );
      expect(await busy(client)).toBe(false);
      await client.query(
        `UPDATE listening.debate_segments SET prep_paused_at = NULL WHERE id = $1`,
        [SEGMENT],
      );
      expect(await busy(client)).toBe(true);

      // An upcoming segment nobody has claimed prep on is quiet.
      await client.query(
        `UPDATE listening.debate_segments SET prep_started_at = NULL WHERE id = $1`,
        [SEGMENT],
      );
      expect(await busy(client)).toBe(false);
    } finally {
      // 🔴 Always, whatever happened above. Nothing from this test is committed.
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });
});
