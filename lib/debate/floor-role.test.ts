import { describe, expect, it } from 'vitest';
import { LD_SEGMENTS } from './segments';
import { floorRoleNow } from './floor-role';

/** Segment `n` of the Lincoln-Douglas schedule, started at `start` or not yet. */
const seg = (n: number, start: string | null) => ({
  segment_type: LD_SEGMENTS[n - 1].segmentType,
  sequence_order: n,
  actual_start: start,
});

describe('floorRoleNow', () => {
  it('is null before anything has started', () => {
    expect(floorRoleNow([seg(1, null), seg(2, null)])).toBeNull();
  });

  it('is null for an empty debate', () => {
    expect(floorRoleNow([])).toBeNull();
  });

  it('is the floor of the running segment', () => {
    expect(floorRoleNow([seg(1, '2026-12-30T10:00:00Z'), seg(2, null)])).toBe('affirmative');
  });

  it("is 'both' during a cross-examination", () => {
    expect(floorRoleNow([seg(1, '2026-12-30T10:00:00Z'), seg(2, '2026-12-30T10:06:00Z')])).toBe('both');
  });

  /**
   * 🔴 The value this module exists for. A pause, a prep and a gap all leave
   * the most recently started segment where it was, so the stage holds still
   * — and the moderator's per-seat microphone control, offered only while
   * paused, is not chased across a resizing tile.
   */
  it('holds the last floor through a gap, a prep and a pause', () => {
    const after = [seg(1, '2026-12-30T10:00:00Z'), seg(2, '2026-12-30T10:06:00Z'), seg(3, null)];
    expect(floorRoleNow(after)).toBe('both');
  });

  /** Review Focus 4: a repeat restarts an earlier segment, so sequence order is not recency. */
  it('follows actual_start, not sequence order, after a repeat', () => {
    const repeated = [
      seg(1, '2026-12-30T10:00:00Z'),
      seg(2, '2026-12-30T10:20:00Z'), // the CX, repeated after the NC had run
      seg(3, '2026-12-30T10:09:00Z'),
    ];
    expect(floorRoleNow(repeated)).toBe('both');
  });

  it('breaks a tie on the same stamp by the later segment', () => {
    const t = '2026-12-30T10:00:00Z';
    expect(floorRoleNow([seg(1, t), seg(2, t)])).toBe('both');
  });

  it('does not care what order the rows arrive in', () => {
    const rows = [seg(3, '2026-12-30T10:09:00Z'), seg(1, '2026-12-30T10:00:00Z'), seg(2, null)];
    expect(floorRoleNow(rows)).toBe('negative');
  });

  it('ignores a segment type it does not know rather than throwing', () => {
    expect(
      floorRoleNow([
        { segment_type: 'nonsense' as never, sequence_order: 9, actual_start: '2026-12-30T10:00:00Z' },
      ]),
    ).toBeNull();
  });
});
