import { describe, expect, it } from 'vitest';
import { bonusPools } from './bonus-pools';

const SPEAKERS = [
  { id: 'a', role: 'affirmative', display_name: 'Chris', bonus_time_seconds: 38, prep_time_seconds: 185 },
  { id: 'n', role: 'negative', display_name: 'Andrews', bonus_time_seconds: 22, prep_time_seconds: 240 },
  { id: 'm', role: 'moderator', display_name: 'Krishna', bonus_time_seconds: 0, prep_time_seconds: 0 },
];
const END = '2026-12-02T12:00:00.000Z';
const endMs = Date.parse(END);

describe('bonusPools', () => {
  it('returns both debaters and never the moderator', () => {
    const pools = bonusPools({ speakers: SPEAKERS, activeSegment: null, nowMs: endMs });
    expect(pools.map(p => p.role)).toEqual(['affirmative', 'negative']);
  });

  it('drains only the pool of whoever holds the floor', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: 'a', status: 'active', end_time: END },
      nowMs: endMs + 10_000,
    });
    expect(pools[0]).toMatchObject({ remainingSeconds: 28, draining: true });
    expect(pools[1]).toMatchObject({ remainingSeconds: 22, draining: false });
  });

  /** Global constraint: a CX segment has no speaker and charges no pool. */
  it('drains nothing during cross-examination', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: null, status: 'active', end_time: END },
      nowMs: endMs + 30_000,
    });
    expect(pools.map(p => p.remainingSeconds)).toEqual([38, 22]);
    expect(pools.some(p => p.draining)).toBe(false);
  });

  it('clamps a spent pool at zero rather than going negative', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: 'n', status: 'active', end_time: END },
      nowMs: endMs + 90_000,
    });
    expect(pools[1].remainingSeconds).toBe(0);
  });

  it('does not drain before the main clock has run out', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: 'a', status: 'active', end_time: END },
      nowMs: endMs - 20_000,
    });
    expect(pools[0]).toMatchObject({ remainingSeconds: 38, draining: false });
  });

  /** Review Focus 3. */
  it('reports the stored pools when no segment is active', () => {
    const pools = bonusPools({ speakers: SPEAKERS, activeSegment: null, nowMs: endMs });
    expect(pools.map(p => p.remainingSeconds)).toEqual([38, 22]);
  });

  /** Review Focus 1. An unclaimed seat is still a seat with a pool. */
  it('includes a seat nobody has claimed', () => {
    const unclaimed = [SPEAKERS[0], { ...SPEAKERS[1], display_name: '' }];
    expect(bonusPools({ speakers: unclaimed, activeSegment: null, nowMs: endMs })).toHaveLength(2);
  });

  /**
   * The prep pool rides along so the row can show both numbers from one prop.
   * It is carried, never derived: the server debits it when the prep ends, so
   * what is stored is what is left — and nothing here drains it, including
   * while the bonus pool next to it is draining.
   */
  it('carries each debater\'s prep pool through untouched', () => {
    const pools = bonusPools({
      speakers: SPEAKERS,
      activeSegment: { speaker_id: 'a', status: 'active', end_time: END },
      nowMs: endMs + 10_000,
    });
    expect(pools[0]).toMatchObject({ draining: true, prepSeconds: 185 });
    expect(pools[1]).toMatchObject({ draining: false, prepSeconds: 240 });
  });
});
