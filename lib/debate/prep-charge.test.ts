import { describe, it, expect } from 'vitest';
import {
  prepCharge,
  prepElapsedMs,
  prepPoolNamed,
  prepPoolsStanding,
  prepStanding,
} from './prep-charge';

/**
 * `prepCharge` is the contract `listening.charge_prep` implements. These cases
 * are the arithmetic; `prep-sql.test.ts` pins that the SQL does the same thing
 * with the same clamps.
 */
describe('prepCharge', () => {
  it('a prep inside the pool costs only the pool', () => {
    expect(prepCharge(90, 240, 60)).toEqual({ fromPool: 90, fromBonus: 0 });
  });

  it('a prep past the pool spills into bonus', () => {
    expect(prepCharge(260, 240, 60)).toEqual({ fromPool: 240, fromBonus: 20 });
  });

  /**
   * Review Focus 1. A prep that outlives a deploy has an hours-old
   * `prep_started_at`, and whatever the elapsed seconds say, there are only 240
   * and 60 to take. The overspend is forgiven rather than recorded — that is
   * what keeps the design's two invariants equalities rather than inequalities:
   *   bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used) = 60
   *   prep_time_seconds  + SUM(prep_pool_seconds_used)                            = 240
   */
  it('a prep past both pools forgives the overspend', () => {
    expect(prepCharge(99999, 240, 60)).toEqual({ fromPool: 240, fromBonus: 60 });
  });

  /** The pools are shared across all three windows, so the later ones can start empty. */
  it('an empty pool spends bonus from the first second', () => {
    expect(prepCharge(10, 0, 60)).toEqual({ fromPool: 0, fromBonus: 10 });
  });

  it('a negative pool is treated as empty, never as credit', () => {
    expect(prepCharge(10, -5, 60)).toEqual({ fromPool: 0, fromBonus: 10 });
  });

  it('a negative bonus is treated as empty too', () => {
    expect(prepCharge(10, 0, -5)).toEqual({ fromPool: 0, fromBonus: 0 });
  });

  /**
   * `prep_started_at` is the server's own clock, so elapsed should never be
   * negative — but a charge is money, and a negative one would *credit* a pool.
   */
  it('a negative elapsed charges nothing rather than refunding', () => {
    expect(prepCharge(-30, 240, 60)).toEqual({ fromPool: 0, fromBonus: 0 });
  });

  it('exhausting the pool exactly leaves the bonus alone', () => {
    expect(prepCharge(240, 240, 60)).toEqual({ fromPool: 240, fromBonus: 0 });
  });

  it('charges nothing for a prep that was ended the instant it started', () => {
    expect(prepCharge(0, 240, 60)).toEqual({ fromPool: 0, fromBonus: 0 });
  });
});

/**
 * `prepStanding` is the only copy of the pivot rule, because three surfaces
 * show it — the rail's *Take prep* label, the cockpit's prep clock and the
 * observer timeline — and a second copy is how they come to disagree.
 *
 * 🔴 The two pools are never summed. The clock counts the prep pool down to
 * zero, *pivots*, and counts the bonus pool down in red. Chris's call,
 * 2026-12-03.
 */
describe('prepStanding', () => {
  it('spends the pool first, and reports what is left of the pool alone', () => {
    expect(prepStanding(0, 240, 60)).toEqual({ spending: 'pool', remaining: 240 });
    expect(prepStanding(90, 240, 60)).toEqual({ spending: 'pool', remaining: 150 });
  });

  /**
   * 🔴 The pivot. At exactly the pool nothing has been charged to bonus yet
   * (`prepCharge(240, 240, 60)` is `{ fromPool: 240, fromBonus: 0 }`), and the
   * next second comes out of bonus — so the standing is the full bonus pool,
   * not a pool reading of zero.
   */
  it('pivots to the bonus pool the moment the prep pool is gone', () => {
    expect(prepStanding(240, 240, 60)).toEqual({ spending: 'bonus', remaining: 60 });
    expect(prepStanding(260, 240, 60)).toEqual({ spending: 'bonus', remaining: 40 });
  });

  /** It never reads as a sum: 240 + 60 is not what any surface shows. */
  it('never reports the two pools added together', () => {
    expect(prepStanding(0, 240, 60).remaining).not.toBe(300);
  });

  /**
   * The pools are shared across all three windows, so a later one can start
   * with the pool already spent. This is the case that stops a button reading
   * `Take prep 0:00` on a press that `listening.start_prep` would have
   * allowed — with an empty pool the first second is already bonus.
   */
  it('an empty pool is spending bonus from the very first second', () => {
    expect(prepStanding(0, 0, 18)).toEqual({ spending: 'bonus', remaining: 18 });
  });

  /** A prep that outran both pools floors at zero rather than going negative. */
  it('floors at zero once both pools are gone', () => {
    expect(prepStanding(99999, 240, 60)).toEqual({ spending: 'bonus', remaining: 0 });
  });

  /** The same clamps `prepCharge` applies, so the two agree about "empty". */
  it('treats a negative pool as empty, never as credit against the other', () => {
    expect(prepStanding(0, -30, 20)).toEqual({ spending: 'bonus', remaining: 20 });
  });

  it('treats a negative bonus as empty too', () => {
    expect(prepStanding(0, 0, -5)).toEqual({ spending: 'bonus', remaining: 0 });
  });

  it('a negative elapsed spends nothing rather than crediting the pool', () => {
    expect(prepStanding(-30, 240, 60)).toEqual({ spending: 'pool', remaining: 240 });
  });

  /**
   * Unit-agnostic: the cockpit passes milliseconds, the rail seconds, and the
   * answer is the same shape in whichever was handed in.
   */
  it('answers in whatever unit it was given', () => {
    expect(prepStanding(240_000, 240_000, 60_000)).toEqual({
      spending: 'bonus',
      remaining: 60_000,
    });
  });
});

