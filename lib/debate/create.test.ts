import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const release = vi.fn();

// Arrows, not references: vi.mock is hoisted above these declarations.
vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({
    connect: async () => ({ query: (...a: unknown[]) => query(...a), release: () => release() }),
  }),
}));

import { createDebate, type CreateDebateInput } from './create';

const INPUT: CreateDebateInput = {
  topic: 'A topic worth debating',
  moderatorUserId: 'mod-user',
  moderatorDisplayName: 'Moderator',
  affirmativeName: 'Aff',
  negativeName: 'Neg',
};

/** The INSERT into listening.debates, as [sql, params]. */
function debatesInsert(): [string, unknown[]] {
  const call = query.mock.calls.find(c => String(c[0]).includes('INSERT INTO listening.debates'));
  if (!call) throw new Error('no INSERT INTO listening.debates was issued');
  return [String(call[0]), call[1] as unknown[]];
}

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  release.mockReset();
});

describe('createDebate', () => {
  it('records the gap setting it was created with', async () => {
    await createDebate({ ...INPUT, betweenSegments: 'none' });

    const [text, params] = debatesInsert();
    expect(text).toContain('between_segments');
    expect(params).toContain('none');
  });

  it('leaves the column out when no setting is given, so the default comes from the column', async () => {
    await createDebate(INPUT);

    const [text, params] = debatesInsert();
    expect(text).not.toContain('between_segments');
    expect(params).not.toContain('none');
    expect(params).not.toContain('moderator');
    expect(params).not.toContain('prep');
  });
});
