import 'server-only';

/**
 * The request budget for `completeMuxLiveStream`, and only for it.
 *
 * The SDK's defaults are a 1-minute timeout and 2 retries, and its own comment
 * is explicit that a timed-out request is retried — so a worst case is three
 * minutes, not one. `completeMuxLiveStream` is reached from
 * `teardownDebateMedia`, on the request that ends a debate, where three
 * minutes of silence is indistinguishable from a dead server (#158).
 *
 * Ten seconds and one retry: twenty seconds of trying, plus backoff. The retry
 * is kept because a single transient 5xx on the call that finalises a
 * recording is worth one more attempt; the second retry is not, because by
 * then the answer is that Mux is unwell and the debate should still end.
 *
 * 🔴 **Passed per call, not to the client.** The client is a singleton shared
 * with `createMuxLiveStream` at debate start and `findLiveStreamRecording`
 * afterwards, neither of which is on the path #158 is about. Narrowing their
 * budget too would be a behaviour change nothing here argues for — a slow
 * minute at Mux would start a debate with no stream instead of riding it out.
 */
export const MUX_REQUEST_TIMEOUT_MS = 10_000;
export const MUX_MAX_RETRIES = 1;

/**
 * What the SDK may spend sleeping between those attempts.
 *
 * Not a setting — a figure to budget against. `calculateDefaultRetryTimeoutMillis`
 * sleeps around half a second before a single retry. 🔴 It also honours a
 * `Retry-After` header without capping it, so a Mux 429 answering
 * `Retry-After: 120` would blow straight through this. Rare enough to accept,
 * and the client-side timeout is what catches it if it ever happens.
 */
export const MUX_RETRY_BACKOFF_BUDGET_MS = 1_000;
