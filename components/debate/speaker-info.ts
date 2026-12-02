/**
 * One seat on a debate, as a join page hands it to the room.
 *
 * A `debate_speakers` row, narrowed to what the client needs: the seat id the
 * `?s=` names, the role, the name to put on the tile, and the LiveKit identity
 * the tile matches a participant by.
 *
 * 🔴 There is no `user_id` here and there should not be. The room decides who
 * the viewer is from the *seat* (`DebateRoom`), and anything that needs the
 * account behind a seat — `canEndSegment`, the bonus pools — reads the store
 * rows that Realtime keeps, not this.
 *
 * It lived in `ParticipantGrid` until the cockpit replaced that component with
 * `CockpitStage`; four modules imported the type from a file whose component
 * nothing rendered any more.
 */
export interface DebateSpeakerInfo {
  /** The `debate_speakers` row id. */
  id: string;
  role: 'affirmative' | 'negative' | 'moderator';
  displayName: string;
  /** `debate_speakers.livekit_identity`. */
  livekitIdentity: string;
}
