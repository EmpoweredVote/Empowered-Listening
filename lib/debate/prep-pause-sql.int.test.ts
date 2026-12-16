import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { Pool, type PoolClient } from 'pg';

/**
 * Pausing a running prep, executed against real Postgres (issue #163).
 *
 * `prep-pause-sql.test.ts` pins what the migration *says*; this one shows what
 * the functions *do*: pause and resume a prep window, and prove that the
 * seconds spent paused are charged to nobody, by every path that can end a
 * paused prep.
 *
 * 🔴 **Point it at a throwaway cluster, never at the shared instance.** It
 * inserts into `auth.users` (the speaker seats' foreign key), which the shared
 * instance must never be asked to do, even inside a transaction. To run it:
 *
 *     initdb a scratch cluster, create the roles anon / authenticated /
 *     service_role, a schema `auth` with `auth.users(id uuid primary key)` and
 *     `auth.uid()`, and a publication `supabase_realtime`; apply every file in
 *     supabase/migrations/ in order (skip the two *_remote_ev_platform.sql);
 *     then
 *
 *     PREP_PAUSE_SQL_TEST_URL='postgresql://postgres@localhost:5432/scratch?sslmode=disable' \
 *       npx vitest run lib/debate/prep-pause-sql.int.test.ts
 *
 * That is how this was written. CI has no database, and a bare `npm test`
 * skips the file.
 *
 * Every test runs inside one transaction that is rolled back in `afterEach`,
 * so nothing it writes survives even an assertion failure.
 *
 * 🔴 **`NOW()` is fixed for the length of a transaction.** So time is moved by
 * writing the timestamps directly, relative to `NOW()`: "prep started 100s
 * ago, paused 60s ago" is two UPDATEs, and every function under test reads the
 * same `NOW()` the setup did. The arithmetic is exact as a result — no sleeps,
 * no tolerance.
 */

const CONNECTION = process.env.PREP_PAUSE_SQL_TEST_URL;

const DEBATE = '0dd0dd00-dead-4ead-8ead-0dd0dd00dea1';
const MOD_USER = '0dd0dd00-dead-4ead-8ead-00000000a001';
const AFF_USER = '0dd0dd00-dead-4ead-8ead-00000000a002';
const NEG_USER = '0dd0dd00-dead-4ead-8ead-00000000a003';
const MOD_SEAT = '0dd0dd00-dead-4ead-8ead-00000000b001';
const AFF_SEAT = '0dd0dd00-dead-4ead-8ead-00000000b002';
const NEG_SEAT = '0dd0dd00-dead-4ead-8ead-00000000b003';
/** AC, completed. */
const AC = '0dd0dd00-dead-4ead-8ead-00000000c001';
/** CX by Negative: its prep window is Negative's. */
const CX1 = '0dd0dd00-dead-4ead-8ead-00000000c002';

