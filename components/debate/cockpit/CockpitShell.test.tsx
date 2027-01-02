// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CockpitShell } from './CockpitShell';
import { requestTranscriptReveal } from '@/lib/transcript/reveal';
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
  id?: string;
  /**
   * How long ago prep began, which seeds `prep_started_at`. Prep runs on an
   * `upcoming` row, so pass `status: 'upcoming'` with it.
   */
  prepStartedAgoMs?: number;
  /** How long ago the moderator paused that prep, which seeds `prep_paused_at` (#163). */
  prepPausedAgoMs?: number;
  /**
   * `debate_segments.prep_speaker_id`. Defaults to the seat that is *not*
   * holding the floor, because that is the normal case: the moderator offers
   * a prep button per debater whatever segment is running, so prep usually
   * belongs to the other debater. Seeding it equal to `speaker_id` makes the
   * fixture unable to detect the confusion this column exists to end.
   *
   * Settable on its own, with no `prepStartedAgoMs`, to seed the stale owner that
   * `start_segment`, `repeat_segment` and `end_segment` all leave behind.
   */
  prepSpeakerId?: string | null;
  /** What the segment clock was frozen at when prep began. */
  pausedRemainingSeconds?: number | null;
}) {
  const speakerId = args.speakerId === undefined ? AFFIRMATIVE.id : args.speakerId;
  const segment: DebateSegmentRow = {
    id: args.id ?? 'seg-1',
    debate_id: 'deb-1',
    segment_type: args.segmentType,
    speaker_id: speakerId,
    sequence_order: args.sequenceOrder,
    allocated_seconds: args.allocatedSeconds,
    bonus_seconds_used: 0,
    actual_start: new Date(Date.now() - 1000).toISOString(),
    actual_end: null,
    status: args.status ?? 'active',
    end_time: new Date(Date.now() + args.endsInMs).toISOString(),
    prep_time_end_time: null,
    paused_remaining_seconds: args.pausedRemainingSeconds ?? null,
    // The server records whose prep is running (migration 20261203000622).
    // The default is the opposite seat to the floor-holder — see above.
    prep_speaker_id:
      args.prepSpeakerId !== undefined
        ? args.prepSpeakerId
        : args.prepStartedAgoMs === undefined
          ? null
          : speakerId === AFFIRMATIVE.id
            ? NEGATIVE.id
            : AFFIRMATIVE.id,
    prep_started_at:
      args.prepStartedAgoMs === undefined ? null : new Date(Date.now() - args.prepStartedAgoMs).toISOString(),
    prep_paused_at:
      args.prepPausedAgoMs === undefined ? null : new Date(Date.now() - args.prepPausedAgoMs).toISOString(),
    prep_pool_seconds_used: 0,
    prep_bonus_seconds_used: 0,
  };
  useDebateStore.setState({
    debate: { id: 'deb-1', status: 'live', livekit_room_name: 'room-1', between_segments: 'prep', idle_warning_expires_at: null },
    segments: { [segment.id]: segment },
    speakers: { [AFFIRMATIVE.id]: AFFIRMATIVE, [NEGATIVE.id]: NEGATIVE },
    snapshotError: null,
  });
}

function seedNoSegment() {
  useDebateStore.setState({
    debate: { id: 'deb-1', status: 'live', livekit_room_name: 'room-1', between_segments: 'prep', idle_warning_expires_at: null },
    segments: {},
    speakers: { [AFFIRMATIVE.id]: AFFIRMATIVE, [NEGATIVE.id]: NEGATIVE },
    snapshotError: null,
  });
}

/**
 * The shell holds no identity of its own. Every control that depends on who
 * is looking is decided by `advanceSlot` in `DebateRoom` and arrives as the
 * `slot` prop, which is why `viewerRole` is the only thing passed here — it
 * picks labels and folds panels, and nothing else.
 */
function render(viewerRole: 'affirmative' | 'negative' | 'moderator' = 'affirmative') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <CockpitShell
        debateId="deb-1"
        viewerRole={viewerRole}
        mySpeakerId={viewerRole === 'affirmative' ? AFFIRMATIVE.id : NEGATIVE.id}
        topic="Resolved: municipal broadband"
        stage={<div data-testid="stage">stage</div>}
        transcript={<div data-testid="transcript">transcript</div>}
        aside={
          // A focusable control, because the real aside is NotesPanel: a folded
          // zone must not leave one of those in the tab order.
          <div data-testid="aside">
            <textarea data-testid="aside-field" defaultValue="half-typed" />
            {/* Not a text field, so a shortcut pressed while it holds focus
                is not swallowed — the one way a zone can still fold out from
                under the caret now that nothing folds itself. */}
            <button type="button" data-testid="aside-button">
              Export
            </button>
          </div>
        }
        // The decision is `DebateRoom`'s — the shell only threads it to the
        // header — so the empty one is what this file renders throughout.
        slot={{ action: null, repeat: null, pause: null }}
        controls={<button type="button">End debate</button>}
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

