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

/** How long a debate must be continuously quiet before a warning is written. */
export const IDLE_GRACE_MS = 10 * 60_000;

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
 * A warning that is non-null but already past is likewise not a reason to warn
 * again: that is a warning the cancel path owns. Whether to cancel is decided
 * elsewhere, from the database row, not by this function — re-warning here
 * would push the deadline out and quietly undo it.
 */
export function shouldWarnIdle({
  quietSinceMs,
  warningExpiresAtMs,
  nowMs,
}: {
  quietSinceMs: number | null;
  warningExpiresAtMs: number | null;
  nowMs: number;
}): boolean {
  if (quietSinceMs === null) return false;
  if (warningExpiresAtMs !== null) return false;
  return nowMs - quietSinceMs >= IDLE_GRACE_MS;
}

/** The deadline a warning written now would carry. */
export function idleWarningDeadline(nowMs: number): Date {
  return new Date(nowMs + IDLE_WARNING_MS);
}
