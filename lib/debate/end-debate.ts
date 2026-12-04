import 'server-only';
import { getPool } from '@/lib/db/pool';
import { teardownDebateMedia, type TeardownResult } from '@/lib/debate/teardown';
import { notifyDebateChanged } from '@/lib/debate/notify';
import { cancelPrepForceEnd } from '@/lib/debate/expiry-registry';
import type { EndOutcome } from '@/lib/debate/end-debate-state';

/**
 * Stop every clock this debate still has running, and pay for what they cost.
 *
 * 🔴 **Ending a debate stops clocks, so it is one of the paths CLAUDE.md's
 * rule names: anything that stops a clock charges through the function that
 * owns the charge.** This one used to close `active` and `paused` segments
 * with a bare UPDATE and say nothing at all about prep, so both invariants
 * quietly stopped holding for any debate that did not run to its last segment:
 *
 *     bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used) = 60
 *     prep_time_seconds  + SUM(prep_pool_seconds_used)                            = 240
 *
 * The prep half is the one automatic prep made routine. Every gap from segment
 * 2 onward now has a prep clock running, so a debate ended *between* segments
 * is a debate ended on a running prep — and before this, that prep was
 * forgiven and `prep_started_at` was left set on a row nothing would ever
 * clear. The overrun half is older and rarer, and is fixed here because it is
 * the same statement and the same rule.
 *
 * 🔴 **Bookkeeping, and it must never cost the teardown.** Releasing the
 * egress, the Mux stream and the Deepgram worker is what this module exists
 * for — one ran 6h18m on an empty room — so a database that refuses the charge
 * is logged and stepped over, not thrown.
 */
async function settleClocks(debateId: string): Promise<void> {
  const pool = getPool();

  try {
    // Charged while the row is still `active`, because that is what
    // `listening.charge_segment_overrun` guards on, and accumulated rather
    // than assigned, because a take can be charged more than once and a repeat
    // refunds the whole of what it cost.
    const { rows: running } = await pool.query<{ id: string }>(
      `SELECT id FROM listening.debate_segments
        WHERE debate_id = $1 AND status IN ('active', 'paused')
        ORDER BY sequence_order`,
      [debateId],
    );

    for (const segment of running) {
      await pool.query(
        `UPDATE listening.debate_segments
            SET status = 'completed',
                actual_end = COALESCE(actual_end, NOW()),
                bonus_seconds_used =
                  COALESCE(bonus_seconds_used, 0) + listening.charge_segment_overrun($1)
          WHERE id = $1`,
        [segment.id],
      );
    }
  } catch (err) {
    console.error('[end] could not settle the running segment of debate %s:', debateId, err);
  }

  try {
    // One statement per prep, because `listening.charge_prep` writes the
    // pools, the two counters and the clearing of `prep_started_at` itself —
    // there is nothing for a caller to add and nothing for it to get wrong.
    const { rows: prepping } = await pool.query<{ id: string }>(
      `SELECT id FROM listening.debate_segments
        WHERE debate_id = $1 AND prep_started_at IS NOT NULL
        ORDER BY sequence_order`,
      [debateId],
    );

    for (const segment of prepping) {
      await pool.query(`SELECT listening.charge_prep($1)`, [segment.id]);
      // The timer is in this process's memory and would otherwise fire on a
      // debate that is over. Harmless now that `forceEndPrep` checks the
      // debate's status, but a timer kept for a prep that has been charged is
      // a timer waiting to be given a new meaning.
      cancelPrepForceEnd(segment.id);
    }
  } catch (err) {
    console.error('[end] could not settle the running prep of debate %s:', debateId, err);
  }
}

/**
 * End a debate and release everything it holds.
 *
 * Lifted out of `POST /api/debates/[debateId]/end` so that route and
 * `lib/debate/abandon-watch.ts` cannot drift. CLAUDE.md is explicit that
 * `teardownDebateMedia` is the only correct way to release the egress, the
 * Mux stream and the transcription worker, and the way that rule gets broken
 * is not by anyone disagreeing with it — it is by a second ending growing its
 * own copy of the sequence. There is one ending; this is it.
 *
 * Before the route existed, the only way to stop a debate's LiveKit egress was
 * to drive it to the end of its final segment. Closing the tab instead left
 * the egress running — one ran 6h18m and recorded an empty room — and left the
 * Mux stream open and the Deepgram worker subscribed.
 */
export interface EndDebateResult {
  /** The status now stored, or 'already ended' when the row was past ending. */
  status: EndOutcome | 'already ended';
  teardown: TeardownResult;
}

/**
 * Returns `null` when no such debate exists; callers map that to a 404.
 */
export async function endDebate(
  debateId: string,
  outcome: EndOutcome,
): Promise<EndDebateResult | null> {
  const pool = getPool();

  // The service-role pool bypasses RLS, so the status gate is in the SQL
  // rather than a policy (CLAUDE.md). Only a debate that has not already
  // finished can be ended.
  const { rows } = await pool.query<{ status: EndOutcome }>(
    `UPDATE listening.debates
     SET status = $2, end_time = COALESCE(end_time, NOW()),
         idle_warning_expires_at = NULL
     WHERE id = $1 AND status IN ('scheduled', 'live')
     RETURNING status`,
    [debateId, outcome],
  );

  if (rows.length === 0) {
    // Either no such debate, or it is already completed/cancelled. Still run
    // teardown: a debate can hold a live egress while its row says completed,
    // which is exactly the state that leaked before, and refusing to clean it
    // up would make this useless for the mess it exists to fix.
    const { rowCount } = await pool.query(
      `SELECT 1 FROM listening.debates WHERE id = $1`,
      [debateId],
    );
    if (rowCount === 0) return null;

    const teardown = await teardownDebateMedia(debateId);
    return { status: 'already ended', teardown };
  }

  await settleClocks(debateId);

  const teardown = await teardownDebateMedia(debateId);

  // Speakers and observers are still sitting on this debate; tell them it is over.
  await notifyDebateChanged(debateId, 'debate-end');

  return { status: rows[0].status, teardown };
}
