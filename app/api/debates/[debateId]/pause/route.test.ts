import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const verifyToken = vi.fn();
const pauseSegment = vi.fn();
const resumeSegment = vi.fn();
const applyPauseMicPermissions = vi.fn();
const scheduleSegmentExpiry = vi.fn();
const cancelSegmentExpiry = vi.fn();
const notifyDebateChanged = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));
vi.mock('@/lib/auth/jwks', () => ({ verifyToken: (t: unknown) => verifyToken(t) }));
vi.mock('@/lib/debate/transitions', () => ({
  pauseSegment: (a: unknown) => pauseSegment(a),
  resumeSegment: (a: unknown) => resumeSegment(a),
}));
vi.mock('@/lib/debate/mic-control', () => ({
  applyPauseMicPermissions: (...a: unknown[]) => applyPauseMicPermissions(...a),
}));
vi.mock('@/lib/debate/expiry-registry', () => ({
  scheduleSegmentExpiry: (...a: unknown[]) => scheduleSegmentExpiry(...a),
  cancelSegmentExpiry: (...a: unknown[]) => cancelSegmentExpiry(...a),
}));
vi.mock('@/lib/debate/notify', () => ({
  notifyDebateChanged: (...a: unknown[]) => notifyDebateChanged(...a),
}));

import { POST } from './route';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const SEG = '11111111-1111-4111-8111-111111111111';
const MOD = 'user-mod';

function seed(rows: { id: string; status: string }[]) {
  query.mockResolvedValue({ rows });
}

function call(action: string) {
  const req = new Request('http://x/api', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  return POST(req as never, { params: Promise.resolve({ debateId: DEBATE }) });
}

beforeEach(() => {
  for (const m of [query, verifyToken, pauseSegment, resumeSegment, applyPauseMicPermissions,
    scheduleSegmentExpiry, cancelSegmentExpiry, notifyDebateChanged]) m.mockReset();
  verifyToken.mockResolvedValue({ userId: MOD });
  pauseSegment.mockResolvedValue({ id: SEG, status: 'paused' });
  resumeSegment.mockResolvedValue({ id: SEG, status: 'active' });
  applyPauseMicPermissions.mockResolvedValue(undefined);
  scheduleSegmentExpiry.mockResolvedValue(undefined);
});

describe('POST /api/debates/[debateId]/pause', () => {
  it('pause: stops the clock, revokes the mics, cancels the expiry and tells clients', async () => {
    seed([{ id: SEG, status: 'active' }]);
    const res = await call('pause');
    expect(res.status).toBe(200);
    expect(pauseSegment).toHaveBeenCalledWith({ debateId: DEBATE, segmentId: SEG, moderatorUserId: MOD });
    expect(cancelSegmentExpiry).toHaveBeenCalledWith(SEG);
    expect(applyPauseMicPermissions).toHaveBeenCalledWith(DEBATE, SEG, true);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'segment-pause');
    expect(scheduleSegmentExpiry).not.toHaveBeenCalled();
  });

  /**
   * 🔴 Every path that changes a segment's end_time re-arms the timer. Resume
   * writes a fresh end_time; without this the segment never expires.
   */
  it('resume: re-arms the segment expiry against the restored end_time', async () => {
    seed([{ id: SEG, status: 'paused' }]);
    const res = await call('resume');
    expect(res.status).toBe(200);
    expect(resumeSegment).toHaveBeenCalledWith({ debateId: DEBATE, segmentId: SEG, moderatorUserId: MOD });
    expect(scheduleSegmentExpiry).toHaveBeenCalledWith(DEBATE, SEG);
    expect(applyPauseMicPermissions).toHaveBeenCalledWith(DEBATE, SEG, false);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'segment-resume');

    // Armed after the RPC wrote end_time, and the clients are told last.
    expect(resumeSegment.mock.invocationCallOrder[0])
      .toBeLessThan(scheduleSegmentExpiry.mock.invocationCallOrder[0]);
    expect(scheduleSegmentExpiry.mock.invocationCallOrder[0])
      .toBeLessThan(notifyDebateChanged.mock.invocationCallOrder[0]);
  });

  it('resume: the segment is running again even if restoring a mic fails, so the timer is armed first', async () => {
    seed([{ id: SEG, status: 'paused' }]);
    applyPauseMicPermissions.mockRejectedValue(new Error('livekit down'));
    const res = await call('resume');
    expect(res.status).toBe(500);
    expect(scheduleSegmentExpiry).toHaveBeenCalledWith(DEBATE, SEG);
  });

  /**
   * The database is the truth clients need. A LiveKit failure after the
   * transition must not leave every client rendering the old state.
   */
  it('pause: clients are still told when revoking a mic throws', async () => {
    seed([{ id: SEG, status: 'active' }]);
    applyPauseMicPermissions.mockRejectedValue(new Error('livekit down'));
    const res = await call('pause');
    expect(res.status).toBe(500);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'segment-pause');
  });

  it('resume: clients are still told when restoring a mic throws', async () => {
    seed([{ id: SEG, status: 'paused' }]);
    applyPauseMicPermissions.mockRejectedValue(new Error('livekit down'));
    const res = await call('resume');
    expect(res.status).toBe(500);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'segment-resume');
  });

  it('a pause with no running segment is a 409, not a call', async () => {
    seed([]);
    const res = await call('pause');
    expect(res.status).toBe(409);
    expect(pauseSegment).not.toHaveBeenCalled();
  });

  it('a resume with nothing paused is a 409, not a call', async () => {
    seed([]);
    const res = await call('resume');
    expect(res.status).toBe(409);
    expect(resumeSegment).not.toHaveBeenCalled();
  });

  it('the RPC refusing a non-moderator is a 403', async () => {
    seed([{ id: SEG, status: 'active' }]);
    pauseSegment.mockRejectedValue(new Error('Not authorized: caller is not the moderator'));
    const res = await call('pause');
    expect(res.status).toBe(403);
    expect(applyPauseMicPermissions).not.toHaveBeenCalled();
    expect(cancelSegmentExpiry).not.toHaveBeenCalled();
  });

  it('401 without a token, 400 for an unknown action', async () => {
    const noToken = await POST(
      new Request('http://x/api', { method: 'POST', body: '{}' }) as never,
      { params: Promise.resolve({ debateId: DEBATE }) },
    );
    expect(noToken.status).toBe(401);
    expect((await call('stop')).status).toBe(400);
  });
});
