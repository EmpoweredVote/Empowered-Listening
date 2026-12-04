import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const teardownDebateMedia = vi.fn();
const notifyDebateChanged = vi.fn();
const cancelPrepForceEnd = vi.fn();

// Wrapped in arrows, not passed by reference: a vi.mock factory is hoisted
// above these declarations, so anything it evaluates eagerly reads an
// uninitialised binding. Same shape as the segments route test.
vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
  pool: { query: (...args: unknown[]) => query(...args) },
}));
vi.mock('@/lib/debate/teardown', () => ({
  teardownDebateMedia: (id: string) => teardownDebateMedia(id),
}));
vi.mock('@/lib/debate/notify', () => ({
  notifyDebateChanged: (id: string, reason: string) => notifyDebateChanged(id, reason),
}));
vi.mock('@/lib/debate/expiry-registry', () => ({
  cancelPrepForceEnd: (s: string) => cancelPrepForceEnd(s),
}));

import { endDebate } from './end-debate';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const TEARDOWN = { egressStopped: false, muxCompleted: false, workerStopped: false, errors: [] };

/** The text of the Nth query this call issued. */
function sql(n: number): string {
  return String(query.mock.calls[n][0]);
}

beforeEach(() => {
  query.mockReset();
  teardownDebateMedia.mockReset().mockResolvedValue(TEARDOWN);
  cancelPrepForceEnd.mockReset();
  notifyDebateChanged.mockReset().mockResolvedValue(undefined);
});

describe('endDebate', () => {
  it('writes the outcome, closes any running segment, tears down, then notifies', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ status: 'cancelled' }] }) // UPDATE debates
      .mockResolvedValueOnce({ rows: [] }); // UPDATE debate_segments

    const result = await endDebate(DEBATE, 'cancelled');

    expect(result).toEqual({ status: 'cancelled', teardown: TEARDOWN });
    expect(sql(0)).toContain('UPDATE listening.debates');
    // Only a debate that has not already finished can be ended. The gate is in
    // the SQL because the service-role pool bypasses RLS.
    expect(sql(0)).toContain("status IN ('scheduled', 'live')");
    expect(sql(1)).toContain('listening.debate_segments');
    expect(teardownDebateMedia).toHaveBeenCalledWith(DEBATE);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'debate-end');

    // The segment must be closed before teardown runs, or a debate can read as
    // mid-segment while its media is already gone.
    expect(query.mock.invocationCallOrder[1]).toBeLessThan(
      teardownDebateMedia.mock.invocationCallOrder[0],
    );
  });

  it('clears any idle warning when the debate ends', async () => {
    query.mockResolvedValueOnce({ rows: [{ status: 'completed' }] }).mockResolvedValue({ rows: [] });

    await endDebate(DEBATE, 'completed');

    // A row left holding a deadline after it ended would render a countdown on
    // a finished debate for ever.
    expect(sql(0)).toContain('idle_warning_expires_at = NULL');
  });

  /**
   * 🔴 **Ending a debate stops clocks, and a path that stops a clock has to
   * charge through the function that owns the charge** (CLAUDE.md). This one
   * closed `active` and `paused` segments with a bare UPDATE, so the overrun a
   * speaker had already run up was forgiven and
   * `bonus_time_seconds + SUM(bonus_seconds_used) = 60` quietly stopped
   * holding for that debater.
   */
  it('charges the overrun of a segment it closes', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ status: 'completed' }] }) // UPDATE debates
      .mockResolvedValueOnce({ rows: [{ id: 'seg-3' }] }) // running segments
      .mockResolvedValueOnce({ rows: [] }) // charge + complete seg-3
      .mockResolvedValueOnce({ rows: [] }); // running preps

    await endDebate(DEBATE, 'completed');

    const charged = query.mock.calls.map((c) => String(c[0]));
    expect(charged.some((q) => /charge_segment_overrun/.test(q))).toBe(true);
  });

  /**
   * 🔴 The same rule for the other pool, and automatic prep is what makes it
   * routine: every gap from segment 2 onward now has a prep clock running, so
   * a debate ended between segments is a debate ended on a running prep. Left
   * uncharged, `prep_time_seconds + SUM(prep_pool_seconds_used) = 240` stops
   * holding, and `prep_started_at` stays set on a row nothing will ever clear.
   */
  it('charges a prep that was running when the debate ended', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ status: 'cancelled' }] })
      .mockResolvedValueOnce({ rows: [] }) // no running segment
      .mockResolvedValueOnce({ rows: [{ id: 'seg-4' }] }); // one running prep

    await endDebate(DEBATE, 'cancelled');

    const texts = query.mock.calls.map((c) => String(c[0]));
    expect(texts.some((q) => /charge_prep/.test(q))).toBe(true);
    expect(cancelPrepForceEnd).toHaveBeenCalledWith('seg-4');
  });

  it('cancels nothing and charges no prep when none was running', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ status: 'completed' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await endDebate(DEBATE, 'completed');

    expect(cancelPrepForceEnd).not.toHaveBeenCalled();
  });

  /**
   * The charge is bookkeeping; releasing the egress is the thing this function
   * exists for. A database that refuses the charge must not keep the Mux
   * stream open and the Deepgram worker subscribed.
   */
  it('still tears down when charging throws', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    query
      .mockResolvedValueOnce({ rows: [{ status: 'cancelled' }] })
      .mockRejectedValue(new Error('db down'));

    const result = await endDebate(DEBATE, 'cancelled');

    expect(teardownDebateMedia).toHaveBeenCalledWith(DEBATE);
    expect(result?.status).toBe('cancelled');
    err.mockRestore();
  });

  it('tears down even when the row had already ended, and reports "already ended"', async () => {
    // The state that leaked before: a debate holding a live egress while its
    // row says completed. Refusing to clean that up would make this useless
    // for the mess it exists to fix.
    query
      .mockResolvedValueOnce({ rows: [] }) // UPDATE matched nothing
      .mockResolvedValueOnce({ rowCount: 1 }); // but the debate exists

    const result = await endDebate(DEBATE, 'cancelled');

    expect(result).toEqual({ status: 'already ended', teardown: TEARDOWN });
    expect(teardownDebateMedia).toHaveBeenCalledWith(DEBATE);
  });

  it('returns null when no such debate exists', async () => {
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0 });

    await expect(endDebate(DEBATE, 'cancelled')).resolves.toBeNull();
    // Nothing to tear down, and nothing to say about a debate that is not there.
    expect(teardownDebateMedia).not.toHaveBeenCalled();
  });

  it('never reports a status the UPDATE did not write', async () => {
    // Artificial — the UPDATE writes the outcome it was given, so these agree
    // in practice. It pins the wiring: the reported status is read back from
    // the row, not echoed from the argument, so the caller is told what the
    // database holds.
    query
      .mockResolvedValueOnce({ rows: [{ status: 'completed' }] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await endDebate(DEBATE, 'cancelled');

    expect(result?.status).toBe('completed');
  });
});
