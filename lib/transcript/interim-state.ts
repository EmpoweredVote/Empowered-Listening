/**
 * The live transcript's interim (partial) lines, and when each one dies.
 *
 * Deepgram sends a growing partial while someone speaks and a committed
 * `is_final` when they stop. The panel shows the partial in italics under the
 * committed rows so a listener can see words land as they are said, and clears
 * it when the final for that speaker arrives.
 *
 * 🔴 **A final is not guaranteed, so clearing only on a final leaks.** In the
 * sitting of 2026-12-29 a speaker's last partial — `Alright. Do that.` — was
 * still on screen two segments later, sitting under the next segment's header
 * as though it had just been said (#220). Nothing cleared it: the only eraser
 * was a final for that speaker, and none came. The partials render after every
 * committed row and after every segment header, so a stale one is not merely
 * old, it is **attributed to the wrong segment**.
 *
 * So a partial expires on its own. `pruneInterims` is the eraser that does not
 * depend on Deepgram sending anything, and the panel also drops the whole set
 * when the floor moves to a new segment — a partial cannot outlive the speech
 * it came from.
 *
 * 🔴 **`at` is when the message ARRIVED, never when it was spoken.** The
 * observer page holds every broadcast for as far behind as its video is — five
 * to thirty seconds (#151) — so a partial released from that delay line is
 * fresh to the viewer however old its words are. Measuring the window from
 * `spoken_at` would expire every partial on the observer page the instant it
 * appeared. This is the same rule the delay line itself follows, for the same
 * reason.
 *
 * Every function returns the state it was given when nothing changed. That is
 * not a micro-optimisation: `pruneInterims` runs on an interval and
 * `dropInterim` runs on every committed row, so a fresh object each time would
 * re-render the transcript continuously through a whole debate.
 *
 * Pure: no React, no clock, no I/O. The caller passes `now`.
 */

/**
 * How long a partial may go without an update before it is presumed dead.
 *
 * Deepgram is configured with `utterance_end_ms: 1000` and `endpointing: 500`,
 * and it revises a partial every few hundred milliseconds while words are
 * still arriving — so a live partial refreshes its clock constantly and never
 * approaches this. Five seconds is therefore about ten times the gap that
 * normal speech produces: long enough that a thinking pause mid-sentence can
 * never blank the line out from under a speaker, short enough that a dropped
 * final clears within a breath rather than hanging for a segment.
 *
 * ⚠ It is a display rule and nothing else. No row, no timing and no committed
 * text depends on it — the worst a wrong value can do is show a dead partial a
 * little longer, or drop a live one that the next revision immediately
 * restores.
 */
export const INTERIM_STALE_MS = 5_000;

export interface InterimEntry {
  text: string;
  /** When this partial last arrived, by the clock of whoever received it. */
  at: number;
}

export type InterimState = Readonly<Record<string, InterimEntry>>;

/** The empty set, shared so an untouched panel keeps one identity. */
export const NO_INTERIMS: InterimState = {};

/** Record a speaker's newest partial, replacing any earlier one. */
export function putInterim(
  state: InterimState,
  speakerId: string,
  text: string,
  now: number,
): InterimState {
  return { ...state, [speakerId]: { text, at: now } };
}

/** Forget a speaker's partial — their committed row has arrived. */
export function dropInterim(state: InterimState, speakerId: string): InterimState {
  if (!(speakerId in state)) return state;
  const next = { ...state };
  delete next[speakerId];
  return next;
}

/**
 * Forget every partial that has gone quiet for `INTERIM_STALE_MS`.
 *
 * At exactly the window a partial survives: the comparison is strictly greater
 * than, so a caller ticking on a round interval cannot drop a partial that
 * arrived on the same millisecond.
 */
export function pruneInterims(state: InterimState, now: number): InterimState {
  const stale = Object.keys(state).filter(id => now - state[id].at > INTERIM_STALE_MS);
  if (stale.length === 0) return state;
  const next = { ...state };
  for (const id of stale) delete next[id];
  return next;
}

/**
 * How often the panel checks for a partial that has gone quiet. One second.
 *
 * It cannot be a check at render time: a dead partial produces no further
 * messages, by definition, so nothing would re-render to notice it. The tick
 * is cheap — `pruneInterims` returns the same object when nothing expired, so
 * a quiet second costs one comparison per speaker and no re-render.
 */
export const INTERIM_PRUNE_POLL_MS = 1_000;
