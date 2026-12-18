// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SegmentTimeline } from './SegmentTimeline';
import { useDebateStore, type DebateSegmentRow, type DebateSpeakerRow } from '@/store/debateStore';
import { resetClock } from '@/lib/debate/clock';
import { PlaybackOffsetProvider } from '@/hooks/usePlaybackOffset';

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
    prep_speaker_id: null, prep_started_at: null, prep_paused_at: null,
    prep_pool_seconds_used: 0, prep_bonus_seconds_used: 0,
    ...over,
  } as DebateSegmentRow;
}

let container: HTMLDivElement;
let root: Root;

function load(
  segments: DebateSegmentRow[],
  debateStatus: 'live' | 'completed' = 'live',
  // 🔴 Ada's pools are the cockpit fixture's, 240/60, on purpose: it is what
  // lets a test here assert the same string `CockpitShell.test.tsx` asserts
  // for the same elapsed time.
  speakers: DebateSpeakerRow[] = [speaker('aff', 'affirmative', 'Ada', 240, 60), speaker('neg', 'negative', 'Ben', 100, 30)],
) {
  useDebateStore.getState().reset();
  useDebateStore.getState().setInitialSnapshot({
    debate: { id: 'd', status: debateStatus, livekit_room_name: null, between_segments: 'prep' } as never,
    segments,
    speakers,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<SegmentTimeline />));
  return container;
}

/**
 * The same, for a viewer whose picture is `offsetMs` behind the room —
 * an observer watching the HLS stream (#151).
 */
