/**
 * Which segment the debate was in at a given moment.
 *
 * The live surfaces read `status === 'active'`, which is correct for anyone
 * watching in real time. An observer is not: their picture runs 5–30 seconds
 * behind (see `playback-offset.ts`), so at the moment they are watching, the
 * segment the store calls active may not have started yet. Reading the pill,
 * the countdown or a note's timestamp off `status` therefore labels what the
 * observer is seeing with the segment that came after it.
 *
 * 🔑 Timestamps, not status, because status has only a present tense. The
 * window a segment actually occupied is already on the row —
 * `actual_start` to `actual_end` — and that can be asked about any moment.
 */

export interface SegmentWindow {
  id: string;
  /** ISO timestamp, or null while the segment has not begun. */
  actual_start: string | null;
  /** ISO timestamp, or null while the segment is still running or paused. */
  actual_end: string | null;
}

/** Milliseconds for an ISO timestamp, or null if it is absent or unreadable. */
function msOrNull(iso: string | null): number | null {
  if (iso === null) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * The segment covering `atMs`, or null if the debate was between segments.
 *
 * The window is half-open — a segment's closing instant belongs to the next
 * one — so a boundary never matches two segments at once.
 *
 * 🔴 When two windows do overlap, the latest start wins. A repeated segment
 * is re-run against the same row and a moderator can repeat one that already
 * carries an end, so array order is not a reliable tie-break; the take being
 * watched is the one that started most recently.
 */
export function segmentAtPlayhead<T extends SegmentWindow>(
  segments: readonly T[],
  atMs: number,
): T | null {
  let best: T | null = null;
  let bestStart = -Infinity;

  for (const segment of segments) {
    const start = msOrNull(segment.actual_start);
    if (start === null || start > atMs) continue;

    const end = msOrNull(segment.actual_end);
    if (end !== null && atMs >= end) continue;

    if (start >= bestStart) {
      best = segment;
      bestStart = start;
    }
  }

  return best;
}

/** The four states a pill can be drawn in. */
export type PlayheadStatus = 'upcoming' | 'active' | 'paused' | 'completed';

/**
 * How a segment should be drawn for a viewer whose picture is behind.
 *
 * The live surfaces read `status` off the row, which is the right answer in
 * real time and the wrong one on the observer page: at the moment an observer
 * is watching, the segment the store calls active has often not begun yet, so
 * the highlight sits on the wrong pill and the status line names the wrong
 * speaker.
 *
 * 🔴 `liveStatus` is consulted for one thing only: whether a pause is in
 * force. A segment's pause history is not on the row — `paused_remaining_
 * seconds` records the current state, not when it started — so a pause cannot
 * be replayed at an arbitrary past moment. Carrying the live flag over to the
 * segment the playhead is actually in is the honest approximation: it is
 * right whenever the viewer can see the pause, which is the case that matters,
 * and it never paints a pause onto a segment they have already watched end.
 */
export function segmentStatusAtPlayhead<T extends SegmentWindow>(
  segment: T,
  segments: readonly T[],
  atMs: number,
  liveStatus: PlayheadStatus,
): PlayheadStatus {
  const start = msOrNull(segment.actual_start);
  if (start === null || start > atMs) return 'upcoming';

  // Asking which segment holds the playhead — rather than just checking this
  // one's end — is what settles an overlap: a repeated take and the take it
  // replaced can both look open, and only one of them is being watched.
  if (segmentAtPlayhead(segments, atMs)?.id === segment.id) {
    return liveStatus === 'paused' ? 'paused' : 'active';
  }

  return 'completed';
}
