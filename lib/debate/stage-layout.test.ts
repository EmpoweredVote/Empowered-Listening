import { describe, expect, it } from 'vitest';
import { canHideSeat, stageLayout } from './stage-layout';

const SEATS = [
  { id: 'n', role: 'negative' },
  { id: 'a', role: 'affirmative' },
  { id: 'm', role: 'moderator' },
];

function layout(over: Partial<Parameters<typeof stageLayout>[0]> = {}) {
  return stageLayout({
    seats: SEATS,
    hidden: [],
    mySeatId: 'a',
    floorRole: 'affirmative',
    wide: true,
    ...over,
  });
}

describe('stageLayout', () => {
  it('orders seats affirmative / moderator / negative when wide, with nothing featured', () => {
    const l = layout({ wide: true });
    expect(l.visible).toEqual(['a', 'm', 'n']);
    expect(l.featured).toBeNull();
  });

  it('features whoever holds the floor, and puts them first, when narrow', () => {
    const l = layout({ wide: false, floorRole: 'negative', mySeatId: 'a' });
    expect(l.featured).toBe('n');
    expect(l.visible).toEqual(['n', 'a', 'm']);
  });

  it('features a debater, never the moderator, during CX', () => {
    const l = layout({ wide: false, floorRole: 'both', mySeatId: 'm' });
    expect(l.featured).toBe('a');
    expect(l.visible[0]).toBe('a');
  });

  /**
   * 🔴 During CX the floor is `'both'`, which equals nobody's role, so `wide`
   * is false for every seat and all three get the featured stage. Featuring the
   * first floor-holder in stage order gave the affirmative a mirror in *both*
   * CX segments — the one phase that is a dialogue was the phase where half the
   * room watched themselves.
   */
  it('features the other debater during CX, never the viewer themselves', () => {
    const aff = layout({ wide: false, floorRole: 'both', mySeatId: 'a' });
    expect(aff.featured).toBe('n');
    expect(aff.visible[0]).toBe('n');

    const neg = layout({ wide: false, floorRole: 'both', mySeatId: 'n' });
    expect(neg.featured).toBe('a');
    expect(neg.visible[0]).toBe('a');
  });

  /** The moderator holds no floor, so the tie-break leaves them where they were. */
  it('still features the affirmative for the moderator and for a seatless viewer during CX', () => {
    expect(layout({ wide: false, floorRole: 'both', mySeatId: 'm' }).featured).toBe('a');
    expect(layout({ wide: false, floorRole: 'both', mySeatId: null }).featured).toBe('a');
  });

  /**
   * The only remaining floor-holder is the viewer: during CX they have dropped
   * the other debater's feed. There is nobody else holding the floor to show,
   * so this falls back to exactly what it did before.
   */
  it('features the viewer during CX when they have hidden the other debater', () => {
    const l = layout({ wide: false, floorRole: 'both', mySeatId: 'a', hidden: ['n'] });
    expect(l.featured).toBe('a');
    expect(l.visible).not.toContain('n');
  });

  /**
   * Outside CX a sole floor-holder is `wide` and never reaches the featuring
   * branch. If it ever does — an unreadable seat falls back to
   * `viewerRole: 'moderator'` in `DebateRoom`, so `wide` can be false for a
   * viewer who does hold the floor — the old behaviour is preserved.
   */
  it('features the sole floor-holder even when that is the viewer, outside CX', () => {
    const l = layout({ wide: false, floorRole: 'affirmative', mySeatId: 'a' });
    expect(l.featured).toBe('a');
    expect(l.visible[0]).toBe('a');
  });

  it('puts a hidden seat in hidden and not in visible', () => {
    const l = layout({ hidden: ['m'] });
    expect(l.hidden).toEqual(['m']);
    expect(l.visible).toEqual(['a', 'n']);
  });

  it('promotes another seat when the featured one is hidden, rather than leaving it dangling', () => {
    const l = layout({ wide: false, floorRole: 'negative', mySeatId: 'a', hidden: ['n'] });
    expect(l.hidden).toEqual(['n']);
    expect(l.featured).not.toBe('n');
    expect(l.featured).toBe(l.visible[0]);
    expect(l.visible).not.toContain('n');
  });

  it('gives an empty visible and a null featured when everything is hidden', () => {
    // mySeatId is someone not on the stage, so nothing is protected.
    const l = layout({ wide: false, floorRole: 'negative', mySeatId: null, hidden: ['a', 'm', 'n'] });
    expect(l.visible).toEqual([]);
    expect(l.featured).toBeNull();
    expect(l.hidden).toHaveLength(3);
  });

  it("never hides the viewer's own seat, even if asked to", () => {
    const l = layout({ mySeatId: 'a', hidden: ['a', 'm'] });
    expect(l.visible).toContain('a');
    expect(l.hidden).toEqual(['m']);
  });

  /** Review Focus 1: an unclaimed seat has a row before it has a person. */
  it('still shows a seat nobody has claimed', () => {
    const l = layout({ mySeatId: null, seats: [...SEATS] });
    expect(l.visible).toHaveLength(3);
    // The layout is by seat id and role only: a null user_id cannot drop a tile.
    expect(l.visible).toContain('n');
  });
});

describe('canHideSeat', () => {
  it("is false for the viewer's own seat and true for everyone else's", () => {
    expect(canHideSeat('a', 'a')).toBe(false);
    expect(canHideSeat('m', 'a')).toBe(true);
    expect(canHideSeat('n', 'a')).toBe(true);
  });

  it('is true for every seat when the viewer holds none', () => {
    expect(canHideSeat('a', null)).toBe(true);
  });
});
