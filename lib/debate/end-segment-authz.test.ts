import { describe, expect, it } from 'vitest';
import { canEndSegment } from './end-segment-authz';

const SPEAKERS = [
  { id: 's-aff', user_id: 'u-aff', role: 'affirmative' },
  { id: 's-neg', user_id: 'u-neg', role: 'negative' },
  { id: 's-mod', user_id: 'u-mod', role: 'moderator' },
];
const active = {
  speaker_id: 's-aff',
  status: 'active',
  segment_type: 'affirmative_constructive',
};

/** The first CX: Negative questions Affirmative, so Negative holds the end. */
const cx1 = { speaker_id: null, status: 'active', segment_type: 'cross_examination_by_neg' };
/** The second: Affirmative questions Negative. */
const cx2 = { speaker_id: null, status: 'active', segment_type: 'cross_examination_by_aff' };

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

  /**
   * 🔴 A CX carries no `speaker_id`, which used to mean *either* debater could
   * end it. It no longer does (*Chris, 2026-12-14*). The floor is shared but
   * the questioning is not: the side asking the questions decides when it has
   * no more, and the side answering must not be able to cut the questioner
   * off. The witness does not end the cross-examination.
   */
  it('lets the questioner end the first cross-examination', () => {
    expect(canEndSegment({ segment: cx1, speakers: SPEAKERS, userId: 'u-neg' })).toBe(true);
  });

  it('does not let the witness end the first cross-examination', () => {
    expect(canEndSegment({ segment: cx1, speakers: SPEAKERS, userId: 'u-aff' })).toBe(false);
  });

  it('lets the questioner end the second cross-examination', () => {
    expect(canEndSegment({ segment: cx2, speakers: SPEAKERS, userId: 'u-aff' })).toBe(true);
  });

  it('does not let the witness end the second cross-examination', () => {
    expect(canEndSegment({ segment: cx2, speakers: SPEAKERS, userId: 'u-neg' })).toBe(false);
  });

  it('still lets the moderator end either cross-examination', () => {
    expect(canEndSegment({ segment: cx1, speakers: SPEAKERS, userId: 'u-mod' })).toBe(true);
    expect(canEndSegment({ segment: cx2, speakers: SPEAKERS, userId: 'u-mod' })).toBe(true);
  });

  /**
   * 🔴 **A decision, not an oversight** (*Chris, 2026-12-15*). In a two-person
   * debate the chair also takes a side, holding two seats — `debate_speakers`
   * has no unique constraint on `(debate_id, user_id)`. The moderator clause
   * is checked first, so for the CX where that chair is the *witness* they can
   * still end it: the one shape the rule above exists to prevent.
   *
   * It stays, because a two-person sitting has exactly one chair and a rule
   * that stripped their control mid-CX would leave a stuck debate with nobody
   * able to end it. Final say outranks the narrowing.
   *
   * This test exists so that ranking the two clauses the other way — which
   * reads like an obvious tidy-up — fails loudly and has to be argued rather
   * than assumed. If it is ever reversed deliberately, delete this test in the
   * same commit; do not weaken it.
   */
  const CHAIR_WHO_DEBATES = [
    { id: 's-mod', user_id: 'u-chair', role: 'moderator' },
    { id: 's-aff', user_id: 'u-chair', role: 'affirmative' },
    { id: 's-neg', user_id: 'u-neg', role: 'negative' },
  ];

  it('lets a chair who is also the witness end their own cross-examination', () => {
    // CX 1: Negative asks, so the chair holding `affirmative` is the witness.
    expect(canEndSegment({ segment: cx1, speakers: CHAIR_WHO_DEBATES, userId: 'u-chair' })).toBe(
      true,
    );
  });

  it('leaves the three-person case alone, where the witness holds no chair seat', () => {
    // The same CX with a chair who is not debating: the witness is refused,
    // which is the ordinary rule and the reason the carve-out above is narrow.
    expect(canEndSegment({ segment: cx1, speakers: SPEAKERS, userId: 'u-aff' })).toBe(false);
  });

  /**
   * 🔴 The rule is keyed on the segment *type*, not on `speaker_id IS NULL`.
   * A non-CX segment whose seat is somehow unowned is a broken debate, not a
   * shared floor, and the old null test handed it to both debaters. Now only
   * the moderator can clear it — narrower, which is the safe direction, and
   * the SQL is narrowed in the same commit so the two still agree.
   */
  it('gives an ownerless non-CX segment to nobody but the moderator', () => {
    const orphan = {
      speaker_id: null,
      status: 'active',
      segment_type: 'negative_constructive',
    };
    expect(canEndSegment({ segment: orphan, speakers: SPEAKERS, userId: 'u-neg' })).toBe(false);
    expect(canEndSegment({ segment: orphan, speakers: SPEAKERS, userId: 'u-aff' })).toBe(false);
    expect(canEndSegment({ segment: orphan, speakers: SPEAKERS, userId: 'u-mod' })).toBe(true);
  });

  it('does not let an observer end anything', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: 'u-nobody' })).toBe(false);
  });

  it('refuses an anonymous caller', () => {
    expect(canEndSegment({ segment: active, speakers: SPEAKERS, userId: null })).toBe(false);
  });

  /** Review Focus 5. Nothing is endable on a finished debate. */
  it('refuses a segment that is not active', () => {
    expect(canEndSegment({ segment: { ...active, status: 'completed' }, speakers: SPEAKERS, userId: 'u-mod' })).toBe(false);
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
        segment: { ...active, speaker_id: 's-aff' },
        speakers: twoSeats,
        userId: 'u-both',
      }),
    ).toBe(true);
    expect(
      canEndSegment({
        segment: { ...active, speaker_id: 's-other' },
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