describe.skipIf(!CONNECTION)('pause_prep / resume_prep against real Postgres', () => {
  let pool: Pool;
  let client: PoolClient;

  beforeAll(() => {
    pool = new Pool({ connectionString: CONNECTION, max: 1 });
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`INSERT INTO auth.users (id) VALUES ($1), ($2), ($3)`, [MOD_USER, AFF_USER, NEG_USER]);
    await client.query(
      `INSERT INTO listening.debates (id, title, topic, format, pillar, scheduled_start, status, between_segments)
       VALUES ($1, 'prep pause test', 'prep pause test', 'lincoln_douglas', 'connect', NOW(), 'live', 'prep')`,
      [DEBATE],
    );
    await client.query(
      `INSERT INTO listening.debate_speakers (id, debate_id, user_id, role, display_name, prep_time_seconds, bonus_time_seconds)
       VALUES ($1, $4, $5, 'moderator', 'Moderator', 240, 60),
              ($2, $4, $6, 'affirmative', 'Aff', 240, 60),
              ($3, $4, $7, 'negative', 'Neg', 240, 60)`,
      [MOD_SEAT, AFF_SEAT, NEG_SEAT, DEBATE, MOD_USER, AFF_USER, NEG_USER],
    );
    await client.query(
      `INSERT INTO listening.debate_segments (id, debate_id, segment_type, speaker_id, sequence_order, allocated_seconds, status)
       VALUES ($1, $3, 'affirmative_constructive', $4, 1, 360, 'completed'),
              ($2, $3, 'cross_examination_by_neg', NULL, 2, 180, 'upcoming')`,
      [AC, CX1, DEBATE, AFF_SEAT],
    );
    // The gap after AC: Negative's prep, started the ordinary way.
    await client.query(`SELECT listening.start_prep($1, $2, $3, $4)`, [DEBATE, CX1, NEG_SEAT, MOD_USER]);
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  /** Move the running prep's start `seconds` into the past (and its floor with it). */
  async function prepStartedAgo(seconds: number) {
    await client.query(
      `UPDATE listening.debate_segments
          SET prep_started_at    = NOW() - make_interval(secs => $2),
              prep_time_end_time = NOW() - make_interval(secs => $2) + interval '300 seconds'
        WHERE id = $1`,
      [CX1, seconds],
    );
  }

  /** Pretend the pause began `seconds` ago. */
  async function pausedAgo(seconds: number) {
    await client.query(
      `UPDATE listening.debate_segments SET prep_paused_at = NOW() - make_interval(secs => $2) WHERE id = $1`,
      [CX1, seconds],
    );
  }

  async function segment() {
    const { rows } = await client.query(
      `SELECT status, prep_started_at, prep_paused_at, prep_time_end_time, prep_speaker_id,
              prep_pool_seconds_used, prep_bonus_seconds_used,
              EXTRACT(EPOCH FROM (NOW() - prep_started_at))::int AS started_ago,
              EXTRACT(EPOCH FROM (prep_time_end_time - NOW()))::int AS floor_in
         FROM listening.debate_segments WHERE id = $1`,
      [CX1],
    );
    return rows[0];
  }

  async function negPools() {
    const { rows } = await client.query(
      `SELECT prep_time_seconds, bonus_time_seconds FROM listening.debate_speakers WHERE id = $1`,
      [NEG_SEAT],
    );
    return rows[0] as { prep_time_seconds: number; bonus_time_seconds: number };
  }

  async function expectRefusal(sql: string, params: unknown[], pattern: RegExp) {
    await client.query('SAVEPOINT refusal');
    await expect(client.query(sql, params)).rejects.toThrow(pattern);
    await client.query('ROLLBACK TO SAVEPOINT refusal');
  }

  it('pause stamps the prep and charges nobody; the row stays upcoming and still a prep', async () => {
    await prepStartedAgo(100);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);

    const s = await segment();
    expect(s.status).toBe('upcoming');
    expect(s.prep_started_at).not.toBeNull();
    expect(s.prep_paused_at).not.toBeNull();
    expect(s.prep_speaker_id).toBe(NEG_SEAT);
    expect(s.prep_pool_seconds_used).toBe(0);
    expect(await negPools()).toEqual({ prep_time_seconds: 240, bonus_time_seconds: 60 });
  });

  it('resume shifts the start and the force-end floor forward by exactly the pause', async () => {
    // Started 100s ago; paused 60s ago: 40s of thinking before the pause.
    await prepStartedAgo(100);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await pausedAgo(60);

    await client.query(`SELECT listening.resume_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);

    const s = await segment();
    expect(s.prep_paused_at).toBeNull();
    expect(s.started_ago).toBe(40);
    // The floor was 300s after the original start: 200s from now before the
    // pause, plus the 60s pause.
    expect(s.floor_in).toBe(260);
    expect(await negPools()).toEqual({ prep_time_seconds: 240, bonus_time_seconds: 60 });
  });

  it('pause then resume then end_prep charges only the unpaused seconds', async () => {
    await prepStartedAgo(100);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await pausedAgo(60);
    await client.query(`SELECT listening.resume_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);

    await client.query(`SELECT listening.end_prep($1, $2, $3)`, [DEBATE, CX1, NEG_USER]);

    expect(await negPools()).toEqual({ prep_time_seconds: 200, bonus_time_seconds: 60 });
    const s = await segment();
    expect(s.prep_pool_seconds_used).toBe(40);
    expect(s.prep_started_at).toBeNull();
    expect(s.prep_paused_at).toBeNull();
  });

  it('the moderator\'s Start during a pause charges up to the pause and not a second of it', async () => {
    await prepStartedAgo(100);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await pausedAgo(60);

    await client.query(`SELECT listening.start_segment($1, $2, $3, 180)`, [DEBATE, CX1, MOD_USER]);

    expect(await negPools()).toEqual({ prep_time_seconds: 200, bonus_time_seconds: 60 });
    const s = await segment();
    expect(s.status).toBe('active');
    expect(s.prep_pool_seconds_used).toBe(40);
    expect(s.prep_paused_at).toBeNull();
  });

  it('a retake during a pause charges up to the pause', async () => {
    await prepStartedAgo(100);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await pausedAgo(60);

    await client.query(`SELECT listening.repeat_segment($1, $2, $3, 360)`, [DEBATE, AC, MOD_USER]);

    expect(await negPools()).toEqual({ prep_time_seconds: 200, bonus_time_seconds: 60 });
    expect((await segment()).prep_paused_at).toBeNull();
  });

  it('a pause that outlasts both pools still charges only what ran before it', async () => {
    // Ten seconds of thinking, then an hour-long outage.
    await prepStartedAgo(3610);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await pausedAgo(3600);

    await client.query(`SELECT listening.charge_prep($1)`, [CX1]);

    expect(await negPools()).toEqual({ prep_time_seconds: 230, bonus_time_seconds: 60 });
  });

  it('two pauses in one window are each forgiven', async () => {
    // First window: 20s of thinking, then a 90s pause, resumed now.
    await prepStartedAgo(110);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await pausedAgo(90);
    await client.query(`SELECT listening.resume_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    expect((await segment()).started_ago).toBe(20);
    // NOW() cannot move inside the transaction, so the second window is
    // restated rather than lived: 35s of thinking in all (the 20 above plus
    // 15 more), then a second pause of 45s.
    await prepStartedAgo(80);
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await pausedAgo(45);
    await client.query(`SELECT listening.resume_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);

    await client.query(`SELECT listening.end_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);

    expect(await negPools()).toEqual({ prep_time_seconds: 205, bonus_time_seconds: 60 });
  });

  it('refuses everyone but the moderator, and refuses out-of-state presses with a 409 message', async () => {
    await expectRefusal(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, NEG_USER], /not authorized/i);
    await expectRefusal(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, null], /not authorized/i);
    await expectRefusal(`SELECT listening.resume_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER], /cannot resume/i);

    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await expectRefusal(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER], /cannot pause/i);
    await expectRefusal(`SELECT listening.resume_prep($1, $2, $3)`, [DEBATE, CX1, AFF_USER], /not authorized/i);

    // A segment with no prep at all.
    await expectRefusal(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, AC, MOD_USER], /cannot pause/i);
  });

  it('a paused prep is still a prep: start_prep will not open a second one over it', async () => {
    await client.query(`SELECT listening.pause_prep($1, $2, $3)`, [DEBATE, CX1, MOD_USER]);
    await expectRefusal(
      `SELECT listening.start_prep($1, $2, $3, $4)`,
      [DEBATE, CX1, NEG_SEAT, MOD_USER],
      /already running/i,
    );
  });

  it('segment pause is unchanged: it still refuses an upcoming row with a prep on it', async () => {
    await expectRefusal(`SELECT listening.pause_segment($1, $2, $3)`, [DEBATE, CX1, MOD_USER], /cannot pause/i);
  });
});
