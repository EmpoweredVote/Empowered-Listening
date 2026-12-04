import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const query = vi.fn();
const stopDebateEgress = vi.fn();
const completeMuxLiveStream = vi.fn();


vi.mock('@/lib/db/pool', () => ({
  pool: { query: (...args: unknown[]) => query(...args) },
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
}));
vi.mock('@/lib/transcription/registry', () => ({ activeWorkers: new Map() }));
// The budget test reaches lib/supabase/broadcast, whose env schema is fail-fast.
vi.mock('@/lib/env', () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' },
}));
vi.mock('@/lib/livekit/egress-service', () => ({
  stopDebateEgress: (id: string) => stopDebateEgress(id),
}));
vi.mock('@/lib/mux/client', () => ({
  completeMuxLiveStream: (id: string) => completeMuxLiveStream(id),
}));

import { activeWorkers } from '@/lib/transcription/registry';
import type { TranscriptionWorker } from '@/lib/transcription/worker';
import { EGRESS_STOP_TIMEOUT_MS, teardownDebateMedia, WORKER_STOP_TIMEOUT_MS } from './teardown';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';

/** Teardown calls nothing on a worker but `stop()`, so that is all a stub needs. */
function stubWorker(stop: () => Promise<void>) {
  return { stop } as unknown as TranscriptionWorker;
}

/** The SELECT teardown opens with, answering with one debate that streamed. */
function debateWithMedia() {
  query.mockReset();
  query.mockResolvedValueOnce({
    rows: [{ livekit_egress_id: 'EG_abc', mux_stream_id: 'stream_1' }],
  });
  // The closing UPDATE.
  query.mockResolvedValue({ rows: [] });
}

beforeEach(() => {
  activeWorkers.clear();
  stopDebateEgress.mockReset().mockResolvedValue(undefined);
  completeMuxLiveStream.mockReset().mockResolvedValue(undefined);
  debateWithMedia();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('teardownDebateMedia', () => {
  it('gives up on a transcription worker that will not stop', async () => {
    vi.useFakeTimers();
    // `worker.stop()` awaits a Deepgram flush and a LiveKit disconnect, neither
    // of which is bounded. A debate must still end when one of them wedges.
    activeWorkers.set(DEBATE, stubWorker(() => new Promise<void>(() => {})));

    const pending = teardownDebateMedia(DEBATE);
    await vi.advanceTimersByTimeAsync(WORKER_STOP_TIMEOUT_MS + 1);
    const result = await pending;

    expect(result.workerStopped).toBe(false);
    expect(result.errors.join(' ')).toContain('timed out');
  });

  it('still clears the egress id when the worker timed out', async () => {
    vi.useFakeTimers();
    activeWorkers.set(DEBATE, stubWorker(() => new Promise<void>(() => {})));

    const pending = teardownDebateMedia(DEBATE);
    await vi.advanceTimersByTimeAsync(WORKER_STOP_TIMEOUT_MS + 1);
    await pending;

    // A stale id makes every later teardown fail against an egress that has
    // already ended, so the timeout must not skip the UPDATE.
    const updates = query.mock.calls.filter(c => String(c[0]).includes('UPDATE'));
    expect(updates).toHaveLength(1);
  });

  it('leaves the worker out of the registry when its stop timed out', async () => {
    vi.useFakeTimers();
    activeWorkers.set(DEBATE, stubWorker(() => new Promise<void>(() => {})));

    const pending = teardownDebateMedia(DEBATE);
    await vi.advanceTimersByTimeAsync(WORKER_STOP_TIMEOUT_MS + 1);
    await pending;

    // Already true before this change, and it is what makes abandoning the
    // wait safe: nothing can await the wedged worker a second time.
    expect(activeWorkers.has(DEBATE)).toBe(false);
  });

  it('does not wait out the timeout when the worker stops promptly', async () => {
    activeWorkers.set(DEBATE, stubWorker(() => Promise.resolve()));

    const result = await teardownDebateMedia(DEBATE);

    expect(result.workerStopped).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('gives up on a LiveKit egress stop that will not answer', async () => {
    vi.useFakeTimers();
    // The SDK's own requestTimeout is per *attempt*, and a LiveKit Cloud host
    // retries up to three times, so bounding the wall clock means bounding it
    // from out here.
    stopDebateEgress.mockReturnValue(new Promise<void>(() => {}));

    const pending = teardownDebateMedia(DEBATE);
    await vi.advanceTimersByTimeAsync(EGRESS_STOP_TIMEOUT_MS + 1);
    const result = await pending;

    expect(result.egressStopped).toBe(false);
    expect(result.errors.join(' ')).toContain('timed out');
  });

  it('still completes the Mux stream when the egress stop timed out', async () => {
    vi.useFakeTimers();
    // Each step is attempted independently — one hanging must not take the
    // others with it, which is the whole reason they are not one try/catch.
    stopDebateEgress.mockReturnValue(new Promise<void>(() => {}));

    const pending = teardownDebateMedia(DEBATE);
    await vi.advanceTimersByTimeAsync(EGRESS_STOP_TIMEOUT_MS + 1);
    const result = await pending;

    expect(completeMuxLiveStream).toHaveBeenCalledWith('stream_1');
    expect(result.muxCompleted).toBe(true);
  });

  it('bounds the whole teardown well inside the client\'s patience', async () => {
    // The client gives up at END_DEBATE_TIMEOUT_MS; the server must finish
    // first or the moderator is told "not confirmed" about a debate that did
    // in fact end.
    //
    // 🔴 Every term here is a bound *we* impose, never an SDK's own. A review
    // on 2026-12-04 caught this sum built out of SDK settings instead, and it
    // was wrong by 23 seconds: `requestTimeout` is per attempt, and LiveKit
    // Cloud retries three times. An SDK number belongs in this sum only where
    // nothing of ours wraps it.
    const { MUX_REQUEST_TIMEOUT_MS, MUX_MAX_RETRIES, MUX_RETRY_BACKOFF_BUDGET_MS } =
      await import('@/lib/mux/client-options');
    const { BROADCAST_TIMEOUT_MS } = await import('@/lib/supabase/broadcast');
    const { END_DEBATE_TIMEOUT_MS } = await import('./end-debate-state');

    const worstCaseMs =
      EGRESS_STOP_TIMEOUT_MS +
      MUX_REQUEST_TIMEOUT_MS * (MUX_MAX_RETRIES + 1) + MUX_RETRY_BACKOFF_BUDGET_MS +
      WORKER_STOP_TIMEOUT_MS +
      BROADCAST_TIMEOUT_MS;

    expect(worstCaseMs).toBeLessThan(END_DEBATE_TIMEOUT_MS);
    // And with room to spare, so a later step does not quietly eat the margin.
    expect(END_DEBATE_TIMEOUT_MS - worstCaseMs).toBeGreaterThanOrEqual(10_000);
  });
});
