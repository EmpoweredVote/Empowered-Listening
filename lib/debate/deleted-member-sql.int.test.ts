import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { DELETED_MEMBER_LABEL } from './deleted-member';
import { SHARE_LINKS_SQL, MODERATOR_TRANSCRIPT_GATE_SQL } from './owner-sql';
import { deletedMemberMigration } from '@/test/deleted-member-migration';

/**
 * The deleted-member trigger, executed. What happens to a seat when the
 * account behind it is deleted (ev-accounts D40, CA_0463 `ON DELETE SET NULL`):
 * the name is replaced with "Deleted member", the credentials line is cleared,
 * the seat is marked, and nobody can claim it afterwards.
 *
 * 🔴 **Scratch cluster only.** This builds its own `auth` and `listening`
 * schemas, so it refuses to run on any database that already has
 * `listening.debate_speakers` — which includes the shared production instance.
 * Everything runs in one transaction that is always rolled back.
 *
 * **Gated by `DELETED_MEMBER_SQL_TEST_URL`, which is also the connection
 * string.** CI has none, so a bare `npm test` skips this file.
 *
 *     initdb -D /tmp/dm && pg_ctl -D /tmp/dm -o '-p 54329' -l /tmp/dm.log start
 *     DELETED_MEMBER_SQL_TEST_URL='postgresql://localhost:54329/postgres?sslmode=disable' \
 *       npx vitest run lib/debate/deleted-member-sql.int.test.ts
 */

const CONNECTION = process.env.DELETED_MEMBER_SQL_TEST_URL;

const DEBATE = '0dd0dd00-dead-4ead-8ead-0dd0dd00dead';
const MOD_USER = '0dd0dd00-dead-4ead-8ead-00000000a001';
const AFF_USER = '0dd0dd00-dead-4ead-8ead-00000000a002';
const OTHER_USER = '0dd0dd00-dead-4ead-8ead-00000000a003';
const MOD_SEAT = '0dd0dd00-dead-4ead-8ead-00000000b001';
const AFF_SEAT = '0dd0dd00-dead-4ead-8ead-00000000b002';
const NEG_SEAT = '0dd0dd00-dead-4ead-8ead-00000000b003';
/** A second debate whose moderator still has an account: the positive control. */
const LIVE_DEBATE = '0dd0dd00-dead-4ead-8ead-0dd0dd00beef';
const LIVE_MOD_SEAT = '0dd0dd00-dead-4ead-8ead-00000000b004';

/**
 * The two tables as production has them after CA_0463: the columns the
 * trigger touches, the columns the two ownership statements select, and the
 * foreign keys with `ON DELETE SET NULL`. `topic` and `scheduled_start` are
 * here only because `SHARE_LINKS_SQL` reads them for the lobby header.
 */
const SCHEMA = `
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  CREATE SCHEMA listening;
  CREATE TABLE listening.debates (
    id uuid PRIMARY KEY,
    topic text NOT NULL,
    scheduled_start timestamptz NOT NULL,
    status text NOT NULL,
    created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
  );
  CREATE TABLE listening.debate_speakers (
    id uuid PRIMARY KEY,
    debate_id uuid REFERENCES listening.debates(id) ON DELETE CASCADE,
    user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    role text NOT NULL,
    display_name text NOT NULL,
    credentials text,
    bonus_time_seconds integer DEFAULT 60,
    livekit_identity text UNIQUE
  );`;

interface SeatRow {
  id: string;
  user_id: string | null;
  display_name: string;
  credentials: string | null;
  account_deleted_at: Date | null;
}

