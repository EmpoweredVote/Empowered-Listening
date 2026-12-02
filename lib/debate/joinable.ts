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
 * === speakerId)`. A link carrying an id from another debate, a stale one or a
 * typo therefore fell through to the fallback: `viewerRole` is deliberately
 * `'moderator'` there (nothing should recede for someone who never holds the
 * floor), but `isModerator` is deliberately *not* (an unreadable seat gets the
 * notes panel it can use rather than controls it cannot).
 *
 * It closes a second, older hazard in the same line: with no seat, `mySeatId`
 * is null and `canHideSeat` permits hiding *every* tile, including the viewer's
 * own — the one carrying the page's only microphone and camera control.
 *
 * Both are the same mistake, which is rendering a room for a seat nobody holds.
 * The page 404s instead.
 *
 * 🔴 **This is a membership test and nothing more.** It says the seat is on
 * this debate; it says nothing about whether it is the *right* seat for the
 * page asking. The likeliest real mix-up is not a stale id at all — the share
 * screen hands out all three links side by side, so it is opening the
 * moderator link with a speaker's `s=`, which passes here. `requireSeatRole`
 * is what catches that, and the moderator page calls both.
 *
 * Neither is an authorisation check — a debate id is public by design and the
 * token route re-checks everything that matters. They are checks that the page
 * can be rendered coherently at all.
 */
export function isSeatOnDebate(seatId: string, seats: ReadonlyArray<{ id: string }>): boolean {
  return seats.some(seat => seat.id === seatId);
}

/**
 * Is the seat the `?s=` names the role this join page is for?
 *
 * 🔴 **`/join/moderator/<id>?s=<a speaker's seat>` is a live, likely mistake,
 * and `isSeatOnDebate` does not catch it** — a speaker's seat is on the debate.
 * The moderator then gets the fallback described above: a notes panel, no
 * Start, End, Repeat, Prep or End debate, and nothing anywhere saying why. On
 * `master` the join page passed `isModerator` itself and this could not happen.
 *
 * Worse than a confusing page: a seat is claimed by whoever opens its link
 * first. A moderator who opens a speaker's link **takes that seat**, and the
 * real speaker can then never join the debate at all.
 *
 * The speaker page deliberately does not use this. Its two seats are
 * interchangeable from the page's point of view — affirmative and negative get
 * the same surface and the room reads the role off the seat — and a speaker
 * who opens the other speaker's link has made a mistake this cannot tell from
 * a correct one.
 */
export function requireSeatRole(
  seatId: string,
  seats: ReadonlyArray<{ id: string; role: string }>,
  role: string,
): boolean {
  return seats.find(seat => seat.id === seatId)?.role === role;
}
