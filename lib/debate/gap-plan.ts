/**
 * What the gap after a completed segment should do — one decision, made here.
 *
 * Under `between_segments = 'prep'` the gap runs itself. Chris, 2026-12-03:
 * *"the prep should start automatically when the last section ends. You don't
 * get to wait to decide to take the prep — the prep just begins, unless you're
 * out, in which case the bonus depletion begins, unless that's out and then the
 * next section should begin."*
 *
 * | state of the coming window's owner      | answer  |
 * |-----------------------------------------|---------|
 * | prep pool has seconds left              | `prep`  |
 * | prep pool empty, bonus pool has seconds | `prep`  |
 * | both pools empty                        | `start` |
 *
 * The first two rows are one answer in code, because the clock's pivot between
 * the pools is `prepStanding`'s business and the *gate* is the sum — exactly
 * what `listening.start_prep` refuses on. Three rows in the design, two
 * branches here.
 *
 * Pure: reads no clock (timers are server-authoritative), touches no database,
 * and never throws. `{ kind: 'wait' }` is a real result, not a failure.
 *
 * 🔴 **The debate-status test lives here, not in the caller.** `'live'` only,
 * never `!== 'completed'`: a `cancelled` debate keeps its `upcoming` rows, so
 * an end arriving after `abandon-watch` cancelled the debate would advance
 * into a segment of a debate with no egress, no worker and nobody in the room.
 * `listening.start_prep` refuses on the same reasoning. This carries the rule
 * `performSegmentEnd` used to hold inline, so that there is one copy of it.
 *
 * `listening.start_segment` used to set `status = 'live'` unconditionally, so
 * this test was also the last thing standing between a late advance and a
 * resurrected debate. Since `20261204072016` the RPC guards that write itself
 * and refuses — so this is now the cheap, early half of the pair, and worth
 * keeping for that: it avoids a pointless round trip and a 409, rather than a
 * resurrection.
 */
import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';
import { prepWindow } from '@/lib/debate/prep-window';
import type { BetweenSegments } from '@/lib/debate/segments';

export type GapPlan =
  | { kind: 'prep'; segmentId: string; speakerId: string }
  | { kind: 'start'; segmentId: string; durationSeconds: number }
  | { kind: 'wait' };

export interface GapPlanInput {
  betweenSegments: BetweenSegments;
  debateStatus: 'scheduled' | 'live' | 'completed' | 'cancelled' | null;
  segments: DebateSegmentRow[];
  speakers: DebateSpeakerRow[];
  /**
   * The segment that just ended. Nothing at or below it is ever the target.
   *
   * 🔴 This is what stops the server ever *beginning* a debate. The lowest row
   * it can return is segment 2, so segment 1 is always a person's decision —
   * nothing has happened for the server to advance from, and there is no prep
   * before the Affirmative Constructive.
   */
  endedSequenceOrder: number;
}

const WAIT: GapPlan = { kind: 'wait' };

export function gapPlan(input: GapPlanInput): GapPlan {
  const { betweenSegments, debateStatus, segments, speakers, endedSequenceOrder } = input;

  if (debateStatus !== 'live') return WAIT;

  // 🔴 An allow-list, not a deny-list. `moderator` waits by design, and so
  // does anything this function does not recognise: the caller reads the
  // setting off a debate row that may not be there, and the branch this
  // replaces tested `=== 'none'` for exactly that reason. A `!== 'prep'`
  // fall-through would turn an unreadable setting into an auto-advance.
  if (betweenSegments !== 'prep' && betweenSegments !== 'none') return WAIT;

  // Nothing starts over a running clock. A client End and the expiry timer can
  // both reach the caller, and the second must not start N+2 over a running
  // N+1.
  if (segments.some((s) => s.status === 'active' || s.status === 'paused')) return WAIT;

  const next = segments
    .filter((s) => s.status === 'upcoming' && s.sequence_order > endedSequenceOrder)
    .sort((a, b) => a.sequence_order - b.sequence_order)[0];
  if (!next) return WAIT;

  // A segment whose prep is already running belongs to the person prepping.
  if (next.prep_started_at) return WAIT;

  const start: GapPlan = {
    kind: 'start',
    segmentId: next.id,
    durationSeconds: next.allocated_seconds,
  };

  if (betweenSegments === 'none') return start;

  // 🔴 `prepWindow` answers null for a window with no owner *seat* as well as
  // for a segment with no prep window at all — the Affirmative Constructive,
  // or a debate missing a debating row. Both fall through to `start` rather
  // than to `wait`: a missing seat must cost the debate a gap, never strand it
  // between segments with no clock and no control but the moderator's.
  const window = prepWindow({ betweenSegments, segments, speakers });
  if (!window || window.segmentId !== next.id) return start;

  const seat = speakers.find((s) => s.id === window.ownerSpeakerId) ?? null;

  // 🔴 Each pool floored on its own, never summed first: a negative pool is an
  // empty pool, never credit against the other. That is `prepCharge`'s rule and
  // `listening.start_prep`'s, and the three have to agree about what "empty"
  // means — a guard looser than the server's own refusal puts raw SQL error
  // text on the rail in a live debate.
  const budget =
    Math.max(0, seat?.prep_time_seconds ?? 0) + Math.max(0, seat?.bonus_time_seconds ?? 0);
  if (budget <= 0) return start;

  // 🔴 The seat, not the account. `window.ownerUserId` is null for a seat
  // nobody has claimed, and that is not a reason to skip the prep: a claimed
  // seat says a row was filled in, never that a person is behind it, and only
  // LiveKit presence knows the difference. A dropped debater's pool drains
  // until this cascade advances the debate — accepted, with the moderator's
  // Start and `abandon-watch` as the mitigations.
  return { kind: 'prep', segmentId: next.id, speakerId: window.ownerSpeakerId };
}
