import { describe, it, expect } from 'vitest';
import {
  shouldPublishMic,
  nextSelfMuted,
  isSilentOnOwnSegment,
  mediaStartFailureMessage,
} from './mic-rules';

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

  /**
   * Review finding I3. Muting between segments stored `null` and compared it
   * against `undefined`, so the mute expired on the very write that set it:
   * the button closed the menu and did nothing. The room is in this state a
   * lot — the waiting room, and every gap between segments.
   */
  it('holds a mute taken while no segment is active', () => {
    expect(nextSelfMuted({ mutedInSegmentId: null, selfMuted: true }, undefined)).toBe(true);
  });

  it('clears a mute taken between segments once the next segment starts', () => {
    expect(nextSelfMuted({ mutedInSegmentId: null, selfMuted: true }, 'seg-2')).toBe(false);
  });
});

/**
 * Review finding C2. The tile used to render the real publish state and now
 * renders intent, so a mic that failed to publish shows green "Mic on" while
 * the speaker argues into a dead mic — the exact outcome the spec calls the
 * worst available. The warning has to key on what the microphone is actually
 * doing, not on whether the person chose to mute.
 */
describe('isSilentOnOwnSegment', () => {
  it('warns when the floor is yours and the mic is not live', () => {
    expect(isSilentOnOwnSegment({ scheduleWantsMe: true, micLive: false })).toBe(true);
  });

  it('warns when the mic failed to publish, not only when self-muted', () => {
    // Same inputs as above: the cause is deliberately not part of the question.
    expect(isSilentOnOwnSegment({ scheduleWantsMe: true, micLive: false })).toBe(true);
  });

  it('stays quiet when the mic is live', () => {
    expect(isSilentOnOwnSegment({ scheduleWantsMe: true, micLive: true })).toBe(false);
  });

  it('stays quiet when the floor is not yours', () => {
    expect(isSilentOnOwnSegment({ scheduleWantsMe: false, micLive: false })).toBe(false);
  });
});

/**
 * 🔴 Both controls discarded their rejection with `void`, so a device the
 * browser refused produced no log, no message and no change. Reported live on
 * 2026-12-02 twice: a mute button that would not unmute, and a camera that
 * would not switch off. The browser's exception names are the only signal
 * available, and they are precise.
 */
describe('mediaStartFailureMessage', () => {
  const asError = (name: string) => Object.assign(new Error(name), { name });

  it('blames another app when the device is already held', () => {
    expect(mediaStartFailureMessage('camera', asError('NotReadableError'))).toMatch(
      /in use by another app/i,
    );
  });

  it('names the device it is talking about', () => {
    expect(mediaStartFailureMessage('camera', asError('NotReadableError'))).toMatch(/camera/i);
    expect(mediaStartFailureMessage('microphone', asError('NotReadableError'))).toMatch(
      /microphone/i,
    );
  });

  it('points at the address bar when the browser is blocking it', () => {
    expect(mediaStartFailureMessage('microphone', asError('NotAllowedError'))).toMatch(
      /address bar/i,
    );
  });

  it('says it is missing when the device is gone', () => {
    expect(mediaStartFailureMessage('camera', asError('NotFoundError'))).toMatch(/no camera/i);
  });

  /** An unrecognised failure still has to say something useful. */
  it('falls back to something actionable', () => {
    const message = mediaStartFailureMessage('camera', asError('WeirdUnknownError'));
    expect(message).toMatch(/camera/i);
    expect(message.length).toBeGreaterThan(10);
  });
});

/**
 * 🔴 While the clock is stopped the schedule has no opinion, so the server's
 * grant decides. Without this the client switched every debating seat's
 * microphone off whenever a segment was paused, whatever LiveKit had been
 * told — which would have made both halves of the pause design unreachable:
 * the open floor a two-person debate gets by default, and the moderator
 * turning one microphone on or off by hand.
 */
describe('shouldPublishMic, while a segment is paused', () => {
  const PAUSED = {
    segmentStatus: 'paused',
    activeSpeakerRole: 'affirmative' as const,
    myRole: 'affirmative' as const,
    selfMuted: false,
  };

  it('publishes when the server has granted it', () => {
    expect(shouldPublishMic({ ...PAUSED, canPublishGranted: true })).toBe(true);
  });

  /** The three-person default: pause revokes both debaters, and they stay off. */
  it('stays silent when the server has revoked it', () => {
    expect(shouldPublishMic({ ...PAUSED, canPublishGranted: false })).toBe(false);
  });

  /** Absent is treated as revoked: a microphone is never opened by a gap in what we know. */
  it('stays silent when nothing is known about the grant', () => {
    expect(shouldPublishMic(PAUSED)).toBe(false);
  });

  /**
   * The grant answers "may you", never "do you want to". A pause must not
   * un-mute someone who chose to be quiet.
   */
  it('does not un-mute someone who muted themselves', () => {
    expect(shouldPublishMic({ ...PAUSED, selfMuted: true, canPublishGranted: true })).toBe(false);
  });

  /** It applies to the seat the schedule was not giving the floor to, too. */
  it('publishes an opponent the moderator has turned on', () => {
    expect(
      shouldPublishMic({ ...PAUSED, myRole: 'negative', canPublishGranted: true }),
    ).toBe(true);
  });

  /** The moderator seat is off the schedule and off this decision. */
  it('still says nothing about the moderator seat', () => {
    expect(
      shouldPublishMic({ ...PAUSED, myRole: 'moderator', canPublishGranted: true }),
    ).toBe(false);
  });

  /**
   * A grant left over from a running segment must not keep a microphone open
   * once the segment is over. Only `paused` defers to it.
   */
  it('ignores the grant for every other status', () => {
    expect(
      shouldPublishMic({ ...PAUSED, segmentStatus: 'completed', canPublishGranted: true }),
    ).toBe(false);
    expect(
      shouldPublishMic({ ...PAUSED, segmentStatus: undefined, canPublishGranted: true }),
    ).toBe(false);
  });
});
