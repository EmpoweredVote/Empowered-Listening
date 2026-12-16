// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotesPanel } from './NotesPanel';
import { useNotesStore, type NoteRow } from '@/store/notesStore';

/**
 * The checklist follows the seat, not the tier — issue #154.
 *
 * A speaker on the `inform` tier used to be shown an upgrade prompt where their
 * rebuttal checklist belongs. The two gates are now separate: the checklist is
 * keyed on holding a debater seat, and ordinary note-taking stays
 * Connected-and-up. These pin both halves for every seat/tier pairing that
 * matters, so collapsing the gates back together fails here first.
 */

const role = vi.hoisted(() => ({
  current: {
    userId: 'user-aff' as string | null,
    userRole: 'speaker' as 'speaker' | 'moderator' | 'observer' | 'anonymous',
    tier: 'inform' as 'inform' | 'connected' | 'empowered' | null,
    token: 'tok' as string | null,
    loading: false,
  },
}));
vi.mock('@/hooks/useUserRole', () => ({ useUserRole: () => role.current }));

const DEBATE_ID = 'debate-1';

function note(id: string, content: string, rebuttal_order: number | null): NoteRow {
  return {
    id,
    debate_id: DEBATE_ID,
    content,
    debate_time_mmss: null,
    created_at: `2026-12-16T00:00:0${id.slice(-1)}Z`,
    updated_at: null,
    is_edited: false,
    rebuttal_order,
    source_transcript_entry_id: null,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The mount effect loads notes; hand back the ones already in the store so
  // the load does not clear what the test seeded.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ notes: useNotesStore.getState().notes }),
    })),
  );
  useNotesStore.getState().setNotes([note('n1', 'ferries are expensive', 0)]);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  useNotesStore.getState().setNotes([]);
});

async function render() {
  await act(async () => {
    root.render(<NotesPanel debateId={DEBATE_ID} />);
  });
}

function text(): string {
  return container.textContent ?? '';
}

/** Anything that lets the viewer write an ordinary note. */
function notesEditor(): Element | null {
  return (
    container.querySelector('textarea[aria-label="Note input"]') ??
    container.querySelector('button[aria-label="Add note"]') ??
    Array.from(container.querySelectorAll('button')).find((b) =>
      /press N to add a note/i.test(b.textContent ?? ''),
    ) ??
    null
  );
}

describe('NotesPanel — the checklist follows the seat, not the tier (#154)', () => {
  it('gives an inform-tier speaker the checklist and no notes editor', async () => {
    role.current = { userId: 'user-aff', userRole: 'speaker', tier: 'inform', token: 'tok', loading: false };
    await render();

    expect(text()).toContain('Rebuttal checklist');
    expect(container.querySelector('ul[aria-label="Rebuttal checklist"]')).not.toBeNull();
    expect(text()).toContain('ferries are expensive');
    expect(container.querySelector('[aria-label^="Mark as addressed"]')).not.toBeNull();

    expect(notesEditor()).toBeNull();
    expect(text()).toContain('Upgrade to Connected to take other notes');
  });

  it('still opens no notes editor when an inform-tier speaker presses N', async () => {
    role.current = { userId: 'user-aff', userRole: 'speaker', tier: 'inform', token: 'tok', loading: false };
    await render();
    await act(async () => {
      window.dispatchEvent(new Event('notes:focus-input'));
    });
    expect(notesEditor()).toBeNull();
  });

  it('gives a connected speaker both the checklist and the notes editor', async () => {
    role.current = { userId: 'user-aff', userRole: 'speaker', tier: 'connected', token: 'tok', loading: false };
    await render();

    expect(container.querySelector('ul[aria-label="Rebuttal checklist"]')).not.toBeNull();
    expect(notesEditor()).not.toBeNull();
    expect(text()).not.toContain('Upgrade to Connected');
  });

  it('keeps an inform-tier observer gated, with no checklist', async () => {
    role.current = { userId: 'user-obs', userRole: 'observer', tier: 'inform', token: 'tok', loading: false };
    await render();

    expect(text()).not.toContain('Rebuttal checklist');
    expect(notesEditor()).toBeNull();
    expect(text()).toContain('Upgrade to Connected to take notes.');
  });
});
