import 'server-only';
import { pool } from '@/lib/db/pool';

export interface SegmentRow {
  id: string; debate_id: string; segment_type: string; speaker_id: string | null;
  sequence_order: number; allocated_seconds: number; bonus_seconds_used: number;
  status: 'upcoming' | 'active' | 'completed' | 'paused';
  actual_start: string | null; actual_end: string | null;
  end_time: string | null; prep_time_end_time: string | null;
  /** Non-null exactly while a prep is running for this segment. See `startPrep`. */
  prep_started_at: string | null;
  prep_pool_seconds_used: number;
  prep_bonus_seconds_used: number;
}

export async function startSegment(args: {
  debateId: string; segmentId: string; moderatorUserId: string; durationSeconds: number;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.start_segment($1, $2, $3, $4)`,
    [args.debateId, args.segmentId, args.moderatorUserId, args.durationSeconds],
  );
  if (rows.length === 0) throw new Error('start_segment returned no rows');
  return rows[0];
}

/**
 * `callerUserId`, not `moderatorUserId`: since #136 the caller may be the
 * speaker whose segment it is, and `listening.end_segment`'s third parameter
 * was renamed `p_caller_user_id` to match (migration 20261202140746). The
 * name follows the prep functions below, which took `callerUserId` already.
 * `startSegment` and `repeatSegment` stay the moderator's alone.
 */
export async function endSegment(args: {
  debateId: string; segmentId: string; callerUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.end_segment($1, $2, $3)`,
    [args.debateId, args.segmentId, args.callerUserId],
  );
  if (rows.length === 0) throw new Error('end_segment returned no rows');
  return rows[0];
}

export async function repeatSegment(args: {
  debateId: string; segmentId: string; moderatorUserId: string; durationSeconds: number;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.repeat_segment($1, $2, $3, $4)`,
    [args.debateId, args.segmentId, args.moderatorUserId, args.durationSeconds],
  );
  if (rows.length === 0) throw new Error('repeat_segment returned no rows');
  return rows[0];
}

/**
 * Claim the prep before a segment that has not started.
 *
 * Prep hangs on the segment it is prep *for*: `listening.start_prep` writes
 * `prep_started_at` on an `upcoming` row and leaves it upcoming, so **prep is
 * running when `status === 'upcoming' && prep_started_at !== null`**. It no
 * longer pauses anything, and `paused` no longer means prep.
 *
 * Every rule — the debate's `between_segments` setting, the segment being the
 * next one, the named seat owning that window, and the caller being the
 * moderator or that seat — is enforced in the RPC, because `getPool()`
 * connects as `postgres` and bypasses RLS. This wrapper adds no gate of its
 * own and is not the place to add one.
 */
export async function startPrep(args: {
  debateId: string; segmentId: string; speakerId: string; callerUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.start_prep($1, $2, $3, $4)`,
    [args.debateId, args.segmentId, args.speakerId, args.callerUserId],
  );
  if (rows.length === 0) throw new Error('start_prep returned no rows');
  return rows[0];
}

/**
 * Stop a running prep and charge what it cost.
 *
 * No `speakerId`: whose prep this is was decided at prep start and written on
 * the segment, so there is nothing for a caller to name and nothing for a
 * caller to steer. That is the lesson of migration 20261203000622 — the old
 * pair took a caller-supplied speaker id and debited it, so a moderator who
 * reloaded mid-prep debited the wrong pool.
 *
 * The segment stays `upcoming`. Starting it is a separate call.
 */
export async function endPrep(args: {
  debateId: string; segmentId: string; callerUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.end_prep($1, $2, $3)`,
    [args.debateId, args.segmentId, args.callerUserId],
  );
  if (rows.length === 0) throw new Error('end_prep returned no rows');
  return rows[0];
}

/**
 * @deprecated Mid-speech prep is gone, and so is `listening.start_prep_time` —
 * the migration beside this change drops it. Use {@link startPrep}. This
 * wrapper survives only because `app/api/debates/[debateId]/prep/route.ts`
 * still imports it, and deleting it here would red the whole type-check for
 * one task; Task 4 deletes both with its rewrite of that route.
 */
export async function startPrepTime(args: {
  debateId: string; segmentId: string; speakerId: string; callerUserId: string; prepSeconds: number;
}): Promise<{ segment: SegmentRow; prep_remaining: number }> {
  // RETURNS TABLE(segment listening.debate_segments, prep_remaining integer)
  // Expand the nested composite via (r.segment).* so pg returns flat columns.
  const { rows } = await pool.query<SegmentRow & { prep_remaining: number }>(
    `SELECT (r.segment).*, r.prep_remaining
     FROM listening.start_prep_time($1, $2, $3, $4, $5) r`,
    [args.debateId, args.segmentId, args.speakerId, args.callerUserId, args.prepSeconds],
  );
  if (rows.length === 0) throw new Error('start_prep_time returned no rows');
  const { prep_remaining, ...segment } = rows[0];
  return { segment: segment as SegmentRow, prep_remaining };
}

/**
 * @deprecated Dropped alongside `start_prep_time`; use {@link endPrep}. Kept
 * for exactly one task, for the reason above. `lib/debate/prep-owner.test.ts`
 * pins this wrapper and the SQL it calls, and goes with it.
 */
export async function endPrepTime(args: {
  debateId: string; segmentId: string; speakerId: string; callerUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.end_prep_time($1, $2, $3, $4)`,
    [args.debateId, args.segmentId, args.speakerId, args.callerUserId],
  );
  if (rows.length === 0) throw new Error('end_prep_time returned no rows');
  return rows[0];
}

// `consumeBonusTime` used to live here, wrapping listening.consume_bonus_time.
// It was never called by anything, which is exactly why the bonus pool never
// depleted. Spending the pool is now part of listening.end_segment (migration
// 20261122003246), where it is atomic with the status transition and charged
// only once however many callers race to end the segment.
//
// The wrapper is gone rather than left in place because calling it alongside
// end_segment would charge the pool twice. The RPC itself is left defined and
// revoked; dropping it is a separate change.// `consumeBonusTime` used to live here, wrapping listening.consume_bonus_time.
// It was never called by anything, which is exactly why the bonus pool never
// depleted. Spending the pool is now part of listening.end_segment (migration
// 20261122003246), where it is atomic with the status transition and charged
// only once however many callers race to end the segment.
//
// The wrapper is gone rather than left in place because calling it alongside
// end_segment would charge the pool twice. The RPC itself is left defined and
// revoked; dropping it is a separate change.
