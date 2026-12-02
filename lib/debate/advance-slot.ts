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

export type SlotAction =
  | { kind: 'start'; segmentId: string; label: string }
  | { kind: 'end'; segmentId: string; label: string };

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
  repeat: { segmentId: string; label: string } | null;
}

function abbreviationFor(segment: DebateSegmentRow): string {
  return (
    LD_SEGMENTS.find((s) => s.segmentType === segment.segment_type)?.abbreviation ??
    segment.segment_type
  );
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
          label: viewerRole === 'moderator' ? 'End segment' : "I'm finished",
        };
      }
    } else if (isModerator) {
      const next = ordered.find((s) => s.status === 'upcoming');
      if (next) {
        action = { kind: 'start', segmentId: next.id, label: `Start ${abbreviationFor(next)}` };
      }
    }
  }

  let repeat: SlotDecision['repeat'] = null;
  if (isModerator && debateStatus === 'live') {
    const target = running ?? [...ordered].reverse().find((s) => s.status === 'completed') ?? null;
    if (target) {
      repeat = { segmentId: target.id, label: `Repeat ${abbreviationFor(target)}` };
    }
  }

  return { action, repeat };
}
