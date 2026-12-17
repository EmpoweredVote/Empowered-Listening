import { describe, expect, it } from 'vitest';
import { nativePlayingDateMs } from './playing-date';

const T = Date.UTC(2026, 11, 16, 19, 0, 0);

describe('nativePlayingDateMs', () => {
  it('is the stream start plus how far into it the playhead is', () => {
    const video = { getStartDate: () => new Date(T), currentTime: 12.5 };
    expect(nativePlayingDateMs(video)).toBe(T + 12_500);
  });

  // 🔴 Every browser that is not Safari. `getStartDate` is a WebKit
  // extension, and on Chrome or Firefox this path is not the one in use at
  // all — but the component calls one function for both, so the absence has
  // to be an answer rather than a crash.
  it('is null when the player does not implement getStartDate', () => {
    expect(nativePlayingDateMs({ currentTime: 12.5 })).toBeNull();
  });

  // Safari returns an Invalid Date until the manifest's program-date-time has
  // been parsed, and `NaN + 12500` is `NaN`, which would read as a measurement
  // rather than as "not yet".
  it('is null before the program date has been parsed', () => {
    const video = { getStartDate: () => new Date(NaN), currentTime: 12.5 };
    expect(nativePlayingDateMs(video)).toBeNull();
  });

  it('is null when getStartDate throws', () => {
    const video = {
      getStartDate: () => { throw new Error('not supported'); },
      currentTime: 12.5,
    };
    expect(nativePlayingDateMs(video)).toBeNull();
  });

  it('is null when the playhead is not a number yet', () => {
    const video = { getStartDate: () => new Date(T), currentTime: NaN };
    expect(nativePlayingDateMs(video)).toBeNull();
  });
});
