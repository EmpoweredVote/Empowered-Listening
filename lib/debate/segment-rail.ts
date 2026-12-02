import { LD_SEGMENTS, type LDSpeakerRole } from '@/lib/debate/segments';

export interface RailItem {
  segmentId: string;
  /** From LD_SEGMENTS. The two CX segments share one — see `displayName`. */
  abbreviation: string;
  /** From LD_SEGMENTS. Names the direction of each CX, which `abbreviation` cannot. */
  displayName: string;
  allocatedSeconds: number;
  /** Completed segments only; `null` while running, upcoming, or untimed. */
  elapsedSeconds: number | null;
  overran: boolean;
  phase: 'done' | 'now' | 'upcoming';
  side: LDSpeakerRole;
}

interface RailSegmentRow {
  id: string;
  segment_type: string;
  sequence_order: number;
  allocated_seconds: number;
  actual_start: string | null;
  actual_end: string | null;
  status: string;
}

/**
 * One item per segment for the rail across the top of the cockpit.
 *
 * `abbreviation`, `displayName` and `side` are looked up from `LD_SEGMENTS` by
 * `segment_type` and never stored per row (the same rule DesktopLayout follows).
 * A `segment_type` with no entry is skipped rather than rendered as a blank box.
 *
 * Elapsed time is a fact about a finished segment: `actual_end - actual_start`,
 * both stamped by the server. This module reads no clock. A running segment
 * reports `null` on purpose — its time is still being spent, and the rail shows
 * only what a segment cost once it is settled. When a completed row is missing
 * `actual_start` the duration is unknowable, so it is `null` rather than `NaN`.
 *
 * `overran` compares the rounded elapsed time with the allotment, because that
 * overrun is what `end_segment` charges to the speaker's bonus pool; a segment
 * that used exactly its allotment cost the pool nothing.
 *
 * A paused segment is still the current one, so it reads as `now`.
 */
export function segmentRailItems(segments: RailSegmentRow[]): RailItem[] {
  const items: RailItem[] = [];
  const ordered = [...segments].sort((a, b) => a.sequence_order - b.sequence_order);

  for (const row of ordered) {
    const canonical = LD_SEGMENTS.find(s => s.segmentType === row.segment_type);
    if (!canonical) continue;

    const phase: RailItem['phase'] =
      row.status === 'completed'
        ? 'done'
        : row.status === 'active' || row.status === 'paused'
          ? 'now'
          : 'upcoming';

    let elapsedSeconds: number | null = null;
    if (phase === 'done' && row.actual_start && row.actual_end) {
      const ms = Date.parse(row.actual_end) - Date.parse(row.actual_start);
      if (Number.isFinite(ms)) elapsedSeconds = Math.round(ms / 1000);
    }

    items.push({
      segmentId: row.id,
      abbreviation: canonical.abbreviation,
      displayName: canonical.displayName,
      allocatedSeconds: row.allocated_seconds,
      elapsedSeconds,
      overran: elapsedSeconds !== null && elapsedSeconds > row.allocated_seconds,
      phase,
      side: canonical.activeSpeakerRole,
    });
  }
  return items;
}
