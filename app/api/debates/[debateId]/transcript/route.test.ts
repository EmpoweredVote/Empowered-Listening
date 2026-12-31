import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * The route had no test of any kind until #236, and the bug it carried was
 * invisible to every other gate: `DEFAULT_LIMIT = 50` with `ORDER BY
 * spoken_at ASC` is valid SQL, type-checks, lints and builds, and serves the
 * oldest fifty rows of a debate for ever. The 2026-12-29 sitting made 189.
 *
 * These tests assert on the SQL the handler composes and on the parameters it
 * binds, because that is where the cap lived. Asserting on the returned rows
 * would pass against a capped query just as happily — the mock returns
 * whatever it is told to.
 */

const query = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));

const { GET } = await import('./route');

const DEBATE_ID = '80110ad3-e2c5-46f5-aff9-fea260109c86';

/**
 * A `NextRequest`, not a bare `Request`: the handler reads `req.nextUrl`, which
 * only the Next wrapper carries.
 */
function request(queryString = ''): NextRequest {
  return new NextRequest(
    `https://example.test/api/debates/${DEBATE_ID}/transcript${queryString}`,
  );
}

/** Params arrive as a promise in Next 16 route handlers. */
function params() {
  return { params: Promise.resolve({ debateId: DEBATE_ID }) };
}

/** The transcript call, matched on its table rather than on call order. */
function transcriptCall() {
  const call = query.mock.calls.find(c => /FROM\s+listening\.transcript_entries\b/i.test(c[0]));
  if (!call) throw new Error('the handler never queried listening.transcript_entries');
  return call;
}

function transcriptSql(): string {
  return transcriptCall()[0] as string;
}

function transcriptParams(): unknown[] {
  return transcriptCall()[1] as unknown[];
}

let transcriptRows: unknown[] = [];
let debateRows: unknown[] = [];

beforeEach(() => {
  query.mockReset();
  debateRows = [{ id: DEBATE_ID }];
  transcriptRows = [
    {
      id: 'te-1',
      speaker_id: 'spk-aff',
      spoken_at: '2026-12-29T17:00:00.000Z',
      ended_at: '2026-12-29T17:00:03.000Z',
      debate_time_mmss: '00:04',
      text: 'First line.',
      confidence_score: 0.98,
    },
  ];
  query.mockImplementation((sql: string) => {
    if (/FROM\s+listening\.debates\b/i.test(sql)) return { rows: debateRows };
    if (/FROM\s+listening\.transcript_entries\b/i.test(sql)) return { rows: transcriptRows };
    throw new Error(`unexpected query: ${sql}`);
  });
});

describe('GET /api/debates/[debateId]/transcript', () => {
  it('asks for every row when no limit is given', async () => {
    await GET(request(), params());

    expect(transcriptSql()).not.toMatch(/LIMIT/i);
    expect(transcriptParams()).toEqual([DEBATE_ID, null]);
  });

  it('still caps an explicit limit at MAX_LIMIT', async () => {
    await GET(request('?limit=5000'), params());

    expect(transcriptSql()).toMatch(/LIMIT/i);
    expect(transcriptParams()).toEqual([DEBATE_ID, null, 200]);
  });

  it('honours an explicit limit below the cap', async () => {
    await GET(request('?limit=10'), params());

    expect(transcriptParams()).toEqual([DEBATE_ID, null, 10]);
  });

  // Review Focus 1. `parseInt(...) || DEFAULT_LIMIT` used to land all three of
  // these on 50, so there is no prior behaviour to preserve — and falling back
  // to one row would be worse than the bug being fixed.
  it.each(['?limit=0', '?limit=abc', '?limit=-3'])(
    'falls back to every row for an unusable limit (%s)',
    async qs => {
      await GET(request(qs), params());

      expect(transcriptSql()).not.toMatch(/LIMIT/i);
      expect(transcriptParams()).toEqual([DEBATE_ID, null]);
    },
  );

  /**
   * 🔴 `Number.parseInt('1e9', 10)` is 1, and `parseInt('1.5', 10)` is 1. Both
   * would hand a caller who asked for everything a single row — silently, and
   * in exactly the shape of the bug #236 exists to fix. Only a plain run of
   * digits names a row count.
   */
  it.each(['?limit=1e9', '?limit=1.5', '?limit=0x10', '?limit=50abc'])(
    'does not read a row count out of a non-integer limit (%s)',
    async qs => {
      await GET(request(qs), params());

      expect(transcriptSql()).not.toMatch(/LIMIT/i);
      expect(transcriptParams()).toEqual([DEBATE_ID, null]);
    },
  );

  /**
   * Whitespace padding is accepted, and that is not the same leniency. ' 2'
   * can only mean two, so reading it is a right answer rather than a quiet
   * wrong one — the failure mode above is that a number *looks* readable and
   * means something else.
   */
  it.each([
    ['?limit=%202', 2],
    ['?limit=+5', 5],
  ])('reads a whitespace-padded limit (%s)', async (qs, expected) => {
    await GET(request(qs as string), params());

    expect(transcriptParams()).toEqual([DEBATE_ID, null, expected]);
  });

  it('composes a syntactically whole LIMIT clause', async () => {
    await GET(request('?limit=10'), params());

    // Not /LIMIT/i: that matches `LIMIT$3`, `LIMITED`, and a LIMIT inside a
    // comment. No Postgres ever parses this string in the suite, so the shape
    // of the clause is the only thing standing in for a parse.
    expect(transcriptSql()).toMatch(/ORDER BY\s+te\.spoken_at ASC\s+LIMIT \$3\s*$/);
  });

  // Review Focus 2
  it('filters on before and still returns every matching row', async () => {
    await GET(request('?before=2026-12-29T17:13:00.000Z'), params());

    expect(transcriptSql()).not.toMatch(/LIMIT/i);
    expect(transcriptParams()).toEqual([DEBATE_ID, '2026-12-29T17:13:00.000Z']);
  });

  /**
   * `searchParams.get` returns '' for `?before=`, not null, and '' reaches
   * `$2::timestamptz` as a value Postgres refuses — a 500 on an anonymous
   * route for an empty query parameter. An unusable cursor means the same
   * thing an unusable limit does: the caller named no bound.
   */
  it('treats an empty before as no cursor at all', async () => {
    await GET(request('?before='), params());

    expect(transcriptParams()).toEqual([DEBATE_ID, null]);
  });

  it('keeps the before predicate when a limit is given too', async () => {
    await GET(request('?before=2026-12-29T17:13:00.000Z&limit=10'), params());

    expect(transcriptParams()).toEqual([DEBATE_ID, '2026-12-29T17:13:00.000Z', 10]);
  });

  // Review Focus 3
  it('returns an empty list for a debate with no rows', async () => {
    transcriptRows = [];

    const res = await GET(request(), params());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ entries: [] });
  });

  it('404s for a debate that does not exist', async () => {
    debateRows = [];

    const res = await GET(request(), params());

    expect(res.status).toBe(404);
  });

  it('returns the rows it was given', async () => {
    const res = await GET(request(), params());

    await expect(res.json()).resolves.toEqual({ entries: transcriptRows });
  });

  it('orders oldest first and keeps the no-store header', async () => {
    const res = await GET(request(), params());

    expect(transcriptSql()).toMatch(/ORDER BY\s+te\.spoken_at ASC/i);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('still serves ended_at, which both #217 and #223 read', async () => {
    await GET(request(), params());

    expect(transcriptSql()).toMatch(/te\.ended_at/);
  });
});
