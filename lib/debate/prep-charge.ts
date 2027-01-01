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

/** Which pool the next second of a prep comes out of. */
export type PrepPool = 'pool' | 'bonus';

export interface PrepStanding {
  /** The pool being spent right now. */
  spending: PrepPool;
  /** What is left of **that pool**, never a sum of the two. */
  remaining: number;
}

/**
 * Where a prep stands: which pool it is spending, and how much of that pool
 * is left.
 *
 * 🔴 **The two pools are never added together for display.** They are
 * different currencies with different consequences — the prep pool is this
 * debate's thinking time, the bonus pool is the cushion that lets you run
 * long later — and a single `5:00` hides the moment one becomes the other.
 * The clock counts the prep pool down to zero, *pivots*, and counts the bonus
 * pool down in red. Chris's call, 2026-12-03, overriding an earlier decision
 * of mine to merge them.
 *
 * 🔴 **This is the only copy of that rule**, and it has to be, because three
 * surfaces show it and they must agree: the rail's `Take prep` label, the
 * cockpit's prep clock, and the observer timeline. Called with `elapsed = 0`
 * it answers the button's question — what the press will start spending —
 * which is how the button and the clock it hands over to cannot disagree.
 *
 * Unit-agnostic: pass all three in the same unit (seconds on the rail,
 * milliseconds in the cockpit) and read `remaining` back in it.
 *
 * Every input is floored at zero, exactly as `prepCharge` floors them, so the
 * two agree about what "empty" means. A debater with an empty pool and bonus
 * left is `{ spending: 'bonus' }` from the very first second — including
 * before the press, which is what stops the button reading `0:00` on a press
 * that would have worked.
 */
export function prepStanding(elapsed: number, pool: number, bonus: number): PrepStanding {
  const spent = Math.max(0, elapsed);
  const havePool = Math.max(0, pool);
  const haveBonus = Math.max(0, bonus);
  if (spent < havePool) return { spending: 'pool', remaining: havePool - spent };
  return { spending: 'bonus', remaining: Math.max(0, haveBonus - (spent - havePool)) };
}

/**
 * Which pool a surface should *name*, given where the prep stands and the
 * bonus pool it would pivot into.
 *
 * 🔴 **The guard is on the word, never on `prepStanding`.** That function is
 * right to answer `bonus` the instant the prep pool is spent — that *is*
 * where the next second comes from, and the rail, the cockpit clock and the
 * observer timeline all depend on that answer. But a debater who has no bonus
 * left would then be told `Bonus · Ada 0:00`: a pool announced at the moment
 * it does not exist, on a surface that used to read `Prep`. The server's
 * expiry ends such a prep on the same tick, so it is a flash rather than a
 * state anyone sits in — and still worth not saying.
 *
 * One copy, for the same reason `prepStanding` is one copy: more than one
 * surface says this word out loud, and they have to say the same one.
 */
export function prepPoolNamed(standing: PrepStanding, bonus: number): PrepPool {
  return standing.spending === 'bonus' && Math.max(0, bonus) > 0 ? 'bonus' : 'pool';
}

/**
 * Both of a debater's pools as they stand during a running prep, for a
 * surface that shows the two side by side (#241).
 *
 * 🔴 **Derived from `prepStanding`, never recomputed.** The pivot rule has
 * exactly one copy, and the reason is that the cockpit now shows the same
 * countdown in two places at once: the big clock top right, and the debater's
 * own pool box. They have to agree to the second, which they cannot do if
 * each works out for itself where the prep has got to. Before this the box
 * showed the stored number and only caught up when the prep ended, so the two
 * readings disagreed for the whole of every prep.
 *
 * `prepStanding` reports the remaining of **one** pool — whichever is being
 * spent. This says what the other one reads at the same instant: untouched
 * while the prep pool lasts, and zero for the prep pool once the bonus has
 * taken over.
 *
 * Unit-agnostic, like `prepStanding`: pass and read the same unit.
 */
export function prepPoolsStanding(
  standing: PrepStanding,
  bonus: number,
): { pool: number; bonus: number } {
  return standing.spending === 'pool'
    ? { pool: standing.remaining, bonus: Math.max(0, bonus) }
    : { pool: 0, bonus: standing.remaining };
}

/**
 * How long a prep has actually run, in milliseconds — the client's copy of
 * what `listening.charge_prep` will charge for (#163).
 *
 * 🔴 **Measured to the pause, if there is one.** The server charges a prep
 * from `prep_started_at` to `COALESCE(prep_paused_at, NOW())`, and resuming
 * shifts `prep_started_at` forward by the pause, so a clock that read
 * `now - prep_started_at` would run on through a pause the server bills to
 * nobody — and then jump back when the resume landed. Every surface that shows
 * a prep clock reads it through here, so they all freeze together.
 *
 * Zero for a row with no prep, and never negative.
 */
export function prepElapsedMs(
  segment: { prep_started_at: string | null; prep_paused_at?: string | null },
  nowMs: number,
): number {
  if (!segment.prep_started_at) return 0;
  const startedMs = Date.parse(segment.prep_started_at);
  if (Number.isNaN(startedMs)) return 0;
  const pausedMs = segment.prep_paused_at ? Date.parse(segment.prep_paused_at) : NaN;
  const untilMs = Number.isNaN(pausedMs) ? nowMs : pausedMs;
  return Math.max(0, untilMs - startedMs);
}
