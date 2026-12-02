import { describe, it, expect } from 'vitest';
import {
  isDebateJoinable,
  isSeatOnDebate,
  requireSeatRole,
  DEBATE_JOINABLE_STATUSES,
} from './joinable';

describe('isDebateJoinable', () => {
  it('lets a speaker join before the debate starts', () => {
    expect(isDebateJoinable('scheduled')).toBe(true);
  });

  it('lets a speaker join while the debate is running', () => {
    expect(isDebateJoinable('live')).toBe(true);
  });

  it('refuses a debate that has finished', () => {
    expect(isDebateJoinable('completed')).toBe(false);
  });

  it('refuses a debate that was called off', () => {
    expect(isDebateJoinable('cancelled')).toBe(false);
  });

  it('refuses an unrecognised status rather than defaulting open', () => {
    expect(isDebateJoinable('')).toBe(false);
    expect(isDebateJoinable('LIVE')).toBe(false);
    expect(isDebateJoinable('archived')).toBe(false);
  });

  it('covers exactly the two statuses the SQL re-checks', () => {
    // The claiming UPDATE repeats these as SQL literals.  If this list changes,
    // that statement has to change with it.
    expect([...DEBATE_JOINABLE_STATUSES]).toEqual(['scheduled', 'live']);
  });
});

describe('isSeatOnDebate', () => {
  const SEATS = [{ id: 's-aff' }, { id: 's-mod' }, { id: 's-neg' }];

  it('accepts a seat that is on this debate', () => {
    expect(isSeatOnDebate('s-mod', SEATS)).toBe(true);
  });

  /**
   * The regression this exists for: a moderator whose link carried somebody
   * else's seat id rendered with a notes panel and no run of show at all.
   */
  it("refuses a seat id from another debate", () => {
    expect(isSeatOnDebate('s-from-elsewhere', SEATS)).toBe(false);
  });

  it('refuses a seat id on a debate with no seats', () => {
    expect(isSeatOnDebate('s-aff', [])).toBe(false);
  });
});

describe('requireSeatRole', () => {
  const SEATS = [
    { id: 's-aff', role: 'affirmative' },
    { id: 's-mod', role: 'moderator' },
    { id: 's-neg', role: 'negative' },
  ];

  it("accepts the moderator's own seat on the moderator page", () => {
    expect(requireSeatRole('s-mod', SEATS, 'moderator')).toBe(true);
  });

  /**
   * The gap `isSeatOnDebate` cannot see: a speaker's seat *is* on this debate,
   * so membership passes and the moderator page renders with no run of show —
   * or claims that speaker's seat if nobody has taken it yet. The share screen
   * hands out all three links side by side.
   */
  it("refuses a speaker's seat on the moderator page, which membership allows", () => {
    expect(isSeatOnDebate('s-aff', SEATS)).toBe(true);
    expect(requireSeatRole('s-aff', SEATS, 'moderator')).toBe(false);
    expect(requireSeatRole('s-neg', SEATS, 'moderator')).toBe(false);
  });

  it('refuses a seat id that is on no debate at all', () => {
    expect(requireSeatRole('s-nowhere', SEATS, 'moderator')).toBe(false);
  });
});
