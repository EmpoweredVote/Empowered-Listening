import { describe, it, expect } from 'vitest';
import { shouldPublishMic, nextSelfMuted } from './mic-rules';

const base = {
  segmentStatus: 'active',
  activeSpeakerRole: 'affirmative',
  myRole: 'affirmative',
  selfMuted: false,
} as const;

describe('shouldPublishMic', () => {
  it('publishes when the schedule gives this speaker the floor', () => {
    expect(shouldPublishMic(base)).toBe(true);
  });

  it('does not publish when the speaker has muted themselves', () => {
    expect(shouldPublishMic({ ...base, selfMuted: true })).toBe(false);
  });

  it('does not publish when the floor belongs to the other speaker', () => {
    expect(shouldPublishMic({ ...base, activeSpeakerRole: 'negative' })).toBe(false);
  });

  it('publishes for both speakers during cross-examination', () => {
    expect(shouldPublishMic({ ...base, activeSpeakerRole: 'both' })).toBe(true);
    expect(shouldPublishMic({ ...base, activeSpeakerRole: 'both', myRole: 'negative' })).toBe(true);
  });

  it('does not publish when the segment is not active', () => {
    expect(shouldPublishMic({ ...base, segmentStatus: 'completed' })).toBe(false);
  });

  it('does not publish when there is no active segment at all', () => {
    expect(
      shouldPublishMic({ ...base, segmentStatus: undefined, activeSpeakerRole: undefined }),
    ).toBe(false);
  });

  /**
   * The moderator's mic is manual and never on the schedule — see the grant
   * comment in lib/livekit/tokens.ts. A segment transition must not reach in
   * and change it, in either direction.
   */
  it('never publishes on the schedule for a moderator', () => {
    expect(shouldPublishMic({ ...base, myRole: 'moderator' })).toBe(false);
    expect(shouldPublishMic({ ...base, myRole: 'moderator', activeSpeakerRole: 'both' })).toBe(
      false,
    );
  });

  /**
   * Pinning existing behaviour rather than asserting a new intent: the hook's
   * `both` branch never checked the seat's role, so a panelist has always been
   * open during cross-examination and silent elsewhere. Recorded here so a
   * future change to it is a decision rather than an accident.
   */
  it('opens a panelist only during a both-speakers segment', () => {
    expect(shouldPublishMic({ ...base, myRole: 'panelist', activeSpeakerRole: 'both' })).toBe(true);
    expect(
      shouldPublishMic({ ...base, myRole: 'panelist', activeSpeakerRole: 'affirmative' }),
    ).toBe(false);
  });
});

/**
 * The trap this guards: a speaker mutes for a sneeze, forgets, and argues
 * through their whole next segment into a dead mic while the transcript
 * records nothing. A new segment starts you live.
 */
describe('nextSelfMuted', () => {
  it('keeps the mute within the segment it was set in', () => {
    expect(nextSelfMuted({ mutedInSegmentId: 'seg-1', selfMuted: true }, 'seg-1')).toBe(true);
  });

  it('clears the mute when the active segment changes', () => {
    expect(nextSelfMuted({ mutedInSegmentId: 'seg-1', selfMuted: true }, 'seg-2')).toBe(false);
  });

  it('clears the mute when the debate moves to no active segment', () => {
    expect(nextSelfMuted({ mutedInSegmentId: 'seg-1', selfMuted: true }, undefined)).toBe(false);
  });

  it('leaves an unmuted speaker unmuted', () => {
    expect(nextSelfMuted({ mutedInSegmentId: null, selfMuted: false }, 'seg-2')).toBe(false);
  });
});
