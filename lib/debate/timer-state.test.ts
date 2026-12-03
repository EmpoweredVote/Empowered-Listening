import { describe, expect, it } from 'vitest';
import { pageTimerState, prepTimerState, segmentTimerState } from './timer-state';

const TOTAL = 360_000; // AC, 6 minutes

describe('segmentTimerState', () => {
  it('is normal above a quarter of the allotment', () => {
    expect(segmentTimerState({ remainingMs: 120_000, totalMs: TOTAL, segmentStatus: 'active' })).toBe('normal');
  });

  it('warns at exactly a quarter left', () => {
    expect(segmentTimerState({ remainingMs: 90_000, totalMs: TOTAL, segmentStatus: 'active' })).toBe('warning');
  });

  it('goes red at exactly a tenth left', () => {
    expect(segmentTimerState({ remainingMs: 36_000, totalMs: TOTAL, segmentStatus: 'active' })).toBe('red_mode');
  });

  it('is expired at zero', () => {
    expect(segmentTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'active' })).toBe('expired');
  });

  /**
   * Review Focus 2. Prep freezes the clock with end_time already behind us.
   * Reading remaining as zero would paint the frame red through every prep.
   */
  it('is normal while the segment is paused for prep', () => {
    expect(segmentTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'paused' })).toBe('normal');
  });

  /** Review Focus 3. No segment running is not an expired segment. */
  it('is normal when no segment is active', () => {
    expect(segmentTimerState({ remainingMs: 0, totalMs: 0, segmentStatus: null })).toBe('normal');
  });

  it('is normal when the allotment is unknown, rather than dividing by zero', () => {
    expect(segmentTimerState({ remainingMs: 5_000, totalMs: 0, segmentStatus: 'active' })).toBe('normal');
  });
});

describe('prepTimerState', () => {
  const POOL = 240_000;
  const BONUS = 60_000;

  it('prep inside the pool is normal', () => {
    expect(prepTimerState({ elapsedMs: 0, poolMs: POOL, bonusMs: BONUS })).toBe('normal');
    expect(prepTimerState({ elapsedMs: POOL, poolMs: POOL, bonusMs: BONUS })).toBe('normal');
  });

  it('prep spending bonus is expired, which is what paints the page red', () => {
    expect(prepTimerState({ elapsedMs: POOL + 1, poolMs: POOL, bonusMs: BONUS })).toBe('expired');
    expect(prepTimerState({ elapsedMs: POOL + BONUS + 5_000, poolMs: POOL, bonusMs: BONUS })).toBe('expired');
  });

  it('a spent pool starts spending bonus at once', () => {
    expect(prepTimerState({ elapsedMs: 1, poolMs: 0, bonusMs: BONUS })).toBe('expired');
  });

  it('never goes red on a debater with no bonus to spend until the pool is passed', () => {
    expect(prepTimerState({ elapsedMs: POOL - 1, poolMs: POOL, bonusMs: 0 })).toBe('normal');
  });
});

describe('pageTimerState', () => {
  const PREP_BONUS = { elapsedMs: 250_000, poolMs: 240_000, bonusMs: 60_000 };
  const PREP_POOL = { elapsedMs: 10_000, poolMs: 240_000, bonusMs: 60_000 };

  it('an ordinary paused segment is still normal, so a pause does not light up', () => {
    expect(
      pageTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'paused' }, null),
    ).toBe('normal');
  });

  it('no prep running leaves the segment reading as it was', () => {
    expect(
      pageTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'active' }, null),
    ).toBe('expired');
  });

  it('prep inside the pool does not light up the page', () => {
    expect(pageTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: null }, PREP_POOL)).toBe('normal');
  });

  it('prep spending bonus lights it up with no segment running', () => {
    expect(pageTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'upcoming' }, PREP_BONUS)).toBe(
      'expired',
    );
  });

  it('takes the more urgent of the two', () => {
    const warning = { remainingMs: 90_000, totalMs: TOTAL, segmentStatus: 'active' as const };
    expect(pageTimerState(warning, PREP_POOL)).toBe('warning');
    expect(pageTimerState(warning, PREP_BONUS)).toBe('expired');
    expect(
      pageTimerState({ remainingMs: 0, totalMs: TOTAL, segmentStatus: 'active' }, PREP_POOL),
    ).toBe('expired');
  });
});
