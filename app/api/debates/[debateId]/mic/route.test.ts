import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const verifyToken = vi.fn();
const setMicPermission = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));
vi.mock('@/lib/auth/jwks', () => ({ verifyToken: (t: unknown) => verifyToken(t) }));
vi.mock('@/lib/livekit/room-service', () => ({
  setMicPermission: (...a: unknown[]) => setMicPermission(...a),
}));

import { PATCH } from './route';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const SEAT = '11111111-1111-4111-8111-111111111111';
const MOD = 'user-mod';
const ROOM = 'ld-room';
const IDENTITY = 'debate:neg:1';

/**
 * The route asks ONE question — every condition is in the statement, because
 * `getPool()` bypasses RLS and a gate anywhere else is not a gate. A row
 * means all of them passed; no row means at least one did not, and the route
 * is never told which.
 */
function allow() {
  query.mockResolvedValue({ rows: [{ livekit_identity: IDENTITY, livekit_room_name: ROOM }] });
}
function refuse() {
  query.mockResolvedValue({ rows: [] });
}

function call(body: unknown, auth = 'Bearer t') {
  const req = new Request('http://x/api', {
    method: 'PATCH',
    headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return PATCH(req as never, { params: Promise.resolve({ debateId: DEBATE }) });
}

beforeEach(() => {
  for (const m of [query, verifyToken, setMicPermission]) m.mockReset();
  verifyToken.mockResolvedValue({ userId: MOD });
  setMicPermission.mockResolvedValue(undefined);
});

describe('PATCH /api/debates/[debateId]/mic', () => {
  it('turns one seat’s microphone on, and touches no other', async () => {
    allow();
    const res = await call({ speakerId: SEAT, canPublish: true });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ speakerId: SEAT, canPublish: true });
    expect(setMicPermission).toHaveBeenCalledTimes(1);
    expect(setMicPermission).toHaveBeenCalledWith(ROOM, IDENTITY, true);
  });

  it('turns one off again', async () => {
    allow();
    await call({ speakerId: SEAT, canPublish: false });
    expect(setMicPermission).toHaveBeenCalledWith(ROOM, IDENTITY, false);
  });

  /**
   * 🔴 Every condition in one statement. The test asserts the SQL carries
   * them, because a condition that quietly moved into JavaScript would still
   * pass every behavioural test above while no longer being a gate: the pool
   * connects as `postgres` and never consults a policy.
   */
  it('asks the database for all four conditions at once', async () => {
    allow();
    await call({ speakerId: SEAT, canPublish: true });

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    // the target is a debating seat on THIS debate
    expect(sql).toMatch(/ds\.id = \$1/);
    expect(sql).toMatch(/ds\.debate_id = \$2/);
    expect(sql).toMatch(/ds\.role IN \('affirmative', 'negative'\)/);
    // the caller holds the moderator SEAT here — not merely the role
    expect(sql).toMatch(/m\.role = 'moderator'/);
    expect(sql).toMatch(/m\.user_id = \$3/);
    // and a segment of this debate is paused
    expect(sql).toMatch(/s\.status = 'paused'/);
    expect(params).toEqual([SEAT, DEBATE, MOD]);
  });

  /**
   * One message for every way of being refused: a caller who holds no
   * moderator seat here, a seat id from another sitting, a debate whose clock
   * is still running. The schedule route answers "not yours", "no such
   * debate" and "already started" identically for the same reason — a refusal
   * that distinguishes them confirms what exists.
   */
  it('refuses with one message and changes nothing', async () => {
    refuse();
    const res = await call({ speakerId: SEAT, canPublish: true });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('That microphone cannot be changed right now');
    expect(setMicPermission).not.toHaveBeenCalled();
  });

  it('wants a token', async () => {
    const res = await call({ speakerId: SEAT, canPublish: true }, '');
    expect(res.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it('wants a valid one', async () => {
    verifyToken.mockRejectedValue(new Error('nope'));
    const res = await call({ speakerId: SEAT, canPublish: true });
    expect(res.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it('wants a seat id and a boolean', async () => {
    expect((await call({ speakerId: 'not-a-uuid', canPublish: true })).status).toBe(400);
    expect((await call({ speakerId: SEAT })).status).toBe(400);
    expect((await call({ speakerId: SEAT, canPublish: 'yes' })).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  /**
   * Nothing downstream depends on this call, unlike a segment transition —
   * so there is nothing to protect by swallowing the failure, and a control
   * that silently does nothing is a failure this app has already shipped.
   */
  it('says so when LiveKit refuses', async () => {
    allow();
    setMicPermission.mockRejectedValue(new Error('livekit down'));
    const res = await call({ speakerId: SEAT, canPublish: true });
    expect(res.status).toBe(502);
  });
});
