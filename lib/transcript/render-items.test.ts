import { describe, it, expect } from 'vitest';
import {
  buildTranscriptRenderItems,
  type RenderEntryRow,
  type RenderSegment,
} from './render-items';

const AFF = 'aff-speaker-id';
const NEG = 'neg-speaker-id';

const SEGMENT: RenderSegment = {
  id: 'seg-1',
  name: 'Affirmative Constructive',
  actual_start: '2026-12-01T17:12:20.000Z',
  allocated_seconds: 360,
};

function entry(over: Partial<RenderEntryRow> & { text: string }): RenderEntryRow {
  return {
    speaker_id: AFF,
    spoken_at: '2026-12-01T17:12:26.000Z',
    debate_time_mmss: '00:05',
    ...over,
  };
}

type EntryCard = Extract<
  ReturnType<typeof buildTranscriptRenderItems>[number],
  { type: 'entry' }
>;

/** Pull the entry cards out, ignoring segment headers. */
function cards(items: ReturnType<typeof buildTranscriptRenderItems>) {
  return items.filter(i => i.type === 'entry') as EntryCard[];
}

/**
 * Every row of a card, in order, whichever paragraph it fell in. A card is a
 * list of paragraphs since #217; what these tests pin is unchanged — that no
 * row is lost, re-ordered, merged into its neighbour or stripped of its id on
 * the way through.
 */
const rowsOf = (card: EntryCard) => card.paragraphs.flat();

describe('buildTranscriptRenderItems', () => {
  it('renders a lone entry as a card with one part', () => {
    const items = buildTranscriptRenderItems(
      [entry({ id: 'row-1', text: 'hello' })],
      [SEGMENT],
    );
    expect(cards(items)).toHaveLength(1);
    expect(rowsOf(cards(items)[0])).toEqual([
      { id: 'row-1', text: 'hello', debateTimeMmss: '00:05' },
    ]);
  });

  it('starts a new card when the speaker changes', () => {
    const items = buildTranscriptRenderItems(
      [
        entry({ id: 'row-1', text: 'first' }),
        entry({ id: 'row-2', text: 'second', speaker_id: NEG }),
      ],
      [SEGMENT],
    );
    expect(cards(items)).toHaveLength(2);
  });

  /**
   * The regression from issue #132.
   *
   * Consecutive rows from one speaker are shown as a single card, which is
   * right for reading. But the card used to keep only the *first* row's id,
   * and `TranscriptSelectionPopup` resolves a quote's anchor with
   * `closest('[data-transcript-entry-id]')`. So every quote taken anywhere in
   * a card was stamped with the time of that speaker's first words — in the
   * 2026-12-01 sitting, a quote from seven minutes in exported as `@ 00:05`.
   *
   * A merged card must therefore keep every row it covers, each with its own
   * id, so the anchor can resolve to the row the words actually came from.
   */
  it('keeps every merged row as its own part, with its own id', () => {
    const items = buildTranscriptRenderItems(
      [
        entry({ id: 'row-1', text: 'checklist', debate_time_mmss: '00:05' }),
        entry({ id: 'row-2', text: 'trying to end my segment', debate_time_mmss: '07:31' }),
      ],
      [SEGMENT],
    );

    const [card] = cards(items);
    expect(rowsOf(card)).toHaveLength(2);
    expect(rowsOf(card).map(p => p.id)).toEqual(['row-1', 'row-2']);
  });

  it('gives each merged part its own time so a quote can be dated', () => {
    const items = buildTranscriptRenderItems(
      [
        entry({ id: 'row-1', text: 'checklist', debate_time_mmss: '00:05' }),
        entry({ id: 'row-2', text: 'trying to end my segment', debate_time_mmss: '07:31' }),
      ],
      [SEGMENT],
    );

    expect(rowsOf(cards(items)[0]).map(p => p.debateTimeMmss)).toEqual(['00:05', '07:31']);
  });

  it('heads a merged card with the time the speaker began', () => {
    const items = buildTranscriptRenderItems(
      [
        entry({ id: 'row-1', text: 'checklist', debate_time_mmss: '00:05' }),
        entry({ id: 'row-2', text: 'and more', debate_time_mmss: '07:31' }),
      ],
      [SEGMENT],
    );
    expect(cards(items)[0].debateTimeMmss).toBe('00:05');
  });

  it('carries a part with no database id, so live lines still render', () => {
    const items = buildTranscriptRenderItems(
      [entry({ text: 'just arrived over broadcast' })],
      [SEGMENT],
    );
    expect(rowsOf(cards(items)[0])[0].id).toBeUndefined();
  });

  it('emits a segment header and stops merging across it', () => {
    const second: RenderSegment = {
      id: 'seg-2',
      name: 'Cross-Examination',
      actual_start: '2026-12-01T17:18:16.000Z',
      allocated_seconds: 180,
    };
    const items = buildTranscriptRenderItems(
      [
        entry({ id: 'row-1', text: 'in segment one' }),
        entry({ id: 'row-2', text: 'in segment two', spoken_at: '2026-12-01T17:19:00.000Z' }),
      ],
      [SEGMENT, second],
    );

    expect(items.filter(i => i.type === 'header')).toHaveLength(2);
    expect(cards(items)).toHaveLength(2);
  });

  /**
   * #217. A seven-minute constructive arrives as several dozen short rows and
   * merges into one card; rendered as a single block it is 600 words with no
   * visual rest in it. The break rule itself is pinned in `paragraphs.test.ts`
   * — what these three check is that the builder applies it and loses nothing.
   */
  it('emits a long card as several paragraphs', () => {
    const long = Array.from({ length: 12 }, (_, i) =>
      entry({ id: `row-${i}`, text: `${Array(20).fill('word').join(' ')}.` }),
    );
    const [card] = cards(buildTranscriptRenderItems(long, [SEGMENT]));
    expect(card.paragraphs.length).toBeGreaterThan(1);
  });

  it('keeps every row of a long card, in order', () => {
    const long = Array.from({ length: 12 }, (_, i) =>
      entry({ id: `row-${i}`, text: `${Array(20).fill('word').join(' ')}.` }),
    );
    const [card] = cards(buildTranscriptRenderItems(long, [SEGMENT]));
    expect(rowsOf(card).map(p => p.id)).toEqual(long.map(e => e.id));
  });

  it('leaves a short card as a single paragraph', () => {
    const items = buildTranscriptRenderItems(
      [entry({ id: 'row-1', text: 'short.' }), entry({ id: 'row-2', text: 'also short.' })],
      [SEGMENT],
    );
    expect(cards(items)[0].paragraphs).toHaveLength(1);
  });
});
