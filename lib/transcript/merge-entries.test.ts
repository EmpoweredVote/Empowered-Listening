import { describe, it, expect } from 'vitest';
import { mergeEntries } from './merge-entries';
import { finalEntryToRow } from './final-entry';
import type { TranscriptEntryRow } from '@/app/api/debates/[debateId]/transcript/route';

const SPEAKER = 'spk-aff';

/** A row as the database serves it. */
function dbRow(id: string, spokenAt: string, text: string): TranscriptEntryRow {
  return {
    id,
    speaker_id: SPEAKER,
    spoken_at: spokenAt,
    ended_at: null,
    debate_time_mmss: '00:04',
    text,
    confidence_score: 0.97,
  };
}

/**
 * A row as it arrives over the broadcast — built through the real
 * `finalEntryToRow`, because the synthetic id it mints is the whole reason
 * this helper cannot key on `id`.
 */
function liveRow(spokenAt: string, text: string): TranscriptEntryRow {
  return finalEntryToRow({
    speakerId: SPEAKER,
    spokenAt,
    debateTimeMmss: '00:04',
    text,
  } as Parameters<typeof finalEntryToRow>[0]);
}

describe('mergeEntries', () => {
  it('keeps a broadcast row the snapshot does not contain', () => {
    const live = liveRow('2026-12-29T17:10:00.000Z', 'Arrived while loading.');

    const merged = mergeEntries([live], [dbRow('te-1', '2026-12-29T17:00:00.000Z', 'Older.')]);

    expect(merged.map(e => e.text)).toEqual(['Older.', 'Arrived while loading.']);
  });

  // Review Focus 4. The ids differ by arrival route, so an id-keyed merge would
  // render this utterance twice.
  it('does not duplicate an utterance that arrived both ways', () => {
    const spokenAt = '2026-12-29T17:13:00.000Z';
    const live = liveRow(spokenAt, 'Said once.');
    const fromDb = dbRow('te-7', spokenAt, 'Said once.');
    expect(live.id).not.toBe(fromDb.id);

    const merged = mergeEntries([live], [fromDb]);

    expect(merged).toHaveLength(1);
  });

  it('prefers the database row on a collision', () => {
    const spokenAt = '2026-12-29T17:13:00.000Z';

    const merged = mergeEntries([liveRow(spokenAt, 'Said once.')], [dbRow('te-7', spokenAt, 'Said once.')]);

    expect(merged[0].id).toBe('te-7');
    expect(merged[0].confidence_score).toBe(0.97);
  });

  it('tells two speakers apart at the same instant', () => {
    const spokenAt = '2026-12-29T17:13:00.000Z';
    const neg: TranscriptEntryRow = { ...dbRow('te-9', spokenAt, 'Crosstalk.'), speaker_id: 'spk-neg' };

    const merged = mergeEntries([liveRow(spokenAt, 'Said once.')], [dbRow('te-7', spokenAt, 'Said once.'), neg]);

    expect(merged).toHaveLength(2);
  });

  // Review Focus 5
  it('orders the result by spoken_at, not by arrival', () => {
    const late = liveRow('2026-12-29T17:20:00.000Z', 'Last.');
    const early = dbRow('te-1', '2026-12-29T17:00:00.000Z', 'First.');
    const middle = dbRow('te-2', '2026-12-29T17:10:00.000Z', 'Second.');

    const merged = mergeEntries([late], [middle, early]);

    expect(merged.map(e => e.text)).toEqual(['First.', 'Second.', 'Last.']);
  });

  it('returns the snapshot when nothing has arrived yet', () => {
    const snapshot = [dbRow('te-1', '2026-12-29T17:00:00.000Z', 'First.')];

    expect(mergeEntries([], snapshot)).toEqual(snapshot);
  });

  it('returns what is already shown when the snapshot is empty', () => {
    const live = [liveRow('2026-12-29T17:10:00.000Z', 'Only line.')];

    expect(mergeEntries(live, [])).toEqual(live);
  });

  /**
   * 🔴 Nothing stops two database rows sharing the key. There is no unique
   * constraint on `(speaker_id, spoken_at)`, and `spoken_at` is the websocket
   * handler's own `receivedAt` at millisecond resolution — a socket that
   * delivers a backlog in one event-loop turn can stamp two utterances from
   * one speaker identically.
   *
   * Dropping one would be worse than the duplicate this key exists to
   * prevent: the line would be in the database, in the moderator review page
   * and in the exported PDF, and missing only from the panel, with nothing on
   * screen to say so. A uuid never collides, so the snapshot side keys on it.
   */
  it('keeps both database rows when two share the utterance key', () => {
    const spokenAt = '2026-12-29T17:13:00.000Z';

    const merged = mergeEntries(
      [],
      [dbRow('te-1', spokenAt, 'First half.'), dbRow('te-2', spokenAt, 'Second half.')],
    );

    expect(merged.map(e => e.id)).toEqual(['te-1', 'te-2']);
  });

  it('still drops the broadcast copy when the snapshot has two rows at that key', () => {
    const spokenAt = '2026-12-29T17:13:00.000Z';

    const merged = mergeEntries(
      [liveRow(spokenAt, 'First half.')],
      [dbRow('te-1', spokenAt, 'First half.'), dbRow('te-2', spokenAt, 'Second half.')],
    );

    expect(merged).toHaveLength(2);
    expect(merged.every(e => e.id.startsWith('te-'))).toBe(true);
  });

  /**
   * A comparator that returns NaN does not misplace one row — it makes the
   * sort order of the whole array implementation-defined.
   */
  it('does not scramble the order when a row has an unparseable time', () => {
    const broken = dbRow('te-bad', 'not a timestamp', 'Broken.');
    const early = dbRow('te-1', '2026-12-29T17:00:00.000Z', 'First.');
    const late = dbRow('te-2', '2026-12-29T17:20:00.000Z', 'Last.');

    const merged = mergeEntries([], [late, broken, early]);

    expect(merged).toHaveLength(3);
    const texts = merged.map(e => e.text);
    expect(texts.indexOf('First.')).toBeLessThan(texts.indexOf('Last.'));
  });

  it('does not mutate either input', () => {
    const existing = [liveRow('2026-12-29T17:20:00.000Z', 'Last.')];
    const incoming = [dbRow('te-1', '2026-12-29T17:00:00.000Z', 'First.')];

    mergeEntries(existing, incoming);

    expect(existing).toHaveLength(1);
    expect(incoming).toHaveLength(1);
  });
});
