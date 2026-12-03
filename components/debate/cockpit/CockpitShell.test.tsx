// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  id?: string;
  /** Prep's deadline, relative to now. Only meaningful with status 'paused'. */
  prepEndsInMs?: number;
  /**
   * `debate_segments.prep_speaker_id`. Defaults to the seat that is *not*
   * holding the floor, because that is the normal case: the moderator offers
   * a prep button per debater whatever segment is running, so prep usually
   * belongs to the other debater. Seeding it equal to `speaker_id` makes the
   * fixture unable to detect the confusion this column exists to end.
   *
   * Settable on its own, with no `prepEndsInMs`, to seed the stale owner that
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
    prep_time_end_time:
      args.prepEndsInMs === undefined ? null : new Date(Date.now() + args.prepEndsInMs).toISOString(),
    paused_remaining_seconds: args.pausedRemainingSeconds ?? null,
    // The server records whose prep is running (migration 20261203000622).
    // The default is the opposite seat to the floor-holder — see above.
    prep_speaker_id:
      args.prepSpeakerId !== undefined
        ? args.prepSpeakerId
        : args.prepEndsInMs === undefined
          ? null
          : speakerId === AFFIRMATIVE.id
            ? NEGATIVE.id
            : AFFIRMATIVE.id,
    // Between-segment prep, which this fixture's segments never are: these
    // seed a running prep on an `upcoming` row, not a paused `active` one.
    prep_started_at: null,
    prep_pool_seconds_used: 0,
    prep_bonus_seconds_used: 0,
  };
  useDebateStore.setState({
    debate: { id: 'deb-1', status: 'live', livekit_room_name: 'room-1', between_segments: 'prep' },
    segments: { [segment.id]: segment },
    speakers: { [AFFIRMATIVE.id]: AFFIRMATIVE, [NEGATIVE.id]: NEGATIVE },
    snapshotError: null,
  });
}

function seedNoSegment() {
  useDebateStore.setState({
    debate: { id: 'deb-1', status: 'live', livekit_room_name: 'room-1', between_segments: 'prep' },
    segments: {},
    speakers: { [AFFIRMATIVE.id]: AFFIRMATIVE, [NEGATIVE.id]: NEGATIVE },
    snapshotError: null,
  });
}

/**
 * `isModerator` is a separate argument on purpose: it is a strict seat match
 * and `viewerRole` falls back to `'moderator'` when a seat cannot be read, so
 * the two genuinely come apart and the shell must pass the one it is given.
 */
