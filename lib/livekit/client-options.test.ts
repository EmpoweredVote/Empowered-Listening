import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Both LiveKit clients are built once and cached for the life of the process,
 * so the constructor arguments are the only place a request timeout can be
 * set — and the only place a reviewer can see that it was.
 */

const egressCtorArgs: unknown[][] = [];
const roomCtorArgs: unknown[][] = [];
const stopEgress = vi.fn();

vi.mock('livekit-server-sdk', async importOriginal => {
  const actual = await importOriginal<typeof import('livekit-server-sdk')>();
  return {
    ...actual,
    EgressClient: class {
      constructor(...args: unknown[]) {
        egressCtorArgs.push(args);
      }
      stopEgress = stopEgress;
    },
    RoomServiceClient: class {
      constructor(...args: unknown[]) {
        roomCtorArgs.push(args);
      }
    },
  };
});

vi.mock('@/lib/env', () => ({
  env: {
    LIVEKIT_URL: 'wss://test.livekit.cloud',
    LIVEKIT_API_KEY: 'test-key',
    LIVEKIT_API_SECRET: 'test-secret',
  },
}));

beforeEach(() => {
  egressCtorArgs.length = 0;
  roomCtorArgs.length = 0;
  stopEgress.mockReset().mockResolvedValue(undefined);
  vi.resetModules();
});

describe('LIVEKIT_REQUEST_TIMEOUT_SECONDS', () => {
  it('stays at or above the threshold that keeps region failover alive', async () => {
    const { LIVEKIT_REQUEST_TIMEOUT_SECONDS } = await import('./client-options');
    // Below MIN_FAILOVER_TIMEOUT_SECONDS the SDK stops failing over between
    // regions, which is what keeps a debate startable when one is unwell.
    // Shortening this is not the way to bound a call — see EGRESS_STOP_TIMEOUT_MS.
    expect(LIVEKIT_REQUEST_TIMEOUT_SECONDS).toBeGreaterThanOrEqual(5);
  });

});

describe('the egress client', () => {
  it('is built with a request timeout', async () => {
    const { LIVEKIT_REQUEST_TIMEOUT_SECONDS } = await import('./client-options');
    const { stopDebateEgress } = await import('./egress-service');

    await stopDebateEgress('EG_abc');

    expect(egressCtorArgs).toHaveLength(1);
    expect(egressCtorArgs[0][3]).toMatchObject({
      requestTimeout: LIVEKIT_REQUEST_TIMEOUT_SECONDS,
    });
  });
});

describe('the room service client', () => {
  it('is built with a request timeout', async () => {
    const { LIVEKIT_REQUEST_TIMEOUT_SECONDS } = await import('./client-options');
    const { getRoomService } = await import('./room-service');

    getRoomService();

    expect(roomCtorArgs).toHaveLength(1);
    expect(roomCtorArgs[0][3]).toMatchObject({
      requestTimeout: LIVEKIT_REQUEST_TIMEOUT_SECONDS,
    });
  });
});
