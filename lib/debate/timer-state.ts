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

/**
 * A running prep, as the page reads it.
 *
 * Prep spends the owner's 4-minute pool and then, with no stop in between,
 * their 60-second bonus pool. The pools stay whole on the server for the
 * duration of a prep (nothing is debited until it ends), so `elapsedMs` is
 * simply time since `prep_started_at`.
 *
 * 🔴 **`poolMs + bonusMs` is how long a prep can *last*, never a number any
 * surface shows.** It is the floor the server's expiry works to; what the
 * clocks display is the opposite rule — one pool at a time, the prep pool
 * counting down to zero and then the bonus pool counting down in red, which
 * is `prepStanding` in `lib/debate/prep-charge.ts`. Both pools are on this
 * shape because `CockpitShell` builds it once and feeds it to both rules;
 * `prepTimerState` itself reads only `elapsedMs` and `poolMs`, since the
 * boundary *between* the pools is the whole of what it needs.
 */
export interface PrepTimerInput {
  elapsedMs: number;
  poolMs: number;
  bonusMs: number;
}

/**
 * 🔴 The second, separate reason a page goes red: *prep is spending bonus*.
 *
 * It is not a widened `segmentTimerState`. A prep-time segment reads `normal`
 * on purpose (see above), and making it read `expired` would paint the page red
 * through every prep, when nothing has run out. Red here means the pool is
 * gone and prep has started costing the debater something real — the same
 * signal, with the same meaning, as a speaker running over.
 *
 * `expired` rather than a state of its own, because the frame, the pulse and
 * the clock tone all already key on it and the four-state visual has to look
 * identical on every surface. The boundary is exclusive: at exactly the pool,
 * nothing has been spent from bonus yet.
 */
export function prepTimerState({ elapsedMs, poolMs }: PrepTimerInput): SegmentTimerState {
  return elapsedMs > poolMs ? 'expired' : 'normal';
}

const URGENCY: Record<SegmentTimerState, number> = {
  normal: 0,
  warning: 1,
  red_mode: 2,
  expired: 3,
};

/**
 * 🔴 How urgent is this page: the one function every surface calls. It takes
 * the more urgent of the segment clock and the prep clock, so neither can
 * quiet the other, and no surface decides for itself. `prep` is null when no
 * prep is running.
 */
export function pageTimerState(segment: SegmentTimerInput, prep: PrepTimerInput | null): SegmentTimerState {
  const fromSegment = segmentTimerState(segment);
  if (!prep) return fromSegment;
  const fromPrep = prepTimerState(prep);
  return URGENCY[fromPrep] > URGENCY[fromSegment] ? fromPrep : fromSegment;
}
