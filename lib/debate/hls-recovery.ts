/**
 * How to recover an HLS player that hit a fatal network error.
 *
 * 🔴 `startLoad()` is not a retry when the manifest has never parsed. It
 * resumes loading the levels hls.js already knows about, and before a
 * manifest there are no levels — so it does nothing, emits no further ERROR
 * event, and the retry counter never advances. The player then sits on
 * "Connecting to stream…" forever.
 *
 * That is the normal case here, not an edge: the observer page mounts the
 * player the moment a `mux_playback_id` exists, which is seconds before
 * LiveKit's egress has pushed enough to Mux for a manifest to exist. Mux
 * answers 404 until then. Reported live on 2026-12-02 — "the video never came
 * up, it does when you refresh" — because a reload is the only thing that
 * calls `loadSource` again.
 *
 * Recovering a manifest that never arrived means asking for it again.
 */

export type HlsRecovery = 'reload-source' | 'resume-load' | 'give-up';

export interface HlsRecoveryInput {
  /** Has a manifest ever parsed on this player instance? */
  manifestParsed: boolean;
  /** How many recovery attempts have already been made. */
  retries: number;
  maxRetries: number;
}

export function hlsRecoveryAction(input: HlsRecoveryInput): HlsRecovery {
  if (input.retries >= input.maxRetries) return 'give-up';
  // No manifest yet: ask for it again. `startLoad` has nothing to resume.
  return input.manifestParsed ? 'resume-load' : 'reload-source';
}

/**
 * How long to wait before the next attempt — exponential, capped.
 *
 * A live debate's stream can legitimately 404 for a while before egress
 * reaches Mux, so the early attempts are quick and the later ones settle into
 * a steady poll rather than growing without bound.
 */
export function hlsRetryDelayMs(retries: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** retries, maxMs);
}
