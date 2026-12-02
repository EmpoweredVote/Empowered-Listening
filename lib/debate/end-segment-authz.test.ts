import { describe, expect, it } from 'vitest';
import { canEndSegment } from './end-segment-authz';

const SPEAKERS = [
  { id: 's-aff', user_id: 'u-aff', role: 'affirmative' },
  { id: 's-neg', user_id: 'u-neg', role: 'negative' },
  { id: 's-mod', user_id: 'u-mod', role: 'moderator' },
];
const active = { speaker_id: 's-aff', status: 'active' };

describe('canEndSegment', () => {
  it('lets the moderator end any segment', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-mod' })).toBe(true);
  });

  it('lets the speaker whose segment it is end it', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-aff' })).toBe(true);
  });

  it('does not let the other speaker end it', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-neg' })).toBe(false);
  });

  /** CX carries no speaker_id, and either side may call it done. */
  it('lets either debater end a cross-examination', () => {
    const cx = { speaker_id: null, status: 'active' };
    expect(canEndSegment({ segment: cx, speakers: SPEAKERS, userId: 'u-neg' })).toBe(true);
    expect(canEndSegment({ segment: cx, speakers: SPEAKERS, userId: 'u-aff' })).toBe(true);
  });

  it('does not let an observer end anything', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-nobody' })).toBe(false);
  });

  it('refuses an anonymous caller', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: null })).toBe(false);
  });

  /** Review Focus 5. Nothing is endable on a finished debate. */
  it('refuses a segment that is not active', () => {
    expect(canEndSegment({ segment: { speaker_id: 's-aff', status: 'completed' }, speakers: SPEAKERS, userId: 'u-mod' })).toBe(false);
    expect(canEndSegment({ segment: null, speakers: SPEAKERS, userId: 'u-mod' })).toBe(false);
  });

  /**
   * The whole reason `EndSegmentSeat` carries both `id` and `user_id`: one
   * account can hold two seats in a debate, and the floor belongs to a seat.
   * Matching on `user_id` alone would authorise the wrong one's turn.
   */
  it('does not authorise a second seat held by the same account', () => {
    const twoSeats = [
      { id: 's-aff', user_id: 'u-both', role: 'affirmative' },
      { id: 's-neg', user_id: 'u-both', role: 'negative' },
    ];
    expect(
      canEndSegment({
        segment: { speaker_id: 's-aff', status: 'active' },
        speakers: twoSeats,
        userId: 'u-both',
      }),
    ).toBe(true);
    expect(
      canEndSegment({
        segment: { speaker_id: 's-other', status: 'active' },
        speakers: twoSeats,
        userId: 'u-both',
      }),
    ).toBe(false);
  });

  /** Review Focus 1. An unclaimed seat has a null user_id and must not match a null caller. */
  it('does not match an unclaimed seat against a missing user id', () => {
    expect(canEndSegment({
      segment: active,
      speakers: [{ id: 's-neg', user_id: null, role: 'negative' }],
      userId: null,
    })).toBe(false);
  });
});