function zoneContent(el: HTMLElement, name: 'transcript' | 'notes'): HTMLElement {
  const found = el.querySelector<HTMLElement>(`[data-zone-content="${name}"]`);
  if (!found) throw new Error(`no ${name} zone content`);
  return found;
}

function timerState(el: HTMLElement): string | null {
  return el.querySelector('[data-timer-state]')?.getAttribute('data-timer-state') ?? null;
}

beforeEach(() => {
  // Makes React complain about any update that escapes act(), which is what
  // turns the fake interval below into a real guard rather than a hope.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Only the interval: the shell's own 200ms tick would otherwise fire a
  // setState outside act() in any test whose render outlives it, which is a
  // warning that appears on a slow CI runner and not on a fast laptop.
  // Date and React's scheduler are left alone on purpose.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  useDebateStore.getState().reset();
  vi.useRealTimers();
});

describe('CockpitShell', () => {
  /**
   * #221. Both zones used to fold the moment the viewer took the floor.
   * Chris Andrews's did, mid-sitting, and he had touched nothing — so there
   * was no choice of his to carry forward and nothing but the default to
   * blame. Nothing recedes on its own now.
   */
  it('leaves both zones open whoever holds the floor', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
    const mine = render('affirmative');
    expect(zone(mine, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(mine, 'notes').getAttribute('data-collapsed')).toBe('false');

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

  /** Cross-examination folded the notes for both sides. It no longer does. */
  it('leaves both zones open during cross-examination', () => {
    seedSegment({
      id: 'seg-cx',
      segmentType: 'cross_examination_by_aff',
      sequenceOrder: 4,
      allocatedSeconds: 180,
      endsInMs: 120_000,
      speakerId: null,
    });
    const el = render('affirmative');
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');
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

    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('true');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');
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
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="notes"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    const notes = zone(el, 'notes');
    expect(notes.getAttribute('data-collapsed')).toBe('true');
    // Neither the zone nor its contents may be removed from the layout, which
    // is how a half-typed note would be lost.
    expect(notes.classList.contains('hidden')).toBe(false);
    expect(zoneContent(el, 'notes').classList.contains('hidden')).toBe(false);
    expect(el.querySelector<HTMLTextAreaElement>('[data-testid="aside-field"]')?.value).toBe(
      'half-typed',
    );
  });

  /**
   * The fold clips rather than hides, so without `inert` every control inside a
   * folded zone stays tabbable: a speaker tabbing out of the stage would land
   * in a zero-size textarea and type into nothing. jsdom does not implement
   * `inert`'s focus behaviour, so what is pinned here is that the attribute is
   * on the folded wrapper and off the open one.
   */
  it('takes a folded zone out of the tab order without unmounting it', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
    const el = render('affirmative');
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="notes"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');
    expect(zoneContent(el, 'notes').hasAttribute('inert')).toBe(true);
    // Still mounted: `inert` is what buys both.
    expect(el.querySelector('[data-testid="aside-field"]')).not.toBeNull();

    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="notes"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });

    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');
    expect(zoneContent(el, 'notes').hasAttribute('inert')).toBe(false);
  });

  /**
   * An effect clearing the override when the segment changes would pass every
   * other test here, because they all toggle and assert inside one phase. It
   * would fail the second half of this one. Staleness is `resolveCockpitPanels`'
   * job, by comparison; the shell stores the override and leaves it alone.
   */
  it('keeps a stored override through a pause it does not apply to', () => {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 420,
      endsInMs: 300_000,
      speakerId: NEGATIVE.id,
    });
    const el = render('affirmative');
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');

    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="transcript"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('true');

    // 🔴 The moderator stops the clock. Nobody is delivering a speech, so
    // everything comes back — the one boundary a choice does not cross.
    act(() => {
      seedSegment({
        segmentType: 'negative_constructive',
        sequenceOrder: 3,
        allocatedSeconds: 420,
        endsInMs: 300_000,
        speakerId: NEGATIVE.id,
        status: 'paused',
      });
    });
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');

    // And back on resume: the choice was stored, not cleared, which it would
    // not be had an effect reached in and wiped it on the way past.
    act(() => {
      seedSegment({
        segmentType: 'negative_constructive',
        sequenceOrder: 3,
        allocatedSeconds: 420,
        endsInMs: 240_000,
        speakerId: NEGATIVE.id,
      });
    });
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('true');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');
  });

  /**
   * #221, the ask itself: "if you have your panels out at the end of the last
   * section, they should remain in the same spot for the next section". The
   * gap in the middle is part of it — under `prep` a segment completes, prep
   * runs, and the next one starts, and a choice that did not survive all
   * three would survive nothing.
   */
  it('carries a fold across a segment boundary and the gap between', () => {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 420,
      endsInMs: 300_000,
      speakerId: NEGATIVE.id,
    });
    const el = render('affirmative');

    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="notes"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');

    // The gap: nothing is running.
    act(() => seedNoSegment());
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');

    // The next segment, and it is the viewer's own — which is exactly where
    // the panels used to disappear.
    act(() => {
      seedSegment({
        id: 'seg-1ar',
        segmentType: 'affirmative_rebuttal_1',
        sequenceOrder: 5,
        allocatedSeconds: 240,
        endsInMs: 200_000,
      });
    });
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
  });

  /**
   * A fold can still take the focus out from under someone. `inert` blurs
   * whatever was inside the zone and focus falls to `document`, where `v`,
   * `t` and `n` are live — so the next keystrokes start jumping between
   * zones. It goes to the stage, which is always open and always scrollable.
   *
   * 🔴 The fold is no longer automatic, and this did not become dead code
   * with it — #221 moved where the hazard lives rather than removing it. The
   * chevron leaves focus on itself, outside the clipped region, and the
   * `t`/`n` shortcuts only ever expand. What still folds a zone out from
   * under a caret is **resuming**: you fold your notes while speaking, the
   * moderator stops the clock and they come back, you click into them, and
   * the clock restarts — at which point your own earlier choice applies
   * again and closes the zone you are standing in.
   */
  it('moves focus to the stage when a zone folds under it on resume', () => {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 420,
      endsInMs: 300_000,
      speakerId: NEGATIVE.id,
    });
    const el = render('affirmative');

    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="notes"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');

    // The clock stops: the notes come back.
    act(() => {
      seedSegment({
        segmentType: 'negative_constructive',
        sequenceOrder: 3,
        allocatedSeconds: 420,
        endsInMs: 300_000,
        speakerId: NEGATIVE.id,
        status: 'paused',
      });
    });
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');

    const field = el.querySelector<HTMLTextAreaElement>('[data-testid="aside-field"]')!;
    act(() => field.focus());
    expect(document.activeElement).toBe(field);

    // And restarts, which reapplies the fold the speaker is now inside.
    act(() => {
      seedSegment({
        segmentType: 'negative_constructive',
        sequenceOrder: 3,
        allocatedSeconds: 420,
        endsInMs: 240_000,
        speakerId: NEGATIVE.id,
      });
    });

    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');
    expect(document.activeElement).toBe(el.querySelector('[data-zone="stage"]'));
  });

  it('leaves focus alone when the fold did not take it', () => {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 420,
      endsInMs: 300_000,
      speakerId: NEGATIVE.id,
    });
    const el = render('affirmative');
    // The notes chevron: in the zone, but outside the part that gets clipped
    // and inerted, so it stays visible and focusable through the fold.
    const outside = el.querySelector<HTMLButtonElement>('[data-zone-toggle="notes"]')!;
    act(() => outside.focus());

    act(() => {
      outside.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');
    expect(document.activeElement).toBe(outside);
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

  /**
   * Prep runs on an `upcoming` row with `prep_started_at` set, and its
   * owner's pool and bonus stay whole until it ends. The header counts the
   * pool down, pivots, and counts the bonus down — two numbers, never summed.
   */
  function seedPrep(args: { startedAgoMs: number; pausedAgoMs?: number; prepPool?: number; bonus?: number }) {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 600,
      endsInMs: 0,
      status: 'upcoming',
      speakerId: NEGATIVE.id,
      prepSpeakerId: AFFIRMATIVE.id,
      prepStartedAgoMs: args.startedAgoMs,
      prepPausedAgoMs: args.pausedAgoMs,
    });
    useDebateStore.setState({
      speakers: {
        [AFFIRMATIVE.id]: {
          ...AFFIRMATIVE,
          prep_time_seconds: args.prepPool ?? 240,
          bonus_time_seconds: args.bonus ?? 60,
        },
        [NEGATIVE.id]: NEGATIVE,
      },
    });
  }

  it('counts the prep pool down, and does not add the bonus to it', () => {
    // 240s pool, 60s gone, and a half second of headroom for the floor. The
    // 60s bonus is a second pool and is nowhere in this reading: 3:00, not
    // 4:00. Chris's call, 2026-12-03.
    seedPrep({ startedAgoMs: 59_500 });
    const el = render('negative');
    expect(el.querySelector('[data-prep-clock]')?.textContent).toBe('3:00');
    expect(el.querySelector('[data-prep-label]')?.textContent).toBe('Prep · Ada');
    // Inside the pool, nothing is costing anyone: no red.
    expect(timerState(el)).toBe('normal');
    expect(el.querySelector('[data-expired-pulse]')).toBeNull();
    expect(el.querySelector('[data-prep-clock]')!.className).not.toContain('text-red');
  });

  /**
   * 🔴 **The pivot and the red land on the same second.** `prepStanding`
   * hands over to the bonus pool at `elapsed >= pool` and `prepTimerState`
   * goes red at `elapsed > pool`; the clock renders every 200ms and both
   * readings here are a half second past the boundary, so the label, the
   * number and the colour all change together. The single frame between them
   * is the one at which `prepCharge` has charged nothing to bonus yet.
   */
  it('reads 0:00 on the prep pool for its last second, still in sky', () => {
    seedPrep({ startedAgoMs: 239_500 });
    const el = render('negative');
    expect(el.querySelector('[data-prep-label]')?.textContent).toBe('Prep · Ada');
    expect(el.querySelector('[data-prep-clock]')?.textContent).toBe('0:00');
    expect(timerState(el)).toBe('normal');
    expect(el.querySelector('[data-prep-clock]')!.className).not.toContain('text-red');
  });

  /**
   * Half a second past the pool. The clock has restarted on the 60-second
   * bonus pool rather than carrying on through zero — `0:59`, not the `4:00`
   * a `5:00` total would have been showing here — and the red arrives with
   * it. `1:00` exists only at the exact instant of the pivot, because every
   * clock on this page floors.
   */
  it('restarts on the bonus pool, in red, on the very next second', () => {
    seedPrep({ startedAgoMs: 240_500 });
    const el = render('negative');
    expect(el.querySelector('[data-prep-label]')?.textContent).toBe('Bonus · Ada');
    expect(el.querySelector('[data-prep-clock]')?.textContent).toBe('0:59');
    expect(timerState(el)).toBe('expired');
    expect(el.querySelector('[data-prep-clock]')!.className).toContain('text-red-400');
    expect(el.querySelector('[data-prep-label]')!.className).toContain('text-red-400');
  });

  /**
   * 🔴 The label guard, not the rule. `prepStanding` answers `bonus` the
   * instant the prep pool is spent, whatever the balance, and it is right to
   * — that is where the next second would come from, and three surfaces
   * depend on the answer. But announcing `Bonus · Ada 0:00` names a pool at
   * the moment it does not exist, on a readout that used to say `Prep`. The
   * red stays: the prep has outrun its pool, which is a real thing to say.
   */
  it('does not announce a bonus pool that is not there', () => {
    seedPrep({ startedAgoMs: 250_000, bonus: 0 });
    const el = render('negative');
    expect(el.querySelector('[data-prep-label]')?.textContent).toBe('Prep · Ada');
    expect(el.querySelector('[data-prep-clock]')?.textContent).toBe('0:00');
    expect(timerState(el)).toBe('expired');
  });

  it('turns the whole page red, for everyone, once prep reaches the bonus', () => {
    // 250s in: ten seconds into the 60s bonus pool, so 50s of *that* pool is
    // left. The clock restarted at the pivot and is counting the second pool.
    seedPrep({ startedAgoMs: 249_500 });
    for (const role of ['affirmative', 'negative', 'moderator'] as const) {
      const el = render(role);
      expect(timerState(el)).toBe('expired');
      expect(el.querySelector('[data-prep-label]')?.textContent).toBe('Bonus · Ada');
      expect(el.querySelector('[data-prep-clock]')?.textContent).toBe('0:50');
      expect(el.querySelector('[data-prep-clock]')!.className).toContain('text-red-400');
      const pulse = el.querySelector('[data-expired-pulse]');
      expect(pulse).not.toBeNull();
      expect(pulse!.className).toContain('motion-safe:');
      act(() => root?.unmount());
      container?.remove();
      container = null;
      root = null;
    }
  });

  /**
   * #163. Prep began 100s ago and the moderator paused it 60s ago: 40s have
   * run, which is all the server will charge, so the clock reads 3:20 — not
   * the 2:20 a clock still counting from `prep_started_at` would show.
   */
  it('freezes a paused prep at the moment of the pause, and says it is paused', () => {
    seedPrep({ startedAgoMs: 100_000, pausedAgoMs: 60_000 });
    for (const role of ['affirmative', 'negative', 'moderator'] as const) {
      const el = render(role);
      expect(el.querySelector('[data-prep-clock]')?.textContent).toBe('3:20');
      expect(el.querySelector('[data-prep-label]')?.textContent).toBe('Prep · Ada');
      expect(el.querySelector('[data-paused]')?.textContent).toMatch(/paused/i);
      act(() => root?.unmount());
      container?.remove();
      container = null;
      root = null;
    }
  });

  it('shows no Paused badge on a prep that is running', () => {
    seedPrep({ startedAgoMs: 59_500 });
    const el = render('moderator');
    expect(el.querySelector('[data-paused]')).toBeNull();
  });

  it('a moderator pause is a pause, not prep at 0:00, and says so', () => {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 600,
      endsInMs: -1_000,
      status: 'paused',
      speakerId: NEGATIVE.id,
      pausedRemainingSeconds: 312,
    });
    const el = render('affirmative');
    expect(el.querySelector('[data-prep-clock]')).toBeNull();
    expect(el.querySelector('[data-paused]')?.textContent).toMatch(/paused/i);
    expect(el.querySelector('[data-segment-clock]')?.textContent).toBe('5:12');
    // And a pause does not light the frame.
    expect(timerState(el)).toBe('normal');
  });

  it('shows no prep clock while a segment is running', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      // Half a second of headroom: the clock floors, and the gap between
      // seeding and rendering is real time.
      endsInMs: 300_500,
    });
    const el = render('affirmative');
    expect(el.querySelector('[data-prep-clock]')).toBeNull();
    expect(el.querySelector('[data-segment-clock]')?.textContent).toContain('5:00');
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
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="transcript"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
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
    // Folded by hand, so there is something for the ignored shortcut to fail
    // to undo.
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="transcript"]')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });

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

  describe('idle check-in banner', () => {
    const deadline = () => new Date(Date.now() + 107_000).toISOString();
    const seedDebate = (status: string, expiresAt: string | null) => {
      seedNoSegment();
      useDebateStore.setState({
        debate: {
          id: 'deb-1',
          status: status as 'live',
          livekit_room_name: 'room-1',
          between_segments: 'prep',
          idle_warning_expires_at: expiresAt,
        },
      });
    };

    it.each(['affirmative', 'negative', 'moderator'] as const)(
      'asks a %s seat whether anyone is still here',
      role => {
        seedDebate('live', deadline());
        const el = render(role);
        const banner = el.querySelector('[data-idle-check-in]');
        expect(banner?.textContent).toMatch(/will end in 1:4[5-7]./);
      },
    );

    it('shows nothing for a completed debate that still carries a deadline', () => {
      seedDebate('completed', deadline());
      expect(render('moderator').querySelector('[data-idle-check-in]')).toBeNull();
    });

    it('shows nothing when no warning stands', () => {
      seedDebate('live', null);
      expect(render('moderator').querySelector('[data-idle-check-in]')).toBeNull();
    });
  });
});

/**
 * #243. A rebuttal item can ask the transcript to show the line it quotes.
 * A folded zone stays mounted, clipped and inert, so the scroll succeeds
 * against a zero-size box and the speaker sees nothing happen -- on the main
 * debater surface. The shell listens for the same event the panel does.
 */
describe('CockpitShell transcript reveal', () => {
  const ENTRY_ID = 'aaaaaaaa-5f74-4f57-bf5e-db10083b27df';

  function runningSegment() {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_000,
    });
  }

  it('opens a folded transcript zone when a line is revealed', () => {
    runningSegment();
    const el = render('affirmative');

    act(() => {
      el.querySelector<HTMLButtonElement>('[data-zone-toggle="transcript"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('true');

    act(() => {
      requestTranscriptReveal(ENTRY_ID);
    });

    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
  });

  it('leaves an open transcript zone open', () => {
    runningSegment();
    const el = render('affirmative');

    act(() => {
      requestTranscriptReveal(ENTRY_ID);
    });

    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('false');
  });
});
