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

/** The INSERT into listening.debate_speakers, as [sql, params]. */
function speakersInsert(): [string, unknown[]] {
  const call = query.mock.calls.find(c => String(c[0]).includes('INSERT INTO listening.debate_speakers'));
  if (!call) throw new Error('no INSERT INTO listening.debate_speakers was issued');
  return [String(call[0]), call[1] as unknown[]];
}

/**
 * The three seats as written, keyed by role. The INSERT is one statement with
 * three VALUES rows and a flat parameter list, so this reads the params back
 * through the same positions the SQL uses rather than re-deriving them.
 */
function seatsWritten(): Record<string, { userId: unknown; name: unknown; identity: unknown; id: unknown }> {
  const [, p] = speakersInsert();
  return {
    affirmative: { id: p[0], userId: p[2], name: p[3], identity: p[4] },
    negative: { id: p[5], userId: p[6], name: p[7], identity: p[8] },
    moderator: { id: p[9], userId: p[10], name: p[11], identity: p[12] },
  };
}

describe('createDebate, when the moderator also takes a side', () => {
  it('leaves both debating seats unclaimed for an ordinary three-person debate', async () => {
    await createDebate(INPUT);

    const seats = seatsWritten();
    expect(seats.affirmative.userId).toBeNull();
    expect(seats.negative.userId).toBeNull();
    expect(seats.moderator.userId).toBe('mod-user');
    expect(seats.affirmative.name).toBe('Aff');
    expect(seats.negative.name).toBe('Neg');
  });

  it('puts the creator on the side they chose as well as on the moderator seat', async () => {
    const result = await createDebate({ ...INPUT, moderatorSide: 'affirmative' });

    const seats = seatsWritten();
    expect(seats.affirmative.userId).toBe('mod-user');
    expect(seats.moderator.userId).toBe('mod-user');
    // 🔴 The opponent's seat stays open. Three rows, two people.
    expect(seats.negative.userId).toBeNull();
    expect(seats.negative.name).toBe('Neg');
    expect(result.moderatorSpeakingSeatId).toBe(seats.affirmative.id);
  });

  it('works the same way on the negative side', async () => {
    const result = await createDebate({ ...INPUT, moderatorSide: 'negative' });

    const seats = seatsWritten();
    expect(seats.negative.userId).toBe('mod-user');
    expect(seats.affirmative.userId).toBeNull();
    expect(result.moderatorSpeakingSeatId).toBe(seats.negative.id);
  });

  /**
   * They are the speaker on that side, so that is the name the audience sees
   * on the tile and against every line of their transcript — not whatever was
   * typed into a field the form no longer shows.
   */
  it("gives their side the moderator's own display name", async () => {
    await createDebate({ ...INPUT, moderatorSide: 'negative', negativeName: 'ignored' });

    expect(seatsWritten().negative.name).toBe('Moderator');
  });

  /**
   * 🔴 `livekit_identity` is UNIQUE, and it is also the abandon watcher's
   * allowlist. Two seats held by one person still need two identities: the
   * watcher counts who is PRESENT among them, so the unoccupied moderator
   * identity simply never matches and one person in the room counts 1.
   */
  it('still gives all three seats distinct LiveKit identities', async () => {
    await createDebate({ ...INPUT, moderatorSide: 'affirmative' });

    const seats = seatsWritten();
    const identities = [seats.affirmative.identity, seats.negative.identity, seats.moderator.identity];
    expect(new Set(identities).size).toBe(3);
  });

  it('reports no speaking seat for an ordinary chair', async () => {
    const result = await createDebate(INPUT);
    expect(result.moderatorSpeakingSeatId).toBeNull();
  });
});
