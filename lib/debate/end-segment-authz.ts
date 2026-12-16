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
 * - A cross-examination belongs to the side **asking the questions**: the
 *   first CX ends on Negative's word, the second on Affirmative's.
 * - Nobody else: an observer, a stranger, an anonymous visitor.
 *
 * 🔴 **That third clause was wider until 2026-12-14 and the narrowing is the
 * point.** A CX carries `speaker_id = NULL` because the floor is shared, and
 * the rule read that null as "either debater may call it done". The floor is
 * shared; the questioning is not. Ending a cross-examination is a decision
 * only the questioner can make — they are the one who knows whether they have
 * another question — and in the sitting on 2026-12-14 that meant the witness
 * could end their own cross-examination, which is the one person who must not
 * (*Chris*). The moderator keeps both.
 *
 * So the rule is keyed on `segment_type` through `cxQuestionerRole`, not on
 * `speaker_id IS NULL`. One consequence, deliberate: a *non*-CX segment whose
 * `speaker_id` is somehow null no longer falls to both debaters. That is a
 * broken debate rather than a shared floor, and the moderator can still clear
 * it. Narrower, which is the safe direction — and the SQL is narrowed in the
 * same commit, so the mirror still matches the gate.
 *
 * 🔴 **The moderator clause is checked first, and that is load-bearing in a
 * two-person debate.** A chair who also debates holds two seats — there is no
 * unique constraint on `(debate_id, user_id)` — so for one of the two CXs they
 * are the witness, and the moderator clause returns true before the questioner
 * clause is reached. They can end a cross-examination in which they are being
 * questioned: exactly the shape the narrowing above exists to prevent.
 *
 * **Left that way deliberately** (*Chris*, 2026-12-15). A two-person sitting
 * has exactly one chair. A rule that took their control away mid-CX would
 * leave a stuck debate with nobody able to end it, and final say has to
 * outrank the narrowing. The alternative — rank the seats so the questioner
 * clause wins over the moderator clause when the caller holds the witness side
 * of *this* CX — was considered and rejected for that reason. It is pinned by
 * a test so that reordering these two clauses fails loudly rather than reading
 * like a tidy-up; the three-person case, where chair and witness are different
 * people, is unaffected either way.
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

import { cxQuestionerRole } from './segments';

/** The segment under consideration, or `null` when none is running. */
export interface EndSegmentSegment {
  /** The `debate_speakers` row that holds the floor; `null` during a CX. */
  speaker_id: string | null;
  status: string;
  /**
   * Which of the seven it is. Read for one thing only: a cross-examination
   * has no owning seat, and this says which side is asking the questions.
   * A plain string, because it comes from a `text` column and a value this
   * build has never heard of must read as "not a CX" rather than fail.
   */
  segment_type: string;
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

  // A CX has no owning seat. It belongs to the side asking the questions, and
  // to nobody else on either side of the floor.
  const questioner = cxQuestionerRole(segment.segment_type);
  if (questioner) {
    return mySeats.some((seat) => seat.role === questioner);
  }

  // Otherwise: the caller must hold the seat the segment belongs to, matched
  // by seat id rather than by user, so a second seat held by the same account
  // does not authorise this one's turn.
  return mySeats.some((seat) => seat.id === segment.speaker_id);
}