/**
 * The word a surface says, which is not always the pool `prepStanding` names.
 */
describe('prepPoolNamed', () => {
  it('says what the standing says whenever there is a bonus pool to pivot into', () => {
    expect(prepPoolNamed({ spending: 'pool', remaining: 90 }, 60)).toBe('pool');
    expect(prepPoolNamed({ spending: 'bonus', remaining: 40 }, 60)).toBe('bonus');
  });

  /**
   * 🔴 A debater with a spent pool and no bonus left would otherwise be told
   * `Bonus · Ada 0:00` — a pool announced at the moment it does not exist,
   * where the surface used to read `Prep`. `prepStanding` is still right to
   * say `bonus`: that *is* where the next second would come from, and three
   * surfaces depend on that answer. The guard is on the word only.
   */
  it('keeps saying prep when there is no bonus pool to pivot into', () => {
    expect(prepPoolNamed({ spending: 'bonus', remaining: 0 }, 0)).toBe('pool');
  });

  /** A negative balance is an empty one, the same clamp as everywhere here. */
  it('treats a negative bonus as no bonus', () => {
    expect(prepPoolNamed({ spending: 'bonus', remaining: 0 }, -5)).toBe('pool');
  });
});

/** #163. The client's copy of what `charge_prep` measures. */
/**
 * Both pools at once, for the cockpit's pool boxes (#241). The invariant that
 * matters: whichever pool `prepStanding` says is being spent, this agrees with
 * it to the unit — the big clock and the box show the same number.
 */
describe('prepPoolsStanding', () => {
  it('leaves the bonus pool whole while the prep pool lasts', () => {
    const s = prepStanding(90, 240, 60);
    expect(prepPoolsStanding(s, 60)).toEqual({ pool: 150, bonus: 60 });
  });

  it('empties the prep pool once the bonus has taken over', () => {
    const s = prepStanding(260, 240, 60);
    expect(prepPoolsStanding(s, 60)).toEqual({ pool: 0, bonus: 40 });
  });

  it('agrees with the clock about the pool being spent', () => {
    for (const elapsed of [0, 1, 239, 240, 241, 299, 300, 400]) {
      const s = prepStanding(elapsed, 240, 60);
      const both = prepPoolsStanding(s, 60);
      expect(s.spending === 'pool' ? both.pool : both.bonus).toBe(s.remaining);
    }
  });

  it('floors a negative bonus pool rather than showing it', () => {
    const s = prepStanding(10, 240, -5);
    expect(prepPoolsStanding(s, -5).bonus).toBe(0);
  });
});

describe('prepElapsedMs', () => {
  const START = '2026-12-02T10:30:00.000Z';
  const startMs = Date.parse(START);

  it('counts from the start while the prep runs', () => {
    expect(prepElapsedMs({ prep_started_at: START, prep_paused_at: null }, startMs + 40_000)).toBe(40_000);
  });

  it('stops at the pause, however long the pause lasts', () => {
    const seg = { prep_started_at: START, prep_paused_at: '2026-12-02T10:30:40.000Z' };
    expect(prepElapsedMs(seg, startMs + 41_000)).toBe(40_000);
    expect(prepElapsedMs(seg, startMs + 3_600_000)).toBe(40_000);
  });

  it('is zero with no prep, and never negative', () => {
    expect(prepElapsedMs({ prep_started_at: null, prep_paused_at: null }, startMs)).toBe(0);
    expect(prepElapsedMs({ prep_started_at: START }, startMs - 5_000)).toBe(0);
  });
});
