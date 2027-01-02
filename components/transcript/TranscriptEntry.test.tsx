// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TranscriptEntry } from './TranscriptEntry';
import type { TranscriptPart } from '@/lib/transcript/render-items';

const SPEAKER = { displayName: 'Andrews', role: 'affirmative' as const };
const ROW_1 = '1e259fe0-5f74-4f57-bf5e-db10083b27df';
const ROW_2 = '2e259fe0-5f74-4f57-bf5e-db10083b27df';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function renderCard(
  paragraphs: TranscriptPart[][],
  headingTime = '00:05',
  revealedEntryId: string | null = null,
) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <TranscriptEntry
        entry={{ speakerId: 'aff', debateTimeMmss: headingTime, paragraphs }}
        speaker={SPEAKER}
        revealedEntryId={revealedEntryId}
      />,
    );
  });
  return container;
}

/** The rendered span for one row. */
function rowEl(el: HTMLElement, id: string): HTMLElement {
  const node = el.querySelector<HTMLElement>(`[data-transcript-entry-id="${id}"]`);
  if (!node) throw new Error(`no row for ${id}`);
  return node;
}

function attrs(el: HTMLElement, name: string): (string | null)[] {
  return [...el.querySelectorAll(`[${name}]`)].map(node => node.getAttribute(name));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('TranscriptEntry', () => {
  /**
   * The DOM contract `TranscriptSelectionPopup` depends on: it resolves a
   * quote's anchor with `closest('[data-transcript-entry-id]')`, so each row
   * inside a merged card has to carry its own. When the card carried a single
   * id for the whole block, every quote taken from it was stamped with the
   * time of the speaker's first words — in the 2026-12-01 sitting a quote
   * from seven minutes in was stored as `@ 00:05` (issue #132).
   */
  it('gives each row in a merged card its own anchor id', () => {
    const el = renderCard([[
      { id: ROW_1, text: 'checklist', debateTimeMmss: '00:05' },
      { id: ROW_2, text: 'trying to end my segment', debateTimeMmss: '07:31' },
    ]]);

    expect(attrs(el, 'data-transcript-entry-id')).toEqual([ROW_1, ROW_2]);
  });

  it('gives each row its own time, so a quote can be dated (#133)', () => {
    const el = renderCard([[
      { id: ROW_1, text: 'checklist', debateTimeMmss: '00:05' },
      { id: ROW_2, text: 'trying to end my segment', debateTimeMmss: '07:31' },
    ]]);

    expect(attrs(el, 'data-transcript-entry-time')).toEqual(['00:05', '07:31']);
  });

  /**
   * A row that arrived over the broadcast channel has a synthetic, non-UUID
   * id. It must not be offered as an anchor — the POST schema validates
   * `.uuid()` and the foreign key would reject it — but it still needs a
   * time, which is the whole of #133's fix.
   */
  it('exposes a time but no anchor id for a row with no persisted id', () => {
    const el = renderCard([[{ id: undefined, text: 'just arrived', debateTimeMmss: '07:31' }]], '07:31');

    expect(attrs(el, 'data-transcript-entry-id')).toEqual([]);
    expect(attrs(el, 'data-transcript-entry-time')).toEqual(['07:31']);
  });

  it('rejects a synthetic broadcast id as an anchor', () => {
    const el = renderCard(
      [[{ id: 'aff-2026-12-01T17:19:00.000Z', text: 'live line', debateTimeMmss: '07:31' }]],
      '07:31',
    );

    expect(attrs(el, 'data-transcript-entry-id')).toEqual([]);
  });

  /**
   * A card short enough to be one paragraph has to look exactly as it did
   * before #217 — which is every card in a cross-examination, 45 of the 49 in
   * the 2026-12-29 sitting.
   */
  it('renders a short card as a single paragraph', () => {
    const el = renderCard([[
      { id: ROW_1, text: 'first part', debateTimeMmss: '00:05' },
      { id: ROW_2, text: 'second part', debateTimeMmss: '07:31' },
    ]]);

    expect(el.querySelectorAll('p')).toHaveLength(1);
    expect(el.querySelector('p')?.textContent).toBe('first part second part');
  });

  /**
   * The point of #217 — and the constraint it must not break on the way.
   * `TranscriptSelectionPopup` walks up from the selection with
   * `closest('[data-transcript-entry-id]')`, so a row has to keep carrying its
   * own id after the card is split across several paragraphs.
   */
  it('renders one paragraph per group, each row keeping its own anchor', () => {
    const el = renderCard([
      [{ id: ROW_1, text: 'first part', debateTimeMmss: '00:05' }],
      [{ id: ROW_2, text: 'second part', debateTimeMmss: '07:31' }],
    ]);

    expect(el.querySelectorAll('p')).toHaveLength(2);
    expect(attrs(el, 'data-transcript-entry-id')).toEqual([ROW_1, ROW_2]);
    expect(attrs(el, 'data-transcript-entry-time')).toEqual(['00:05', '07:31']);
  });
});

/**
 * #243. A seven-minute constructive arrived under one timestamp in the
 * sitting of 2026-12-31, so a paragraph now carries its own time once a
 * minute has passed. Which paragraphs get one is `paragraph-times.ts`; this
 * component only draws them.
 */
describe('TranscriptEntry paragraph times', () => {
  it('draws no mark on the first paragraph, whose time is the heading', () => {
    const el = renderCard([[{ id: ROW_1, text: 'opening words', debateTimeMmss: '00:05' }]]);

    expect(attrs(el, 'data-paragraph-time')).toEqual([]);
  });

  it('draws a mark on a paragraph a minute later', () => {
    const el = renderCard([
      [{ id: ROW_1, text: 'opening words', debateTimeMmss: '00:05' }],
      [{ id: ROW_2, text: 'a minute on', debateTimeMmss: '01:05' }],
    ]);

    expect(attrs(el, 'data-paragraph-time')).toEqual(['01:05']);
    expect(el.textContent).toContain('01:05');
  });

  /**
   * 🔴 The #101 / #133 guard. `TranscriptSelectionPopup` resolves a quote's
   * anchor and its time by walking up from the selection with
   * `closest('[data-transcript-entry-id]')` and
   * `closest('[data-transcript-entry-time]')`. A mark rendered *inside* a row
   * would put both on a node that is not the speaker's words; a selection
   * starting on one that is outside every row resolves both to null, which is
   * why the mark is also `select-none` below.
   */
  it('keeps the mark outside every transcript-entry span', () => {
    const el = renderCard([
      [{ id: ROW_1, text: 'opening words', debateTimeMmss: '00:05' }],
      [{ id: ROW_2, text: 'a minute on', debateTimeMmss: '01:05' }],
    ]);

    for (const row of el.querySelectorAll('[data-transcript-entry-id]')) {
      expect(row.querySelector('[data-paragraph-time]')).toBeNull();
    }

    const mark = el.querySelector('[data-paragraph-time]');
    expect(mark).not.toBeNull();
    expect(mark!.closest('[data-transcript-entry-id]')).toBeNull();
    expect(mark!.closest('[data-transcript-entry-time]')).toBeNull();
  });

  it('makes the mark unselectable', () => {
    const el = renderCard([
      [{ id: ROW_1, text: 'opening words', debateTimeMmss: '00:05' }],
      [{ id: ROW_2, text: 'a minute on', debateTimeMmss: '01:05' }],
    ]);

    expect(el.querySelector('[data-paragraph-time]')?.className).toContain('select-none');
  });
});

/**
 * #243. A rebuttal item's timestamp jumps to the line it quotes, and the
 * line is lit when the reader arrives.
 */
describe('TranscriptEntry revealed row', () => {
  const TWO_ROWS: TranscriptPart[][] = [[
    { id: ROW_1, text: 'first part', debateTimeMmss: '00:05' },
    { id: ROW_2, text: 'second part', debateTimeMmss: '00:20' },
  ]];

  it('washes the revealed row in gold', () => {
    const el = renderCard(TWO_ROWS, '00:05', ROW_2);

    expect(rowEl(el, ROW_2).className).toContain('bg-amber-400/10');
  });

  it('leaves every other row alone', () => {
    const el = renderCard(TWO_ROWS, '00:05', ROW_2);

    expect(rowEl(el, ROW_1).className).not.toContain('bg-amber-400');
  });

  /**
   * 🔴 The wash is gold; the text is not. `text-amber-400` is the gold the
   * issue asked for — and it is also ROLE_COLORS.negative in this very file,
   * so amber body text inside an Affirmative card would read as the wrong
   * speaker.
   */
  it('keeps the revealed row neutral text', () => {
    const el = renderCard(TWO_ROWS, '00:05', ROW_2);

    expect(rowEl(el, ROW_2).className).not.toContain('text-amber-400');
  });

  it('washes nothing when no row is revealed', () => {
    const el = renderCard(TWO_ROWS);

    expect(el.innerHTML).not.toContain('bg-amber-400');
  });
});
