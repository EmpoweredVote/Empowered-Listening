import { LD_PREP_TIME_SECONDS } from './segments';

/**
 * Pure rules for deciding when a live debate has gone quiet.
 *
 * Kept free of `pg`, the LiveKit SDK and `server-only` so it can be unit-tested
 * — the same split as `lib/debate/abandon-rules.ts` and `teardown-rules.ts`.
 *
 * The abandon watcher ends a debate whose room is empty. This covers the case
 * it cannot see: people still connected, but nobody running the debate. A
 * moderator who walked away from an open room leaves a `live` debate holding
 * egress, a Mux stream and a transcription worker for as long as the tab stays
 * open.
 *
 * "Quiet" means no segment is genuinely running and no prep is under way. It is
 * decided in SQL, not here, and 🔴 not by `status` alone: a segment can sit
 * `active` for hours past its deadline (Review Focus 4) when the moderator has
 * left, and reading that as busy would keep the very debate this exists to end
 * alive for ever. So the query compares against
 * `actual_start + allocated_seconds * 2` — a segment still `active` past twice
 * its allotment is not being run. This module only receives the answer.
 *
 * The sequence is: quiet for `IDLE_GRACE_MS`, then a warning stands for
 * `IDLE_WARNING_MS` during which any activity clears it, then the debate ends.
 */

/**
 * "A clock is genuinely running" for the debate aliased `d`: an unpaused active
 * segment still inside twice its allotment (a segment left 'active' for hours
 * past that is not being run, Review Focus 4), or an unpaused prep under way.
 * A paused prep is quiet, exactly as a paused segment is (#163): the room is
 * asked whether anyone is still there, and answering keeps it. Same
 * spelling as rescheduleActiveSegments and reschedulePendingPreps in
 * expiry-registry.ts.
 *
 * 🔴 One constant, interpolated by `abandon-watch.ts` into the pass SELECT (as
 * `busy`) and into the cancel's WHERE (as `NOT EXISTS`), so the two cannot
 * drift. The cancel must ask the row whether the debate is quiet, not trust the
 * SELECT's snapshot: a moderator pressing Start after the SELECT answers the
 * check-in, and nothing in the segment-start path clears the warning.
 *
 * 🔴 The prep bound is derived from `LD_PREP_TIME_SECONDS`, never typed as a
 * number: `lib/debate/segments.ts` is canonical and the schedule is not
 * re-derived anywhere else (CLAUDE.md). The segment arm needs no import — it
 * reads `allocated_seconds` off the row, so it scales per segment.
 *
 * It lives in this module rather than in `abandon-watch.ts` because the
 * predicate is the rule, and this module is the one that can be imported
 * without `pg`, `server-only` or the LiveKit SDK coming with it — which is what
 * lets a test execute it against a real database.
 */
export const CLOCK_RUNNING_SQL = `
                SELECT 1
                  FROM listening.debate_segments s
                 WHERE s.debate_id = d.id
                   AND (
                     (s.status = 'active'
                      AND s.paused_remaining_seconds IS NULL
                      AND now() < s.actual_start + (s.allocated_seconds * 2) * interval '1 second')
                     OR
                     (s.status = 'upcoming'
                      AND s.prep_started_at IS NOT NULL
                      AND s.prep_paused_at IS NULL
                      AND now() < s.prep_started_at + ${LD_PREP_TIME_SECONDS * 2} * interval '1 second')
                   )
              `;

/** How long a debate must be continuously quiet before a warning is written. */
export const IDLE_GRACE_MS = 10 * 60_000;

/**
 * The same, for a debate that has already answered once in this quiet stretch.
 *
 * *Chris, 2026-12-04.* A press is evidence, not merely an absence: somebody read
 * the banner and acted, which earns a longer leash than silence does, and it
 * halves how often a genuinely long break gets interrupted. The cost is that a
 * press followed by walking away burns 17 minutes of egress and transcription
 * rather than 12. That is the accepted trade.
 *
 * 🔴 **Not a timer that fires 15 minutes after the press.** It is the same quiet
 * clock with a longer bound: fifteen minutes of *continuous* quiet from the
 * answer. Anything starting in between clears the clock and nobody is asked
 * anything; when the debate next goes quiet that is a fresh stretch, and
 * `IDLE_GRACE_MS` applies again.
 *
 * 🔴 **Flat, never escalating.** Any later answer buys this same window, not a
 * longer one. Someone pressing over and over is a person making a choice, which
 * the design says plainly this does not guard against.
 *
 * And it never applies to the *first* ask — the one that catches a moderator who
 * walked away, which is the whole point of the feature.
 */
export const IDLE_GRACE_AFTER_ANSWER_MS = 15 * 60_000;

/** How long a warning stands, unanswered, before the debate is ended. */
export const IDLE_WARNING_MS = 2 * 60_000;

/**
 * The "quiet since" timestamp, given the previous one and this tick's reading.
 *
 * `busy` is `null` when the database could not be asked. 🔴 That is not
 * evidence of a quiet debate and must never be treated as one, exactly as
 * `nextEmptySince` treats a `null` participant count: if a failed lookup
 * started or advanced the clock, a database blip longer than the grace window
 * would warn and then cancel every live debate at once. So an unknown reading
 * holds whatever the clock already said, neither starting nor clearing it.
 *
 * Returns when the debate has been quiet since, or `null` when something is
 * running or it has never been seen quiet.
 */
export function nextQuietSince(
  previous: number | null,
  busy: boolean | null,
  nowMs: number,
): number | null {
  if (busy === null) return previous;
  if (busy) return null;
  return previous ?? nowMs;
}

/**
 * Should this tick write a warning deadline?
 *
 * Only once the debate has been quiet for the whole grace window, and only if
 * no warning exists. A warning that still stands must not be rewritten, or the
 * deadline would slide forward every tick and the debate would never end.
 *
 * `graceMs` is passed in rather than chosen here, because which window applies
 * is a fact about the debate's history — `IDLE_GRACE_MS` for a stretch of quiet
 * nobody has answered, `IDLE_GRACE_AFTER_ANSWER_MS` once somebody has — and the
 * caller is the one holding that. Required, with no default: a window picked by
 * omission is the kind of thing that only shows up in a sitting.
 *
 * A warning that is non-null but already past is likewise not a reason to warn
 * again: that is a warning the cancel path owns. Whether to cancel is decided
 * elsewhere, from the database row, not by this function — re-warning here
 * would push the deadline out and quietly undo it.
 */
export function shouldWarnIdle({
  quietSinceMs,
  warningExpiresAtMs,
  graceMs,
  nowMs,
}: {
  quietSinceMs: number | null;
  warningExpiresAtMs: number | null;
  graceMs: number;
  nowMs: number;
}): boolean {
  if (quietSinceMs === null) return false;
  if (warningExpiresAtMs !== null) return false;
  return nowMs - quietSinceMs >= graceMs;
}

/** The deadline a warning written now would carry. */
export function idleWarningDeadline(nowMs: number): Date {
  return new Date(nowMs + IDLE_WARNING_MS);
}
