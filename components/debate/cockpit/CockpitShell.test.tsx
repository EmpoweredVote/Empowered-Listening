// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CockpitShell } from './CockpitShell';
import {
  useDebateStore,
  type DebateSegmentRow,
  type DebateSpeakerRow,
} from '@/store/debateStore';
import type { LDSegmentType } from '@/lib/debate/segments';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const AFFIRMATIVE: DebateSpeakerRow = {
  id: 'spk-aff',
  debate_id: 'deb-1',
  user_id: 'user-aff',
  role: 'affirmative',
  display_name: 'Ada',
  bonus_time_seconds: 60,
  prep_time_seconds: 240,
  livekit_identity: 'aff',
};

const NEGATIVE: DebateSpeakerRow = {
  ...AFFIRMATIVE,
  id: 'spk-neg',
  user_id: 'user-neg',
  role: 'negative',
  display_name: 'Grace',
  livekit_identity: 'neg',
};

/**
 * Places one segment, plus both debaters, in the store. `endsInMs` is relative
 * to now, so a negative value is a segment whose deadline has already passed.
 */
function seedSegment(args: {
  segmentType: LDSegmentType;
  sequenceOrder: number;
  allocatedSeconds: number;
  endsInMs: number;
  status?: DebateSegmentRow['status'];
  speakerId?: string | null;
}) {
  const segment: DebateSegmentRow = {
    id: 'seg-1',
    debate_id: 'deb-1',
    segment_type: args.segmentType,
    speaker_id: args.speakerId === undefined ? AFFIRMATIVE.id : args.speakerId,
    sequence_order: args.sequenceOrder,
    allocated_seconds: args.allocatedSeconds,
    bonus_seconds_used: 0,
    actual_start: new Date(Date.now() - 1000).toISOString(),
    actual_end: null,
    status: args.status ?? 'active',
    end_time: new Date(Date.now() + args.endsInMs).toISOString(),
    prep_time_end_time: null,
    paused_remaining_seconds: null,
  };
  useDebateStore.setState({
    debate: { id: 'deb-1', status: 'live', livekit_room_name: 'room-1' },
    segments: { [segment.id]: segment },
    speakers: { [AFFIRMATIVE.id]: AFFIRMATIVE, [NEGATIVE.id]: NEGATIVE },
    snapshotError: null,
  });
}

function seedNoSegment() {
  useDebateStore.setState({
    debate: { id: 'deb-1', status: 'live', livekit_room_name: 'room-1' },
    segments: {},
    speakers: { [AFFIRMATIVE.id]: AFFIRMATIVE, [NEGATIVE.id]: NEGATIVE },
    snapshotError: null,
  });
}

function render(viewerRole: 'affirmative' | 'negative' | 'moderator' = 'affirmative') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <CockpitShell
        viewerRole={viewerRole}
        mySpeakerId={viewerRole === 'affirmative' ? AFFIRMATIVE.id : NEGATIVE.id}
        topic="Resolved: municipal broadband"
        stage={<div data-testid="stage">stage</div>}
        transcript={<div data-testid="transcript">transcript</div>}
        aside={<div data-testid="aside">notes</div>}
        asideLabel="Notes"
        controls={<button type="button">End segment</button>}
      />,
    ),
  );
  return container;
}

function zone(el: HTMLElement, name: 'transcript' | 'notes'): HTMLElement {
  const found = el.querySelector<HTMLElement>(`[data-zone="${name}"]`);
  if (!found) throw new Error(`no ${name} zone`);
  return found;
}

function timerState(el: HTMLElement): string | null {
  return el.querySelector('[data-timer-state]')?.getAttribute('data-timer-state') ?? null;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  useDebateStore.getState().reset();
});

describe('CockpitShell', () => {
  it('folds both zones while the viewer holds the floor and opens them while the opponent speaks', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
    const mine = render('affirmative');
    expect(zone(mine, 'transcript').getAttribute('data-collapsed')).toBe('true');
    expect(zone(mine, 'notes').getAttribute('data-collapsed')).toBe('true');

    act(() => root!.unmount());
    container!.remove();

    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 420,
      endsInMs: 300_000,
      speakerId: NEGATIVE.id,
    });
    const theirs = render('affirmative');
    expect(zone(theirs, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(theirs, 'notes').getAttribute('data-collapsed')).toBe('false');
  });

  it('flips only the zone whose toggle was clicked', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
    const el = render('affirmative');
    const toggle = el.querySelector<HTMLButtonElement>('[data-zone-toggle="transcript"]')!;

    act(() => {
      toggle.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');
  });

  /** A collapsed zone is a rail, not a removal: its contents must survive the fold. */
  it('keeps a collapsed zone and its contents in the document', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
    const el = render('affirmative');
    const notes = zone(el, 'notes');
    expect(notes.getAttribute('data-collapsed')).toBe('true');
    expect(notes.style.display).not.toBe('none');
    expect(el.querySelector('[data-testid="aside"]')).not.toBeNull();
  });

  it('carries the segment timer state on the root', () => {
    // A tenth of the allotment left is red_mode, per segmentTimerState.
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 600,
      endsInMs: 60_000,
      speakerId: NEGATIVE.id,
    });
    expect(timerState(render('affirmative'))).toBe('red_mode');
  });

  it('reads expired once the deadline is behind the clock', () => {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 600,
      endsInMs: -5_000,
      speakerId: NEGATIVE.id,
    });
    const el = render('affirmative');
    expect(timerState(el)).toBe('expired');
    // The overrun readout counts up, and its pulse is gated on motion-safe.
    expect(el.querySelector('[data-segment-clock]')?.textContent).toContain('+0:0');
    const pulse = el.querySelector('[data-expired-pulse]');
    expect(pulse).not.toBeNull();
    expect(pulse!.className).toContain('motion-safe:');
  });

  /** Review Focus 3: before the first segment starts there is nothing to fold. */
  it('renders with both zones open and a normal clock when no segment is active', () => {
    seedNoSegment();
    const el = render('affirmative');
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');
    expect(timerState(el)).toBe('normal');
    expect(el.querySelector('[data-expired-pulse]')).toBeNull();
  });

  it('expands a collapsed zone before focusing it from the keyboard', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
    const el = render('affirmative');
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('true');

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
    });

    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(document.activeElement).toBe(zone(el, 'transcript'));
  });

  /** Without the guard a speaker typing a note would jump out of the textarea. */
  it('ignores a shortcut typed into a text field', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
    const el = render('affirmative');
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    field.focus();

    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
    });

    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('true');
    expect(document.activeElement).toBe(field);
    field.remove();
  });
});
