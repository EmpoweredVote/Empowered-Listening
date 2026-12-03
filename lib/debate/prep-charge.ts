/**
 * What a prep take costs, split across the two pools it draws on.
 *
 * A debater has one 4-minute prep pool (`debate_speakers.prep_time_seconds`)
 * shared across all three of their windows. When it empties the clock does not
 * stop and does not ask — it rolls straight through into their 60-second bonus
 * pool (`debate_speakers.bonus_time_seconds`), with the red treatment, so the
 * cost is never silent.
 *
 * 🔴 This module is the contract `listening.charge_prep` implements, not a
 * step in any request. The charge happens in SQL, because the app connects as
 * `postgres` through `getPool()` and bypasses RLS, and because the charge has
 * to be atomic with the row lock on the speaker. What lives here is the
 * arithmetic, written once in a language that can be tested directly;
 * `prep-sql.test.ts` pins that the deployed plpgsql does the same thing.
 */
export interface PrepCharge {
  /** Seconds taken from the 4-minute prep pool. */
  fromPool: number;
  /** Seconds taken from the 60-second bonus pool, once the prep pool is empty. */
  fromBonus: number;
}

/**
 * Charge `elapsedSeconds` of prep against the pool first and the bonus after,
 * each clamped to what is actually there.
 *
 * 🔴 **Overspend beyond both pools is forgiven, not recorded.** Correctness
 * must not depend on the force-end timer firing: it is gated, in-memory,
 * single-instance and gives up after four attempts, so a prep can outlive a
 * deploy and arrive here with hours of elapsed time. Charging what is there
 * and dropping the rest is what keeps the design's invariants equalities:
 *
 *     bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used) = 60
 *     prep_time_seconds  + SUM(prep_pool_seconds_used)                            = 240
 *
 * Every input is floored at zero. A negative pool is an empty pool, never
 * credit, and a negative elapsed — clock skew — charges nothing rather than
 * refunding seconds nobody earned.
 */
export function prepCharge(
  elapsedSeconds: number,
  poolSeconds: number,
  bonusSeconds: number,
): PrepCharge {
  const elapsed = Math.max(0, elapsedSeconds);
  const fromPool = Math.min(elapsed, Math.max(0, poolSeconds));
  const fromBonus = Math.min(elapsed - fromPool, Math.max(0, bonusSeconds));
  return { fromPool, fromBonus };
}
