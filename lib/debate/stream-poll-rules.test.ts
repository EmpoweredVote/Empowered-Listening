import { describe, it, expect } from 'vitest';
import {
  streamPollIntervalMs,
  LIVE_POLL_MS,
  RECORDING_POLL_MS,
  type StreamPollState,
} from './stream-poll-rules';

const PLAYBACK_ID = 'WePI9SFeD2rZl8ycC201zXIlDUgTz1epNikz9400gaSMI';

function state(over: Partial<StreamPollState> = {}): StreamPollState {
  return {
    status: 'scheduled',
    mux_playback_id: null,
    recording_pending: false,
    ...over,
  };
}

describe('streamPollIntervalMs', () => {
  it('polls while the debate has not started', () => {
    expect(streamPollIntervalMs(state({ status: 'scheduled' }))).toBe(LIVE_POLL_MS);
  });

  /**
   * The regression from issue #134.
   *
   * `status = 'live'` and the `mux_playback_id` write are separate
   * transactions in the segment-start route (route.ts:67 and :100), so there
   * is a window of seconds where the debate reads `live` with no playback id
   * yet. Observers who opened the page before the debate started are polling
   * through exactly that window, and the poll that lands inside it used to
   * stop the poller for good — so the playback id arrived with nobody asking,
   * and the page showed "running without video" for the whole debate while
   * Mux recorded it.
   */
  it('keeps polling while live with no playback id yet', () => {
    expect(
      streamPollIntervalMs(state({ status: 'live', mux_playback_id: null })),
    ).toBe(LIVE_POLL_MS);
  });

  it('stops polling once a live debate has a playback id', () => {
    expect(
      streamPollIntervalMs(state({ status: 'live', mux_playback_id: PLAYBACK_ID })),
    ).toBeNull();
  });

  it('polls more slowly while a finished debate is still being processed', () => {
    expect(
      streamPollIntervalMs(
        state({ status: 'completed', recording_pending: true, mux_playback_id: null }),
      ),
    ).toBe(RECORDING_POLL_MS);
  });

  it('stops polling once the recording is ready', () => {
    expect(
      streamPollIntervalMs(
        state({ status: 'completed', recording_pending: true, mux_playback_id: PLAYBACK_ID }),
      ),
    ).toBeNull();
  });

  /**
   * Stopping is about having something *playable*, which needs a status of
   * live or completed as well as an id — the same condition the page builds
   * `hlsUrl` from. A stale id on a scheduled debate must not strand the
   * poller before the debate starts.
   */
  it('keeps polling for a scheduled debate even if a stale playback id is present', () => {
    expect(
      streamPollIntervalMs(state({ status: 'scheduled', mux_playback_id: PLAYBACK_ID })),
    ).toBe(LIVE_POLL_MS);
  });

  it('stops polling for a finished debate that will never have a recording', () => {
    expect(
      streamPollIntervalMs(
        state({ status: 'completed', recording_pending: false, mux_playback_id: null }),
      ),
    ).toBeNull();
  });
});
