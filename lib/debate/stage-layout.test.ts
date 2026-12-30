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
    live: true,
    ...over,
  });
}

describe('stageLayout', () => {
  it('orders seats affirmative / moderator / negative, with nothing featured, before kickoff', () => {
    const l = layout({ live: false, floorRole: null });
    expect(l.visible).toEqual(['a', 'm', 'n']);
    expect(l.featured).toBeNull();
  });

  it('features nobody before kickoff, or once the debate is over', () => {
    expect(layout({ live: false, floorRole: null }).featured).toBeNull();
    expect(layout({ live: false, floorRole: 'affirmative' }).featured).toBeNull();
  });

  it('features the other debater while the viewer is the one speaking', () => {
    const l = layout({ live: true, floorRole: 'affirmative', mySeatId: 'a' });
    expect(l.featured).toBe('n');
    expect(l.visible).toEqual(['n', 'a', 'm']);
  });

  it('features the other debater while the viewer is listening', () => {
    const l = layout({ live: true, floorRole: 'negative', mySeatId: 'a' });
    expect(l.featured).toBe('n');
    expect(l.visible).toEqual(['n', 'a', 'm']);
  });

  /**
   * A debater's stage does not consult the floor at all, so nothing the clock
   * does can move it. `floorRoleNow` keeps the value steady across a pause;
   * this keeps it irrelevant across every value it could take.
   */
  it('features the same seat for a debater whatever the floor says', () => {
    const featured = (floorRole: 'affirmative' | 'negative' | 'both' | null) =>
      layout({ live: true, floorRole, mySeatId: 'a' }).featured;
    expect([featured('affirmative'), featured('negative'), featured('both'), featured(null)])
      .toEqual(['n', 'n', 'n', 'n']);
  });

  it('features a debater, never the moderator, during CX', () => {
    const l = layout({ live: true, floorRole: 'both', mySeatId: 'm' });
    expect(l.featured).toBe('a');
    expect(l.visible[0]).toBe('a');
  });

  /**
   * 🔴 During CX the floor is `'both'`, which equals nobody's role. Featuring
   * the first floor-holder in stage order gave the affirmative a mirror in
   * *both* CX segments — the one phase that is a dialogue was the phase where
   * half the room watched themselves. The viewer is now excluded by
   * construction, so this cannot come back.
   */
  it('features the other debater during CX, never the viewer themselves', () => {
    const aff = layout({ live: true, floorRole: 'both', mySeatId: 'a' });
    expect(aff.featured).toBe('n');
    expect(aff.visible[0]).toBe('n');

    const neg = layout({ live: true, floorRole: 'both', mySeatId: 'n' });
    expect(neg.featured).toBe('a');
    expect(neg.visible[0]).toBe('a');
  });

  it('breaks the tie to the floor-holder for a moderator who is not debating', () => {
    expect(layout({ live: true, floorRole: 'negative', mySeatId: 'm' }).featured).toBe('n');
    expect(layout({ live: true, floorRole: 'affirmative', mySeatId: 'm' }).featured).toBe('a');
  });

  /**
   * `'both'` and `null` match no role, so both fall to stage order, which is
   * the affirmative. That is exactly today's behaviour and is preserved
   * deliberately — a gap or a prep holds the last floor rather than flattening.
   */
  it('falls to stage order for a moderator during CX and in a gap', () => {
    expect(layout({ live: true, floorRole: 'both', mySeatId: 'm' }).featured).toBe('a');
    expect(layout({ live: true, floorRole: null, mySeatId: 'm' }).featured).toBe('a');
    expect(layout({ live: true, floorRole: 'both', mySeatId: null }).featured).toBe('a');
  });

  /**
   * The fallback chain used to end at the viewer's own seat, so a debater who
   * hid their opponent was handed a large mirror. Featuring the moderator
   * instead was considered and dropped: it makes the chair the main event as a
   * consequence of hiding someone else (*Chris, 2026-12-30*).
   */
  it('features nobody when the viewer has hidden the other debater', () => {
    const l = layout({ live: true, floorRole: 'both', mySeatId: 'a', hidden: ['n'] });
    expect(l.featured).toBeNull();
    expect(l.visible).toEqual(['a', 'm']);
  });

  it('promotes the other debater when a moderator hides the floor-holder', () => {
    const l = layout({ live: true, floorRole: 'negative', mySeatId: 'm', hidden: ['n'] });
    expect(l.hidden).toEqual(['n']);
    expect(l.featured).toBe('a');
    expect(l.visible).not.toContain('n');
  });

  it('puts a hidden seat in hidden and not in visible', () => {
    const l = layout({ hidden: ['m'] });
    expect(l.hidden).toEqual(['m']);
    expect(l.visible).toEqual(['n', 'a']);
  });

  it('gives an empty visible and a null featured when everything is hidden', () => {
    // mySeatId is someone not on the stage, so nothing is protected.
    const l = layout({ live: true, floorRole: 'negative', mySeatId: null, hidden: ['a', 'm', 'n'] });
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

  /** Review Focus 1: a seat that cannot be read leaves the viewer with no id. */
  it('still features a debater for a viewer with no readable seat', () => {
    const l = layout({ live: true, floorRole: 'negative', mySeatId: null });
    expect(l.featured).toBe('n');
  });

  /** Review Focus 2: nothing may point at a tile that is not on the stage. */
  it('features nobody, and dangles no id, when no debater is left on the stage', () => {
    const l = layout({ live: true, floorRole: 'affirmative', mySeatId: 'm', hidden: ['a', 'n'] });
    expect(l.featured).toBeNull();
    expect(l.visible).toEqual(['m']);
  });

  /** Review Focus 3: a chair who debates leaves two seats on the stage (#214). */
  it('features the opponent in a two-seat sitting', () => {
    const seats = [{ id: 'a', role: 'affirmative' }, { id: 'n', role: 'negative' }];
    const l = layout({ seats, live: true, floorRole: 'affirmative', mySeatId: 'a' });
    expect(l.featured).toBe('n');
    expect(l.visible).toEqual(['n', 'a']);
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
