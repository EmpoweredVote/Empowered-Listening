import 'server-only';
import type { ClientOptions } from 'livekit-server-sdk';

/**
 * How long one LiveKit HTTP attempt may take.
 *
 * 🔴 **This is the SDK's own default, pinned — not a bound anyone should
 * reason about.** `livekit-server-sdk@2.20.1` already applies
 * `defaultTimeoutSeconds = 10` when no option is given, so passing it changes
 * no behaviour today. It is written down so that a future SDK default cannot
 * move this app's timings without a diff, and so the next reader finds the
 * number rather than guessing it. A review on 2026-12-04 caught an earlier
 * version of this comment claiming there was no timeout without it.
 *
 * 🔴 **It is per attempt, not per call.** On a LiveKit Cloud host
 * (`*.livekit.cloud`) the client fails over across regions up to three times
 * on a transport error — and a timeout is a transport error — so a ten-second
 * setting is a call that can take thirty seconds plus backoff and a region
 * lookup. Dropping it below `MIN_FAILOVER_TIMEOUT_SECONDS` (5) would collapse
 * that to a single attempt, which is not worth losing the failover for: it is
 * what keeps a debate startable when one region is unwell.
 *
 * So anything that must answer within a known wall-clock budget bounds itself.
 * `teardownDebateMedia` wraps its egress stop in `EGRESS_STOP_TIMEOUT_MS` for
 * exactly this reason, and that is the number its budget is built from.
 */
export const LIVEKIT_REQUEST_TIMEOUT_SECONDS = 10;

/** The options every LiveKit client in this app is built with. */
export const livekitClientOptions: ClientOptions = {
  requestTimeout: LIVEKIT_REQUEST_TIMEOUT_SECONDS,
};
