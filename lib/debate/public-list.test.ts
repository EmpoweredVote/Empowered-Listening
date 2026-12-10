import { describe, it, expect, vi, beforeEach } from 'vitest';
import { listeningSchemaColumns } from '@/test/schema-columns';

const query = vi.fn();
vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));

const { listPublicDebates, splitForLanding } = await import('./public-list');
import type { PublicDebate } from './public-list';

function debate(over: Partial<PublicDebate> = {}): PublicDebate {
  return {
    id: 'd1',
    title: 'A topic',
    status: 'scheduled',
    scheduled_start: '2026-12-10T18:00:00.000Z',
    ...over,
  };
}

beforeEach(() => {
  query.mockReset();
});

describe('listPublicDebates', () => {
  it('excludes cancelled debates in the SQL, not afterwards', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await listPublicDebates();
    const [sql] = query.mock.calls[0] as [string];

    expect(sql).toContain("status IN ('scheduled', 'live', 'completed')");
    expect(sql).not.toContain('cancelled');
  });

  it('never selects a capability or an internal column', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await listPublicDebates();
    const [sql] = query.mock.calls[0] as [string];

    // A seat id is the right to claim that seat; the room name and the owner
    // are nobody's business on an anonymous route.
    expect(sql).not.toContain('debate_speakers');
    expect(sql).not.toContain('created_by');
    expect(sql).not.toContain('livekit_room_name');
  });

  it('is bounded', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await listPublicDebates();
    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toMatch(/LIMIT \d+/);
  });

  it('maps topic to title and serialises the start as ISO', async () => {
    query.mockResolvedValueOnce({
      rows: [
        {
          id: 'abc',
          topic: 'Should the ferry run later?',
          status: 'completed',
          scheduled_start: new Date('2026-12-01T19:00:00Z'),
        },
      ],
    });

    await expect(listPublicDebates()).resolves.toEqual([
      {
        id: 'abc',
        title: 'Should the ferry run later?',
        status: 'completed',
        scheduled_start: '2026-12-01T19:00:00.000Z',
      },
    ]);
  });

  it('names only columns the migrations define', async () => {
    const schema = listeningSchemaColumns();
    query.mockResolvedValueOnce({ rows: [] });
    await listPublicDebates();
    const [sql] = query.mock.calls[0] as [string];

    for (const col of ['id', 'topic', 'status', 'scheduled_start']) {
      expect(schema.get('debates')?.has(col), `listening.debates.${col}`).toBe(true);
      expect(sql).toContain(col);
    }
  });
});

describe('splitForLanding', () => {
  it('puts live first, then the soonest upcoming', () => {
    const { current } = splitForLanding([
      debate({ id: 'later', scheduled_start: '2026-12-20T18:00:00.000Z' }),
      debate({ id: 'soon', scheduled_start: '2026-12-11T18:00:00.000Z' }),
      debate({ id: 'now', status: 'live', scheduled_start: '2026-12-15T18:00:00.000Z' }),
    ]);

    expect(current.map((d) => d.id)).toEqual(['now', 'soon', 'later']);
  });

  it('puts the most recent replay first', () => {
    const { recorded } = splitForLanding([
      debate({ id: 'old', status: 'completed', scheduled_start: '2026-11-01T18:00:00.000Z' }),
      debate({ id: 'new', status: 'completed', scheduled_start: '2026-12-01T18:00:00.000Z' }),
    ]);

    expect(recorded.map((d) => d.id)).toEqual(['new', 'old']);
  });

  it('keeps the two sections apart and drops nothing', () => {
    const { current, recorded } = splitForLanding([
      debate({ id: 'a', status: 'live' }),
      debate({ id: 'b', status: 'scheduled' }),
      debate({ id: 'c', status: 'completed' }),
    ]);

    expect(current.map((d) => d.id)).toEqual(['a', 'b']);
    expect(recorded.map((d) => d.id)).toEqual(['c']);
  });

  it('returns empty sections for an empty list, rather than inventing a row', () => {
    expect(splitForLanding([])).toEqual({ current: [], recorded: [] });
  });
});
