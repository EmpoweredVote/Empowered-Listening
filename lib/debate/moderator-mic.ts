/**
 * Whether the moderator is offered a microphone control on somebody else's
 * tile.
 *
 * Pure, so the rule can be tested without a LiveKit room — the same split as
 * `lib/debate/mic-rules.ts`. The route applies every one of these conditions
 * again in SQL, and that is the real gate; this only decides whether to
 * render a button.
 */

export interface MicControlInput {
  /** Holds the moderator seat on this debate (the account, not the joined seat). */
  isModerator: boolean;
  /** Status of the segment the debate is on, or undefined when there is none. */
  segmentStatus: string | undefined;
  /** The role of the seat this tile shows. */
  seatRole: 'affirmative' | 'negative' | 'moderator' | 'panelist';
  /**
   * Is that person actually in the room right now?
   *
   * 🔴 LiveKit cannot change permissions for an identity it has never seen,
   * and the attempt fails — the same rule `lib/debate/mic-targets.ts` keeps
   * for segment transitions, where it once took a whole segment start down
   * with it. A seat nobody is sitting in has no microphone to turn on.
   */
  participantPresent: boolean;
}

/**
 * 🔴 **Only while a segment is paused.** On a running clock this would be a
 * way for the moderator to break turn-taking silently, and in a two-person
 * debate the chair is also a debater — so it would hand a privileged
 * microphone to exactly the person the design constrains. `paused` is the one
 * state where "let them speak" has an unambiguous meaning, because nobody's
 * speaking time is running.
 *
 * The moderator seat is never a target: its microphone is manual and off the
 * schedule by the design in `lib/livekit/tokens.ts`, and pause has always left
 * it alone. A `panelist` seat is not a debating seat and is not offered one
 * either.
 */
export function canOfferMicControl(input: MicControlInput): boolean {
  if (!input.isModerator) return false;
  if (input.segmentStatus !== 'paused') return false;
  if (input.seatRole !== 'affirmative' && input.seatRole !== 'negative') return false;
  return input.participantPresent;
}
