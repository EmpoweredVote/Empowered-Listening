import { describe, expect, it } from 'vitest';
import { idleCheckInView } from './idle-check-in-view';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

describe('idleCheckInView', () => {
  it('is invisible with no deadline', () => {
    expect(idleCheckInView('live', null, NOW)).toEqual({ visible: false, secondsLeft: 0, ending: false });
  });

  it('counts down whole seconds toward the deadline', () => {
    expect(idleCheckInView('live', at(107_400), NOW)).toEqual({ visible: true, secondsLeft: 107, ending: false });
    expect(idleCheckInView('live', at(1_000), NOW)).toMatchObject({ secondsLeft: 1, ending: false });
    // Under a second is still not over.
    expect(idleCheckInView('live', at(400), NOW)).toMatchObject({ visible: true, secondsLeft: 0, ending: false });
  });

  it('reads as ending, not negative, once the deadline has passed', () => {
    const view = idleCheckInView('live', at(-5_000), NOW);
    expect(view).toEqual({ visible: true, secondsLeft: 0, ending: true });
    expect(view.secondsLeft).toBeGreaterThanOrEqual(0);
    // The deadline instant itself is the end.
    expect(idleCheckInView('live', at(0), NOW).ending).toBe(true);
  });

  // The controller's ruling: end_segment flips a debate to completed without
  // clearing the column, so the render point is the authority on a stale deadline.
  it.each(['completed', 'cancelled', 'scheduled', 'ended'])(
    'shows nothing for a %s debate even when a deadline is still stored',
    status => {
      expect(idleCheckInView(status, at(60_000), NOW).visible).toBe(false);
      expect(idleCheckInView(status, at(-60_000), NOW).visible).toBe(false);
    },
  );

  it('shows nothing when the status is not known yet', () => {
    expect(idleCheckInView(undefined, at(60_000), NOW).visible).toBe(false);
  });

  it('shows nothing for an unparseable deadline', () => {
    expect(idleCheckInView('live', 'not a date', NOW).visible).toBe(false);
  });
});
