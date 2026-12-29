/**
 * Which role a viewer holds in one debate.
 *
 * `anonymous` is decided by the session, not by this file — see
 * `hooks/useUserRole.ts`.  Everything here answers one question: given the
 * debate's seats, what is this user?
 */
export type UserRole = 'observer' | 'speaker' | 'moderator' | 'anonymous';

/** The seat roles `listening.debate_speakers.role` can hold. */
export type SeatRole = 'affirmative' | 'negative' | 'moderator' | 'panelist';

/** The part of a `debate_speakers` row this resolution needs. */
export interface SpeakerSeat {
  user_id: string | null;
  role: SeatRole;
}

/**
 * The role a user holds, when they hold more than one seat.
 *
 * One person with two rows is a normal shape, not only a test artifact: a
 * moderator who also speaks later, a seat reassigned mid-setup leaving a
 * stale row, or the same account seeded into several seats.
 *
 * This used to be `seats.find(s => s.user_id === userId)` — the first row
 * that matched, whatever its role.  Neither snapshot query sorted, so "first"
 * meant Postgres heap order: physical, not logical.  An `UPDATE` rewrites a
 * tuple and moves it to the end of the heap, so an unrelated edit to one
 * speaker row silently changed which role a dual-seated user resolved to, and
 * a panelist row ahead of a speaking row made a real speaker an observer.
 * Nothing errored; the person just quietly lost their rebuttal checklist.
 *
 * Precedence is explicit here so the answer does not depend on row order at
 * all.  The snapshot queries sort as well (defence in depth), but ordering a
 * query cannot be the fix on its own: `upsertSpeaker` writes into a keyed
 * object at runtime, so a Realtime update re-orders `Object.values` after the
 * query's order is long gone.
 */
export function resolveParticipantRole(
  seats: readonly SpeakerSeat[],
  userId: string | null,
): Exclude<UserRole, 'anonymous'> {
  // An unclaimed seat carries user_id = null.  Without this guard a viewer
  // with no id would match one and inherit its role.
  if (!userId) return 'observer';

  const mine = seats.filter((s) => s.user_id === userId);
  if (mine.some((s) => s.role === 'moderator')) return 'moderator';
  if (mine.some((s) => s.role === 'affirmative' || s.role === 'negative')) return 'speaker';

  // Seated as a panelist only, or not seated at all.  Panelists have no
  // speaker surface in v1, so they see what an observer sees.
  return 'observer';
}

/**
 * The side a moderator also speaks for, if any.  Null for an ordinary chair,
 * for a speaker who holds no moderator seat, and for nobody at all.
 *
 * 🔴 This does NOT change what `resolveParticipantRole` answers, and the two
 * must not be collapsed.  The role says what authority an account has in this
 * debate, and a chair who debates is still a `moderator` by the precedence
 * set in PR #117 — deliberately, because every consumer of `UserRole` would
 * otherwise have to learn a fourth case, which is how issue #100 failed.  This
 * answers the narrower question the surface asks: is this chair also a
 * debater, and on which side.
 *
 * Both seats are required to say yes.  A moderator seat alone is an ordinary
 * chair; a debating seat alone is an ordinary speaker.
 */
export function moderatorSide(
  seats: readonly SpeakerSeat[],
  userId: string | null,
): 'affirmative' | 'negative' | null {
  // The same guard as above, and for the same reason: an unclaimed seat
  // carries `user_id = null`, so a viewer with no id would match one.
  if (!userId) return null;

  const mine = seats.filter((s) => s.user_id === userId);
  if (!mine.some((s) => s.role === 'moderator')) return null;

  const speaking = mine.find((s) => s.role === 'affirmative' || s.role === 'negative');
  return speaking ? (speaking.role as 'affirmative' | 'negative') : null;
}


/**
 * Whether this viewer is one of the two people arguing — the question every
 * debater-only affordance actually asks.
 *
 * 🔴 **Not the same question as `userRole === 'speaker'`, and that difference
 * cost a chair their tools for a whole sitting.** `resolveParticipantRole`
 * gives the moderator seat precedence, so a chair who also debates resolves
 * to `'moderator'`; the transcript's quote popup and the notes panel's
 * rebuttal checklist both keyed on `'speaker'`, and in the sitting of
 * 2026-12-29 the affirmative could not quote a word the other side said
 * (#218). They were debating. They just were not a `'speaker'`.
 *
 * The precedence is right and stays: authority is the chair's, and relaxing
 * it would make every consumer of `UserRole` learn a fourth case, which is
 * how issue #100 failed. This is the narrower reading those surfaces wanted
 * all along, in one place so the next one does not re-derive it wrong.
 */
export function viewerDebates(
  userRole: UserRole | undefined,
  alsoSpeaksFor: 'affirmative' | 'negative' | null | undefined,
): boolean {
  return userRole === 'speaker' || (alsoSpeaksFor ?? null) !== null;
}
