import { describe, it, expect } from 'vitest';
import {
  moderatorSide,
  resolveParticipantRole,
  viewerDebates,
  type SpeakerSeat,
} from '@/lib/debate/user-role';


const ME = '11111111-1111-1111-1111-111111111111';
const SOMEONE_ELSE = '22222222-2222-2222-2222-222222222222';

function seat(role: SpeakerSeat['role'], user_id: string | null = ME): SpeakerSeat {
  return { user_id, role };
}

/**
 * 🔴 Asserted on purpose, not incidentally. A chair who also debates is still
 * a `moderator` by the precedence PR #117 set, and two-person debates do NOT
 * relax it: the role says what authority an account has, and giving it a
 * fourth case would make every consumer of `UserRole` learn one — which is how
 * issue #100 failed. The surface asks the narrower question through
 * `moderatorSide` instead.
 */
describe('resolveParticipantRole, for a chair who also debates', () => {
  it('is still the moderator, whichever order the seats arrive in', () => {
    expect(resolveParticipantRole([seat('moderator'), seat('affirmative')], ME)).toBe('moderator');
    expect(resolveParticipantRole([seat('affirmative'), seat('moderator')], ME)).toBe('moderator');
  });
});

describe('moderatorSide', () => {
  it('is the side a dual-seated chair speaks for', () => {
    expect(moderatorSide([seat('moderator'), seat('affirmative')], ME)).toBe('affirmative');
    expect(moderatorSide([seat('moderator'), seat('negative')], ME)).toBe('negative');
  });

  it('is null for a chair who only chairs', () => {
    expect(moderatorSide([seat('moderator'), seat('affirmative', SOMEONE_ELSE)], ME)).toBeNull();
  });

  /** A debating seat alone is an ordinary speaker, however it is ordered. */
  it('is null for a speaker who holds no moderator seat', () => {
    expect(moderatorSide([seat('affirmative'), seat('moderator', SOMEONE_ELSE)], ME)).toBeNull();
  });

  it('is null for an observer and for nobody at all', () => {
    expect(moderatorSide([seat('moderator', SOMEONE_ELSE)], ME)).toBeNull();
    expect(moderatorSide([], ME)).toBeNull();
  });

  /**
   * An unclaimed seat carries `user_id = null`. Without the guard a viewer
   * with no id would match one and be told they are chairing a side.
   */
  it('is null when there is no user id, even beside unclaimed seats', () => {
    expect(moderatorSide([seat('moderator', null), seat('affirmative', null)], null)).toBeNull();
  });

  /** A panelist seat is not a debating seat. */
  it('ignores a panelist seat', () => {
    expect(moderatorSide([seat('moderator'), seat('panelist')], ME)).toBeNull();
  });
});

describe('resolveParticipantRole', () => {

  it('is an observer when the debate has no seats', () => {
    expect(resolveParticipantRole([], ME)).toBe('observer');
  });

  it('is an observer when none of the seats are theirs', () => {
    expect(
      resolveParticipantRole([seat('moderator', SOMEONE_ELSE), seat('affirmative', SOMEONE_ELSE)], ME),
    ).toBe('observer');
  });

  it('is a moderator when their only seat is the moderator seat', () => {
    expect(resolveParticipantRole([seat('moderator')], ME)).toBe('moderator');
  });

  it('is a speaker when their only seat is affirmative', () => {
    expect(resolveParticipantRole([seat('affirmative')], ME)).toBe('speaker');
  });

  it('is a speaker when their only seat is negative', () => {
    expect(resolveParticipantRole([seat('negative')], ME)).toBe('speaker');
  });

  it('is an observer when their only seat is panelist', () => {
    expect(resolveParticipantRole([seat('panelist')], ME)).toBe('observer');
  });

  // The bug behind issue #100.  `find()` took the first matching row whatever
  // its role, so one person holding two seats resolved to whichever row the
  // query happened to return first — and neither snapshot query sorted, so
  // that was Postgres heap order.  An unrelated UPDATE moves a tuple to the
  // end of the heap and silently changes the answer.
  it('prefers the moderator seat when it comes back after a speaking seat', () => {
    expect(resolveParticipantRole([seat('affirmative'), seat('moderator')], ME)).toBe('moderator');
  });

  it('prefers the moderator seat when it comes back before a speaking seat', () => {
    expect(resolveParticipantRole([seat('moderator'), seat('affirmative')], ME)).toBe('moderator');
  });

  it('prefers a speaking seat over a panelist seat, in either order', () => {
    expect(resolveParticipantRole([seat('panelist'), seat('negative')], ME)).toBe('speaker');
    expect(resolveParticipantRole([seat('negative'), seat('panelist')], ME)).toBe('speaker');
  });

  it('ignores other people holding the higher-precedence seat', () => {
    expect(
      resolveParticipantRole([seat('moderator', SOMEONE_ELSE), seat('affirmative', ME)], ME),
    ).toBe('speaker');
  });

  // An unclaimed seat carries user_id = null.  A viewer with no id must not
  // match one and inherit its role.
  it('does not match an unclaimed seat when there is no user id', () => {
    expect(resolveParticipantRole([seat('moderator', null)], null)).toBe('observer');
  });

  it('does not match an unclaimed seat when there is a user id', () => {
    expect(resolveParticipantRole([seat('moderator', null)], ME)).toBe('observer');
  });
});

/**
 * #218. The two surfaces a debater has and an observer does not — the
 * transcript's quote popup and the rebuttal checklist — asked for a
 * `'speaker'` and so refused the chair who was also arguing.
 */
describe('viewerDebates', () => {
  it('says yes to an ordinary speaker', () => {
    expect(viewerDebates('speaker', null)).toBe(true);
  });

  it('says yes to a chair who also debates', () => {
    expect(viewerDebates('moderator', 'affirmative')).toBe(true);
    expect(viewerDebates('moderator', 'negative')).toBe(true);
  });

  it('says no to an ordinary chair', () => {
    expect(viewerDebates('moderator', null)).toBe(false);
  });

  it('says no to an observer and to nobody at all', () => {
    expect(viewerDebates('observer', null)).toBe(false);
    expect(viewerDebates('anonymous', null)).toBe(false);
  });

  /**
   * Both inputs are optional on the surfaces that read them, and an
   * unanswered question is not a yes: the popup writes notes against a seat.
   */
  it('says no while the answer is still unknown', () => {
    expect(viewerDebates(undefined, undefined)).toBe(false);
    expect(viewerDebates(undefined, null)).toBe(false);
  });

  /**
   * A side with no moderator seat cannot arrive from `moderatorSide`, which
   * requires both. If it ever does, the viewer is a debater either way.
   */
  it('says yes to a side given without the chair role', () => {
    expect(viewerDebates('observer', 'affirmative')).toBe(true);
  });
});
