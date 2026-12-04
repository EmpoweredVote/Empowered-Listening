import { describe, it, expect } from 'vitest';
import {
  IDLE_GRACE_AFTER_ANSWER_MS,
  IDLE_GRACE_MS,
  IDLE_WARNING_MS,
  idleWarningDeadline,
  nextQuietSince,
  shouldWarnIdle,
} from './idle-rules';

const T0 = 1_700_000_000_000;

describe('nextQuietSince', () => {
  it('starts the clock on the first quiet tick', () => {
    expect(nextQuietSince(null, false, T0)).toBe(T0);
  });

  it('holds the clock while it stays quiet', () => {
    expect(nextQuietSince(T0, false, T0 + 60_000)).toBe(T0);
  });

  it('clears the clock the moment something runs', () => {
    expect(nextQuietSince(T0, true, T0 + 60_000)).toBeNull();
  });

  it('holds whatever it had when the database cannot be asked', () => {
    expect(nextQuietSince(T0, null, T0 + 60_000)).toBe(T0);
  });

  it('does not start a clock from an unknown answer', () => {
    expect(nextQuietSince(null, null, T0)).toBeNull();
  });
});

describe('shouldWarnIdle', () => {
  it('says nothing before the grace window is up', () => {
    expect(
      shouldWarnIdle({ quietSinceMs: T0, warningExpiresAtMs: null, graceMs: IDLE_GRACE_MS, nowMs: T0 + IDLE_GRACE_MS - 1 }),
    ).toBe(false);
  });

  it('warns once the grace window is up', () => {
    expect(
      shouldWarnIdle({ quietSinceMs: T0, warningExpiresAtMs: null, graceMs: IDLE_GRACE_MS, nowMs: T0 + IDLE_GRACE_MS }),
    ).toBe(true);
  });

  it('does not warn again while a warning stands', () => {
    const nowMs = T0 + IDLE_GRACE_MS + 1_000;
    expect(
      shouldWarnIdle({ quietSinceMs: T0, warningExpiresAtMs: nowMs + 60_000, graceMs: IDLE_GRACE_MS, nowMs }),
    ).toBe(false);
  });

  it('does not warn again over a warning that has already lapsed', () => {
    const nowMs = T0 + IDLE_GRACE_MS + IDLE_WARNING_MS + 1_000;
    expect(
      shouldWarnIdle({ quietSinceMs: T0, warningExpiresAtMs: nowMs - 1, graceMs: IDLE_GRACE_MS, nowMs }),
    ).toBe(false);
  });

  it('holds off for the longer window once the room has answered', () => {
    // A press earns a longer leash than silence does (Chris, 2026-12-04). The
    // caller supplies which window applies; this is only the comparison.
    const args = { quietSinceMs: T0, warningExpiresAtMs: null } as const;
    expect(
      shouldWarnIdle({ ...args, graceMs: IDLE_GRACE_AFTER_ANSWER_MS, nowMs: T0 + IDLE_GRACE_MS }),
    ).toBe(false);
    expect(
      shouldWarnIdle({
        ...args,
        graceMs: IDLE_GRACE_AFTER_ANSWER_MS,
        nowMs: T0 + IDLE_GRACE_AFTER_ANSWER_MS - 1,
      }),
    ).toBe(false);
    expect(
      shouldWarnIdle({
        ...args,
        graceMs: IDLE_GRACE_AFTER_ANSWER_MS,
        nowMs: T0 + IDLE_GRACE_AFTER_ANSWER_MS,
      }),
    ).toBe(true);
  });

  it('measures the longer window as continuous quiet, not as a delay', () => {
    // 🔴 The answered window is the same clock with a longer bound. Anything
    // running restarts `quietSinceMs` (nextQuietSince clears it and the next
    // quiet tick sets a new one), so the fifteen minutes are fifteen minutes of
    // silence, never fifteen minutes on a calendar.
    const resumedAt = T0 + 5 * 60_000;
    expect(
      shouldWarnIdle({
        quietSinceMs: resumedAt,
        warningExpiresAtMs: null,
        graceMs: IDLE_GRACE_AFTER_ANSWER_MS,
        nowMs: T0 + IDLE_GRACE_AFTER_ANSWER_MS,
      }),
    ).toBe(false);
  });

  it('never warns on a debate with no quiet clock', () => {
    expect(
      shouldWarnIdle({ quietSinceMs: null, warningExpiresAtMs: null, graceMs: IDLE_GRACE_MS, nowMs: T0 + IDLE_GRACE_MS * 5 }),
    ).toBe(false);
  });
});

describe('idleWarningDeadline', () => {
  it('is IDLE_WARNING_MS past now', () => {
    expect(idleWarningDeadline(T0).getTime()).toBe(T0 + IDLE_WARNING_MS);
  });
});
