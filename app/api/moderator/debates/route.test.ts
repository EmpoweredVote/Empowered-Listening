import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { listeningSchemaColumns } from '@/test/schema-columns';

const query = vi.fn();
const requireModeratorFromRequest = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));
vi.mock('@/lib/auth/require-moderator', () => {
  class ModeratorGateError extends Error {
    constructor(public readonly status: 401 | 403, message: string) {
      super(message);
      this.name = 'ModeratorGateError';
    }
  }
  return {
    ModeratorGateError,
    requireModeratorFromRequest: (req: NextRequest) => requireModeratorFromRequest(req),
  };
});

const { GET } = await import('./route');
const { ModeratorGateError } = await import('@/lib/auth/require-moderator');

const req = {} as NextRequest;
const USER = '4e6dde8f-2bd0-4054-824f-4164744165ea';

function seat(debate: string, role: string, extra: Record<string, unknown> = {}) {
  return {
    id: debate,
    topic: `Topic ${debate}`,
    status: 'scheduled',
    created_at: new Date('2026-12-01T10:00:00Z'),
    scheduled_start: new Date('2026-12-05T18:00:00Z'),
    speaker_id: `${debate}-${role}`,
    role,
    display_name: `${role} name`,
    claimed: false,
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/moderator/debates', () => {
  it('refuses anyone without the moderator role, without touching the database', async () => {
    requireModeratorFromRequest.mockRejectedValueOnce(new ModeratorGateError(403, 'Moderator role required'));
    const res = await GET(req);
    expect(res.status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });

  it('answers 401 when the token cannot be verified', async () => {
    requireModeratorFromRequest.mockRejectedValueOnce(new Error('bad signature'));
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it("lists only the caller's own debates, filtered by created_by and capped", async () => {
    requireModeratorFromRequest.mockResolvedValueOnce(USER);
    query.mockResolvedValueOnce({ rows: [] });
    await GET(req);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual([USER]);
    expect(sql).toMatch(/WHERE created_by = \$1/);
    expect(sql).toMatch(/LIMIT \d+/);
  });

  it('folds one row per seat into one entry per debate, keeping order', async () => {
    requireModeratorFromRequest.mockResolvedValueOnce(USER);
    query.mockResolvedValueOnce({
      rows: [
        seat('d2', 'affirmative', { claimed: true }),
        seat('d2', 'moderator', { claimed: true }),
        seat('d2', 'negative'),
        seat('d1', 'affirmative', { status: 'completed' }),
        seat('d1', 'negative', { status: 'completed' }),
        seat('d1', 'moderator', { status: 'completed' }),
      ],
    });
    const body = await (await GET(req)).json();

    expect(body.debates.map((d: { id: string }) => d.id)).toEqual(['d2', 'd1']);
    expect(body.debates[0]).toEqual({
      id: 'd2',
      // Null for an ordinary chair: they hold the moderator seat and no other.
      moderatorSpeakingSeatId: null,
      topic: 'Topic d2',

      status: 'scheduled',
      createdAt: '2026-12-01T10:00:00.000Z',
      scheduledStart: '2026-12-05T18:00:00.000Z',
      moderatorSeatId: 'd2-moderator',
      affirmative: { name: 'affirmative name', joined: true },
      negative: { name: 'negative name', joined: false },
    });
  });

  it('never returns a speaker seat id: a seat id claims the seat', async () => {
    requireModeratorFromRequest.mockResolvedValueOnce(USER);
    query.mockResolvedValueOnce({ rows: [seat('d1', 'affirmative'), seat('d1', 'negative'), seat('d1', 'moderator')] });
    const text = await (await GET(req)).text();
    expect(text).not.toContain('d1-affirmative');
    expect(text).not.toContain('d1-negative');
    expect(text).not.toContain('user_id');
  });

  it('names only columns the migrations define', async () => {
    const schema = listeningSchemaColumns();
    const used: Record<string, string[]> = {
      debates: ['id', 'topic', 'status', 'created_at', 'created_by', 'scheduled_start'],
      debate_speakers: ['id', 'debate_id', 'role', 'display_name', 'user_id'],
    };
    requireModeratorFromRequest.mockResolvedValueOnce(USER);
    query.mockResolvedValueOnce({ rows: [] });
    await GET(req);
    const [sql] = query.mock.calls[0] as [string];

    for (const [table, cols] of Object.entries(used)) {
      for (const col of cols) {
        expect(schema.get(table)?.has(col), `listening.${table}.${col}`).toBe(true);
      }
    }
    // And the query really does read each of them.
    for (const col of ['topic', 'status', 'created_at', 'created_by', 'display_name', 'user_id', 'debate_id']) {
      expect(sql).toContain(col);
    }
  });
});
