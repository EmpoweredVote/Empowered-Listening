// Date and time-zone helpers for scheduling a debate, with no date library.
//
// A debate's start is stored as one instant (`debates.scheduled_start`,
// timestamptz). The moderator picks a wall-clock date and time in a chosen
// time zone; these turn that into the instant, and back into words.

/** The browser's own time zone, e.g. "America/Indiana/Indianapolis". */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Every time zone the browser knows, with the given one guaranteed present. */
export function timeZones(include: string): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return all.includes(include) ? all : [include, ...all];
}

/** Milliseconds a zone is ahead of UTC at a given instant (negative west of Greenwich). */
function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant a wall-clock `date` ("2026-12-09") and `time` ("15:30") name in
 * `timeZone`. Null if either is missing or malformed.
 *
 * Corrected twice, so a time near a daylight-saving change lands on the
 * offset that applies at the result, not the one at the first guess.
 */
export function zonedToInstant(date: string, time: string, timeZone: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const wall = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  let guess = wall - offsetMs(wall, timeZone);
  guess = wall - offsetMs(guess, timeZone);
  return Number.isNaN(guess) ? null : new Date(guess);
}

/** "2026-12-09" and "15:30" for an instant, as the wall clock reads in `timeZone`. */
export function instantToZoned(instant: Date, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant);
  const v = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${v('year')}-${v('month')}-${v('day')}`, time: `${v('hour')}:${v('minute')}` };
}

/** "Tuesday, December 9, 2026 · 3:30 PM EST": the full date, time and zone. */
export function formatStart(instant: Date | string, timeZone: string): string {
  const at = typeof instant === 'string' ? new Date(instant) : instant;
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(at);
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(at);
  return `${date} · ${time}`;
}

/** "Dec 9 · 3:30 PM EST": the short form for lists. */
export function formatStartShort(instant: Date | string, timeZone: string): string {
  const at = typeof instant === 'string' ? new Date(instant) : instant;
  const date = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(at);
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(at);
  return `${date} · ${time}`;
}

/** A readable label for a zone: "America/New_York" → "New York (EST)". */
export function zoneLabel(timeZone: string, at: Date = new Date()): string {
  const city = timeZone.split('/').pop()!.replace(/_/g, ' ');
  const short =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value ?? '';
  return short ? `${city} (${short})` : city;
}
