import { describe, it, expect, vi, beforeEach } from 'vitest';

const muxCtorArgs: unknown[][] = [];
const complete = vi.fn();
const create = vi.fn();

vi.mock('@mux/mux-node', () => ({
  default: class {
    video = {
      liveStreams: {
        complete: (...a: unknown[]) => complete(...a),
        create: (...a: unknown[]) => create(...a),
      },
    };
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
  create.mockReset().mockResolvedValue({
    id: 's1',
    stream_key: 'k1',
    playback_ids: [{ id: 'p1' }],
  });
  vi.resetModules();
});

describe('completeMuxLiveStream', () => {
  it('is given its own request budget, not the client default', async () => {
    const { MUX_REQUEST_TIMEOUT_MS, MUX_MAX_RETRIES } = await import('./client-options');
    const { completeMuxLiveStream } = await import('./client');

    await completeMuxLiveStream('stream_1');

    expect(complete).toHaveBeenCalledWith('stream_1', {
      timeout: MUX_REQUEST_TIMEOUT_MS,
      maxRetries: MUX_MAX_RETRIES,
    });
  });

  it('bounds the worst case well under the SDK default of three minutes', async () => {
    const { MUX_REQUEST_TIMEOUT_MS, MUX_MAX_RETRIES, MUX_RETRY_BACKOFF_BUDGET_MS } =
      await import('./client-options');

    // Mux retries a timed-out request, so the wait is the timeout times the
    // attempts, plus its backoff between them.
    const worstCaseMs =
      MUX_REQUEST_TIMEOUT_MS * (MUX_MAX_RETRIES + 1) + MUX_RETRY_BACKOFF_BUDGET_MS;
    expect(worstCaseMs).toBeLessThan(60_000 * 3);
    expect(worstCaseMs).toBeLessThanOrEqual(30_000);
  });
});

describe('the Mux client itself', () => {
  it('keeps the SDK defaults, so starting a debate is unchanged', async () => {
    const { createMuxLiveStream } = await import('./client');

    await createMuxLiveStream();

    // Narrowing the client default would also narrow stream creation at
    // debate start, which is not what #158 is about. Scoped to the one call
    // that runs on the request that ends a debate.
    expect(muxCtorArgs).toHaveLength(1);
    const opts = muxCtorArgs[0][0] as Record<string, unknown>;
    expect(opts.timeout).toBeUndefined();
    expect(opts.maxRetries).toBeUndefined();
  });
});
