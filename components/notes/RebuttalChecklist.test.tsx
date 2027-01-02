// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RebuttalChecklist } from './RebuttalChecklist';
import { useNotesStore, type NoteRow } from '@/store/notesStore';
import { onTranscriptReveal } from '@/lib/transcript/reveal';

const ENTRY_ID = '1e259fe0-5f74-4f57-bf5e-db10083b27df';

let container: HTMLDivElement;
let root: Root;
const unsubscribes: (() => void)[] = [];

function note(overrides: Partial<NoteRow> = {}): NoteRow {
  return {
    id: 'note-1',
    debate_id: 'deb-1',
    content: 'the city cannot afford both',
    debate_time_mmss: '02:05',
    created_at: '2026-12-31T19:00:00.000Z',
    updated_at: null,
    is_edited: false,
    rebuttal_order: 0,
    source_transcript_entry_id: null,
    ...overrides,
  };
}

function mount(notes: NoteRow[]) {
  useNotesStore.setState({ notes, checkedIds: {} });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<RebuttalChecklist debateId="deb-1" token="tok" />);
  });
  return container;
}

/** The jump control, when the note quotes a transcript line. */
function jumpButton() {
  return container.querySelector<HTMLButtonElement>('button[data-jump-to-entry]');
}

beforeEach(() => {
  // Nothing in these tests should reach the network; a call is a failure.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
});

afterEach(() => {
  while (unsubscribes.length) unsubscribes.pop()!();
  act(() => root.unmount());
  container.remove();
  useNotesStore.getState().reset();
  vi.unstubAllGlobals();
});

describe('RebuttalChecklist jump to the quoted line', () => {
  it('renders the time as plain text when the note quotes nothing', () => {
    mount([note({ source_transcript_entry_id: null })]);

    expect(jumpButton()).toBeNull();
    expect(container.textContent).toContain('02:05');
  });

  it('renders the time as a button when the note quotes a line', () => {
    mount([note({ source_transcript_entry_id: ENTRY_ID })]);

    expect(jumpButton()?.getAttribute('aria-label')).toBe(
      'Jump to the transcript at 02:05',
    );
  });

  /**
   * A quoted note normally has a time — the POST route derives one from the
   * row it quotes (#101). A row written before that fix, or one quoted from a
   * line that had not been persisted, can still have none, and the jump is
   * the one thing that note most needs.
   */
  it('labels the button without a time when the note has none', () => {
    mount([note({ source_transcript_entry_id: ENTRY_ID, debate_time_mmss: null })]);

    expect(jumpButton()?.getAttribute('aria-label')).toBe('Jump to the quoted line');
  });

  it('emits a reveal for the quoted entry when clicked', () => {
    const revealed = vi.fn();
    unsubscribes.push(onTranscriptReveal(revealed));
    mount([note({ source_transcript_entry_id: ENTRY_ID })]);

    act(() => {
      jumpButton()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(revealed).toHaveBeenCalledWith({ entryId: ENTRY_ID });
  });
});

/**
 * WCAG 2.2 SC 2.5.8 wants a 24x24 CSS px target. With no time on the note
 * the whole control is the ❝ glyph at text-xs, roughly 12x16 — and this is a
 * new control a speaker clicks under time pressure, mid-debate.
 */
describe('RebuttalChecklist jump target size', () => {
  it('gives the jump button a target big enough to hit', () => {
    mount([
      note({ source_transcript_entry_id: ENTRY_ID, debate_time_mmss: null }),
    ]);

    const cls = jumpButton()!.className;
    expect(cls).toContain('min-h-6');
    expect(cls).toContain('min-w-6');
  });
});
