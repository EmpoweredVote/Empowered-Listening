import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * POST /token — claiming a seat, and the seat of a member who deleted their
 * account (ev-accounts D40, CA_0463).
 *
 * Deleting an account empties `debate_speakers.user_id`, which is also how a
 * seat nobody has claimed yet looks. Without the `account_deleted_at` marker,
 * anyone holding that seat's share link could claim a deleted member's seat in
 * a debate that has not finished, and speak under it. These tests hold the
 * refusal in both places it has to live: the read before the claim, and the
 * claim's own UPDATE (the marker can be set between the two statements).
 *
 * `query` is a small fake of Postgres for the two statements. Each predicate
 * of the UPDATE is applied only if the statement carries it, so deleting the
 * `account_deleted_at IS NULL` clause from the route reddens the race test.
 */

const verifyToken = vi.fn();
const mintToken = vi.fn();
vi.mock('@/lib/auth/jwks', () => ({ verifyToken: (t: string) => verifyToken(t) }));
vi.mock('@/lib/livekit/tokens', () => ({ mintToken: (a: unknown) => mintToken(a) }));
vi.mock('@/lib/env', () => ({ env: { LIVEKIT_URL: 'wss://livekit.test' } }));

// The tier check calls ev-accounts. Each test sets what that call answers.
const requireConnectedTier = vi.fn();
vi.mock('@/lib/auth/connected', async (orig) => {
  const real = await orig<typeof import('@/lib/auth/connected')>();
  return { ...real, requireConnectedTier: (t: string) => requireConnectedTier(t) };
});
import { TierError } from '@/lib/auth/connected';

const DEBATE = '0dd0dd00-dead-4ead-8ead-0dd0dd00dead';
const SEAT = '0dd0dd00-dead-4ead-8ead-0dd0dd005ea7';
const CALLER = '0dd0dd00-dead-4ead-8ead-0dd0dd00ca11';

interface Seat {
  id: string;
  debate_id: string;
  role: 'affirmative' | 'negative' | 'moderator';
  user_id: string | null;
  account_deleted_at: string | null;
  livekit_identity: string;
}
let seats: Seat[] = [];
let debateStatus = 'scheduled';
/** Runs after the SELECT returns, before the UPDATE: a deletion landing between them. */
let betweenStatements: (() => void) | null = null;
const statements: string[] = [];

const query = vi.fn(async (sql: string, params: unknown[]) => {
  statements.push(sql);
  const flat = sql.replace(/\s+/g, ' ');
  if (/^\s*SELECT/i.test(flat)) {
    const [speakerId, debateId] = params as [string, string];
    const rows = seats
      .filter(s => s.id === speakerId && s.debate_id === debateId)
      .map(s => {
        const row: Record<string, unknown> = {
          role: s.role,
          user_id: s.user_id,
          livekit_identity: s.livekit_identity,
          livekit_room_name: `ld-${s.debate_id}`,
          debate_status: debateStatus,
        };
        // Only what the statement asks for comes back, as from Postgres.
        if (/ds\.account_deleted_at/i.test(flat)) row.account_deleted_at = s.account_deleted_at;
        return row;
      });
    betweenStatements?.();
    betweenStatements = null;
    return { rows, rowCount: rows.length };
  }
  if (/^\s*UPDATE listening\.debate_speakers/i.test(flat)) {
    const [userId, speakerId] = params as [string, string];
    const hits = seats.filter(s =>
      s.id === speakerId &&
      (!/ds\.user_id IS NULL/i.test(flat) || s.user_id === null) &&
      (!/ds\.account_deleted_at IS NULL/i.test(flat) || s.account_deleted_at === null) &&
      (!/d\.status IN \('scheduled', 'live'\)/i.test(flat) || ['scheduled', 'live'].includes(debateStatus)),
    );
    for (const s of hits) s.user_id = userId;
    return { rows: [], rowCount: hits.length };
  }
  throw new Error(`unexpected statement: ${flat}`);
});

vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({ query: (sql: string, params: unknown[]) => query(sql, params) }),
}));

import { POST } from './route';

function call() {
  const req = new NextRequest(`http://localhost/api/debates/${DEBATE}/token`, {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify({ speakerId: SEAT }),
  });
  return POST(req, { params: Promise.resolve({ debateId: DEBATE }) });
}

function seat(over: Partial<Seat> = {}): Seat {
  return {
    id: SEAT,
    debate_id: DEBATE,
    role: 'affirmative',
    user_id: null,
    account_deleted_at: null,
    livekit_identity: `${DEBATE}:aff:${SEAT}`,
    ...over,
  };
}

