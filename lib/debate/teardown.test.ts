import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const query = vi.fn();
const stopDebateEgress = vi.fn();
const completeMuxLiveStream = vi.fn();


vi.mock('@/lib/db/pool', () => ({
  pool: { query: (...args: unknown[]) => query(...args) },
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
}));
vi.mock('@/lib/transcription/registry', () => ({ activeWorkers: new Map() }));
vi.mock('@/lib/livekit/egress-service', () => ({
  stopDebateEgress: (id: string) => stopDebateEgress(id),
}));
vi.mock('@/lib/mux/client', () => ({
  completeMuxLiveStream: (id: string) => completeMuxLiveStream(id),
}));

import { activeWorkers } from '@/lib/transcription/registry';
import type { TranscriptionWorker } from '@/lib/transcription/worker';
import { teardownDebateMedia, WORKER_STOP_TIMEOUT_MS } from './teardown';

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

  it('bounds the whole teardown well inside the client\'s patience', async () => {
    // The client gives up at END_DEBATE_TIMEOUT_MS; the server must finish
    // first or the moderator is told "not confirmed" about a debate that did
    // in fact end.
    const { LIVEKIT_REQUEST_TIMEOUT_SECONDS } = await import('@/lib/livekit/client-options');
    const { MUX_REQUEST_TIMEOUT_MS, MUX_MAX_RETRIES } = await import('@/lib/mux/client-options');
    const { END_DEBATE_TIMEOUT_MS } = await import('./end-debate-state');

    const worstCaseMs =
      LIVEKIT_REQUEST_TIMEOUT_SECONDS * 1000 +
      MUX_REQUEST_TIMEOUT_MS * (MUX_MAX_RETRIES + 1) +
      WORKER_STOP_TIMEOUT_MS;

    expect(worstCaseMs).toBeLessThan(END_DEBATE_TIMEOUT_MS);
  });
});
