import { describe, expect, it } from 'vitest';
import { segmentRailItems } from './segment-rail';
import { LD_SEGMENTS } from './segments';

type Row = Parameters<typeof segmentRailItems>[0][number];

const T0 = Date.parse('2026-01-01T12:00:00.000Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

/** All seven rows, upcoming, in canonical order. */
function rows(): Row[] {
  return LD_SEGMENTS.map(s => ({
    id: `seg-${s.sequenceOrder}`,
    segment_type: s.segmentType,
    sequence_order: s.sequenceOrder,
    allocated_seconds: s.allocatedSeconds,
    bonus_seconds_used: 0,
    actual_start: null,
    actual_end: null,
    status: 'upcoming',
  }));
}

describe('segmentRailItems', () => {
  it('names the seven segments AC / CX / NC / CX / 1AR / NR / 2AR', () => {
    expect(segmentRailItems(rows()).map(i => i.abbreviation)).toEqual([
      'AC', 'CX', 'NC', 'CX', '1AR', 'NR', '2AR',
    ]);
  });

  it('reports a completed segment as actual_end minus actual_start, in whole seconds', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', actual_start: at(0), actual_end: at(300.4) };
    expect(segmentRailItems(r)[0].elapsedSeconds).toBe(300);
    r[0] = { ...r[0], actual_end: at(300.6) };
    expect(segmentRailItems(r)[0].elapsedSeconds).toBe(301);
  });

  it('flags a completed segment that cost its speaker bonus time, and not one that did not', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', bonus_seconds_used: 30, actual_start: at(0), actual_end: at(390) };
    r[1] = { ...r[1], status: 'completed', actual_start: at(390), actual_end: at(390 + 150) };
    const items = segmentRailItems(r);
    expect(items[0].overran).toBe(true);
    expect(items[0].phase).toBe('done');
    expect(items[1].overran).toBe(false);
  });

  it('does not flag a segment that used exactly its allotment', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', actual_start: at(0), actual_end: at(360) };
    expect(segmentRailItems(r)[0].overran).toBe(false);
  });

  /**
   * `start_prep_time` pauses an already-active segment, so prep sits inside
   * the wall-clock window. The elapsed figure says so — it is wall-clock and
   * says it is — but the red emphasis must not, because the rail's claim for
   * it is that the difference came out of a bonus pool, and prep costs that
   * pool nothing.
   */
  it('does not flag a segment that ran long only because prep was taken inside it', () => {
    const r = rows();
    // 360 allotted, 90 seconds of prep in the middle, no bonus time charged.
    r[0] = { ...r[0], status: 'completed', bonus_seconds_used: 0, actual_start: at(0), actual_end: at(450) };
    const item = segmentRailItems(r)[0];
    expect(item.elapsedSeconds).toBe(450);
    expect(item.overran).toBe(false);
  });

  /** `repeat_segment` refunds the whole charge, so a discarded take goes quiet. */
  it('stops flagging a segment whose charge was handed back', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', bonus_seconds_used: 0, actual_start: at(0), actual_end: at(390) };
    expect(segmentRailItems(r)[0].overran).toBe(false);
  });

  it('marks the active segment as now with no elapsed time, so the row does not jump', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', actual_start: at(0), actual_end: at(360) };
    r[1] = { ...r[1], status: 'active', actual_start: at(360) };
    const item = segmentRailItems(r)[1];
    expect(item.phase).toBe('now');
    expect(item.elapsedSeconds).toBeNull();
    expect(item.overran).toBe(false);
  });

  /**
   * A controller ruling with nothing pinning it, in the module whose whole job
   * is the rail: prep pauses the segment that is running, and that segment is
   * still the one the rail points at. Reading `paused` as anything else leaves
   * the rail with no current segment for the whole of prep.
   */
  it('keeps a paused segment as the current one, because prep has not moved it', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', actual_start: at(0), actual_end: at(360) };
    r[1] = { ...r[1], status: 'paused', actual_start: at(360) };
    const items = segmentRailItems(r);
    expect(items[1].phase).toBe('now');
    expect(items[1].elapsedSeconds).toBeNull();
    // And it is the only one: nothing else may claim to be current.
    expect(items.filter(i => i.phase === 'now')).toHaveLength(1);
  });

  it('marks an upcoming segment as upcoming with no elapsed time', () => {
    const item = segmentRailItems(rows())[4];
    expect(item.phase).toBe('upcoming');
    expect(item.elapsedSeconds).toBeNull();
  });

  it('reports null, not NaN, for a completed segment with no actual_start', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', actual_start: null, actual_end: at(360) };
    const item = segmentRailItems(r)[0];
    expect(item.elapsedSeconds).toBeNull();
    expect(item.overran).toBe(false);
  });

  it('tells the two CX segments apart by displayName', () => {
    const [, first, , second] = segmentRailItems(rows());
    expect(first.abbreviation).toBe(second.abbreviation);
    expect(first.displayName).not.toBe(second.displayName);
  });

  it('takes the side from the canonical table', () => {
    expect(segmentRailItems(rows()).map(i => i.side)).toEqual([
      'affirmative', 'both', 'negative', 'both', 'affirmative', 'negative', 'affirmative',
    ]);
  });

  it('returns items in sequence_order whatever order the rows arrive in', () => {
    const shuffled = [...rows()].reverse();
    expect(segmentRailItems(shuffled).map(i => i.segmentId)).toEqual(
      rows().map(r => r.id),
    );
  });

  it('returns an empty array for no segments', () => {
    expect(segmentRailItems([])).toEqual([]);
  });

  it('skips a segment_type with no canonical entry rather than rendering it blank', () => {
    const r = rows();
    r[2] = { ...r[2], segment_type: 'not_a_real_segment' };
    expect(segmentRailItems(r)).toHaveLength(6);
  });
});
