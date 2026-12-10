import { describe, it, expect } from 'vitest';
import { summariseDebates } from './summarise';

/**
 * A two-person debate, from the dashboard's point of view: the chair's own id
 * is on the moderator seat AND on a debating one.
 *
 * 🔴 What this pins is which seat the dashboard sends them to. They can
 * occupy only one identity, and the transcription worker attributes every
 * line by the publishing one — so entering on the moderator seat would file
 * their own constructive under the chair.
 */
describe('summariseDebates, when the moderator also debates', () => {
  const base = {
    id: 'd1',
    topic: 'T',
    status: 'live' as const,
    created_at: '2026-12-01T10:00:00.000Z',
    scheduled_start: '2026-12-05T18:00:00.000Z',
  };

  it('reports the debating seat the moderator holds', () => {
    const [d] = summariseDebates([
      { ...base, speaker_id: 'seat-mod', role: 'moderator', display_name: 'Mo', claimed: true, mine: true },
      { ...base, speaker_id: 'seat-aff', role: 'affirmative', display_name: 'Mo', claimed: true, mine: true },
      { ...base, speaker_id: 'seat-neg', role: 'negative', display_name: 'Nina', claimed: false, mine: false },
    ]);

    expect(d.moderatorSeatId).toBe('seat-mod');
    expect(d.moderatorSpeakingSeatId).toBe('seat-aff');
  });

  it('reports none for an ordinary chair', () => {
    const [d] = summariseDebates([
      { ...base, speaker_id: 'seat-mod', role: 'moderator', display_name: 'Mo', claimed: true, mine: true },
      { ...base, speaker_id: 'seat-aff', role: 'affirmative', display_name: 'Ada', claimed: true, mine: false },
    ]);

    expect(d.moderatorSeatId).toBe('seat-mod');
    expect(d.moderatorSpeakingSeatId).toBeNull();
  });

  /** The flag is absent from older callers; absent is not "mine". */
  it('treats a missing flag as not theirs', () => {
    const [d] = summariseDebates([
      { ...base, speaker_id: 'seat-aff', role: 'affirmative', display_name: 'Ada', claimed: true },
    ]);

    expect(d.moderatorSpeakingSeatId).toBeNull();
  });
});