function render(
  viewerRole: 'affirmative' | 'negative' | 'moderator' = 'affirmative',
  isModerator: boolean = viewerRole === 'moderator',
) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <CockpitShell
        debateId="deb-1"
        viewerRole={viewerRole}
        isModerator={isModerator}
        mySpeakerId={viewerRole === 'affirmative' ? AFFIRMATIVE.id : NEGATIVE.id}
        topic="Resolved: municipal broadband"
        stage={<div data-testid="stage">stage</div>}
        transcript={<div data-testid="transcript">transcript</div>}
        aside={
          // A focusable control, because the real aside is NotesPanel: a folded
          // zone must not leave one of those in the tab order.
          <div data-testid="aside">
            <textarea data-testid="aside-field" defaultValue="half-typed" />
          </div>
        }
        // The decision is `DebateRoom`'s — the shell only threads it to the
        // header — so the empty one is what this file renders throughout.
        slot={{ action: null, repeat: null }}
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
  it('keeps a stored override through a phase it does not apply to', () => {
    // The opponent speaks: both zones open by default.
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

    // A different segment: cross-examination, whose default is transcript open
    // and notes folded. The override belongs to the other phase and must be
    // ignored — if it leaked, the transcript would still read collapsed.
    act(() => {
      seedSegment({
        id: 'seg-cx',
        segmentType: 'cross_examination_by_aff',
        sequenceOrder: 4,
        allocatedSeconds: 180,
        endsInMs: 120_000,
        speakerId: null,
      });
    });
    expect(zone(el, 'transcript').getAttribute('data-collapsed')).toBe('false');
    expect(zone(el, 'notes').getAttribute('data-collapsed')).toBe('true');

    // Back to the phase the choice was made in: it is still honoured, which it
    // would not be had anything cleared it on the way past.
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
   * The fold is automatic, so it can take the focus out from under someone
   * mid-keystroke. `inert` blurs whatever was inside the zone and focus falls
   * to `document`, where `v`, `t` and `n` are live — so the rest of the
   * sentence being typed starts jumping between zones. It goes to the stage,
   * which is always open and always scrollable.
   */
  it('moves focus to the stage when a zone folds under it', () => {
    // The opponent is speaking: both zones open, the viewer is writing.
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 420,
      endsInMs: 300_000,
      speakerId: NEGATIVE.id,
    });
    const el = render('affirmative');
    const field = el.querySelector<HTMLTextAreaElement>('[data-testid="aside-field"]')!;
    act(() => field.focus());
    expect(document.activeElement).toBe(field);

    // Their own segment starts: both zones fold.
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
    // The transcript's chevron: in the zone, but outside the part that gets
    // clipped and inerted, so it stays visible and focusable through the fold.
    const outside = el.querySelector<HTMLButtonElement>('[data-zone-toggle="transcript"]')!;
    act(() => outside.focus());

    act(() => {
      seedSegment({
        id: 'seg-1ar',
        segmentType: 'affirmative_rebuttal_1',
        sequenceOrder: 5,
        allocatedSeconds: 240,
        endsInMs: 200_000,
      });
    });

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
   * Prep has no server-side expiry — the moderator ends it — so the header is
   * the only place on any surface that says how much of it is left. Before
   * this the speaker saw the segment name above a stopped segment clock in
   * the plain tone, which reads as a clock that has broken.
   */
  it('counts prep down in the header, with the segment clock frozen beside it', () => {
    seedSegment({
      segmentType: 'negative_constructive',
      sequenceOrder: 3,
      allocatedSeconds: 600,
      endsInMs: -1_000,
      status: 'paused',
      speakerId: NEGATIVE.id,
      // Half a second of headroom, as above.
      prepEndsInMs: 125_500,
      pausedRemainingSeconds: 312,
    });
    const el = render('affirmative');

    expect(el.querySelector('[data-prep-clock]')?.textContent).toBe('2:05');
    // The frozen segment clock stays on screen, muted, showing what it was
    // stopped at — not the deadline that has since gone past.
    const frozen = el.querySelector('[data-segment-clock]')!;
    expect(frozen.textContent).toContain('5:12');
    expect(frozen.className).not.toContain('text-3xl');
    // Prep is not an overrun: the frame must not go red while the clock is
    // deliberately stopped.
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

  /**
   * 🔴 **The reader rule, at the one place it is derived.**
   *
   * Prep is running when the segment is `paused` with a `prep_time_end_time`.
   * `prep_speaker_id` names *which seat*; it never decides *that* prep is
   * running. The column is not self-clearing — `listening.start_segment`,
   * `repeat_segment` and `end_segment` each take a segment out of prep and
   * leave the owner behind — so a segment running perfectly normally carries a
   * stale owner, and `prepRunning: prep_speaker_id != null` would put a
   * phantom prep and an "End prep" button beside a live clock, with the other
   * debater's start disabled for a prep nobody is taking.
   *
   * `PrepControls` takes the rule as a prop and its own tests pin that side.
   * This is the half that derives it, and it is the half a mutation reaches.
   */
  it('reads a stale prep owner on a running segment as no prep at all', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_500,
      // The segment is running; the column still names the seat that prepped
      // before it started. The negative, not the floor-holder.
      prepSpeakerId: NEGATIVE.id,
    });
    const el = render('moderator');

    expect(el.querySelector('[data-prep-clock]')).toBeNull();
    expect(el.querySelector('[data-prep-state]')).toBeNull();
    const btns = Array.from(el.querySelectorAll<HTMLButtonElement>('button[data-prep-button]'));
    expect(btns.map(b => b.getAttribute('data-prep-action'))).toEqual(['start', 'start']);
    expect(btns.every(b => !b.disabled)).toBe(true);
  });

  /**
   * The same rule from the other side, so a constant `false` is caught too: a
   * `paused` segment with a `prep_time_end_time` *is* prep, and the seat it
   * names is the one with the end control.
   */
  it('names the prepping seat while a segment is paused for prep', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: -1_000,
      status: 'paused',
      // The affirmative holds the floor and the negative is the one prepping,
      // which is the normal case — see the fixture's note.
      prepEndsInMs: 125_500,
      pausedRemainingSeconds: 200,
    });
    const el = render('moderator');

    expect(el.querySelector('[data-prep-state]')?.textContent).toContain('Grace');
    const neg = el.querySelector<HTMLButtonElement>(`button[data-prep-button="${NEGATIVE.id}"]`)!;
    const aff = el.querySelector<HTMLButtonElement>(`button[data-prep-button="${AFFIRMATIVE.id}"]`)!;
    expect(neg.getAttribute('data-prep-action')).toBe('end');
    expect(neg.disabled).toBe(false);
    expect(aff.getAttribute('data-prep-action')).toBe('start');
    expect(aff.disabled).toBe(true);
  });

  /**
   * 🔴 The prep buttons are participation, and `isModerator` is a strict seat
   * match. `viewerRole` falls back to `'moderator'` when a seat cannot be
   * read, so deriving the buttons from it would hand them to a viewer whose
   * seat failed to resolve — the anti-goal Task 1 ruled on, one component out.
   */
  it('gates the prep buttons on the seat match, not on the viewerRole fallback', () => {
    seedSegment({
      segmentType: 'affirmative_constructive',
      sequenceOrder: 1,
      allocatedSeconds: 360,
      endsInMs: 300_500,
    });
    // The fallback: labelled as the moderator, seated as nobody.
    const unseated = render('moderator', false);
    expect(unseated.querySelectorAll('button[data-prep-button]')).toHaveLength(0);
    // And the state is still visible — observation is open, participation is gated.
    expect(unseated.querySelector('[data-prep-controls]')).not.toBeNull();

    act(() => root!.unmount());
    container!.remove();

    const seated = render('moderator', true);
    expect(seated.querySelectorAll('button[data-prep-button]')).toHaveLength(2);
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
