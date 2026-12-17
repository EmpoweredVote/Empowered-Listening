/**
 * A holding queue that lets the live transcript arrive with the video.
 *
 * An observer's picture runs 5–30 seconds behind the room (see
 * `lib/debate/playback-offset.ts`), while transcript messages reach the
 * browser in well under a second. This queue is the half-second-accurate
 * delay that puts them back together: every broadcast message — interim and
 * final alike — waits here for as long as the picture is behind, then is
 * handed on.
 *
 * 🔑 The hold is measured from when a message ARRIVED, not from the
 * `spoken_at` it carries. A final row is stamped with the moment its
 * utterance *started* (`UtteranceBuffer`, so a quoted note anchors to the
 * first word) but it is broadcast when the utterance *ended*, and since #194
 * that can be fifteen seconds later. Releasing on `spoken_at` would therefore
 * put a whole paragraph on screen as its first word was being heard, which is
 * the same spoiler in smaller type. Arrival time is, within Deepgram's own
 * lag, the moment the speaker stopped talking — so a line surfaces just as the
 * viewer finishes hearing it, with the interims running underneath.
 *
 * Nothing here is observer-specific: a delay of 0 is a pass-through, which is
 * what speakers and the moderator get. They are on WebRTC in the LiveKit room
 * and are already hearing the words as they are said.
 */

export interface Delayed<T> {
  payload: T;
  releaseAtMs: number;
}

/**
 * Add a message, due `delayMs` after it arrived.
 *
 * 🔴 Never earlier than a message already waiting. The delay is re-measured
 * roughly once a second and can fall — a stream that was ten seconds behind
 * recovers to three — and without this clamp the message that arrived later
 * under the shorter delay would overtake the one still held, putting the
 * transcript out of order. A delay that grows is left to grow: that only
 * spaces messages further apart, which is correct.
 */
export function enqueueDelayed<T>(
  queue: Delayed<T>[],
  payload: T,
  arrivedAtMs: number,
  delayMs: number,
): Delayed<T>[] {
  const earliest = queue.length > 0 ? queue[queue.length - 1].releaseAtMs : -Infinity;
  const releaseAtMs = Math.max(arrivedAtMs + delayMs, earliest);
  return [...queue, { payload, releaseAtMs }];
}

/**
 * Take everything now due, in arrival order, and keep the rest.
 *
 * Returns the original array as `remaining` when nothing came due, so a caller
 * holding the queue in React state can skip the re-render on an idle tick.
 */
export function drainDue<T>(
  queue: Delayed<T>[],
  nowMs: number,
): { released: T[]; remaining: Delayed<T>[] } {
  // The queue is release-ordered by construction, so the due messages are a
  // prefix of it and one scan finds where they stop.
  let dueCount = 0;
  while (dueCount < queue.length && queue[dueCount].releaseAtMs <= nowMs) dueCount++;

  if (dueCount === 0) return { released: [], remaining: queue };

  return {
    released: queue.slice(0, dueCount).map((q) => q.payload),
    remaining: queue.slice(dueCount),
  };
}
