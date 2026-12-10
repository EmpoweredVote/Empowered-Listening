/**
 * Who should be publishing a microphone, and for how long a self-mute lasts.
 *
 * Pure so it can be unit-tested, the same split as `lib/debate/teardown-rules.ts`.
 */

import type { SeatRole } from './user-role';

export interface MicDecisionInput {
  /** Status of the active segment, or undefined when none is active. */
  segmentStatus: string | undefined;
  /** Who the segment gives the floor to, from LD_SEGMENTS. */
  activeSpeakerRole: 'affirmative' | 'negative' | 'both' | undefined;
  myRole: SeatRole;
  selfMuted: boolean;
  /**
   * What LiveKit says this participant may do right now —
   * `localParticipant.permissions?.canPublish`.
   *
   * Read fresh at the moment of the decision, never captured in React state:
   * the server changes it, and `participantPermissionsChanged` is what tells
   * us it has.
   */
  canPublishGranted?: boolean;
}


/**
 * Whether this participant's mic should be published right now.
 *
 * 🔴 `selfMuted` is an *input to* this decision, never a competing write to
 * the same switch. A toggle that simply called `setMicrophoneEnabled(false)`
 * would be undone the next time the debate store changed, which is a button
 * that silently stops working.
 *
 * The moderator is never on the schedule. Their mic is manual, by the design
 * recorded in `lib/livekit/tokens.ts`, so a segment transition must not reach
 * in and change it.
 *
 * A `panelist` seat is open during a `both` segment and silent otherwise.
 * That is not a decision made here — it is what the hook already did, because
 * the `both` branch never checked the seat's role — and it is preserved
 * deliberately rather than quietly tightened while fixing something else.
 */
export function shouldPublishMic(input: MicDecisionInput): boolean {
  if (input.myRole === 'moderator') return false;
  if (input.selfMuted) return false;

  // 🔴 **While the clock is stopped the schedule has no opinion, and the
  // server's grant is the authority.** Without this branch a paused segment
  // disabled every debating seat's microphone from the client, whatever
  // LiveKit had been told — which would have made both halves of the pause
  // design unreachable: the open floor a two-person debate gets by default
  // (`applyPauseMicPermissions`), and the moderator turning one person's
  // microphone on or off by hand (`PATCH /api/debates/[id]/mic`). The grant
  // would have landed on the server and the client would have switched the
  // microphone straight back off, with nothing in the interface to say why.
  //
  // Safe for a three-person debate because pause revokes both debaters before
  // anyone is told the segment is paused: the pause route applies the
  // permissions and only then calls `notifyDebateChanged`, so by the time this
  // reads `paused` the grant it consults is already the pause's own. The
  // ordering is not incidental — `resume` documents its half of it.
  //
  // `selfMuted` is still checked first: a pause does not un-mute someone who
  // chose to be quiet.
  if (input.segmentStatus === 'paused') return input.canPublishGranted === true;

  if (input.segmentStatus !== 'active') return false;

  return (
    input.activeSpeakerRole === 'both' ||
    input.activeSpeakerRole === input.myRole
  );
}


export interface SelfMuteState {
  /** The segment the mute was set during, or null when not muted. */
  mutedInSegmentId: string | null;
  selfMuted: boolean;
}

/**
 * Whether a self-mute still applies now that the active segment is
 * `activeSegmentId`.
 *
 * Mute is for the next thirty seconds — a sneeze, someone at the door — not
 * for the debate. It expires at the segment boundary so that nobody argues
 * through their own segment into a dead mic having forgotten they muted.
 */
export function nextSelfMuted(
  state: SelfMuteState,
  activeSegmentId: string | undefined,
): boolean {
  if (!state.selfMuted) return false;
  // Both sides are normalised, because "no active segment" arrives as `null`
  // from the store and `undefined` from the caller. Comparing them raw made a
  // mute taken between segments expire on the write that set it, so the
  // button silently did nothing in the waiting room and in every gap.
  return (state.mutedInSegmentId ?? null) === (activeSegmentId ?? null);
}

/**
 * Whether to shout at this participant that nobody can hear them.
 *
 * 🔴 Keyed on whether the microphone is actually live, never on whether they
 * chose to mute. A mic that failed to publish — permission revoked, device
 * unplugged, an over-constrained `deviceId` — leaves `selfMuted` false while
 * the speaker argues into nothing, and `useMicAutoPublish` only logs that
 * failure to the console. Asking the narrower question is how a tile ends up
 * showing a confident green "Mic on" over a dead microphone.
 */
export function isSilentOnOwnSegment(input: {
  /** Would the schedule give this seat the floor, self-mute aside? */
  scheduleWantsMe: boolean;
  /** Is the microphone actually publishing right now? */
  micLive: boolean;
}): boolean {
  return input.scheduleWantsMe && !input.micLive;
}

/**
 * Why `setMicrophoneEnabled` refused, in words the person can act on.
 *
 * 🔴 The browser's own exception names are the only signal available here,
 * and they are precise: `NotReadableError` means the OS or another
 * application already holds the device, `NotAllowedError` means permission,
 * `NotFoundError` means it is gone. Reported live on 2026-12-02 as a mute
 * button that appeared to do nothing, because the rejection was discarded.
 */
export function mediaStartFailureMessage(kind: 'microphone' | 'camera', err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? '';

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `Your ${kind} could not be started — it may be in use by another app. Close it there and try again.`;
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `This browser is blocking the ${kind}. Allow it in the address bar, then try again.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `No ${kind} was found. Check it is plugged in, then pick it from this menu.`;
  }
  return `Your ${kind} could not be started. Check the device menu below.`;
}
