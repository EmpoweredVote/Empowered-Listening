/**
 * What the segment rail's advance control shows — one decision, made here.
 *
 * Pure: reads no clock (timers are server-authoritative) and never throws; the
 * empty state is a real result, `{ action: null, repeat: null }`.
 *
 * 🔴 `canEndSegment` is the authority on who may end a segment; it is called,
 * not re-derived. Start and repeat key on `isModerator` (the seat is held),
 * never on `viewerRole`, which falls back to 'moderator' when a seat cannot be
 * read. `viewerRole` only picks the end label.
 *
 * 🔴 Repeat is decided here because its target differs from the primary
 * action's: once a segment completes the slot reads `Start NC` while Repeat
 * still points at the take that just ended.
 */
import type { DebateSegmentRow } from '@/store/debateStore';
import { canEndSegment, type EndSegmentSeat } from '@/lib/debate/end-segment-authz';
import { LD_SEGMENTS } from '@/lib/debate/segments';

/**
 * `busyLabel` is what the control says while the press is in flight, and it is
 * decided here alongside `label` for the same reason: the moderator is ending
 * somebody else's speech. A speaker who presses "I'm finished" and then reads
 * "Ending…" has been handed the moderator's voice, so the role-aware label is
 * role-aware in both of its states or in neither.
 */
export type SlotAction =
  | { kind: 'start'; segmentId: string; takeKey: string; label: string; busyLabel: string }
  | { kind: 'end'; segmentId: string; takeKey: string; label: string; busyLabel: string };

export interface AdvanceSlotInput {
  debateStatus: 'scheduled' | 'live' | 'completed' | 'cancelled' | null;
  segments: DebateSegmentRow[];
  speakers: EndSegmentSeat[];
  userId: string | null;
  viewerRole: 'affirmative' | 'negative' | 'moderator';
  /** Holds the moderator SEAT (strict match, no fallback). */
  isModerator: boolean;
}

export interface SlotDecision {
  action: SlotAction | null;
  /** Moderator only. The running take, else the one that just ended. */
  repeat: { segmentId: string; takeKey: string; label: string } | null;
}

function abbreviationFor(segment: DebateSegmentRow): string {
  return (
    LD_SEGMENTS.find((s) => s.segmentType === segment.segment_type)?.abbreviation ??
    segment.segment_type
  );
}

/**
 * What a press on this target is remembered against: the *take*, not the
 * segment. `AdvanceSlot` spends a press for exactly one of these and never
 * gives it back, so the value has to identify one run of one segment.
 *
 * 🔴 **Each control's key is built from its own target's `actual_start`, and
 * borrowing the other's is how it collapses.** The two targets differ in the
 * state that matters most — once a segment completes the slot reads `Start NC`
 * while Repeat still points at the take that just ended — and between segments
 * the slot's target has no take at all. A repeat key built from the slot's
 * take was therefore the same string every time the debate passed between
 * segments, a value the state machine returns to: a moderator who retook AC
 * once found Repeat dead and reading `Repeating…` when the retake also went
 * badly, with no way back in the page. This function is the only place that
 * knows which segment each control points at, so it is the only place that can
 * key them apart.
 *
 * `actual_start` is the one column that moves on every transition into
 * `active` and at no other time, which is what makes a key non-recurring:
 * `listening.repeat_segment` reuses the row and rewrites it. A segment with no
 * recorded start keys on `null` — an `upcoming` segment has not run, and a
 * `completed` one without a start is reachable in the data but can only leave
 * that state by a transition that writes the column.
 */
function takeKeyFor(segment: DebateSegmentRow): string {
  return `${segment.id}#${segment.actual_start}`;
}

export function advanceSlot(input: AdvanceSlotInput): SlotDecision {
  const { debateStatus, segments, speakers, userId, viewerRole, isModerator } = input;

  const ordered = [...segments].sort((a, b) => a.sequence_order - b.sequence_order);
  const running = ordered.find((s) => s.status === 'active' || s.status === 'paused') ?? null;

  let action: SlotAction | null = null;
  if (debateStatus === 'scheduled' || debateStatus === 'live') {
    if (running) {
      if (running.status === 'active' && canEndSegment({ segment: running, speakers, userId })) {
        action = {
          kind: 'end',
          segmentId: running.id,
          takeKey: takeKeyFor(running),
          label: viewerRole === 'moderator' ? 'End segment' : "I'm finished",
          busyLabel: viewerRole === 'moderator' ? 'Ending…' : 'Finishing…',
        };
      }
    } else if (isModerator) {
      const next = ordered.find((s) => s.status === 'upcoming');
      if (next) {
        // Starting is the moderator's job in every seat that can see it, so
        // this one does not vary.
        action = {
          kind: 'start',
          segmentId: next.id,
          takeKey: takeKeyFor(next),
          label: `Start ${abbreviationFor(next)}`,
          busyLabel: 'Starting…',
        };
      }
    }
  }

  let repeat: SlotDecision['repeat'] = null;
  if (isModerator && debateStatus === 'live') {
    const target = running ?? [...ordered].reverse().find((s) => s.status === 'completed') ?? null;
    if (target) {
      repeat = {
        segmentId: target.id,
        takeKey: takeKeyFor(target),
        label: `Repeat ${abbreviationFor(target)}`,
      };
    }
  }

  return { action, repeat };
}
