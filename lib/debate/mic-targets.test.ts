import { describe, expect, it } from 'vitest';
import { micPermissionTargets, isAbsentParticipantError, type SeatRow } from './mic-targets';

const CLAIMED_AFF: SeatRow = {
  role: 'affirmative',
  livekit_identity: 'debate:aff:1',
  user_id: 'user-aff',
};
const UNCLAIMED_NEG: SeatRow = {
  role: 'negative',
  livekit_identity: 'debate:neg:1',
  user_id: null,
};
const CLAIMED_NEG: SeatRow = { ...UNCLAIMED_NEG, user_id: 'user-neg' };
const MODERATOR: SeatRow = {
  role: 'moderator',
  livekit_identity: 'debate:mod:1',
  user_id: 'user-mod',
};

describe('micPermissionTargets', () => {
  /**
   * 🔴 The bug this exists for. Hit live on 2026-12-02: the negative seat was
   * never claimed, LiveKit answered `Not Found: participant does not exist`,
   * and the throw took down everything downstream of the permission call —
   * the egress bootstrap, the transcription worker, the server-side expiry
   * timer and the realtime notification. One empty seat, no video and no
   * transcript for anybody.
   */
  it('skips a seat nobody has claimed', () => {
    const targets = micPermissionTargets([CLAIMED_AFF, UNCLAIMED_NEG], 'affirmative');
    expect(targets.map(t => t.identity)).toEqual(['debate:aff:1']);
  });

  it('never touches the moderator, whose mic is manual', () => {
    const targets = micPermissionTargets([CLAIMED_AFF, CLAIMED_NEG, MODERATOR], 'both');
    expect(targets.map(t => t.identity)).not.toContain('debate:mod:1');
  });

  it('gives the floor to the active speaker and takes it from the other', () => {
    const targets = micPermissionTargets([CLAIMED_AFF, CLAIMED_NEG], 'affirmative');
    expect(targets).toEqual([
      { identity: 'debate:aff:1', canPublish: true },
      { identity: 'debate:neg:1', canPublish: false },
    ]);
  });

  it('gives both speakers the floor during cross-examination', () => {
    const targets = micPermissionTargets([CLAIMED_AFF, CLAIMED_NEG], 'both');
    expect(targets.every(t => t.canPublish)).toBe(true);
  });

  it('returns nothing when no seat is claimed, rather than failing', () => {
    expect(micPermissionTargets([UNCLAIMED_NEG], 'negative')).toEqual([]);
  });
});

describe('isAbsentParticipantError', () => {
  /** The exact text LiveKit returned during the sitting. */
  it('recognises the message LiveKit actually sends', () => {
    expect(isAbsentParticipantError(new Error('Not Found: participant does not exist'))).toBe(true);
  });

  it('recognises it from a bare string too', () => {
    expect(isAbsentParticipantError('twirp error not_found: no such participant')).toBe(true);
  });

  /**
   * Everything else still has to surface. Bad credentials or a room that is
   * gone are real failures, and swallowing them would turn this fix into a
   * debate that silently runs with nobody's microphone working.
   */
  it('does not swallow a credentials failure', () => {
    expect(isAbsentParticipantError(new Error('unauthorized: invalid API key'))).toBe(false);
  });

  it('does not swallow an unknown failure', () => {
    expect(isAbsentParticipantError(new Error('socket hang up'))).toBe(false);
  });
});
