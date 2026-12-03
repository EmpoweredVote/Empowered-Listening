// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SegmentTimeline } from './SegmentTimeline';
import { useDebateStore, type DebateSegmentRow, type DebateSpeakerRow } from '@/store/debateStore';
import { resetClock } from '@/lib/debate/clock';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');

function speaker(id: string, role: 'affirmative' | 'negative', name: string, prep: number, bonus: number): DebateSpeakerRow {
  return {
    id, debate_id: 'd', user_id: null, role, display_name: name,
    prep_time_seconds: prep, bonus_time_seconds: bonus, livekit_identity: id,
  };
}

function segment(over: Partial<DebateSegmentRow>): DebateSegmentRow {
  return {
    id: 's1', debate_id: 'd', sequence_order: 2, segment_type: 'negative_constructive',
    speaker_id: 'neg', status: 'upcoming', allocated_seconds: 420,
    bonus_seconds_used: 0, actual_start: null, actual_end: null, end_time: null,
    prep_time_end_time: null, paused_remaining_seconds: null,
    prep_speaker_id: null, prep_started_at: null,
    prep_pool_seconds_used: 0, prep_bonus_seconds_used: 0,
    ...over,
  } as DebateSegmentRow;
}

let container: HTMLDivElement;
let root: Root;

function load(segments: DebateSegmentRow[]) {
  useDebateStore.getState().reset();
  useDebateStore.getState().setInitialSnapshot({
    debate: { id: 'd', status: 'live', livekit_room_name: null, between_segments: 'prep' } as never,
    segments,
    speakers: [speaker('aff', 'affirmative', 'Ada', 240, 60), speaker('neg', 'negative', 'Ben', 100, 30)],
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<SegmentTimeline />));
  return container;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetClock();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('SegmentTimeline prep announcement', () => {
  it('names whose prep is running and how much is left', () => {
    // 20s elapsed of a 100s pool + 30s bonus = 110s left.
    const el = load([
      segment({ prep_speaker_id: 'neg', prep_started_at: new Date(NOW - 20_000).toISOString() }),
    ]);
    const note = el.querySelector('[data-prep-status]');
    expect(note?.textContent).toContain('Ben');
    expect(note?.textContent).toContain('Negative');
    expect(note?.textContent).toContain('1:50');
    expect(el.textContent).not.toContain('Debate complete');
  });

  it('counts down as the clock ticks', () => {
    const el = load([
      segment({ prep_speaker_id: 'neg', prep_started_at: new Date(NOW).toISOString() }),
    ]);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(el.querySelector('[data-prep-status]')?.textContent).toContain('2:00');
  });

  it('never shows less than zero', () => {
    const el = load([
      segment({ prep_speaker_id: 'neg', prep_started_at: new Date(NOW - 999_000).toISOString() }),
    ]);
    expect(el.querySelector('[data-prep-status]')?.textContent).toContain('0:00');
  });

  it('says nothing about prep when prep_started_at is null, even with a prep seat named', () => {
    const el = load([segment({ prep_speaker_id: 'neg', prep_started_at: null })]);
    expect(el.querySelector('[data-prep-status]')).toBeNull();
  });

  it('does not read a Pause as prep', () => {
    const el = load([
      segment({
        status: 'paused', speaker_id: 'neg', paused_remaining_seconds: 200,
        // stale leftovers from the old model must not matter
        prep_time_end_time: new Date(NOW + 60_000).toISOString(),
      }),
    ]);
    expect(el.querySelector('[data-prep-status]')).toBeNull();
    expect(el.textContent).not.toContain('Prep');
    expect(el.querySelector('[data-paused-status]')?.textContent).toContain('Paused');
  });
});