beforeEach(() => {
  query.mockClear();
  mintToken.mockReset();
  mintToken.mockResolvedValue('livekit-jwt');
  verifyToken.mockReset();
  verifyToken.mockResolvedValue({ userId: CALLER });
  requireConnectedTier.mockReset();
  requireConnectedTier.mockResolvedValue({ tier: 'connected', account_standing: 'active' });
  statements.length = 0;
  debateStatus = 'scheduled';
  betweenStatements = null;
});

describe('POST /token — a deleted member’s seat', () => {
  it('control: an unclaimed seat is still claimed by the first person to present it', async () => {
    seats = [seat()];
    const res = await call();
    expect(res.status).toBe(200);
    expect(seats[0].user_id).toBe(CALLER);
    expect(mintToken).toHaveBeenCalledTimes(1);
  });

  it('refuses a seat whose member deleted their account, and claims nothing', async () => {
    seats = [seat({ account_deleted_at: '2026-12-04T20:00:00Z' })];
    const res = await call();
    expect(res.status).toBe(410);
    expect(seats[0].user_id).toBeNull();
    expect(mintToken).not.toHaveBeenCalled();
    expect(statements.some(s => /^\s*UPDATE/i.test(s))).toBe(false);
  });

  it('refuses a deleted moderator’s seat too: nobody inherits the moderator', async () => {
    seats = [seat({ role: 'moderator', account_deleted_at: '2026-12-04T20:00:00Z' })];
    const res = await call();
    expect(res.status).toBe(410);
    expect(seats[0].user_id).toBeNull();
    expect(mintToken).not.toHaveBeenCalled();
  });

  it('refuses when the deletion lands between the read and the claim', async () => {
    seats = [seat()];
    betweenStatements = () => { seats[0].account_deleted_at = '2026-12-04T20:00:00Z'; };
    const res = await call();
    expect(res.status).not.toBe(200);
    expect(seats[0].user_id).toBeNull();
    expect(mintToken).not.toHaveBeenCalled();
  });
});

/**
 * Debating needs a Connected account (decided 2026-12-16, #154). The check
 * runs when a debater seat is CLAIMED, not on every rejoin: a rejoin is a
 * reconnect mid-debate, and making it depend on ev-accounts answering would
 * let an accounts outage lock a speaker out of a debate already under way.
 */
describe('POST /token — a debater seat needs a Connected account', () => {
  const inform = () =>
    requireConnectedTier.mockRejectedValue(new TierError('Connected account required', 'INFORM_TIER'));

  it('refuses an inform-tier account claiming a speaking seat, and claims nothing', async () => {
    inform();
    seats = [seat()];
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('A Connected account is needed to debate');
    expect(seats[0].user_id).toBeNull();
    expect(mintToken).not.toHaveBeenCalled();
    expect(statements.some(s => /^\s*UPDATE/i.test(s))).toBe(false);
  });

  it('refuses the negative seat the same way', async () => {
    inform();
    seats = [seat({ role: 'negative' })];
    const res = await call();
    expect(res.status).toBe(403);
    expect(seats[0].user_id).toBeNull();
  });

  it('refuses an account whose standing is not active', async () => {
    requireConnectedTier.mockRejectedValue(new TierError('Account standing prevents this action', 'STANDING'));
    seats = [seat()];
    const res = await call();
    expect(res.status).toBe(403);
    expect(seats[0].user_id).toBeNull();
  });

  it('control: a Connected account claims the seat, and the check was asked', async () => {
    seats = [seat()];
    const res = await call();
    expect(res.status).toBe(200);
    expect(seats[0].user_id).toBe(CALLER);
    expect(requireConnectedTier).toHaveBeenCalledTimes(1);
  });

  it('does not re-check a seat the caller already holds: a rejoin survives an accounts outage', async () => {
    requireConnectedTier.mockRejectedValue(new Error('ev-accounts unreachable'));
    seats = [seat({ user_id: CALLER })];
    const res = await call();
    expect(res.status).toBe(200);
    expect(requireConnectedTier).not.toHaveBeenCalled();
  });

  it('does not tier-check the moderator seat: moderating is gated by the moderator role', async () => {
    inform();
    seats = [seat({ role: 'moderator' })];
    const res = await call();
    expect(res.status).toBe(200);
    expect(requireConnectedTier).not.toHaveBeenCalled();
  });
});
