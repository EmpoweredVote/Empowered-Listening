import { describe, expect, it } from 'vitest';
import { hlsRecoveryAction, hlsRetryDelayMs } from './hls-recovery';

const MAX = 12;

describe('hlsRecoveryAction', () => {
  /**
   * 🔴 The bug. The observer page mounts the player as soon as a
   * `mux_playback_id` exists, which is seconds before egress has pushed
   * enough to Mux for a manifest to exist, so the first load 404s. Recovering
   * with `startLoad()` does nothing when no manifest has parsed — there are
   * no levels to resume — and because it emits no further error, no retry is
   * ever scheduled again. The player sits on "Connecting to stream…" until
   * someone reloads the page. Reported live on 2026-12-02.
   */
  it('asks for the manifest again when none has ever parsed', () => {
    expect(hlsRecoveryAction({ manifestParsed: false, retries: 0, maxRetries: MAX })).toBe(
      'reload-source',
    );
  });

  it('still asks for the manifest on later attempts, while none has parsed', () => {
    expect(hlsRecoveryAction({ manifestParsed: false, retries: 5, maxRetries: MAX })).toBe(
      'reload-source',
    );
  });

  /** Once a manifest exists, a dropped segment really is a resume. */
  it('resumes loading when a manifest has already parsed', () => {
    expect(hlsRecoveryAction({ manifestParsed: true, retries: 2, maxRetries: MAX })).toBe(
      'resume-load',
    );
  });

  it('gives up once the attempts are spent', () => {
    expect(hlsRecoveryAction({ manifestParsed: false, retries: MAX, maxRetries: MAX })).toBe(
      'give-up',
    );
    expect(hlsRecoveryAction({ manifestParsed: true, retries: MAX, maxRetries: MAX })).toBe(
      'give-up',
    );
  });
});

describe('hlsRetryDelayMs', () => {
  it('backs off exponentially from the base', () => {
    expect(hlsRetryDelayMs(0, 1000, 8000)).toBe(1000);
    expect(hlsRetryDelayMs(1, 1000, 8000)).toBe(2000);
    expect(hlsRetryDelayMs(2, 1000, 8000)).toBe(4000);
  });

  it('settles at the cap rather than growing without bound', () => {
    expect(hlsRetryDelayMs(10, 1000, 8000)).toBe(8000);
  });
});
