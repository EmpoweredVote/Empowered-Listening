import { describe, it, expect } from 'vitest';
import {
  INTERIM_STALE_MS,
  NO_INTERIMS,
  putInterim,
  dropInterim,
  pruneInterims,
  type InterimState,
} from './interim-state';

const T0 = 1_767_000_000_000;
const AFF = 'speaker-aff';
const NEG = 'speaker-neg';

describe('putInterim', () => {
  it('records a partial with the time it arrived', () => {
    const state = putInterim(NO_INTERIMS, AFF, 'the other screen', T0);
    expect(state[AFF]).toEqual({ text: 'the other screen', at: T0 });
  });

  it('replaces the speaker own earlier partial and refreshes its clock', () => {
    let state = putInterim(NO_INTERIMS, AFF, 'the other', T0);
    state = putInterim(state, AFF, 'the other screen', T0 + 400);

    expect(Object.keys(state)).toEqual([AFF]);
    expect(state[AFF]).toEqual({ text: 'the other screen', at: T0 + 400 });
  });

  /**
   * Two people talking at once is a real shape, not an edge case — it happened
   * in the sitting of 2026-12-29. Each speaker has their own Deepgram
   * connection, so their partials are independent and both belong on screen.
   */
  it('keeps one partial per speaker when two people talk at once', () => {
    let state = putInterim(NO_INTERIMS, AFF, 'but the point is', T0);
    state = putInterim(state, NEG, 'no, hold on', T0 + 100);

    expect(state[AFF].text).toBe('but the point is');
    expect(state[NEG].text).toBe('no, hold on');
  });
});

describe('dropInterim', () => {
  it('removes that speaker partial and leaves the others', () => {
    let state = putInterim(NO_INTERIMS, AFF, 'half a sentence', T0);
    state = putInterim(state, NEG, 'interrupting', T0);

    const next = dropInterim(state, AFF);

    expect(next[AFF]).toBeUndefined();
    expect(next[NEG].text).toBe('interrupting');
  });

  /**
   * A final arrives for every speaker who has ever spoken, and most of them
   * carry no outstanding partial. Returning a new object each time would
   * re-render the panel on every committed row for no change at all.
   */
  it('returns the same object when that speaker has no partial', () => {
    const state = putInterim(NO_INTERIMS, AFF, 'mine', T0);
    expect(dropInterim(state, NEG)).toBe(state);
  });
});

describe('pruneInterims', () => {
  it('drops a partial that has not been updated for the stale window', () => {
    const state = putInterim(NO_INTERIMS, AFF, 'Alright. Do that.', T0);

    const next = pruneInterims(state, T0 + INTERIM_STALE_MS + 1);

    expect(next[AFF]).toBeUndefined();
  });

  /** The window is a floor, not a fence: at exactly the threshold it stays. */
  it('keeps a partial that is exactly at the stale window', () => {
    const state = putInterim(NO_INTERIMS, AFF, 'still going', T0);

    const next = pruneInterims(state, T0 + INTERIM_STALE_MS);

    expect(next[AFF].text).toBe('still going');
  });

  /**
   * This runs on an interval, so a new object every tick would re-render the
   * transcript once a second for the whole debate.
   */
  it('returns the same object when nothing has expired', () => {
    const state = putInterim(NO_INTERIMS, AFF, 'fresh', T0);
    expect(pruneInterims(state, T0 + 100)).toBe(state);
  });

  it('returns the same object when there is nothing to prune', () => {
    expect(pruneInterims(NO_INTERIMS, T0)).toBe(NO_INTERIMS);
  });

  it('drops only the stale speaker when one is still talking', () => {
    let state: InterimState = putInterim(NO_INTERIMS, AFF, 'trailed off', T0);
    state = putInterim(state, NEG, 'still speaking', T0 + INTERIM_STALE_MS);

    const next = pruneInterims(state, T0 + INTERIM_STALE_MS + 1);

    expect(next[AFF]).toBeUndefined();
    expect(next[NEG].text).toBe('still speaking');
  });
});
