import { describe, it, expect, vi, beforeEach } from 'vitest';

const requireModeratorFromRequest = vi.fn();
const createDebate = vi.fn();
const listPublicDebates = vi.fn();

// Defined inside the factory: `vi.mock` is hoisted above every declaration in
// this file, so a class declared at the top level is not there yet when it
// runs.
vi.mock('@/lib/auth/require-moderator', () => ({
  requireModeratorFromRequest: (r: unknown) => requireModeratorFromRequest(r),
  ModeratorGateError: class extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock('@/lib/debate/create', () => ({ createDebate: (i: unknown) => createDebate(i) }));
vi.mock('@/lib/debate/public-list', () => ({ listPublicDebates: () => listPublicDebates() }));

import { POST } from './route';

const MOD = 'user-mod';

const VALID = {
  topic: 'Our city should add protected bike lanes downtown.',
  moderatorDisplayName: 'Mo',
  affirmativeName: 'Ada',
  negativeName: 'Nina',
};

function post(body: unknown) {
  const req = new Request('http://x/api/debates', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return POST(req as never);
}

beforeEach(() => {
  for (const m of [requireModeratorFromRequest, createDebate, listPublicDebates]) m.mockReset();
  requireModeratorFromRequest.mockResolvedValue(MOD);
  createDebate.mockResolvedValue({ debateId: 'd', roomName: 'r' });
});

describe('POST /api/debates and the side the moderator takes', () => {
  it('passes a chosen side through to the creation', async () => {
    const res = await post({ ...VALID, moderatorSide: 'affirmative' });

    expect(res.status).toBe(201);
    expect(createDebate).toHaveBeenCalledWith(
      expect.objectContaining({ moderatorUserId: MOD, moderatorSide: 'affirmative' }),
    );
  });

  it('leaves it undefined for an ordinary three-person debate', async () => {
    await post(VALID);
    expect(createDebate).toHaveBeenCalledWith(
      expect.objectContaining({ moderatorSide: undefined }),
    );
  });

  /**
   * 🔴 The schema is the guard that one person cannot take both sides: a
   * single enum has no shape that could ask for two, so `create.ts` carries no
   * check of its own that could drift away from one here.
   */
  it('refuses a side that is not one of the two', async () => {
    for (const side of ['moderator', 'both', 'panelist', '', 42, ['affirmative']]) {
      const res = await post({ ...VALID, moderatorSide: side });
      expect(res.status).toBe(400);
    }
    expect(createDebate).not.toHaveBeenCalled();
  });

  /** The side is the moderator's own; it is never taken from the request. */
  it('never lets the request name who the moderator is', async () => {
    await post({ ...VALID, moderatorSide: 'negative', moderatorUserId: 'somebody-else' });
    expect(createDebate).toHaveBeenCalledWith(
      expect.objectContaining({ moderatorUserId: MOD }),
    );
  });
});
