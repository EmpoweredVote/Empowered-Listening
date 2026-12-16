import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The server half of #154: a checklist write is allowed to a Connected-and-up
 * account, or to an inform-tier account holding a debater seat in this debate.
 * Standing is still enforced on both paths, and a moderator's seat is not a
 * debater's.
 */

const getAccountMe = vi.fn();
vi.mock('@/lib/auth/account', () => ({ getAccountMe: (t: string) => getAccountMe(t) }));

const { requireChecklistAccess } = await import('./checklist-access');
const { mapTierError } = await import('@/lib/auth/connected');

const query = vi.fn();
const pool = { query };

function account(tier: string, standing = 'active') {
  return { tier, account_standing: standing };
}

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue({ rows: [] });
});

describe('requireChecklistAccess (#154)', () => {
  it('lets a connected account through without consulting the seat', async () => {
    getAccountMe.mockResolvedValue(account('connected'));
    await expect(requireChecklistAccess(pool, 'tok', 'd1', 'u1')).resolves.toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('lets an inform-tier debater with a seat in this debate through', async () => {
    getAccountMe.mockResolvedValue(account('inform'));
    query.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    await expect(requireChecklistAccess(pool, 'tok', 'd1', 'u1')).resolves.toBeUndefined();

    const [sql, params] = query.mock.calls[0];
    expect(String(sql).replace(/\s+/g, ' ')).toContain(
      "FROM listening.debate_speakers WHERE debate_id = $1 AND user_id = $2 AND role IN ('affirmative', 'negative')",
    );
    expect(params).toEqual(['d1', 'u1']);
  });

  it('refuses an inform-tier account with no debater seat as the tier gate does', async () => {
    getAccountMe.mockResolvedValue(account('inform'));
    const err = await requireChecklistAccess(pool, 'tok', 'd1', 'u1').catch((e: unknown) => e);
    expect(mapTierError(err)).toEqual({ status: 403, body: { error: 'Connected account required' } });
  });

  it('still refuses a seated inform-tier debater whose account is not in good standing', async () => {
    getAccountMe.mockResolvedValue(account('inform', 'suspended'));
    query.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    const err = await requireChecklistAccess(pool, 'tok', 'd1', 'u1').catch((e: unknown) => e);
    expect(mapTierError(err)).toEqual({
      status: 403,
      body: { error: 'Account standing prevents this action' },
    });
  });

  it('does not waive standing for a connected account either', async () => {
    getAccountMe.mockResolvedValue(account('connected', 'restricted'));
    const err = await requireChecklistAccess(pool, 'tok', 'd1', 'u1').catch((e: unknown) => e);
    expect(mapTierError(err).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});
