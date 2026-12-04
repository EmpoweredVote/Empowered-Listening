import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  },
}));

import { BROADCAST_TIMEOUT_MS, sendBroadcast } from './broadcast';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ ok: true, text: async () => '' });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ONE = [{ topic: 't', event: 'e', payload: {} }];

describe('sendBroadcast', () => {
  it('gives the request a deadline', async () => {
    await sendBroadcast(ONE);

    // `/end` runs this after the teardown, on the same request. Unbounded, a
    // stalled Realtime endpoint leaves the moderator reading "Releasing the
    // video stream…" exactly as an unbounded teardown step would (#158).
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it('abandons a request that outlasts the deadline', async () => {
    vi.useFakeTimers();
    let captured: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      captured = init.signal as AbortSignal;
      return new Promise((_resolve, reject) => {
        captured!.addEventListener('abort', () => reject(new Error('aborted')));
      });
    });

    const pending = sendBroadcast(ONE);
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(BROADCAST_TIMEOUT_MS + 1);
    await assertion;

    expect(captured!.aborted).toBe(true);
  });

  it('does nothing at all for an empty batch', async () => {
    await sendBroadcast([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
