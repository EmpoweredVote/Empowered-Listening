import 'server-only';
import { getPool } from '@/lib/db/pool';
import { endDebate } from '@/lib/debate/end-debate';

/**
 * Cancels a debate that was scheduled and never happened.
 *
 * A `scheduled` row waits for somebody to start it, and nothing ever gave up
 * on one. A sitting arranged for a Tuesday that nobody ran still read
 * `scheduled` days later, still carried a start time in the past, and still
 * presented itself as something about to begin — a "protected bike lanes"
 * debate sat that way for four days (*Chris, 2026-12-14*).
 *
 * 🔴 **This is the second half of a two-part answer, and the halves are not
 * the same decision.** `splitForLanding` (`lib/debate/public-list.ts`) stops
 * *advertising* a debate three hours after its start time; it changes nothing
 * about the row, because a sitting that slips an afternoon is still a sitting
 * and its moderator can still open it. This one ends the row, and a day is the
 * point past which that is no longer a slip. Keep the two numbers apart:
 * shortening this one to three hours would cancel debates out from under
 * people who are late, which is a far worse failure than a stale card.
 *
 * It goes through `endDebate` rather than writing `status` here. CLAUDE.md is
 * explicit that there is one ending, and a never-started debate is the case
 * where growing a second one looks most harmless: it holds no egress, no Mux
 * stream and no Deepgram worker, so a bare UPDATE would appear to work for as
 * long as that stays true. `endDebate` is also guarded on
 * `status IN ('scheduled','live')`, so a moderator who starts the debate in
 * the same instant this pass runs wins the race rather than losing their
 * sitting to it.
 *
 * **Behind a switch, and it has to be.** This needs nothing but the database,
 * which a local checkout against the shared instance already has — the same
 * hazard as `SEGMENT_EXPIRY` and `IDLE_WATCH`, and the reason they are gated.
 * Unswitched, a developer's `next dev` would cancel real debates on somebody
 * else's calendar. `STALE_SCHEDULED_SWEEP` takes the house's three states:
 * `1` on anywhere, `0` off anywhere, unset means production only.
 */

/** How long after its start time a debate nobody ran is given up on. */
export const STALE_SCHEDULED_CANCEL_MS = 24 * 60 * 60_000;

/**
 * How often the sweep looks.
 *
 * Hourly, against a threshold of a day: the question cannot change faster than
 * that, and this instance is shared and on a daily Disk IO budget (CLAUDE.md).
 * A debate is therefore cancelled between 24 and 25 hours after its start.
 */
export const STALE_SCHEDULED_POLL_MS = 60 * 60_000;

let timer: NodeJS.Timeout | null = null;
/** One pass at a time: a slow teardown must not overlap the next tick. */
let running = false;

interface StaleCandidateRow {
  id: string;
  /** `timestamptz`, NOT NULL in the schema; `pg` hands it over as a Date. */
  scheduled_start: Date | string;
}

export interface StaleScheduledSweepResult {
  checked: number;
  /** Debates this pass cancelled. */
  cancelled: string[];
}

/**
 * The whole of the timing decision, pure and separate from the read.
 *
 * The SQL filters on `status` only. Deciding staleness here rather than in a
 * `scheduled_start < $1` clause keeps the rule testable at its boundary and
 * keeps one clock — `nowMs` — for the entire pass, the same shape as
 * `shouldEndAbandoned`.
 */
export function isStaleScheduled(scheduledStartMs: number, nowMs: number): boolean {
  return nowMs - scheduledStartMs >= STALE_SCHEDULED_CANCEL_MS;
}

/**
 * One pass.
 *
 * Exported so tests can drive it with an explicit `nowMs` instead of waiting
 * on timers. Never rejects: a pass that threw would kill the interval and the
 * sweep would stop silently.
 */
export async function sweepStaleScheduled(
  nowMs: number = Date.now(),
): Promise<StaleScheduledSweepResult> {
  if (running) return { checked: 0, cancelled: [] };
  running = true;

  const result: StaleScheduledSweepResult = { checked: 0, cancelled: [] };

  try {
    // Filtered to scheduled debates, never a scan. That set is small by
    // nature — it is the calendar ahead, plus whatever this pass is about to
    // clear — so reading it whole costs less than an index on a timestamp.
    const { rows } = await getPool().query<StaleCandidateRow>(
      `SELECT d.id, d.scheduled_start
         FROM listening.debates d
        WHERE d.status = 'scheduled'`,
    );
    result.checked = rows.length;

    for (const row of rows) {
      try {
        const startMs = new Date(row.scheduled_start).getTime();
        if (!Number.isFinite(startMs)) continue;
        if (!isStaleScheduled(startMs, nowMs)) continue;

        // `cancelled`, not `completed`: it never happened.
        await endDebate(row.id, 'cancelled');
        result.cancelled.push(row.id);
        console.warn(
          `[stale-scheduled] cancelled debate ${row.id} — scheduled for ` +
          `${new Date(startMs).toISOString()} and never started`,
        );
      } catch (err) {
        // One debate's failure must not abandon the rest of the pass.
        console.error(`[stale-scheduled] debate ${row.id} failed:`, err);
      }
    }
  } catch (err) {
    console.error('[stale-scheduled] pass failed:', err);
  } finally {
    running = false;
  }

  return result;
}

/** Starts the hourly sweep. Idempotent; a second call is ignored. */
export function startStaleScheduledSweep(): void {
  if (timer) return;
  timer = setInterval(() => {
    void sweepStaleScheduled();
  }, STALE_SCHEDULED_POLL_MS);
  // Never hold the process open for a backstop.
  timer.unref?.();
}

/** Stops it. Exported for tests and for an orderly shutdown. */
export function stopStaleScheduledSweep(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/**
 * `1` on anywhere, `0` off anywhere, unset means production only.
 *
 * The same shape as `SEGMENT_EXPIRY`, `IDLE_WATCH` and `EGRESS_SWEEP`, and for
 * the same reason as the first two: this reaches the shared database and
 * nothing else, so an undeployed checkout that ran it would cancel real
 * debates.
 */
export function shouldRunStaleScheduledSweep(
  env: { NODE_ENV?: string; STALE_SCHEDULED_SWEEP?: string } = process.env,
): boolean {
  if (env.STALE_SCHEDULED_SWEEP === '1') return true;
  if (env.STALE_SCHEDULED_SWEEP === '0') return false;
  return env.NODE_ENV === 'production';
}
