/**
 * The floor now, or the most recent one.
 *
 * "Whose turn it is" for the purpose of the stage: the `activeSpeakerRole` of
 * the most recently *started* segment. One rule, with no branch on status, so
 * the answer is the same whether that segment is running, paused, finished
 * with a prep underway, or finished with the moderator still thinking.
 *
 * 🔴 **That steadiness is the whole point of the module.** `DebateRoom` used
 * to read the floor off the active segment alone, which is null through every
 * pause, every gap and all of prep. That was invisible while the floor-holder
 * saw a flat stage anyway, and stops being invisible the moment featuring is
 * on during your own speech (#216): pressing Pause would flip the stage from
 * opponent-large to all-equal and resize every tile — and the moderator's
 * per-seat microphone control is offered **only** while paused, so the tiles
 * would move at the moment someone is reaching for one. A layout that
 * re-flows because *the viewer* opened a panel is the goal; one that re-flows
 * because a clock stopped is the failure.
 *
 * Resolved here, and handed to `stageLayout` as one value, rather than giving
 * that module the segment list: it keeps it pure and keyed on a single input,
 * which is the shape `advanceSlot` is fed.
 *
 * 🔴 Recency is `actual_start`, not `sequence_order`. `listening.repeat_segment`
 * restarts an earlier segment, so the highest sequence order is not always the
 * latest thing that happened. Ties — two rows stamped in the same instant —
 * break to the later segment.
 *
 * Pure: no clock, no store, no React.
 */

import { LD_SEGMENTS, type LDSegmentType, type LDSpeakerRole } from './segments';

/** What this needs off a segment row. `DebateSegmentRow` satisfies it. */
export interface FloorSegment {
  segment_type: LDSegmentType;
  sequence_order: number;
  /** When the segment last started, on the server's clock; null until it has. */
  actual_start: string | null;
}

const FLOOR_BY_TYPE = new Map<LDSegmentType, LDSpeakerRole>(
  LD_SEGMENTS.map(s => [s.segmentType, s.activeSpeakerRole]),
);

export function floorRoleNow(segments: FloorSegment[]): LDSpeakerRole | null {
  let latest: FloorSegment | null = null;
  let latestAt = -Infinity;

  for (const segment of segments) {
    if (segment.actual_start === null) continue;
    const at = Date.parse(segment.actual_start);
    // An unparseable stamp is treated as never started rather than as the
    // beginning of time, which would make it win every comparison.
    if (Number.isNaN(at)) continue;
    if (at > latestAt || (at === latestAt && latest !== null && segment.sequence_order > latest.sequence_order)) {
      latest = segment;
      latestAt = at;
    }
  }

  if (latest === null) return null;
  // A type this schedule does not know has no floor. It cannot happen against
  // `LD_SEGMENTS`, and answering null is better than answering wrongly.
  return FLOOR_BY_TYPE.get(latest.segment_type) ?? null;
}
