import { describe, expect, it } from 'vitest';
import {
  measurePlaybackOffset,
  nextPlaybackOffset,
  MAX_PLAUSIBLE_OFFSET_MS,
  OFFSET_HYSTERESIS_MS,
  PROVISIONAL_OFFSET_MS,
} from './playback-offset';

const T = Date.UTC(2026, 11, 16, 19, 0, 0);

describe('measurePlaybackOffset', () => {
  it('is how far behind the picture is', () => {
    expect(measurePlaybackOffset({ serverNowMs: T, playingDateMs: T - 9_000 })).toBe(9_000);
  });

  it('is null when the player has no program date to report', () => {
    expect(measurePlaybackOffset({ serverNowMs: T, playingDateMs: null })).toBeNull();
  });

  it('is null when a reading is not a finite number', () => {
    expect(measurePlaybackOffset({ serverNowMs: T, playingDateMs: NaN })).toBeNull();
    expect(measurePlaybackOffset({ serverNowMs: NaN, playingDateMs: T })).toBeNull();
  });

  // A frame cannot be shown before it was captured. A small negative reading is
  // the two clocks disagreeing, not the future arriving early, and the honest
  // answer to "how long should the transcript wait" is then "not at all".
  it('floors a slightly negative reading at zero rather than rejecting it', () => {
    expect(measurePlaybackOffset({ serverNowMs: T, playingDateMs: T + 400 })).toBe(0);
  });

  // 🔴 The offset is a delay the transcript will actually sit in. A wild
  // reading — a seek into a recording, a program date from another stream —
  // would hold every line for minutes and read as a dead panel.
  it('rejects a reading further out than a live stream can plausibly be', () => {
    expect(
      measurePlaybackOffset({ serverNowMs: T, playingDateMs: T - MAX_PLAUSIBLE_OFFSET_MS - 1 }),
    ).toBeNull();
    expect(
      measurePlaybackOffset({ serverNowMs: T, playingDateMs: T + MAX_PLAUSIBLE_OFFSET_MS + 1 }),
    ).toBeNull();
  });

  it('accepts a reading exactly at the limit', () => {
    expect(
      measurePlaybackOffset({ serverNowMs: T, playingDateMs: T - MAX_PLAUSIBLE_OFFSET_MS }),
    ).toBe(MAX_PLAUSIBLE_OFFSET_MS);
  });
});

describe('PROVISIONAL_OFFSET_MS', () => {
  // It is a guess, held only until the player reports a program date. It has
  // to be one the rest of the machinery would accept as a real reading, or
  // the first true measurement arrives as a correction from an impossible
  // value — and it has to be long enough to cover the player attaching.
  it('is a delay a real stream could have', () => {
    expect(PROVISIONAL_OFFSET_MS).toBeGreaterThan(0);
    expect(PROVISIONAL_OFFSET_MS).toBeLessThanOrEqual(MAX_PLAUSIBLE_OFFSET_MS);
  });
});

describe('nextPlaybackOffset', () => {
  it('takes the first reading there is', () => {
    expect(nextPlaybackOffset(null, 8_000)).toBe(8_000);
  });

  // The measurement is sampled once a second against a playhead that advances
  // in fits. Moving the held delay by a few hundred ms each tick would make
  // every line arrive at a slightly different lag, which reads as stutter.
  it('ignores a change too small to see', () => {
    expect(nextPlaybackOffset(8_000, 8_000 + OFFSET_HYSTERESIS_MS - 1)).toBe(8_000);
    expect(nextPlaybackOffset(8_000, 8_000 - OFFSET_HYSTERESIS_MS + 1)).toBe(8_000);
  });

  it('follows a change big enough to matter, in either direction', () => {
    expect(nextPlaybackOffset(8_000, 8_000 + OFFSET_HYSTERESIS_MS)).toBe(8_000 + OFFSET_HYSTERESIS_MS);
    expect(nextPlaybackOffset(8_000, 2_000)).toBe(2_000);
  });

  // 🔴 A rebuffer or a dropped manifest makes the player stop reporting for a
  // moment. Treating that as "no delay" would dump every held line onto the
  // screen at once — the exact spoiler this whole mechanism exists to prevent,
  // delivered in a burst.
  it('keeps the held delay when a reading is unavailable', () => {
    expect(nextPlaybackOffset(8_000, null)).toBe(8_000);
    expect(nextPlaybackOffset(null, null)).toBeNull();
  });
});
