import { describe, expect, it } from 'vitest';
import { segmentRailItems } from './segment-rail';
import { LD_SEGMENTS, cxQuestionerRole } from './segments';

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

/**
 * #215, the sitting of 2026-12-29. The only clock was in the top right; the
 * rail box for the running segment said "AC" and nothing else. Chris: "So you
 * can see your timer counting down for that specific section, not just in the
 * top right."
 */
describe('segmentRailItems — the running clock', () => {
  /** Segment 1 running, started at T0, with `seconds` of its allotment left. */
  function running(secondsLeft: number, over: Partial<Row> = {}): Row[] {
    return rows().map((r, i) =>
      i === 0
        ? {
            ...r,
            status: 'active',
            actual_start: at(0),
            end_time: at(r.allocated_seconds),
            ...over,
          }
        : r,
    );
  }

  const AC = LD_SEGMENTS[0].allocatedSeconds;
  const clock = (elapsedSeconds: number, bonusPoolSeconds = 60) => ({
    nowMs: T0 + elapsedSeconds * 1000,
    bonusPoolSeconds,
  });

  it('counts the running segment down from its deadline', () => {
    const [ac] = segmentRailItems(running(AC), clock(30));
    expect(ac.remainingSeconds).toBe(AC - 30);
    expect(ac.inBonus).toBe(false);
  });

  it('fills the bar left to right as the allotment is spent', () => {
    const at0 = segmentRailItems(running(AC), clock(0))[0];
    const half = segmentRailItems(running(AC), clock(AC / 2))[0];
    const full = segmentRailItems(running(AC), clock(AC))[0];
    expect(at0.barPercent).toBe(0);
    expect(half.barPercent).toBe(50);
    expect(full.barPercent).toBe(100);
  });

  /** 🔴 The rail is seven boxes; only one of them has a clock running in it. */
  it('gives a clock and a bar to the running segment and to no other', () => {
    const items = segmentRailItems(running(AC), clock(30));
    for (const item of items.slice(1)) {
      expect(item.remainingSeconds).toBeNull();
      expect(item.barPercent).toBeNull();
      expect(item.inBonus).toBe(false);
    }
  });

  it('reports nothing live when no clock was passed', () => {
    for (const item of segmentRailItems(running(AC))) {
      expect(item.remainingSeconds).toBeNull();
      expect(item.barPercent).toBeNull();
      expect(item.inBonus).toBe(false);
    }
  });

  /**
   * A paused clock is frozen, and the rail freezes with it: the deadline has
   * stopped meaning anything, which is why `paused_remaining_seconds` exists.
   */
  it('freezes a paused segment at what the clock was stopped at', () => {
    const [ac] = segmentRailItems(
      running(AC, { status: 'paused', paused_remaining_seconds: 42 }),
      // Well past the deadline: if the deadline were still being read, this
      // would report bonus time instead of 42 seconds.
      clock(AC + 500),
    );
    expect(ac.remainingSeconds).toBe(42);
    expect(ac.inBonus).toBe(false);
  });

  describe('once the allotment is spent', () => {
    it('switches the clock to what is left of the bonus pool', () => {
      const [ac] = segmentRailItems(running(AC), clock(AC + 10, 60));
      expect(ac.inBonus).toBe(true);
      expect(ac.remainingSeconds).toBe(50);
    });

    it('shrinks the bar as the pool drains', () => {
      expect(segmentRailItems(running(AC), clock(AC, 60))[0].barPercent).toBe(100);
      expect(segmentRailItems(running(AC), clock(AC + 30, 60))[0].barPercent).toBe(50);
      expect(segmentRailItems(running(AC), clock(AC + 60, 60))[0].barPercent).toBe(0);
    });

    it('stops at zero rather than going negative', () => {
      const [ac] = segmentRailItems(running(AC), clock(AC + 120, 60));
      expect(ac.remainingSeconds).toBe(0);
      expect(ac.barPercent).toBe(0);
    });

    /**
     * A CX charges nobody, so there is no pool behind it. It reads as spent
     * rather than as having time it does not have.
     */
    it('reads empty for a segment with no pool behind it', () => {
      const [ac] = segmentRailItems(running(AC), clock(AC + 5, 0));
      expect(ac.inBonus).toBe(true);
      expect(ac.remainingSeconds).toBe(0);
      expect(ac.barPercent).toBe(0);
    });
  });

  it('survives a segment with no allotment without dividing by zero', () => {
    const [ac] = segmentRailItems(running(AC, { allocated_seconds: 0 }), clock(0));
    expect(Number.isFinite(ac.barPercent)).toBe(true);
  });

  it('reports no clock for a running segment with no deadline yet', () => {
    const [ac] = segmentRailItems(running(AC, { end_time: null }), clock(30));
    expect(ac.remainingSeconds).toBeNull();
    expect(ac.barPercent).toBeNull();
  });
});

/**
 * #215. The rail painted both CX boxes slate grey, arguing that CX "belongs
 * to both sides at once, so it takes neither colour". The first CX is the
 * Negative's to run and the second is the Affirmative's — the same rule
 * `listening.end_segment` enforces about who may end one early.
 */
describe('segmentRailItems — cross-examination takes a side', () => {
  it('gives each CX the colour of the side that runs it', () => {
    const [, firstCx, , secondCx] = segmentRailItems(rows());
    expect(firstCx.side).toBe('negative');
    expect(secondCx.side).toBe('affirmative');
  });

  it('agrees with cxQuestionerRole for every CX in the table', () => {
    const items = segmentRailItems(rows());
    for (const s of LD_SEGMENTS) {
      const questioner = cxQuestionerRole(s.segmentType);
      if (questioner === null) continue;
      const item = items.find(i => i.segmentId === `seg-${s.sequenceOrder}`)!;
      expect(item.side).toBe(questioner);
    }
  });

  it('leaves every other segment on the side that speaks it', () => {
    expect(segmentRailItems(rows()).map(i => i.side)).toEqual([
      'affirmative', 'negative', 'negative', 'affirmative', 'affirmative', 'negative', 'affirmative',
    ]);
  });
});
