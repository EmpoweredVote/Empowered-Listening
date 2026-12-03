import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const verifyToken = vi.fn();
const startPrep = vi.fn();
const endPrep = vi.fn();
const schedulePrepForceEnd = vi.fn();
const cancelPrepForceEnd = vi.fn();
const notifyDebateChanged = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));
vi.mock('@/lib/auth/jwks', () => ({ verifyToken: (t: unknown) => verifyToken(t) }));
vi.mock('@/lib/debate/transitions', () => ({
  startPrep: (a: unknown) => startPrep(a),
  endPrep: (a: unknown) => endPrep(a),
}));
vi.mock('@/lib/debate/expiry-registry', () => ({
  schedulePrepForceEnd: (...a: unknown[]) => schedulePrepForceEnd(...a),
  cancelPrepForceEnd: (...a: unknown[]) => cancelPrepForceEnd(...a),
}));
vi.mock('@/lib/debate/notify', () => ({
  notifyDebateChanged: (...a: unknown[]) => notifyDebateChanged(...a),
}));

import { POST } from './route';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const NEXT_SEG = '11111111-1111-4111-8111-111111111111';
const AFF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MOD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const U_AFF = 'user-aff';
const U_NEG = 'user-neg';
const U_MOD = 'user-mod';

const speakers = [
  { id: AFF, user_id: U_AFF, role: 'affirmative' },
  { id: NEG, user_id: U_NEG, role: 'negative' },
  { id: MOD, user_id: U_MOD, role: 'moderator' },
];
// The next upcoming segment is the cross-examination by the negative, so the
// negative seat owns the prep before it.
const segments = [
  { id: 'done', segment_type: 'affirmative_constructive', sequence_order: 1, status: 'completed', prep_started_at: null },
  { id: NEXT_SEG, segment_type: 'cross_examination_by_neg', sequence_order: 2, status: 'upcoming', prep_started_at: null },
];
const prepRunning = [segments[0], { ...segments[1], prep_started_at: '2026-12-03T00:00:00Z' }];

function seed(opts: { between?: string; segs?: unknown[] } = {}) {
  query.mockImplementation(async (sql: string) => {
    if (/FROM listening\.debates/.test(sql)) return { rows: [{ between_segments: opts.between ?? 'prep' }] };
    if (/FROM listening\.debate_segments/.test(sql)) return { rows: opts.segs ?? segments };
    if (/FROM listening\.debate_speakers/.test(sql)) return { rows: speakers };
    throw new Error('unexpected query: ' + sql);
  });
}

function call(action: 'start' | 'end') {
  const req = new Request('http://x/api', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  return POST(req as never, { params: Promise.resolve({ debateId: DEBATE }) });
}

beforeEach(() => {
  query.mockReset();
  verifyToken.mockReset().mockResolvedValue({ userId: U_NEG });
  startPrep.mockReset().mockResolvedValue({ id: NEXT_SEG });
  endPrep.mockReset().mockResolvedValue({ id: NEXT_SEG });
  schedulePrepForceEnd.mockReset();
  cancelPrepForceEnd.mockReset();
  notifyDebateChanged.mockReset();
  seed();
});

describe('POST /api/debates/[debateId]/prep', () => {
  it('start: the owner starts prep on the next segment, the timer is armed and clients are told', async () => {
    const res = await call('start');
    expect(res.status).toBe(200);
    expect(startPrep).toHaveBeenCalledWith({ debateId: DEBATE, segmentId: NEXT_SEG, speakerId: NEG, callerUserId: U_NEG });
    expect(schedulePrepForceEnd).toHaveBeenCalledWith(DEBATE, NEXT_SEG);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'prep-start');
  });

  it('start: still succeeds and notifies when arming the force-end throws', async () => {
    schedulePrepForceEnd.mockRejectedValue(new Error('db read failed'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call('start');
    expect(res.status).toBe(200);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'prep-start');
    err.mockRestore();
  });

  it('start: the moderator may grant it, and the seat named is still the owner', async () => {
    verifyToken.mockResolvedValue({ userId: U_MOD });
    const res = await call('start');
    expect(res.status).toBe(200);
    expect(startPrep).toHaveBeenCalledWith(expect.objectContaining({ speakerId: NEG, callerUserId: U_MOD }));
  });

  it('POST start refuses when the debate setting is not prep', async () => {
    seed({ between: 'moderator' });
    const res = await call('start');
    expect(res.status).toBe(409);
    expect(startPrep).not.toHaveBeenCalled();
  });

  it('POST start refuses a caller who is neither the moderator nor the owner', async () => {
    verifyToken.mockResolvedValue({ userId: U_AFF });
    const res = await call('start');
    expect(res.status).toBe(403);
    expect(startPrep).not.toHaveBeenCalled();
  });

  it('start: 409 while a segment is running, because there is no window', async () => {
    seed({ segs: [{ ...segments[1], status: 'active' }] });
    const res = await call('start');
    expect(res.status).toBe(409);
    expect(startPrep).not.toHaveBeenCalled();
  });

  it('end: ends the running prep, cancels the timer and notifies', async () => {
    seed({ segs: prepRunning });
    const res = await call('end');
    expect(res.status).toBe(200);
    expect(endPrep).toHaveBeenCalledWith({ debateId: DEBATE, segmentId: NEXT_SEG, callerUserId: U_NEG });
    expect(cancelPrepForceEnd).toHaveBeenCalledWith(NEXT_SEG);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'prep-end');
  });

  it('end: 409 when no prep is running', async () => {
    const res = await call('end');
    expect(res.status).toBe(409);
    expect(endPrep).not.toHaveBeenCalled();
  });

  it('end: still ends a prep when the setting was changed mid-prep', async () => {
    seed({ between: 'none', segs: prepRunning });
    const res = await call('end');
    expect(res.status).toBe(200);
    expect(endPrep).toHaveBeenCalled();
  });

  it('maps the SQL authorisation refusal to 403 and arms nothing', async () => {
    startPrep.mockRejectedValue(new Error('Not authorized: caller is not the moderator or the prep owner'));
    const res = await call('start');
    expect(res.status).toBe(403);
    expect(schedulePrepForceEnd).not.toHaveBeenCalled();
  });

  it('401 without a token', async () => {
    const req = new Request('http://x/api', { method: 'POST', body: '{}' });
    const res = await POST(req as never, { params: Promise.resolve({ debateId: DEBATE }) });
    expect(res.status).toBe(401);
  });
});
