import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/db/pool', () => ({
  pool: { query: vi.fn().mockResolvedValue({ rows: [] }) },
  getPool: () => ({ query: vi.fn().mockResolvedValue({ rows: [] }) }),
}));
vi.mock('@/lib/livekit/tokens', () => ({ mintToken: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: { DEEPGRAM_API_KEY: 'k' } }));

import {
  FLUSH_TIMEOUT_MS,
  ROOM_DISCONNECT_TIMEOUT_MS,
  TranscriptionWorker,
} from './worker';

/** `stop()` touches only these two, so this is all a unit test has to supply. */
function workerWith(connStop: () => Promise<void>, disconnect: () => Promise<void>) {
  const worker = new TranscriptionWorker('d1', 'ld-d1');
  Object.assign(worker, {
    room: { disconnect },
    connections: new Map([['track-1', { stop: connStop }]]),
  });
  return worker;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TranscriptionWorker.stop', () => {
  it('leaves the LiveKit room even when the transcript flush wedges', async () => {
    // 🔴 The flush is sequenced BEFORE the disconnect, so a wedged flush used
    // to mean the worker never left the room. Nothing backstops that: the
    // abandon watcher excludes the worker from its count by design, and the
    // egress sweep only sweeps egresses. It would sit there billing
    // participant-minutes and holding the room open for ever.
    const disconnect = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const worker = workerWith(() => new Promise<void>(() => {}), disconnect);

    const pending = worker.stop();
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS + 1);
    await pending;

    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('leaves the room even when the flush throws', async () => {
    const disconnect = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const worker = workerWith(() => Promise.reject(new Error('deepgram gone')), disconnect);

    await worker.stop();

    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('does not hang on a disconnect that never answers', async () => {
    const worker = workerWith(() => Promise.resolve(), () => new Promise<void>(() => {}));

    const pending = worker.stop();
    await vi.advanceTimersByTimeAsync(ROOM_DISCONNECT_TIMEOUT_MS + 1);

    await expect(pending).resolves.toBeUndefined();
  });

  it('waits for a flush that lands in time, so the closing words are kept', async () => {
    const flushed = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const disconnect = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const worker = workerWith(flushed, disconnect);

    await worker.stop();

    expect(flushed).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('fits inside the budget teardown allows it', async () => {
    const { WORKER_STOP_TIMEOUT_MS } = await import('@/lib/debate/teardown');
    expect(FLUSH_TIMEOUT_MS + ROOM_DISCONNECT_TIMEOUT_MS).toBeLessThanOrEqual(
      WORKER_STOP_TIMEOUT_MS,
    );
  });
});
