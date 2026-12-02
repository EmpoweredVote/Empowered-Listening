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

  it('flags a completed segment that ran past its allotment, and not one that came in under', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', actual_start: at(0), actual_end: at(390) }; // 360 allotted
    r[1] = { ...r[1], status: 'completed', actual_start: at(390), actual_end: at(390 + 150) }; // 180 allotted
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

  it('marks the active segment as now with no elapsed time, so the row does not jump', () => {
    const r = rows();
    r[0] = { ...r[0], status: 'completed', actual_start: at(0), actual_end: at(360) };
    r[1] = { ...r[1], status: 'active', actual_start: at(360) };
    const item = segmentRailItems(r)[1];
    expect(item.phase).toBe('now');
    expect(item.elapsedSeconds).toBeNull();
    expect(item.overran).toBe(false);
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
