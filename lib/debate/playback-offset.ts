/**
 * How far behind real time an observer's picture is.
 *
 * An observer watches HLS: LiveKit egress → RTMP → Mux → packaging → segment
 * download, which lands 5–30 seconds behind the room. The transcript takes a
 * different road — Deepgram → server → Supabase broadcast — and arrives in
 * under a second. Side by side on `/debates/[debateId]` that reads as the
 * transcript predicting the future: you read the rebuttal, then watch someone
 * deliver it (#151, observed in the sitting of 2026-12-02).
 *
 * Nothing here is wrong with either pipeline; the delay is inherent to the
 * transports. So the fix is to hold the fast one back to the slow one, and
 * that needs a number: how far behind is the frame on screen, right now.
 *
 * 🔑 Mux stamps every HLS segment with `EXT-X-PROGRAM-DATE-TIME`, the wall
 * clock of the frames inside it, on by default for live playback. hls.js
 * surfaces it as `hls.playingDate`; Safari's native player as
 * `video.getStartDate()` plus `currentTime`. So the offset is measured, not
 * guessed, and it tracks a stream that drifts or rebuffers.
 *
 * 🔴 Measure against `serverNow()`, never `Date.now()`. The program date is
 * Mux's clock and the segment timestamps it will be compared against are
 * Postgres's; both are near enough to true UTC. The browser's clock is the one
 * thing in the system known to be wrong — see `lib/debate/clock.ts`, where a
 * skewed machine showed a moderator 6:13 and a speaker 2:16 of the same
 * segment. Subtracting a browser-clock reading would fold that same skew into
 * every observer's transcript.
 */

/**
 * Readings further out than this are not a live-stream delay.
 *
 * A viewer who scrubs back into a recording, or a program date left over from
 * another stream, produces an arbitrary number — and this number becomes a
 * delay that transcript lines actually sit in, so a bad one does not look like
 * a bad measurement, it looks like the transcript has stopped. Mux's own
 * standard-latency live streams run well inside a minute.
 */
export const MAX_PLAUSIBLE_OFFSET_MS = 60_000;

/**
 * Smaller changes than this leave the held offset alone.
 *
 * The playhead is sampled about once a second and advances in fits as segments
 * land, so consecutive readings differ by a few hundred milliseconds with
 * nothing happening. Chasing that would give every line a slightly different
 * lag, which reads as stutter in the panel.
 */
export const OFFSET_HYSTERESIS_MS = 750;

/**
 * The delay assumed before the player has reported anything.
 *
 * 🔴 Not 0. A player needs a second or two to attach, fetch a manifest and
 * have a program date to give, and transcript lines keep arriving throughout.
 * Starting at 0 would send those few seconds of speech straight to the screen
 * ahead of the video — the bug this module exists to fix, just briefly, and
 * at the top of the page where it is most noticeable. Ten seconds is the
 * middle of the range a Mux standard-latency stream actually runs at, so
 * guessing high costs a short pause before the first line and the real
 * measurement corrects it within a second or two.
 */
export const PROVISIONAL_OFFSET_MS = 10_000;

export interface PlaybackOffsetInput {
  /** Now, on the server's clock — `serverNow()`, not `Date.now()`. */
  serverNowMs: number;
  /** Wall clock of the frame being shown, or null if the player cannot say. */
  playingDateMs: number | null;
}

/**
 * One reading of how far the picture lags, or null if it cannot be trusted.
 */
export function measurePlaybackOffset({
  serverNowMs,
  playingDateMs,
}: PlaybackOffsetInput): number | null {
  if (playingDateMs === null) return null;
  if (!Number.isFinite(serverNowMs) || !Number.isFinite(playingDateMs)) return null;

  const offsetMs = serverNowMs - playingDateMs;
  if (Math.abs(offsetMs) > MAX_PLAUSIBLE_OFFSET_MS) return null;

  // A frame cannot be shown before it was captured, so a negative reading is
  // the two clocks disagreeing rather than the future arriving early. The
  // honest answer to "how long should the transcript wait" is then "not at
  // all" — not "wait a negative time", which would release lines early.
  return Math.max(0, offsetMs);
}

/**
 * Fold a new reading into the held offset.
 *
 * 🔴 A missing reading keeps the held value rather than clearing it. A
 * rebuffer, a dropped manifest or a tab in the background all stop the player
 * reporting for a moment, and treating that as "no delay" would release every
 * held line at once — the spoiler this mechanism exists to prevent, delivered
 * as a burst instead of a trickle.
 */
export function nextPlaybackOffset(
  current: number | null,
  candidate: number | null,
): number | null {
  if (candidate === null) return current;
  if (current === null) return candidate;
  if (Math.abs(candidate - current) < OFFSET_HYSTERESIS_MS) return current;
  return candidate;
}
