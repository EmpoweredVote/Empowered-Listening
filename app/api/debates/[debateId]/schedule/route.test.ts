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
    }
  }
  return {
    ModeratorGateError,
    requireModeratorFromRequest: (req: NextRequest) => requireModeratorFromRequest(req),
  };
});

const { PATCH } = await import('./route');
const { ModeratorGateError } = await import('@/lib/auth/require-moderator');

const DEBATE = '80110ad3-e2c5-46f5-aff9-fea260109c86';
const USER = '4e6dde8f-2bd0-4054-824f-4164744165ea';
const ctx = { params: Promise.resolve({ debateId: DEBATE }) };
const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

function req(body: unknown): NextRequest {
  return new Request('https://x.test/api', { method: 'PATCH', body: JSON.stringify(body) }) as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('PATCH /api/debates/[debateId]/schedule', () => {
  it('refuses anyone without the moderator role, without touching the database', async () => {
    requireModeratorFromRequest.mockRejectedValueOnce(new ModeratorGateError(403, 'Moderator role required'));
    const res = await PATCH(req({ scheduledStart: inAnHour() }), ctx);
    expect(res.status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses a time in the past', async () => {
    requireModeratorFromRequest.mockResolvedValueOnce(USER);
    const res = await PATCH(req({ scheduledStart: '2020-01-01T10:00:00Z' }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/future/);
    expect(query).not.toHaveBeenCalled();
  });

  it("moves only the owner's own debate, and only while it has not started", async () => {
    requireModeratorFromRequest.mockResolvedValueOnce(USER);
    const when = inAnHour();
    query.mockResolvedValueOnce({ rows: [{ scheduled_start: new Date(when) }] });
    const res = await PATCH(req({ scheduledStart: when }), ctx);

    expect(res.status).toBe(200);
    expect((await res.json()).scheduledStart).toBe(new Date(when).toISOString());
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/WHERE id = \$1 AND created_by = \$2 AND status = 'scheduled'/);
    expect(params[0]).toBe(DEBATE);
    expect(params[1]).toBe(USER);
  });

  it('answers 409 when nothing matched: not yours, gone, or already started', async () => {
    requireModeratorFromRequest.mockResolvedValueOnce(USER);
    query.mockResolvedValueOnce({ rows: [] });
    const res = await PATCH(req({ scheduledStart: inAnHour() }), ctx);
    expect(res.status).toBe(409);
  });

  it('names only columns the migrations define', () => {
    const debates = listeningSchemaColumns().get('debates')!;
    for (const col of ['id', 'created_by', 'status', 'scheduled_start']) expect(debates.has(col), col).toBe(true);
  });
});
