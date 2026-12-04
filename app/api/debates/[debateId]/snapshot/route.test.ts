import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * What the participant snapshot has to carry for the store to be honest.
 *
 * This route and `observer-snapshot` are the only writers of `debateStore`, and
 * the store types `between_segments` and the three prep columns as **required**.
 * A column that is typed required and never selected does not arrive as `null`
 * — it arrives as `undefined`, and `undefined !== null` is `true`, so the
 * documented reader rule `status === 'upcoming' && prep_started_at !== null`
 * would report a running prep on every upcoming segment, for every viewer.
 *
 * A column name inside a SQL template literal is invisible to TypeScript, to
 * eslint and to `next build`, and nothing in CI executes this query — the same
 * blind spot that shipped `scheduled_at` to production as a 500. So these read
 * the statement the route issues.
 */

const query = vi.fn();
const verifyToken = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));
vi.mock('@/lib/auth/jwks', () => ({ verifyToken: (t: string) => verifyToken(t) }));

const { GET } = await import('./route');

const DEBATE_ID = '80110ad3-e2c5-46f5-aff9-fea260109c86';

function request() {
  return new Request(`https://example.test/api/debates/${DEBATE_ID}/snapshot`, {
    headers: { authorization: 'Bearer token' },
  }) as unknown as Parameters<typeof GET>[0];
}

/** The SELECT the route issued against `listening.<table>`. */
function selectFrom(table: string): string {
  const call = query.mock.calls.find(c =>
    new RegExp(`FROM\\s+listening\\.${table}\\b`, 'i').test(String(c[0])),
  );
  if (!call) throw new Error(`route issued no SELECT from listening.${table}`);
  return String(call[0]);
}

beforeEach(async () => {
  query.mockReset();
  verifyToken.mockReset();
  verifyToken.mockResolvedValue({ userId: 'cb0c0f6a-3d1e-4a3b-9b6f-6a9f0f3a1f77' });
  query.mockResolvedValue({ rows: [{ id: DEBATE_ID }] });
  await GET(request(), { params: Promise.resolve({ debateId: DEBATE_ID }) });
});

describe('the participant snapshot', () => {
  /** Prep hangs on the segment it is prep for, so prep state is segment state. */
  it('carries the prep state the reader rule depends on', () => {
    const sql = selectFrom('debate_segments');
    expect(sql).toMatch(/\bprep_started_at\b/);
    expect(sql).toMatch(/\bprep_pool_seconds_used\b/);
    expect(sql).toMatch(/\bprep_bonus_seconds_used\b/);
  });

  /**
   * Required on `DebateRow` since the gap setting landed, and every surface
   * that offers or withholds a prep control reads it. `undefined` would read
   * as "not 'prep'" by luck rather than by truth.
   */
  it('carries the gap setting', () => {
    expect(selectFrom('debates')).toMatch(/\bbetween_segments\b/);
  });

  it('carries the idle warning deadline', () => {
    expect(selectFrom('debates')).toMatch(/\bidle_warning_expires_at\b/);
  });
});
