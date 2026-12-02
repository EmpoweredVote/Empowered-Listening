/**
 * The state of the segment clock, as the whole debate page shows it.
 *
 * 🔴 This is the one copy of the rule. The segment clock used to compute it
 * privately, and the cockpit frame needs the same answer to colour the page,
 * so two copies would drift the first time one of them was tuned. Anything
 * that asks "how urgent is the clock" calls this function.
 *
 * Thresholds are a share of the segment's allotment rather than fixed
 * seconds, so a 6-minute AC and a 3-minute rebuttal warn at the same point
 * in their own time: a quarter left is the warning, a tenth left is red.
 *
 * 🔴 `expired` requires the segment to be `active`. The clock is frozen while
 * a speaker takes prep, and during prep the segment's `end_time` is already
 * behind us. Reading "no time left" there would paint the frame red through
 * every prep, when nothing has run out: the clock is deliberately stopped.
 * `paused` therefore reads as `normal`, and so does any state with no
 * segment running, which is not the same thing as a segment that expired.
 */

export type SegmentTimerState = 'normal' | 'warning' | 'red_mode' | 'expired';

export interface SegmentTimerInput {
  remainingMs: number;
  totalMs: number;
  segmentStatus?: 'upcoming' | 'active' | 'completed' | 'paused' | null;
}

/** Warning begins at or below this share of the allotment left. */
const WARNING_SHARE = 0.25;
/** Red begins at or below this share of the allotment left. */
const RED_SHARE = 0.10;

export function segmentTimerState({ remainingMs, totalMs, segmentStatus }: SegmentTimerInput): SegmentTimerState {
  // Not running: nothing to be urgent about, and nothing has expired.
  if (segmentStatus !== 'active') return 'normal';
  if (remainingMs <= 0) return 'expired';
  // An unknown allotment has no meaningful share. Dividing by it would read
  // every reading as "lots left" or, worse, as Infinity; say normal instead.
  if (totalMs <= 0) return 'normal';

  const share = remainingMs / totalMs;
  if (share <= RED_SHARE) return 'red_mode';
  if (share <= WARNING_SHARE) return 'warning';
  return 'normal';
}
