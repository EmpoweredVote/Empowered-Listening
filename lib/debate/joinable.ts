/**
 * Which debate statuses a speaker seat can still be joined on.
 *
 * A debate id is public by design — `/debates/[debateId]` is fully anonymous —
 * so a share link that reaches the wrong person must stop working once the
 * debate it belongs to is over or called off.  Before this, the token route
 * looked up a seat without ever consulting `debates.status`, which meant a
 * leaked join link stayed valid forever.
 *
 * Kept as a plain predicate (no `server-only` import) so it can be unit tested:
 * the route itself pulls in `pg`, `@livekit/rtc-node` and the fail-fast env
 * schema, none of which load under vitest.  The same status list is repeated as
 * SQL literals in the claiming UPDATE, deliberately — that statement has to
 * re-check the condition in the database, where it cannot call this.
 */
export const DEBATE_JOINABLE_STATUSES = ['scheduled', 'live'] as const;

export type DebateJoinableStatus = (typeof DEBATE_JOINABLE_STATUSES)[number];

export function isDebateJoinable(status: string): status is DebateJoinableStatus {
  return (DEBATE_JOINABLE_STATUSES as readonly string[]).includes(status);
}

/**
 * Does the `?s=` on a join link name a seat that exists on *this* debate?
 *
 * 🔴 **A join page must refuse a seat id it does not recognise.** The seat is
 * the only thing that says who the viewer is: `DebateRoom` derives both the
 * viewer's role and whether they are the moderator from `speakers.find(s => s.id
 * === speakerId)`. A moderator whose link carried any other id — a stale one, a
 * speaker's, a typo — therefore fell through to the fallback: `viewerRole` is
 * deliberately `'moderator'` there (nothing should recede for someone who never
 * holds the floor), but `isModerator` is deliberately *not* (an unreadable seat
 * gets the notes panel it can use rather than controls it cannot). The result
 * was a moderator's page with no Start, End, Repeat, Prep or End-debate on it
 * at all, and nothing else looking wrong — on `master` the join page passed
 * `isModerator` itself, so this is new.
 *
 * It closes a second, older hazard in the same line: with no seat, `mySeatId`
 * is null and `canHideSeat` permits hiding *every* tile, including the viewer's
 * own — the one carrying the page's only microphone and camera control.
 *
 * Both are the same mistake, which is rendering a room for a seat nobody holds.
 * The page 404s instead. This is not an authorisation check — a seat id is
 * public enough that the token route re-checks everything that matters — it is
 * a check that the page can be rendered coherently at all.
 */
export function isSeatOnDebate(seatId: string, seats: ReadonlyArray<{ id: string }>): boolean {
  return seats.some(seat => seat.id === seatId);
}
