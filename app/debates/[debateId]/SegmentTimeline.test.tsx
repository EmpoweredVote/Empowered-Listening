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

function load(segments: DebateSegmentRow[], debateStatus: 'live' | 'completed' = 'live') {
  useDebateStore.getState().reset();
  useDebateStore.getState().setInitialSnapshot({
    debate: { id: 'd', status: debateStatus, livekit_room_name: null, between_segments: 'prep' } as never,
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
  /**
   * 🔴 An observer reads what the debater reads: the prep pool alone, not the
   * prep pool plus the bonus pool. 20s elapsed of Ben's 100s pool leaves 1:20
   * — the 30s bonus is a second pool and is not in this number. Chris's call,
   * 2026-12-03.
   */
  it('names whose prep is running and how much of that pool is left', () => {
    const el = load([
      segment({ prep_speaker_id: 'neg', prep_started_at: new Date(NOW - 20_000).toISOString() }),
    ]);
    const note = el.querySelector('[data-prep-status]');
    expect(note?.textContent).toContain('Ben');
    expect(note?.textContent).toContain('Negative');
    expect(note?.textContent).toContain('prep time');
    expect(note?.textContent).toContain('1:20');
    expect(note?.textContent).not.toContain('1:50');
    expect(el.textContent).not.toContain('Debate complete');
  });

  it('counts down as the clock ticks', () => {
    const el = load([
      segment({ prep_speaker_id: 'neg', prep_started_at: new Date(NOW).toISOString() }),
    ]);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(el.querySelector('[data-prep-status]')?.textContent).toContain('1:30');
  });

  /**
   * 🔴 The pivot, as the observer sees it: once the pool is gone the note
   * says *bonus* time and counts the bonus pool, which is the same event the
   * debater's clock turns red for. 110s in is 10s into Ben's 30s bonus.
   */
  it('says bonus time, and counts the bonus pool, once the prep pool is gone', () => {
    const el = load([
      segment({ prep_speaker_id: 'neg', prep_started_at: new Date(NOW - 110_000).toISOString() }),
    ]);
    const note = el.querySelector('[data-prep-status]');
    expect(note?.textContent).toContain('is using bonus time');
    expect(note?.textContent).toContain('0:20');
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

describe('SegmentTimeline status row outside a segment', () => {
  /**
   * A live debate spends the gap between segments with nothing active and no
   * prep claimed — unbounded under "Moderator's call". It must not say the
   * debate is over.
   */
  it('does not say "Debate complete" in the gap between segments', () => {
    const el = load([
      segment({ id: 's0', sequence_order: 1, status: 'completed' }),
      segment({ id: 's1', sequence_order: 2, status: 'upcoming' }),
    ]);
    expect(el.textContent).not.toContain('Debate complete');
    expect(el.querySelector('[data-between-status]')).not.toBeNull();
  });

  /**
   * A live debate before its first segment starts is reachable: the snapshot
   * route admits status 'live'. Every segment is upcoming.
   */
  it('does not say "Debate complete" for a live debate that has not started', () => {
    const el = load([
      segment({ id: 's0', sequence_order: 1, status: 'upcoming' }),
      segment({ id: 's1', sequence_order: 2, status: 'upcoming' }),
    ]);
    expect(el.textContent).not.toContain('Debate complete');
  });

  it('says "Debate complete" once every segment is completed', () => {
    const el = load(
      [
        segment({ id: 's0', sequence_order: 1, status: 'completed' }),
        segment({ id: 's1', sequence_order: 2, status: 'completed' }),
      ],
      'completed',
    );
    expect(el.textContent).toContain('Debate complete');
  });
});
