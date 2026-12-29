import { LD_SEGMENTS, cxQuestionerRole } from '@/lib/debate/segments';

/**
 * What the rail needs to show a live clock, passed in rather than read.
 *
 * 🔴 This module still reads no clock, and must not start. `nowMs` is the
 * caller's `serverNow()` — the cockpit already ticks once for the whole page,
 * and a second source of "now" is how two readings of the same number end up
 * a second apart on the same screen.
 */
export interface RailClock {
  nowMs: number;
  /**
   * `debate_speakers.bonus_time_seconds` for the speaker holding the floor —
   * the pool as it stood when the segment began, which is what the server
   * charges the overrun against. 0 for a segment with no speaker: a CX
   * charges nobody (`listening.charge_segment_overrun` returns 0 without a
   * `speaker_id`), so there is no pool behind it to drain.
   */
  bonusPoolSeconds: number;
}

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
  /**
   * Whose box this is, for the tint.
   *
   * 🔴 A cross-examination takes the **questioner's** colour, not a neutral
   * one. The rail used to paint both CX boxes slate grey, arguing that CX
   * "belongs to both sides at once, so it takes neither colour". It does not:
   * the first CX is the Negative's to run and the second is the
   * Affirmative's, which is the same rule `listening.end_segment` enforces
   * about who may end one early. Reversed by Chris, 2026-12-29 (#215).
   *
   * So `'both'` is not a value here, and `LDSpeakerRole` is deliberately not
   * the type.
   */
  side: 'affirmative' | 'negative';
  /**
   * Seconds on the clock, `now` item only — `null` everywhere else, and
   * `null` throughout when no `RailClock` was passed.
   *
   * Which clock depends on `inBonus`: the segment's own while the allotment
   * lasts, then the speaker's bonus pool. Rounded to agree with the readout
   * it duplicates — see the module header.
   */
  remainingSeconds: number | null;
  /**
   * 0–100, `now` item only. Grows left to right through the allotment, then
   * shrinks as the bonus pool drains. Two directions, one number, because
   * what the bar means is "how much of the thing currently running is left to
   * run" in both halves.
   */
  barPercent: number | null;
  /** The allotment is spent and the overrun is coming out of a pool. */
  inBonus: boolean;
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
  /** The server's deadline for the running segment. */
  end_time?: string | null;
  /** What the clock was frozen at when the moderator pressed Pause. */
  paused_remaining_seconds?: number | null;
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
type LiveFields = Pick<RailItem, 'remainingSeconds' | 'barPercent' | 'inBonus'>;

/** Six boxes out of seven, and all seven before the first Start. */
const IDLE: LiveFields = { remainingSeconds: null, barPercent: null, inBonus: false };

/**
 * The clock in the box the speaker is actually looking at.
 *
 * 🔴 **The rounding is chosen to agree with the readout each half
 * duplicates**, because two clocks a second apart on one screen is worse
 * than one clock. The allotment half floors, as `CockpitHeader`'s
 * `formatClock` does with the same milliseconds; the bonus half ceils, as
 * `BonusPools` does with the same pool. They differ, they are both already
 * on the page, and matching each beats imposing a third convention.
 */
function liveClock(row: RailSegmentRow, live: RailClock): LiveFields {
  const allocatedMs = Math.max(0, row.allocated_seconds) * 1000;

  // A pause freezes the clock, and the deadline stops meaning anything —
  // `end_time` is not moved until resume. The frozen reading is the whole of
  // what is known, and a frozen segment is never in bonus: `pause_segment`
  // settles the charge on the way in.
  if (row.status === 'paused') {
    return {
      remainingSeconds: Math.max(0, Math.floor(row.paused_remaining_seconds ?? 0)),
      barPercent: pct(allocatedMs - (row.paused_remaining_seconds ?? 0) * 1000, allocatedMs),
      inBonus: false,
    };
  }

  const endMs = row.end_time ? Date.parse(row.end_time) : NaN;
  // A segment can be `active` for an instant before the server's deadline is
  // readable. Nothing is better than a clock counting down from NaN.
  if (!Number.isFinite(endMs)) return IDLE;

  const remainingMs = endMs - live.nowMs;

  if (remainingMs >= 0) {
    return {
      remainingSeconds: Math.floor(remainingMs / 1000),
      // Grows left to right: what the segment has used, out of what it had.
      barPercent: pct(allocatedMs - remainingMs, allocatedMs),
      inBonus: false,
    };
  }

  // Past the deadline the clock the speaker needs is the one that is being
  // spent, and that is the pool. `remainingMs` is negative here, so adding it
  // subtracts the overrun.
  const poolMs = Math.max(0, live.bonusPoolSeconds) * 1000;
  const leftMs = Math.max(0, poolMs + remainingMs);
  return {
    remainingSeconds: Math.ceil(leftMs / 1000),
    barPercent: pct(leftMs, poolMs),
    inBonus: true,
  };
}

/** `part` of `whole` as 0–100, clamped, and 0 rather than NaN for an empty whole. */
function pct(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.max(0, (part / whole) * 100));
}

export function segmentRailItems(
  segments: RailSegmentRow[],
  live: RailClock | null = null,
): RailItem[] {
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
      // 🔴 The questioner's colour for a CX, the speaker's for everything
      // else. `cxQuestionerRole` returns null off a CX, so the fallback is
      // the ordinary case and `'both'` never reaches an item.
      side:
        cxQuestionerRole(row.segment_type) ??
        (canonical.activeSpeakerRole as 'affirmative' | 'negative'),
      ...(phase === 'now' && live ? liveClock(row, live) : IDLE),
    });
  }
  return items;
}
