import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * POST /still-here — the room answering the idle countdown.
 *
 * The participant check lives in the SQL (the pool bypasses RLS), so a test
 * that only mocked `rows: [{id}]` would pass whatever the SQL said. Instead
 * `query` is a small fake of Postgres for the two statements the route issues:
 * it holds debates and seat rows, and evaluates the statement's own EXISTS
 * against them (same debate, user_id equal to the caller, NULL never equal). Delete the EXISTS from the
 * UPDATE and the fake clears the warning for a stranger, so the refusal tests
 * go red.
 */

const notifyDebateChanged = vi.fn();
const verifyToken = vi.fn();
vi.mock('@/lib/auth/jwks', () => ({ verifyToken: (t: string) => verifyToken(t) }));
vi.mock('@/lib/debate/notify', () => ({
  notifyDebateChanged: (...a: unknown[]) => notifyDebateChanged(...a),
}));

interface Seat { debate_id: string; user_id: string | null; role: string }
interface FakeDebate { id: string; status: string; idle_warning_expires_at: string | null }
let debates: FakeDebate[] = [];
let seats: Seat[] = [];
const statements: string[] = [];

/**
 * Evaluate the EXISTS over debate_speakers against the seat rows. The seat
 * condition is lifted out of the statement, so what the SQL says is what is
 * applied: translated to JS with SQL's rules for NULL (`=` against NULL is
 * unknown, so no match; IS NOT DISTINCT FROM and IS NULL see NULL). A statement
 * with no EXISTS at all has no participant gate, so it matches for anyone.
 */
function participant(sql: string, debateId: string, caller: unknown): boolean {
  const flat = sql.replace(/\s+/g, ' ');
  const m =
    /EXISTS \(SELECT 1 FROM listening\.debate_speakers s WHERE s\.debate_id = d\.id AND (.*?)\)(?: AS|\s*RETURNING|\s*$)/i.exec(flat);
  if (!m) return true;
  const cond = m[1]
    .replace(/s\.user_id IS NOT DISTINCT FROM \$2/gi, 'notDistinct(seat.user_id, caller)')
    .replace(/s\.user_id IS NULL/gi, '(seat.user_id === null)')
    .replace(/s\.user_id = \$2/gi, 'eq(seat.user_id, caller)')
    .replace(/\bAND\b/gi, '&&')
    .replace(/\bOR\b/gi, '||');
  const eq = (x: unknown, y: unknown) => x !== null && y != null && x === y;
  const notDistinct = (x: unknown, y: unknown) => (x ?? null) === (y ?? null);
  const test = new Function('seat', 'caller', 'eq', 'notDistinct', `return Boolean(${cond});`);
  return seats.some(
    seat => seat.debate_id === debateId && test(seat, caller, eq, notDistinct),
  );
}

const query = vi.fn(async (sql: string, params: unknown[]) => {
  statements.push(sql);
  const [debateId, caller] = params as [string, unknown];
  const d = debates.find(x => x.id === debateId);
  if (/^s*UPDATE/i.test(sql)) {
    if (!d || d.status !== 'live' || d.idle_warning_expires_at === null) return { rows: [], rowCount: 0 };
    if (!participant(sql, d.id, caller)) return { rows: [], rowCount: 0 };
    d.idle_warning_expires_at = null;
    return { rows: [{ id: d.id }], rowCount: 1 };
  }
  if (!d) return { rows: [], rowCount: 0 };
  return { rows: [{ status: d.status, is_participant: participant(sql, d.id, caller) }], rowCount: 1 };
});
vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query: (s: string, p: unknown[]) => query(s, p) }) }));

const { POST } = await import('./route');

const DEBATE_ID = '80110ad3-e2c5-46f5-aff9-fea260109c86';
const SPEAKER = '4e6dde8f-2bd0-4054-824f-4164744165ea';
const MODERATOR = '1e259fe0-5f74-4f57-bf5e-db10083b27df';
const STRANGER = '9a7c1f52-3d0e-4b8a-8c11-2f6d5e4a7b90';
const OTHER_DEBATE = '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';

