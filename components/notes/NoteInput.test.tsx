// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NoteInput } from './NoteInput';
import { PlaybackOffsetProvider } from '@/hooks/usePlaybackOffset';
import { useDebateStore, type DebateSegmentRow } from '@/store/debateStore';
import { useNotesStore } from '@/store/notesStore';
import { resetClock } from '@/lib/debate/clock';

const NOW = Date.parse('2026-12-16T19:00:00.000Z');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function segment(over: Partial<DebateSegmentRow>): DebateSegmentRow {
  return {
    id: 's1', debate_id: 'd', sequence_order: 1, segment_type: 'affirmative_constructive',
    speaker_id: 'aff', status: 'upcoming', allocated_seconds: 360,
    bonus_seconds_used: 0, actual_start: null, actual_end: null, end_time: null,
    prep_time_end_time: null, paused_remaining_seconds: null,
    prep_speaker_id: null, prep_started_at: null, prep_paused_at: null,
    prep_pool_seconds_used: 0, prep_bonus_seconds_used: 0,
    ...over,
  } as DebateSegmentRow;
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

function mount(segments: DebateSegmentRow[], offsetMs: number | null) {
  useDebateStore.getState().reset();
  useDebateStore.getState().setInitialSnapshot({
    debate: { id: 'd', status: 'live', livekit_room_name: null, between_segments: 'prep' } as never,
    segments,
    speakers: [],
  });

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  const input = <NoteInput debateId="d" token="t" />;
  act(() => {
    root.render(
      offsetMs === null
        ? input
        : <PlaybackOffsetProvider offsetMs={offsetMs}>{input}</PlaybackOffsetProvider>,
    );
  });
  return container;
}

/** Type a note and press Enter, then settle the save. */
async function saveNote(text: string) {
  const textarea = container.querySelector('textarea')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, 'value',
    )!.set!;
    setter.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    textarea.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
}

/** The `debateTimeMmss` the component sent, from the one POST it made. */
function sentTime(): string | null {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
  return body.debateTimeMmss;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetClock();
  useNotesStore.setState({ notes: [] }, false);
  fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({
      note: {
        id: 'n1', debate_id: 'd', content: 'x', debate_time_mmss: null,
        created_at: iso(0), updated_at: null, is_edited: false,
        rebuttal_order: null, source_transcript_entry_id: null,
      },
    }),
  }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('NoteInput timestamp on a live surface', () => {
  it('stamps a note at the real elapsed time of the running segment', async () => {
    mount([segment({ status: 'active', actual_start: iso(-60_000) })], null);
    await saveNote('worth answering');
    expect(sentTime()).toBe('01:00');
  });
});

describe('NoteInput timestamp behind a delayed video', () => {
  // 🔴 The second half of #151. A note is taken about something the observer
  // just heard, but `new Date()` is twenty seconds after they heard it, so
  // the note files against a point in the transcript they have not reached —
  // and in the exported PDF it sits beside the wrong line.
  it('stamps a note where the picture is, not where the room is', async () => {
    mount([segment({ status: 'active', actual_start: iso(-60_000) })], 20_000);
    await saveNote('worth answering');
    expect(sentTime()).toBe('00:40');
  });

  // 🔴 And it is not only the elapsed time that is wrong. Twenty seconds
  // after a segment changes, the live store names the new segment while the
  // viewer is still watching the old one end, so the note would be measured
  // from a start time that, for them, has not happened: `computeDebateTimeMmss`
  // floors at zero, so every such note is stamped 00:00.
  it('measures from the segment being watched, not the one the server started', async () => {
    mount(
      [
        segment({
          id: 's0', sequence_order: 1, status: 'completed',
          actual_start: iso(-70_000), actual_end: iso(-10_000),
        }),
        segment({
          id: 's1', sequence_order: 2, segment_type: 'negative_constructive',
          status: 'active', actual_start: iso(-10_000),
        }),
      ],
      20_000,
    );
    await saveNote('worth answering');
    // Playhead is 20s back: still 50s into s0, which began 70s ago.
    expect(sentTime()).toBe('00:50');
  });

  it('sends no time when the picture is in the gap between segments', async () => {
    mount(
      [segment({ id: 's0', status: 'completed', actual_start: iso(-70_000), actual_end: iso(-30_000) })],
      20_000,
    );
    await saveNote('worth answering');
    expect(sentTime()).toBeNull();
  });
});
