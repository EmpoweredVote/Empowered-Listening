import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const query = vi.fn();
const endDebate = vi.fn();

vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
  pool: { query: (...args: unknown[]) => query(...args) },
}));
vi.mock('@/lib/debate/end-debate', () => ({
  endDebate: (id: string, outcome: string) => endDebate(id, outcome),
}));

import {
  STALE_SCHEDULED_CANCEL_MS,
  isStaleScheduled,
  shouldRunStaleScheduledSweep,
  stopStaleScheduledSweep,
  sweepStaleScheduled,
} from './stale-scheduled-watch';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const OTHER = 'b1f0c2d3-4455-4677-8899-aabbccddeeff';
const T0 = 1_700_000_000_000;

/** One `scheduled` row, started `agoMs` before T0. */
function oneScheduled(agoMs: number, id = DEBATE) {
  return { id, scheduled_start: new Date(T0 - agoMs) };
}

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  endDebate.mockReset().mockResolvedValue({ status: 'cancelled', teardown: {} });
  vi.stubEnv('STALE_SCHEDULED_SWEEP', '1');
  stopStaleScheduledSweep();
});

afterEach(() => {
  stopStaleScheduledSweep();
  vi.unstubAllEnvs();
});

describe('isStaleScheduled', () => {
  it('is true a day after the start time', () => {
    expect(isStaleScheduled(T0 - STALE_SCHEDULED_CANCEL_MS, T0)).toBe(true);
  });

  it('is false a minute short of a day', () => {
    expect(isStaleScheduled(T0 - STALE_SCHEDULED_CANCEL_MS + 60_000, T0)).toBe(false);
  });

  it('is false for a debate that has not started yet', () => {
    expect(isStaleScheduled(T0 + 60 * 60_000, T0)).toBe(false);
  });
});

describe('sweepStaleScheduled', () => {
  it('cancels a scheduled debate a day past its start', async () => {
    query.mockResolvedValue({ rows: [oneScheduled(25 * 60 * 60_000)] });

    const result = await sweepStaleScheduled(T0);

    expect(endDebate).toHaveBeenCalledWith(DEBATE, 'cancelled');
    expect(result.cancelled).toEqual([DEBATE]);
  });

  it('leaves a debate that is merely running late alone', async () => {
    // 🔴 The gap between this and the landing page's three hours is deliberate.
    // `splitForLanding` only stops *advertising* a debate nobody started; this
    // ends it. A sitting that slips an afternoon is still a sitting.
    query.mockResolvedValue({ rows: [oneScheduled(4 * 60 * 60_000)] });

    const result = await sweepStaleScheduled(T0);

    expect(endDebate).not.toHaveBeenCalled();
    expect(result.cancelled).toEqual([]);
  });

  it('reads only scheduled debates, never a scan', async () => {
    await sweepStaleScheduled(T0);

    const sql = String(query.mock.calls[0][0]);
    expect(sql).toMatch(/status = 'scheduled'/);
  });

  it('finishes the pass when one debate fails', async () => {
    query.mockResolvedValue({
      rows: [oneScheduled(25 * 60 * 60_000), oneScheduled(26 * 60 * 60_000, OTHER)],
    });
    endDebate.mockRejectedValueOnce(new Error('teardown exploded'));

    const result = await sweepStaleScheduled(T0);

    expect(result.cancelled).toEqual([OTHER]);
  });

  it('never rejects when the read itself fails', async () => {
    query.mockRejectedValue(new Error('pool gone'));

    await expect(sweepStaleScheduled(T0)).resolves.toEqual({ checked: 0, cancelled: [] });
  });
});

describe('shouldRunStaleScheduledSweep', () => {
  it('is on anywhere with the switch set to 1', () => {
    expect(shouldRunStaleScheduledSweep({ NODE_ENV: 'development', STALE_SCHEDULED_SWEEP: '1' }))
      .toBe(true);
  });

  it('is off in production with the switch set to 0', () => {
    expect(shouldRunStaleScheduledSweep({ NODE_ENV: 'production', STALE_SCHEDULED_SWEEP: '0' }))
      .toBe(false);
  });

  it('is production-only when unset', () => {
    expect(shouldRunStaleScheduledSweep({ NODE_ENV: 'production' })).toBe(true);
    expect(shouldRunStaleScheduledSweep({ NODE_ENV: 'development' })).toBe(false);
  });
});