describe.skipIf(!CONNECTION)('deleted-member trigger, against a scratch database', () => {
  let pool: Pool;
  let client: PoolClient;

  beforeAll(async () => {
    pool = new Pool({ connectionString: CONNECTION, max: 1 });
    client = await pool.connect();
    const { rows } = await client.query(
      `SELECT to_regclass('listening.debate_speakers') IS NOT NULL AS exists`,
    );
    if (rows[0].exists) {
      throw new Error('refusing to run: this database already has listening.debate_speakers (scratch clusters only)');
    }
    await client.query('BEGIN');
    await client.query(SCHEMA);
    await client.query(deletedMemberMigration().sql);
    await client.query(
      `INSERT INTO auth.users (id) VALUES ($1), ($2), ($3)`,
      [MOD_USER, AFF_USER, OTHER_USER],
    );
    await client.query(
      `INSERT INTO listening.debates (id, topic, scheduled_start, status, created_by)
       VALUES ($1, 'Resolved: a topic', now(), 'scheduled', $2)`,
      [DEBATE, MOD_USER],
    );
    await client.query(
      `INSERT INTO listening.debate_speakers (id, debate_id, user_id, role, display_name, credentials, livekit_identity)
       VALUES ($1, $4, $5, 'moderator',   'Moderator Name', 'Teacher', 'i1'),
              ($2, $4, $6, 'affirmative', 'Aff Name',       'Student', 'i2'),
              ($3, $4, NULL, 'negative',  'Neg Name',       NULL,      'i3')`,
      [MOD_SEAT, AFF_SEAT, NEG_SEAT, DEBATE, MOD_USER, AFF_USER],
    );
    await client.query(
      `INSERT INTO listening.debates (id, topic, scheduled_start, status, created_by)
       VALUES ($1, 'Resolved: another topic', now(), 'completed', $2)`,
      [LIVE_DEBATE, OTHER_USER],
    );
    await client.query(
      `INSERT INTO listening.debate_speakers (id, debate_id, user_id, role, display_name, livekit_identity)
       VALUES ($1, $2, $3, 'moderator', 'Other Name', 'i4')`,
      [LIVE_MOD_SEAT, LIVE_DEBATE, OTHER_USER],
    );
    // The deletion itself, as ev-accounts does it: the account row goes, and
    // the foreign keys empty the links.
    await client.query(`DELETE FROM auth.users WHERE id IN ($1, $2)`, [MOD_USER, AFF_USER]);
  });

  afterAll(async () => {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    await pool?.end();
  });

  async function seatRow(id: string): Promise<SeatRow> {
    const { rows } = await client.query<SeatRow>(
      `SELECT id, user_id, display_name, credentials, account_deleted_at
         FROM listening.debate_speakers WHERE id = $1`,
      [id],
    );
    return rows[0];
  }

  it('replaces a deleted debater’s name and credentials, and marks the seat', async () => {
    const s = await seatRow(AFF_SEAT);
    expect(s.user_id).toBeNull();
    expect(s.display_name).toBe(DELETED_MEMBER_LABEL);
    expect(s.credentials).toBeNull();
    expect(s.account_deleted_at).not.toBeNull();
  });

  it('does the same for a deleted moderator', async () => {
    const s = await seatRow(MOD_SEAT);
    expect(s.display_name).toBe(DELETED_MEMBER_LABEL);
    expect(s.account_deleted_at).not.toBeNull();
  });

  it('control: leaves a seat nobody had claimed exactly as it was', async () => {
    const s = await seatRow(NEG_SEAT);
    expect(s.user_id).toBeNull();
    expect(s.display_name).toBe('Neg Name');
    expect(s.account_deleted_at).toBeNull();
  });

  it('empties debates.created_by without touching the debate', async () => {
    const { rows } = await client.query(
      `SELECT status, created_by FROM listening.debates WHERE id = $1`,
      [DEBATE],
    );
    expect(rows[0]).toEqual({ status: 'scheduled', created_by: null });
  });

  it('refuses, in the database, to give a deleted member’s seat to anyone else', async () => {
    await client.query('SAVEPOINT claim');
    await expect(
      client.query(`UPDATE listening.debate_speakers SET user_id = $1 WHERE id = $2`, [OTHER_USER, AFF_SEAT]),
    ).rejects.toThrow(/deleted/i);
    await client.query('ROLLBACK TO SAVEPOINT claim');
    expect((await seatRow(AFF_SEAT)).user_id).toBeNull();
  });

  it('still lets the rest of a deleted member’s seat change (the debate keeps running)', async () => {
    await client.query(
      `UPDATE listening.debate_speakers SET bonus_time_seconds = 30 WHERE id = $1`,
      [AFF_SEAT],
    );
    const s = await seatRow(AFF_SEAT);
    expect(s.display_name).toBe(DELETED_MEMBER_LABEL);
  });

  // The two ownership checks that read an emptied link. Each must answer
  // "not yours" for everyone — never match the NULL, never pick another person.
  it('share links: a debate whose creator was deleted belongs to nobody', async () => {
    for (const caller of [MOD_USER, OTHER_USER]) {
      const { rows } = await client.query(SHARE_LINKS_SQL, [DEBATE, caller]);
      expect(rows).toEqual([]);
    }
    // Control: the same statement does find a debate whose creator still exists.
    const own = await client.query(SHARE_LINKS_SQL, [LIVE_DEBATE, OTHER_USER]);
    expect(own.rows).toHaveLength(1);
  });

  it('moderator transcript: a deleted moderator’s debate opens for nobody', async () => {
    for (const caller of [MOD_USER, OTHER_USER]) {
      const { rows } = await client.query(MODERATOR_TRANSCRIPT_GATE_SQL, [DEBATE, caller]);
      expect(rows).toEqual([]);
    }
    const own = await client.query(MODERATOR_TRANSCRIPT_GATE_SQL, [LIVE_DEBATE, OTHER_USER]);
    expect(own.rows).toEqual([{ status: 'completed', moderator_name: 'Other Name' }]);
  });

  it('control: an unclaimed seat can still be claimed', async () => {
    await client.query(`UPDATE listening.debate_speakers SET user_id = $1 WHERE id = $2`, [OTHER_USER, NEG_SEAT]);
    const s = await seatRow(NEG_SEAT);
    expect(s.user_id).toBe(OTHER_USER);
    expect(s.display_name).toBe('Neg Name');
  });
});