function ctx(id = DEBATE_ID) {
  return { params: Promise.resolve({ debateId: id }) };
}
function request(auth: string | null = 'Bearer token') {
  return new Request(`https://example.test/api/debates/${DEBATE_ID}/still-here`, {
    method: 'POST',
    headers: auth ? { authorization: auth } : {},
  }) as unknown as Parameters<typeof POST>[0];
}
function warning(): string | null {
  return debates[0].idle_warning_expires_at;
}

beforeEach(() => {
  vi.clearAllMocks();
  statements.length = 0;
  verifyToken.mockResolvedValue({ userId: SPEAKER });
  debates = [{ id: DEBATE_ID, status: 'live', idle_warning_expires_at: '2026-12-04T12:00:00Z' }];
  seats = [
    { debate_id: DEBATE_ID, user_id: SPEAKER, role: 'affirmative' },
    { debate_id: DEBATE_ID, user_id: MODERATOR, role: 'moderator' },
    { debate_id: DEBATE_ID, user_id: null, role: 'negative' }, // unclaimed
    { debate_id: OTHER_DEBATE, user_id: STRANGER, role: 'affirmative' }, // seated elsewhere
  ];
});

describe('POST /still-here', () => {
  it('clears a standing warning for a speaker in this debate', async () => {
    const res = await POST(request(), ctx());
    expect(res.status).toBe(204);
    expect(warning()).toBeNull();
  });

  it('clears a standing warning for the moderator', async () => {
    verifyToken.mockResolvedValue({ userId: MODERATOR });
    const res = await POST(request(), ctx());
    expect(res.status).toBe(204);
    expect(warning()).toBeNull();
  });

  it('refuses somebody who is not in this debate', async () => {
    verifyToken.mockResolvedValue({ userId: STRANGER });
    const res = await POST(request(), ctx());
    expect(res.status).toBe(403);
    expect(warning()).not.toBeNull();
    expect(notifyDebateChanged).not.toHaveBeenCalled();
  });

  it('refuses a caller matching a seat whose user_id is NULL', async () => {
    // The only seat here is unclaimed. A real caller with a valid id must not
    // be able to answer on the room's behalf: an unclaimed seat is nobody.
    seats = seats.filter(x => x.debate_id !== DEBATE_ID);
    seats.push({ debate_id: DEBATE_ID, user_id: null, role: 'negative' });
    verifyToken.mockResolvedValue({ userId: STRANGER });
    const res = await POST(request(), ctx());
    expect(res.status).toBe(403);
    expect(warning()).not.toBeNull();
    expect(notifyDebateChanged).not.toHaveBeenCalled();
  });

  it('refuses an unverifiable token', async () => {
    verifyToken.mockRejectedValue(new Error('bad signature'));
    const res = await POST(request(), ctx());
    expect(res.status).toBe(401);
    expect(warning()).not.toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses a request with no bearer token', async () => {
    const res = await POST(request(null), ctx());
    expect(res.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it('answers 409 when the debate is live but nothing is warning', async () => {
    debates[0].idle_warning_expires_at = null;
    const res = await POST(request(), ctx());
    expect(res.status).toBe(409);
    expect(notifyDebateChanged).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown debate', async () => {
    const res = await POST(request(), ctx('00000000-0000-0000-0000-000000000000'));
    expect(res.status).toBe(404);
  });

  it('does not clear a warning on a debate that is no longer live', async () => {
    debates[0].status = 'cancelled';
    const res = await POST(request(), ctx());
    expect(res.status).toBe(409);
    expect(warning()).not.toBeNull();
  });

  it('nudges clients once it has cleared one', async () => {
    await POST(request(), ctx());
    expect(notifyDebateChanged).toHaveBeenCalledTimes(1);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE_ID, 'idle-answered');
  });
});
