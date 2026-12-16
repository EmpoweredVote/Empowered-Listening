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
  /**
   * Non-null while the moderator has the prep on this segment paused. Only
   * meaningful while `prep_started_at` is set: a paused prep is still a prep.
   * See `pausePrep`.
   */
  prep_paused_at: string | null;
  prep_pool_seconds_used: number;
  prep_bonus_seconds_used: number;
  /**
   * Seconds this take of this segment added to its speaker's bonus pool: half
   * of the time left on the clock when it completed, floored.
   *
   * 🔴 Accumulates, never assigned, and `listening.repeat_segment` reduces it
   * by exactly what it could claw back out of the pool — not to zero. What
   * could not be recovered is a benefit the debater already spent, and the
   * invariant's right-hand side has to keep carrying it:
   *
   *     bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used)
   *         = 60 + SUM(banked_seconds)
   *
   * Zero for a cross-examination, which carries no speaker and so has no pool
   * relationship in either direction.
   */
  banked_seconds: number;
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
 * Stop a running segment's clock because something outside the debate broke
 * it — a barking dog, a dead microphone. **Pause costs nobody anything**: it
 * charges no pool, no bonus and no counter, which is the whole reason it is a
 * separate act from prep (prep is thinking time and is charged to the seat
 * that takes it).
 *
 * `paused` means exactly this and nothing else. The RPC snapshots the time left
 * into `paused_remaining_seconds` and clears `end_time`; it is moderator-only,
 * enforced in the SQL because `getPool()` bypasses RLS. There is no cap and no
 * auto-resume: a dead microphone takes as long as it takes.
 */
export async function pauseSegment(args: {
  debateId: string; segmentId: string; moderatorUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.pause_segment($1, $2, $3)`,
    [args.debateId, args.segmentId, args.moderatorUserId],
  );
  if (rows.length === 0) throw new Error('pause_segment returned no rows');
  return rows[0];
}

/**
 * Restart a paused segment's clock from where it stopped. The RPC writes a new
 * `end_time`, so the caller must re-arm the segment's expiry timer.
 */
export async function resumeSegment(args: {
  debateId: string; segmentId: string; moderatorUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.resume_segment($1, $2, $3)`,
    [args.debateId, args.segmentId, args.moderatorUserId],
  );
  if (rows.length === 0) throw new Error('resume_segment returned no rows');
  return rows[0];
}

/**
 * Stop the prep clock running between segments, for an interruption (#163).
 *
 * The prep twin of `pauseSegment`, and kept separate from it on purpose so
 * segment pause stays exactly what it was. **The pause costs nobody**:
 * `listening.pause_prep` stamps `prep_paused_at` and charges nothing, and
 * `listening.charge_prep` — the one place either pool is debited — measures a
 * prep only up to that stamp, so whichever path later ends the prep (Start,
 * `I'm ready`, a retake, the debate ending) bills the thinking before the
 * pause and none of the pause itself.
 *
 * The row stays `upcoming` with `prep_started_at` set: a paused prep is still
 * a prep to every reader that asks. Moderator-only, enforced in the SQL. The
 * caller must cancel the prep force-end timer, because a paused prep has no
 * deadline.
 */
export async function pausePrep(args: {
  debateId: string; segmentId: string; moderatorUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.pause_prep($1, $2, $3)`,
    [args.debateId, args.segmentId, args.moderatorUserId],
  );
  if (rows.length === 0) throw new Error('pause_prep returned no rows');
  return rows[0];
}

/**
 * Restart a paused prep. The RPC shifts `prep_started_at` and the force-end
 * floor (`prep_time_end_time`) forward by the length of the pause, so the
 * caller must re-arm the prep force-end timer — every path that moves a
 * deadline re-arms it.
 */
export async function resumePrep(args: {
  debateId: string; segmentId: string; moderatorUserId: string;
}): Promise<SegmentRow> {
  const { rows } = await pool.query<SegmentRow>(
    `SELECT * FROM listening.resume_prep($1, $2, $3)`,
    [args.debateId, args.segmentId, args.moderatorUserId],
  );
  if (rows.length === 0) throw new Error('resume_prep returned no rows');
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
// revoked; dropping it is a separate change.
