/**
 * Pure rules for how often the observer page should re-ask
 * `GET /api/debates/[debateId]/stream` for the video it should be playing.
 *
 * Kept free of React and `pg` so it can be unit-tested, the same split as
 * `lib/debate/teardown-rules.ts` and `lib/debate/abandon-rules.ts`.
 */

/** The slice of the stream endpoint's response the poll decision turns on. */
export interface StreamPollState {
  status: 'live' | 'completed' | 'scheduled';
  mux_playback_id: string | null;
  recording_pending: boolean;
}

/** While waiting for a scheduled debate to start, and while it is live but has no playback id yet. */
export const LIVE_POLL_MS = 5000;

/** While a completed debate's recording is still being prepared by Mux. */
export const RECORDING_POLL_MS = 15000;

/**
 * Milliseconds between polls, or `null` to stop polling entirely.
 *
 * The rule is "keep asking until there is something to play, then stop" —
 * never "stop as soon as the debate is live".
 *
 * 🔴 A live debate with no playback id is still worth polling. The segment-start
 * route writes `status = 'live'` and `mux_playback_id` in **separate
 * transactions** (`app/api/debates/[debateId]/segments/[segmentId]/route.ts`
 * lines 67 and 100), because the Mux bootstrap and the egress start sit between
 * them. Treating `live` as a terminal state meant the first poll landing in that
 * window stopped the poller for good, and the playback id arrived with nobody
 * asking for it — so every observer who opened the page before the debate
 * started saw "running without video" for the whole debate while Mux recorded
 * it happily (issue #134).
 */
export function streamPollIntervalMs(state: StreamPollState): number | null {
  // Stop only once there is something to play — the same condition the page
  // builds `hlsUrl` from. An id alone is not enough: a stale one on a
  // scheduled debate would otherwise strand the poller before it starts.
  if (isPlayable(state)) return null;
  if (state.status === 'scheduled' || state.status === 'live') return LIVE_POLL_MS;
  if (state.status === 'completed' && state.recording_pending) return RECORDING_POLL_MS;
  return null;
}

/** Whether the observer page has a stream it can actually render. */
export function isPlayable(state: StreamPollState): boolean {
  return (state.status === 'live' || state.status === 'completed') && !!state.mux_playback_id;
}
