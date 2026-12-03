import { LD_SEGMENTS, type LDSpeakerRole } from '@/lib/debate/segments';

export interface RailItem {
  segmentId: string;
  /** From LD_SEGMENTS. The two CX segments share one — see `displayName`. */
  abbreviation: string;
  /** From LD_SEGMENTS. Names the direction of each CX, which `abbreviation` cannot. */
  displayName: string;
  allocatedSeconds: number;
  /**
   * Wall-clock time the segment ran, completed segments only; `null` while
   * running, upcoming, or untimed. Prep taken mid-segment is inside this
   * window — see `overran`.
   */
  elapsedSeconds: number | null;
  /** Whether this segment cost its speaker bonus time. See the module header. */
  overran: boolean;
  phase: 'done' | 'now' | 'upcoming';
  side: LDSpeakerRole;
}

interface RailSegmentRow {
  id: string;
  segment_type: string;
  sequence_order: number;
  allocated_seconds: number;
  /** What `listening.charge_segment_overrun` took off the speaker's pool. */
  bonus_seconds_used: number;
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
 * 🔴 **`overran` is `bonus_seconds_used > 0`, not `elapsed > allocated`.** The
 * rail's stated meaning for the red figure is "the difference came out of
 * someone's bonus pool", and those two tests disagree whenever a segment's
 * clock is stopped: a moderator's Pause sits *inside*
 * `actual_end − actual_start` while the clock is stopped and no pool is
 * touched, and a pause is unbounded. A segment with 90 seconds of pause in it
 * read as 90 seconds over, in bold red, beside a pool readout correctly showing
 * nothing spent. The elapsed figure stays wall-clock — that is what it says it
 * is — and only the emphasis moves to the thing it claims to mean.
 *
 * (It was mid-speech prep that first made the two disagree, through
 * `start_prep_time`. That is gone; Pause inherited both the job and this
 * hazard, which is why the rule rather than the comment is what mattered.)
 *
 * `bonus_seconds_used` accumulates rather than being assigned, and
 * `repeat_segment` hands the whole charge back when a take is discarded, so a
 * discarded take correctly stops being red.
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
      // Only a finished segment reports a cost, for the same reason it only
      // reports an elapsed time: a running one is still spending.
      overran: phase === 'done' && (row.bonus_seconds_used ?? 0) > 0,
      phase,
      side: canonical.activeSpeakerRole,
    });
  }
  return items;
}
