import { describe, it, expect } from 'vitest';
import { prepCharge } from './prep-charge';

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
