import { describe, it, expect } from 'vitest';
import { canOfferMicControl, type MicControlInput } from './moderator-mic';

/** A chair looking at a debater's tile while the clock is stopped: the one yes. */
const OFFERED: MicControlInput = {
  isModerator: true,
  segmentStatus: 'paused',
  seatRole: 'affirmative',
  participantPresent: true,
};

describe('canOfferMicControl', () => {
  it('offers the control to a moderator on a present debater while paused', () => {
    expect(canOfferMicControl(OFFERED)).toBe(true);
    expect(canOfferMicControl({ ...OFFERED, seatRole: 'negative' })).toBe(true);
  });

  it('offers nothing to anyone who does not hold the moderator seat', () => {
    expect(canOfferMicControl({ ...OFFERED, isModerator: false })).toBe(false);
  });

  /**
   * 🔴 The scope decision, asserted so it cannot be widened by accident. On a
   * running clock this control would break turn-taking silently.
   */
  it('offers nothing while the clock is running, or between segments', () => {
    expect(canOfferMicControl({ ...OFFERED, segmentStatus: 'active' })).toBe(false);
    expect(canOfferMicControl({ ...OFFERED, segmentStatus: 'upcoming' })).toBe(false);
    expect(canOfferMicControl({ ...OFFERED, segmentStatus: 'completed' })).toBe(false);
    expect(canOfferMicControl({ ...OFFERED, segmentStatus: undefined })).toBe(false);
  });

  it('never targets the moderator seat or a panelist', () => {
    expect(canOfferMicControl({ ...OFFERED, seatRole: 'moderator' })).toBe(false);
    expect(canOfferMicControl({ ...OFFERED, seatRole: 'panelist' })).toBe(false);
  });

  /** An empty seat has no microphone: LiveKit refuses an identity it has never seen. */
  it('offers nothing for a seat nobody is sitting in', () => {
    expect(canOfferMicControl({ ...OFFERED, participantPresent: false })).toBe(false);
  });
});
