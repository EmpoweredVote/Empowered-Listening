import { describe, expect, it } from 'vitest';
import { segmentTimerState } from './timer-state';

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
