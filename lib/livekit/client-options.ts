import 'server-only';
import type { ClientOptions } from 'livekit-server-sdk';

/**
 * How long a LiveKit API call may take before the SDK gives up.
 *
 * Both clients are constructed once and cached, so this is the only place a
 * timeout can be set — and without it there is none. `stopDebateEgress` is
 * reached from `teardownDebateMedia`, which is reached from the request that
 * ends a debate, so an unbounded call there leaves the moderator reading
 * "Releasing the video stream…" for as long as LiveKit stays silent (#158).
 *
 * Ten seconds. These are control-plane calls that normally answer in well
 * under a second; the number is sized so that a hang is obvious rather than
 * so that a slow day is survivable. Worth knowing when reading a timeout in
 * the logs: a request that times out has still been *sent*, so an egress may
 * stop moments after we stopped waiting to hear that it did. That is why
 * `teardownDebateMedia` records a timeout as a non-fatal error and the
 * five-minute sweep remains the backstop rather than the apology.
 */
export const LIVEKIT_REQUEST_TIMEOUT_SECONDS = 10;

/** The options every LiveKit client in this app is built with. */
export const livekitClientOptions: ClientOptions = {
  requestTimeout: LIVEKIT_REQUEST_TIMEOUT_SECONDS,
};
