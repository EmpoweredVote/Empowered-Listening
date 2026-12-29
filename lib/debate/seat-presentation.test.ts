import { describe, expect, it } from 'vitest';
import { redundantChairSeatIds, type SeatOwner } from './seat-presentation';

function seat(
  id: string,
  role: SeatOwner['role'],
  user_id: string | null = `user-${id}`,
): SeatOwner {
  return { id, role, user_id };
}

/**
 * The sitting of 2026-12-29: Kades held the moderator seat and the affirmative
 * seat, joined on the affirmative one, and the moderator seat sat on screen
 * saying `Waiting...` for thirty-one minutes.
 */
describe('redundantChairSeatIds', () => {
  it('hides the moderator seat of a chair who debates for the affirmative', () => {
    const seats = [
      seat('aff', 'affirmative', 'kades'),
      seat('mod', 'moderator', 'kades'),
      seat('neg', 'negative', 'candrews'),
    ];
    expect(redundantChairSeatIds(seats)).toEqual(new Set(['mod']));
  });

  it('hides the moderator seat of a chair who debates for the negative', () => {
    const seats = [
      seat('aff', 'affirmative', 'candrews'),
      seat('mod', 'moderator', 'kades'),
      seat('neg', 'negative', 'kades'),
    ];
    expect(redundantChairSeatIds(seats)).toEqual(new Set(['mod']));
  });

  it('keeps the speaking seat, never the moderator seat', () => {
    const seats = [seat('aff', 'affirmative', 'kades'), seat('mod', 'moderator', 'kades')];
    const hidden = redundantChairSeatIds(seats);
    expect(hidden.has('mod')).toBe(true);
    expect(hidden.has('aff')).toBe(false);
  });

  it('hides nothing in an ordinary three-person debate', () => {
    const seats = [
      seat('aff', 'affirmative'),
      seat('mod', 'moderator'),
      seat('neg', 'negative'),
    ];
    expect(redundantChairSeatIds(seats)).toEqual(new Set());
  });

  /**
   * 🔴 Two unclaimed seats are two different people, not one person twice.
   * Matching null against null would empty the waiting room of exactly the
   * rows it exists to show — the ones nobody has arrived on yet.
   */
  it('never matches one unclaimed seat against another', () => {
    const seats = [
      seat('aff', 'affirmative', null),
      seat('mod', 'moderator', null),
      seat('neg', 'negative', null),
    ];
    expect(redundantChairSeatIds(seats)).toEqual(new Set());
  });

  it('keeps an unclaimed moderator seat beside a claimed speaking seat', () => {
    const seats = [seat('aff', 'affirmative', 'kades'), seat('mod', 'moderator', null)];
    expect(redundantChairSeatIds(seats)).toEqual(new Set());
  });

  it('keeps a claimed moderator seat beside an unclaimed speaking seat', () => {
    const seats = [seat('aff', 'affirmative', null), seat('mod', 'moderator', 'kades')];
    expect(redundantChairSeatIds(seats)).toEqual(new Set());
  });

  /**
   * The rule is written for the chair who debates. One account on both
   * speaking seats is not a thing `createDebate` can produce, and if it ever
   * appears it is a data fault worth seeing rather than hiding.
   */
  it('keeps both seats when one account somehow holds two speaking seats', () => {
    const seats = [seat('aff', 'affirmative', 'kades'), seat('neg', 'negative', 'kades')];
    expect(redundantChairSeatIds(seats)).toEqual(new Set());
  });

  it('counts a panelist seat as one the chair would have joined on', () => {
    const seats = [seat('pan', 'panelist', 'kades'), seat('mod', 'moderator', 'kades')];
    expect(redundantChairSeatIds(seats)).toEqual(new Set(['mod']));
  });

  it('hides the moderator seat of each chair when two of them debate', () => {
    const seats = [
      seat('aff', 'affirmative', 'kades'),
      seat('mod-1', 'moderator', 'kades'),
      seat('neg', 'negative', 'candrews'),
      seat('mod-2', 'moderator', 'candrews'),
    ];
    expect(redundantChairSeatIds(seats)).toEqual(new Set(['mod-1', 'mod-2']));
  });

  it('hides nothing when there are no seats', () => {
    expect(redundantChairSeatIds([])).toEqual(new Set());
  });
});
