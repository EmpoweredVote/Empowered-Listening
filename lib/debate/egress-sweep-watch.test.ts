import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sweepOrphanedEgress = vi.fn();

vi.mock('@/lib/debate/teardown', () => ({
  sweepOrphanedEgress: () => sweepOrphanedEgress(),
}));

import {
  EGRESS_SWEEP_POLL_MS,
  runEgressSweepPass,
  shouldRunEgressSweep,
  startEgressSweep,
  stopEgressSweep,
} from './egress-sweep-watch';

interface SweepResultShape {
  inspected: number;
  stopped: string[];
  skipped: number;
  errors: string[];
}

/** A pass that found nothing worth saying anything about. */
function quiet(): SweepResultShape {
  return { inspected: 3, stopped: [], skipped: 3, errors: [] };
}

beforeEach(() => {
  sweepOrphanedEgress.mockReset().mockResolvedValue(quiet());
  stopEgressSweep();
});

afterEach(() => {
  stopEgressSweep();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('shouldRunEgressSweep', () => {
  it('runs on the deployed service', () => {
    expect(shouldRunEgressSweep({ NODE_ENV: 'production' })).toBe(true);
  });

  it('stays out of a local checkout by default', () => {
    // A checkout points at the shared instance, so an ungated sweep would stop
    // an egress belonging to somebody's real sitting.
    expect(shouldRunEgressSweep({ NODE_ENV: 'development' })).toBe(false);
    expect(shouldRunEgressSweep({})).toBe(false);
  });

  it('can be turned on deliberately, for a staging box', () => {
    expect(shouldRunEgressSweep({ NODE_ENV: 'development', EGRESS_SWEEP: '1' })).toBe(true);
  });

  it('can be turned off deliberately, as an escape hatch', () => {
    expect(shouldRunEgressSweep({ NODE_ENV: 'production', EGRESS_SWEEP: '0' })).toBe(false);
  });
});

describe('runEgressSweepPass', () => {
  it('calls the existing sweep and returns its result', async () => {
    const result = quiet();
    sweepOrphanedEgress.mockResolvedValue(result);

    await expect(runEgressSweepPass()).resolves.toEqual(result);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(1);
  });

  it('runs one pass at a time when a tick outlasts the interval', async () => {
    let release!: (value: SweepResultShape) => void;
    sweepOrphanedEgress.mockReturnValue(
      new Promise<SweepResultShape>(resolve => {
        release = resolve;
      }),
    );

    const inFlight = runEgressSweepPass();
    await expect(runEgressSweepPass()).resolves.toBeNull();
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(1);

    release(quiet());
    await inFlight;

    // And the guard lifts once the slow pass is done.
    sweepOrphanedEgress.mockResolvedValue(quiet());
    await runEgressSweepPass();
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(2);
  });

  it('resolves rather than throwing when the sweep fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    sweepOrphanedEgress.mockRejectedValue(new Error('livekit unreachable'));

    const result = await runEgressSweepPass();

    expect(result).not.toBeNull();
    expect(result?.stopped).toEqual([]);
    expect(result?.errors.join(' ')).toContain('livekit unreachable');
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('releases the in-flight flag after a failed pass', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sweepOrphanedEgress.mockRejectedValueOnce(new Error('livekit unreachable'));
    await runEgressSweepPass();

    sweepOrphanedEgress.mockResolvedValue(quiet());
    await expect(runEgressSweepPass()).resolves.toEqual(quiet());
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(2);
  });

  it('says nothing when a pass stopped no egress and hit no error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await runEgressSweepPass();

    // 288 ticks a day that each say "swept 0" is a log nobody reads.
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('reports a pass that stopped an egress', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sweepOrphanedEgress.mockResolvedValue({
      inspected: 2,
      stopped: ['EG_abc'],
      skipped: 1,
      errors: [],
    });

    await runEgressSweepPass();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('EG_abc');
  });

  it('says so when a pass has been stuck for longer than two intervals', async () => {
    // The skipped tick is the only place a wedged watcher is observable: the
    // boot line still reads "started" and every later tick returns null in
    // silence. `stopDebateEgress` has no request timeout (a spec non-goal this
    // round), so this is reachable today.
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sweepOrphanedEgress.mockReturnValue(new Promise(() => {}));
    const t0 = Date.now();

    void runEgressSweepPass();

    // A pass that is merely slow is not news.
    vi.setSystemTime(t0 + EGRESS_SWEEP_POLL_MS * 2);
    await expect(runEgressSweepPass()).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();

    vi.setSystemTime(t0 + EGRESS_SWEEP_POLL_MS * 2 + 1);
    await expect(runEgressSweepPass()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('still running');

    // And it does not then say it 288 times a day.
    vi.setSystemTime(t0 + EGRESS_SWEEP_POLL_MS * 3);
    await runEgressSweepPass();
    expect(warn).toHaveBeenCalledTimes(1);

    // An hour on, still stuck, it says so again rather than going quiet for good.
    vi.setSystemTime(t0 + EGRESS_SWEEP_POLL_MS * 2 + 1 + 60 * 60_000);
    await runEgressSweepPass();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('starts a fresh stall clock for each pass', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t0 = Date.now();

    // A pass that stalled, said so, and then finished.
    let release!: () => void;
    sweepOrphanedEgress.mockReturnValueOnce(
      new Promise<SweepResultShape>(resolve => {
        release = () => resolve(quiet());
      }),
    );
    const stalled = runEgressSweepPass();
    vi.setSystemTime(t0 + EGRESS_SWEEP_POLL_MS * 2 + 1);
    await runEgressSweepPass();
    expect(warn).toHaveBeenCalledTimes(1);
    release();
    await stalled;

    // The next pass is timed from its own start, so it does not inherit the
    // stall and announce one on its first skipped tick.
    sweepOrphanedEgress.mockReturnValue(new Promise(() => {}));
    void runEgressSweepPass();
    await expect(runEgressSweepPass()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('reports a pass that hit errors', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    sweepOrphanedEgress.mockResolvedValue({
      inspected: 1,
      stopped: [],
      skipped: 0,
      errors: ['EG_xyz: stop failed'],
    });

    await runEgressSweepPass();

    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain('EG_xyz');
  });
});

describe('startEgressSweep', () => {
  it('arms one timer however many times it is called', async () => {
    vi.useFakeTimers();
    const armed = vi.spyOn(globalThis, 'setInterval');

    startEgressSweep();
    startEgressSweep();
    startEgressSweep();

    expect(armed).toHaveBeenCalledTimes(1);

    // And a double-arm would have doubled the poll rate.
    await vi.advanceTimersByTimeAsync(EGRESS_SWEEP_POLL_MS);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(1);
  });

  it('does not sweep at boot, only once the first interval has elapsed', async () => {
    vi.useFakeTimers();

    startEgressSweep();
    expect(sweepOrphanedEgress).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(EGRESS_SWEEP_POLL_MS - 1);
    expect(sweepOrphanedEgress).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(1);
  });

  it('sweeps once per interval', async () => {
    vi.useFakeTimers();
    startEgressSweep();

    await vi.advanceTimersByTimeAsync(EGRESS_SWEEP_POLL_MS);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(EGRESS_SWEEP_POLL_MS);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(2);
  });

  it('does not hold the process open', () => {
    vi.useFakeTimers();
    const armed = vi.spyOn(globalThis, 'setInterval');

    startEgressSweep();

    const handle = armed.mock.results[0]?.value as { hasRef(): boolean };
    expect(handle.hasRef()).toBe(false);
  });

  it('stops cleanly, and a stopped watcher never fires again', async () => {
    vi.useFakeTimers();
    startEgressSweep();

    await vi.advanceTimersByTimeAsync(EGRESS_SWEEP_POLL_MS);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(1);

    stopEgressSweep();
    await vi.advanceTimersByTimeAsync(EGRESS_SWEEP_POLL_MS * 4);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(1);

    // Stopped is not broken: it arms again.
    startEgressSweep();
    await vi.advanceTimersByTimeAsync(EGRESS_SWEEP_POLL_MS);
    expect(sweepOrphanedEgress).toHaveBeenCalledTimes(2);
  });
});
