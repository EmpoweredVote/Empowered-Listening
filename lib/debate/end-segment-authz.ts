/**
 * Who may end a segment — the mirror of the SQL gate, not the gate itself.
 *
 * 🔴 **`listening.end_segment` is the gate that binds.** This app's route
 * handlers go through a service-role pool that bypasses RLS, so a condition
 * that lives only in TypeScript (or only in a policy) is not a condition at
 * all — anyone who can reach the route reaches the function. The authorisation
 * that decides whether a row actually changes is the `RAISE EXCEPTION` block
 * inside that SQL function. This module exists so that the same rule can be
 * *read* in two places that cannot call it: the client, deciding whether to
 * render the end-segment control, and the route handler, deciding whether to
 * forward the call at all. Both are there to make the refusal early and
 * legible; neither is what keeps an unauthorised caller out.
 *
 * Which means: **if the rule here and the rule in the SQL ever disagree, the
 * SQL wins and this file is the bug.** Change them in the same commit.
 *
 * The rule (issue #136 — a speaker may finish their own segment early, which
 * until now only the moderator could do):
 *
 * - The moderator may end any segment. That is the clause the SQL has always
 *   had, and widening the rule must not narrow it.
 * - The speaker the segment belongs to may end their own.
 * - A cross-examination segment carries `speaker_id = NULL` — the floor is
 *   shared — so during CX either debating seat may call it done.
 * - Nobody else: an observer, a stranger, an anonymous visitor.
 *
 * 🔴 **The seat match is on `debate_speakers.id`, not `user_id`.** A segment's
 * `speaker_id` points at a *seat*, and one account can hold two seats in the
 * same debate. Matching the caller's `user_id` against the segment would then
 * authorise the wrong seat's turn. So the seat is found by `id`, and only then
 * is its `user_id` compared with the caller.
 *
 * 🔴 **A null never matches a null.** An unclaimed seat has `user_id = NULL`
 * and an anonymous visitor has `userId = null`; a plain `===` would hand that
 * visitor the seat. This is a live hazard in this codebase, not a hypothetical
 * one — on 2026-12-02 an unclaimed seat threw out of a sibling path and a
 * debate ran recording nothing. Both nulls are refused before any comparison.
 *
 * The `status === 'active'` test is this module's own and has no counterpart
 * in the SQL — `end_segment` authorises on identity alone. It is a rendering
 * rule: on a completed debate, or with nothing running, the control must be
 * *absent* rather than present and inert. Because it has no counterpart, it
 * makes this rule strictly narrower than the SQL's, never wider, which is the
 * safe direction for a mirror to drift. It also means a speaker cannot end a
 * segment the moderator has paused — their speaking time is not running —
 * while a moderator still can, through the role check the route keeps
 * alongside this. (That used to be the pause prep put a segment into. Prep no
 * longer pauses anything; `paused` now means Pause, and the rule is the same.)
 *
 * Pure, so it is unit-tested with plain Vitest — the same split as
 * `lib/debate/mic-rules.ts` and `lib/debate/teardown-rules.ts`.
 */

/** The segment under consideration, or `null` when none is running. */
export interface EndSegmentSegment {
  /** The `debate_speakers` row that holds the floor; `null` during a CX. */
  speaker_id: string | null;
  status: string;
}

/** One seat in the debate. `id` is the `debate_speakers` row id. */
export interface EndSegmentSeat {
  id: string;
  /** `null` while the seat is unclaimed. */
  user_id: string | null;
  role: string;
}

export interface CanEndSegmentInput {
  segment: EndSegmentSegment | null;
  speakers: EndSegmentSeat[];
  /** The caller's **internal** UUID — never a token `sub`. See CLAUDE.md. */
  userId: string | null;
}

/** The two seats that argue. A CX belongs to both of them at once. */
const DEBATING_ROLES = new Set(['affirmative', 'negative']);

export function canEndSegment({ segment, speakers, userId }: CanEndSegmentInput): boolean {
  // An anonymous caller holds no seat, and must not be matched against an
  // unclaimed one. Refused before anything is compared.
  if (!userId) return false;

  // Nothing to end: no segment, or one that is not running.
  if (!segment || segment.status !== 'active') return false;

  // Only seats this caller actually holds. An unclaimed seat's null `user_id`
  // cannot reach here, because `userId` is known non-null by now.
  const mySeats = speakers.filter((seat) => seat.user_id === userId);
  if (mySeats.length === 0) return false;

  // The moderator may end any segment — the clause the SQL has always carried.
  if (mySeats.some((seat) => seat.role === 'moderator')) return true;

  // A CX has no single owner: either debater may call it done.
  if (segment.speaker_id === null) {
    return mySeats.some((seat) => DEBATING_ROLES.has(seat.role));
  }

  // Otherwise: the caller must hold the seat the segment belongs to, matched
  // by seat id rather than by user, so a second seat held by the same account
  // does not authorise this one's turn.
  return mySeats.some((seat) => seat.id === segment.speaker_id);
}
