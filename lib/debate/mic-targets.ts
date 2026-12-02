/**
 * Which seats a segment transition should set LiveKit permissions for.
 *
 * 🔴 Only seats that someone actually holds. An unclaimed seat has a
 * `livekit_identity` — the column is filled when the debate is created, not
 * when the link is opened — but nobody has ever connected with it, so
 * `updateParticipant` fails for an identity LiveKit has never seen.
 *
 * That used to take the whole segment start down with it. The permission call
 * sits between `startSegment` and the egress, transcription and notification
 * bootstraps, so one empty seat meant the segment began with no video, no
 * transcript, no server-side expiry timer and no realtime update — and the
 * moderator got a 500 with none of that explained. Hit live on 2026-12-02
 * with an unclaimed negative seat.
 *
 * A seat nobody holds has no microphone to grant or revoke, so there is
 * nothing to do for it and nothing has gone wrong.
 */

export type SeatRole = 'affirmative' | 'negative' | 'moderator';
export type ActiveSpeakerRole = 'affirmative' | 'negative' | 'both';

export interface SeatRow {
  role: SeatRole;
  livekit_identity: string;
  /** Null until someone opens the seat's link and claims it. */
  user_id: string | null;
}

export interface MicTarget {
  identity: string;
  canPublish: boolean;
}

export function micPermissionTargets(
  seats: SeatRow[],
  activeSpeakerRole: ActiveSpeakerRole,
): MicTarget[] {
  return seats
    // The moderator's mic is manual and off the schedule — see lib/livekit/tokens.ts.
    .filter(seat => seat.role !== 'moderator')
    .filter(seat => seat.user_id !== null)
    .filter(seat => seat.livekit_identity)
    .map(seat => ({
      identity: seat.livekit_identity,
      canPublish: activeSpeakerRole === 'both' || activeSpeakerRole === seat.role,
    }));
}

/**
 * Whether a failed permission update just means that person is not connected.
 *
 * A speaker who has claimed their seat but stepped out, reloaded, or lost
 * their connection is not a reason to fail a segment start either: when they
 * come back, `participantPermissionsChanged` and the next transition put them
 * right. Anything else — bad credentials, a room that does not exist, LiveKit
 * refusing us — still has to surface.
 */
export function isAbsentParticipantError(reason: unknown): boolean {
  const text = (reason instanceof Error ? reason.message : String(reason)).toLowerCase();
  return (
    text.includes('not found') ||
    text.includes('notfound') ||
    text.includes('does not exist') ||
    text.includes('no such participant')
  );
}
