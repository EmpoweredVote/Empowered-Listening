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

function renderCard(parts: TranscriptPart[], headingTime = '00:05') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <TranscriptEntry
        entry={{ speakerId: 'aff', debateTimeMmss: headingTime, parts }}
        speaker={SPEAKER}
      />,
    );
  });
  return container;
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
    const el = renderCard([
      { id: ROW_1, text: 'checklist', debateTimeMmss: '00:05' },
      { id: ROW_2, text: 'trying to end my segment', debateTimeMmss: '07:31' },
    ]);

    expect(attrs(el, 'data-transcript-entry-id')).toEqual([ROW_1, ROW_2]);
  });

  it('gives each row its own time, so a quote can be dated (#133)', () => {
    const el = renderCard([
      { id: ROW_1, text: 'checklist', debateTimeMmss: '00:05' },
      { id: ROW_2, text: 'trying to end my segment', debateTimeMmss: '07:31' },
    ]);

    expect(attrs(el, 'data-transcript-entry-time')).toEqual(['00:05', '07:31']);
  });

  /**
   * A row that arrived over the broadcast channel has a synthetic, non-UUID
   * id. It must not be offered as an anchor — the POST schema validates
   * `.uuid()` and the foreign key would reject it — but it still needs a
   * time, which is the whole of #133's fix.
   */
  it('exposes a time but no anchor id for a row with no persisted id', () => {
    const el = renderCard([{ id: undefined, text: 'just arrived', debateTimeMmss: '07:31' }], '07:31');

    expect(attrs(el, 'data-transcript-entry-id')).toEqual([]);
    expect(attrs(el, 'data-transcript-entry-time')).toEqual(['07:31']);
  });

  it('rejects a synthetic broadcast id as an anchor', () => {
    const el = renderCard(
      [{ id: 'aff-2026-12-01T17:19:00.000Z', text: 'live line', debateTimeMmss: '07:31' }],
      '07:31',
    );

    expect(attrs(el, 'data-transcript-entry-id')).toEqual([]);
  });

  it('still reads as one block of speech', () => {
    const el = renderCard([
      { id: ROW_1, text: 'first part', debateTimeMmss: '00:05' },
      { id: ROW_2, text: 'second part', debateTimeMmss: '07:31' },
    ]);

    expect(el.querySelector('p')?.textContent).toBe('first part second part');
  });
});
