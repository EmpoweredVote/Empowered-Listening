import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The Mux client is built once and cached, so its constructor options are the
 * only place its request budget can be set.
 */

const muxCtorArgs: unknown[][] = [];
const complete = vi.fn();

vi.mock('@mux/mux-node', () => ({
  default: class {
    video = { liveStreams: { complete: (...a: unknown[]) => complete(...a) } };
    constructor(...args: unknown[]) {
      muxCtorArgs.push(args);
    }
  },
}));

vi.mock('@/lib/env', () => ({
  env: { MUX_TOKEN_ID: 'test-id', MUX_TOKEN_SECRET: 'test-secret' },
}));

beforeEach(() => {
  muxCtorArgs.length = 0;
  complete.mockReset().mockResolvedValue(undefined);
  vi.resetModules();
});

describe('the Mux client', () => {
  it('is built with a request timeout and a bounded retry count', async () => {
    const { MUX_REQUEST_TIMEOUT_MS, MUX_MAX_RETRIES } = await import('./client-options');
    const { completeMuxLiveStream } = await import('./client');

    await completeMuxLiveStream('stream_1');

    expect(muxCtorArgs).toHaveLength(1);
    expect(muxCtorArgs[0][0]).toMatchObject({
      timeout: MUX_REQUEST_TIMEOUT_MS,
      maxRetries: MUX_MAX_RETRIES,
    });
  });

  it('bounds the worst case well under the default three minutes', async () => {
    const { MUX_REQUEST_TIMEOUT_MS, MUX_MAX_RETRIES } = await import('./client-options');

    // Mux retries a timed-out request, so the wait is the timeout times the
    // number of attempts. The SDK's own defaults are 60s and 2 retries.
    const worstCaseMs = MUX_REQUEST_TIMEOUT_MS * (MUX_MAX_RETRIES + 1);
    expect(worstCaseMs).toBeLessThan(60_000 * 3);
    expect(worstCaseMs).toBeLessThanOrEqual(30_000);
  });
});