function loadDelayed(
  segments: DebateSegmentRow[],
  offsetMs: number,
  speakers: DebateSpeakerRow[] = [speaker('aff', 'affirmative', 'Ada', 240, 60), speaker('neg', 'negative', 'Ben', 100, 30)],
) {
  useDebateStore.getState().reset();
  useDebateStore.getState().setInitialSnapshot({
    debate: { id: 'd', status: 'live', livekit_room_name: null, between_segments: 'prep' } as never,
    segments,
    speakers,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <PlaybackOffsetProvider offsetMs={offsetMs}>
        <SegmentTimeline />
      </PlaybackOffsetProvider>,
    ),
  );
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
   * #163. The moderator paused Ben's prep 20s in. The audience reads the same
   * frozen figure the debater does, and is told it is paused rather than left
   * watching a clock that has stopped for no stated reason.
   */
  it('freezes a paused prep and says it is paused', () => {
    const el = load([
      segment({
        prep_speaker_id: 'neg',
        prep_started_at: new Date(NOW - 80_000).toISOString(),
        prep_paused_at: new Date(NOW - 60_000).toISOString(),
      }),
    ]);
    const note = () => el.querySelector('[data-prep-status]')?.textContent ?? '';
    expect(note()).toContain('Ben');
    expect(note()).toContain('paused');
    expect(note()).toContain('1:20');
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(note()).toContain('1:20');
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

  /**
   * 🔴 **The observer and the cockpit round the same way.** This note used
   * to `Math.ceil` where the cockpit's clock and the rail's button floor, so
   * half a second into the bonus pool the cockpit read `0:59` and this read
   * `1:00` — the one reading a viewer is never supposed to see. Ada's pools
   * here are the cockpit fixture's (240/60) and the elapsed time is the one
   * `CockpitShell.test.tsx` uses for `restarts on the bonus pool, in red, on
   * the very next second`, which asserts this same `0:59`.
   */
  it('floors, so it reads the figure the cockpit is reading', () => {
    const el = load([
      segment({ prep_speaker_id: 'aff', prep_started_at: new Date(NOW - 240_500).toISOString() }),
    ]);
    const note = el.querySelector('[data-prep-status]');
    expect(note?.textContent).toContain('Ada');
    expect(note?.textContent).toContain('is using bonus time');
    expect(note?.textContent).toContain('0:59');
    expect(note?.textContent).not.toContain('1:00');
  });

  /**
   * 🔴 The label guard, not the rule. `prepStanding` still answers `bonus` —
   * that is where the next second would come from — but there is no bonus
   * pool to pivot into, so the note must not announce one.
   */
  it('keeps saying prep time when there is no bonus pool to pivot into', () => {
    const el = load(
      [segment({ prep_speaker_id: 'neg', prep_started_at: new Date(NOW - 150_000).toISOString() })],
      'live',
      [speaker('aff', 'affirmative', 'Ada', 240, 60), speaker('neg', 'negative', 'Ben', 100, 0)],
    );
    const note = el.querySelector('[data-prep-status]');
    expect(note?.textContent).toContain('is using prep time');
    expect(note?.textContent).not.toContain('bonus');
    expect(note?.textContent).toContain('0:00');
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

/**
 * An observer's picture runs five to thirty seconds behind the room (#151).
 * The transcript is held back to it; the timeline above the transcript has to
 * agree, or the page says one segment is running while it shows another.
 */
describe('SegmentTimeline behind a delayed video', () => {
  const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

  /** s0 ran for the first minute, s1 started 10s ago and is still running. */
  function twoSegments(): DebateSegmentRow[] {
    return [
      segment({
        id: 's0', sequence_order: 1, segment_type: 'affirmative_constructive',
        speaker_id: 'aff', status: 'completed',
        actual_start: iso(-70_000), actual_end: iso(-10_000),
      }),
      segment({
        id: 's1', sequence_order: 2, segment_type: 'negative_constructive',
        speaker_id: 'neg', status: 'active',
        actual_start: iso(-10_000), actual_end: null, end_time: iso(410_000),
      }),
    ];
  }

  // 🔴 The bug, in the header rather than the transcript. The store says the
  // negative is up; the observer is still watching the affirmative finish.
  it('names the segment being watched, not the one the server has started', () => {
    const el = loadDelayed(twoSegments(), 20_000);
    expect(el.textContent).toContain('Ada');
    expect(el.textContent).not.toContain('Ben');
  });

  it('names the live segment once the picture has caught up to it', () => {
    const el = loadDelayed(twoSegments(), 5_000);
    expect(el.textContent).toContain('Ben');
  });

  it('leaves the live surfaces alone — no provider, no hold-back', () => {
    const el = load(twoSegments());
    expect(el.textContent).toContain('Ben');
  });

  it('highlights the pill the viewer is watching', () => {
    const el = loadDelayed(twoSegments(), 20_000);
    const current = el.querySelectorAll('[aria-current="step"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute('title')).toBe('Affirmative Constructive');
  });

  // 🔴 A prep announcement is a spoiler too: it says the previous segment is
  // over, and the observer has not watched it end yet.
  it('does not announce prep that has not started at the playhead', () => {
    const el = loadDelayed(
      [
        segment({
          id: 's0', sequence_order: 1, status: 'completed',
          actual_start: iso(-70_000), actual_end: iso(-5_000),
        }),
        segment({
          id: 's1', sequence_order: 2, status: 'upcoming',
          prep_speaker_id: 'neg', prep_started_at: iso(-5_000),
        }),
      ],
      20_000,
    );
    expect(el.textContent).not.toContain('prep time');
  });

  it('announces prep once the picture has reached it', () => {
    const el = loadDelayed(
      [
        segment({
          id: 's0', sequence_order: 1, status: 'completed',
          actual_start: iso(-70_000), actual_end: iso(-30_000),
        }),
        segment({
          id: 's1', sequence_order: 2, status: 'upcoming',
          prep_speaker_id: 'neg', prep_started_at: iso(-30_000),
        }),
      ],
      20_000,
    );
    expect(el.textContent).toContain('prep time');
  });

  // The last spoiler on the page: the room finishes ten seconds before the
  // observer hears the last word of the 2AR.
  it('does not say "Debate complete" while the picture is still inside the last segment', () => {
    const el = loadDelayed(
      [
        segment({
          id: 's0', sequence_order: 1, status: 'completed',
          actual_start: iso(-70_000), actual_end: iso(-5_000),
        }),
      ],
      20_000,
    );
    expect(el.textContent).not.toContain('Debate complete');
  });

  // The countdown is the other half: with the right segment named but `now`
  // still real time, the fill would run ahead of the picture inside it.
  it('counts the active segment down from where the picture is', () => {
    const atLive = loadDelayed(
      [segment({ id: 's1', sequence_order: 1, speaker_id: 'neg', status: 'active',
        actual_start: iso(-60_000), end_time: iso(60_000), allocated_seconds: 120 })],
      0,
    );
    const liveFill = atLive.querySelector('[aria-hidden="true"]')!.getAttribute('style');
    act(() => root.unmount());
    container.remove();

    const atDelayed = loadDelayed(
      [segment({ id: 's1', sequence_order: 1, speaker_id: 'neg', status: 'active',
        actual_start: iso(-60_000), end_time: iso(60_000), allocated_seconds: 120 })],
      30_000,
    );
    const delayedFill = atDelayed.querySelector('[aria-hidden="true"]')!.getAttribute('style');

    expect(liveFill).toBe('width: 50%;');
    expect(delayedFill).toBe('width: 25%;');
  });
});
