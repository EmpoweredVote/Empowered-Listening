import 'server-only';

/**
 * How long a Mux API call may take, and how many times the SDK may retry it.
 *
 * The SDK's defaults are a 1-minute timeout and 2 retries, and its own comment
 * is explicit that a timed-out request is retried — so a worst case is three
 * minutes, not one. `completeMuxLiveStream` is reached from
 * `teardownDebateMedia`, on the request that ends a debate, where three
 * minutes of silence is indistinguishable from a dead server (#158).
 *
 * Ten seconds and one retry: twenty seconds of trying, plus the SDK's backoff.
 * The retry is kept because a single transient 5xx on the call that finalises
 * a recording is worth one more attempt; the second retry is not, because by
 * then the answer is that Mux is unwell and the debate should still end.
 */
export const MUX_REQUEST_TIMEOUT_MS = 10_000;
export const MUX_MAX_RETRIES = 1;
