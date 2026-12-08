import { describe, expect, it } from 'vitest';
import { formatStart, instantToZoned, zonedToInstant } from './time';

describe('zonedToInstant', () => {
  it('reads a wall-clock time in the zone it was chosen in', () => {
    // New York is UTC-5 in December.
    expect(zonedToInstant('2026-12-09', '15:30', 'America/New_York')?.toISOString()).toBe('2026-12-09T20:30:00.000Z');
    // Kolkata is UTC+5:30 all year.
    expect(zonedToInstant('2026-12-09', '15:30', 'Asia/Kolkata')?.toISOString()).toBe('2026-12-09T10:00:00.000Z');
    expect(zonedToInstant('2026-12-09', '15:30', 'UTC')?.toISOString()).toBe('2026-12-09T15:30:00.000Z');
  });

  it('uses the offset in force on that date across daylight saving', () => {
    // New York is UTC-4 in July.
    expect(zonedToInstant('2026-07-09', '15:30', 'America/New_York')?.toISOString()).toBe('2026-07-09T19:30:00.000Z');
  });

  it('refuses a missing or malformed date or time', () => {
    expect(zonedToInstant('', '15:30', 'UTC')).toBeNull();
    expect(zonedToInstant('2026-12-09', '', 'UTC')).toBeNull();
    expect(zonedToInstant('12/09/2026', '15:30', 'UTC')).toBeNull();
  });

  it('round-trips with instantToZoned', () => {
    const at = zonedToInstant('2026-03-08', '09:15', 'America/Chicago')!;
    expect(instantToZoned(at, 'America/Chicago')).toEqual({ date: '2026-03-08', time: '09:15' });
  });
});

describe('formatStart', () => {
  it('spells out the date, time and zone', () => {
    expect(formatStart('2026-12-09T20:30:00.000Z', 'America/New_York')).toBe('Wednesday, December 9, 2026 · 3:30 PM EST');
  });
});
