import { describe, it, expect } from 'vitest';
import { finalEntryToRow } from './final-entry';

const BASE = {
  speakerId: 'speaker-1',
  text: 'we have heard a great deal about cost',
  spokenAt: '2026-12-29T17:00:00.000Z',
  debateTimeMmss: '03:12',
};

describe('finalEntryToRow', () => {
  it('carries the measured end through from the broadcast', () => {
    const row = finalEntryToRow({ ...BASE, endedAt: '2026-12-29T17:00:04.000Z' });

    expect(row.ended_at).toBe('2026-12-29T17:00:04.000Z');
  });

  /**
   * 🔴 Null, not a dropped field. A live row that reported itself unmeasured
   * while the broadcast carried a measurement would make crosstalk invisible
   * during the debate and visible only on reload — and the live sitting is
   * the whole point of #223.
   */
  it('keeps an unmeasured end as null', () => {
    const row = finalEntryToRow({ ...BASE, endedAt: null });

    expect(row.ended_at).toBeNull();
  });

  // Older builds broadcast no `endedAt` at all. One can still be in flight
  // from a server mid-deploy, and `undefined` would reach the database shape
  // as a missing key rather than an absent measurement.
  it('treats a payload from before the column as unmeasured', () => {
    const row = finalEntryToRow(BASE as never);

    expect(row.ended_at).toBeNull();
  });

  it('keys the row on the speaker and the moment, for a row with no database id', () => {
    const row = finalEntryToRow({ ...BASE, endedAt: null });

    expect(row.id).toBe('speaker-1-2026-12-29T17:00:00.000Z');
  });

  it('passes the spoken fields through untouched', () => {
    const row = finalEntryToRow({ ...BASE, endedAt: null });

    expect(row.speaker_id).toBe('speaker-1');
    expect(row.spoken_at).toBe('2026-12-29T17:00:00.000Z');
    expect(row.debate_time_mmss).toBe('03:12');
    expect(row.text).toBe('we have heard a great deal about cost');
    // Deepgram's confidence is not broadcast; the database row has it.
    expect(row.confidence_score).toBeNull();
  });
});
