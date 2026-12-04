import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The observer snapshot carries prep too.
 *
 * A broadcast that goes silent for ninety seconds with no explanation is worse
 * than one that says "Negative is taking prep", and this route is the only way
 * an observer learns anything — it is anonymous by design and reads nothing
 * else. The same `undefined !== null` trap as the participant snapshot applies:
 * the store types these columns required, and a column never selected arrives
 * as `undefined`.
 */

const query = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));

const { GET } = await import('./route');

const DEBATE_ID = '80110ad3-e2c5-46f5-aff9-fea260109c86';

function request() {
  return new Request(
    `https://example.test/api/debates/${DEBATE_ID}/observer-snapshot`,
  ) as unknown as Parameters<typeof GET>[0];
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
  query.mockResolvedValue({ rows: [{ id: DEBATE_ID }] });
  await GET(request(), { params: Promise.resolve({ debateId: DEBATE_ID }) });
});

describe('the observer snapshot', () => {
  it('carries the prep state the reader rule depends on', () => {
    const sql = selectFrom('debate_segments');
    expect(sql).toMatch(/\bprep_started_at\b/);
    expect(sql).toMatch(/\bprep_pool_seconds_used\b/);
    expect(sql).toMatch(/\bprep_bonus_seconds_used\b/);
  });

  it('carries the gap setting', () => {
    expect(selectFrom('debates')).toMatch(/\bbetween_segments\b/);
  });

  it('carries the idle warning deadline', () => {
    expect(selectFrom('debates')).toMatch(/\bidle_warning_expires_at\b/);
  });

  /**
   * 🔴 Widening what this route selects must not widen which debates it
   * answers for. The pool bypasses RLS, so this `AND` is the gate — a
   * scheduled or cancelled debate is private, and the policy behind it is
   * never consulted.
   */
  it('still answers only for a live or completed debate', () => {
    expect(selectFrom('debates')).toMatch(/status\s+IN\s*\(\s*'live'\s*,\s*'completed'\s*\)/i);
  });
});
