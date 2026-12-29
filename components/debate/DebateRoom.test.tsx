// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DebateRoom } from './DebateRoom';
import type { DebateSpeakerInfo } from './speaker-info';
import {
  useDebateStore,
  type DebateSegmentRow,
  type DebateSpeakerRow,
} from '@/store/debateStore';
import { useNotesStore } from '@/store/notesStore';

/**
 * The cockpit, mounted — the two states nothing else exercises end to end.
 *
 * Everything the shell, the stage and the rail decide has its own unit test
 * against a pure function. What is only testable here is the wiring: that the
 * waiting room reaches the stage zone before kickoff for a *speaker* and not
 * just the moderator, and that a completed debate keeps its page while losing
 * its End control (Review Focus 5).
 */

// LiveKit is stood in for: the room is a passthrough and nobody but the viewer
// is connected. SpeakerTile and TileControls render for real underneath.
vi.mock('@livekit/components-react', () => ({
  // Faithful in the one way this file depends on: the real `LiveKitRoom` is
  // `createElement('div', htmlProps, …)` — it renders ONE div and spreads
  // whatever layout props it was handed onto it. The height test below needs
  // that element to exist.
  LiveKitRoom: ({
    children,
    token: _token,
    serverUrl: _serverUrl,
    connect: _connect,
    video: _video,
    options: _options,
    ...html
  }: Record<string, unknown> & { children?: React.ReactNode }) => (
    <div data-lk-room {...(html as React.HTMLAttributes<HTMLDivElement>)}>{children}</div>
  ),
  RoomAudioRenderer: () => null,
  useRemoteParticipants: () => [],
  useLocalParticipant: () => ({
    localParticipant: {
      identity: 'aff',
      isMicrophoneEnabled: true,
      isCameraEnabled: true,
      setMicrophoneEnabled: async () => {},
      setCameraEnabled: async () => {},
    },
  }),
  useTracks: () => [],
  useRoomContext: () => null,
  VideoTrack: () => null,
}));

// The three subscriptions this page opens for real. The store is seeded
// directly instead.
vi.mock('@/hooks/useDebateSync', () => ({ useDebateSync: () => {} }));
vi.mock('@/hooks/useMicAutoPublish', () => ({ useMicAutoPublish: () => {} }));
vi.mock('@/hooks/useTranscriptSync', () => ({ useTranscriptSync: () => {} }));

const role = vi.hoisted(() => ({
  current: {
    userId: 'user-aff' as string | null,
    displayName: 'Ada',
    userRole: 'speaker' as 'speaker' | 'moderator' | 'observer' | 'anonymous',
    moderatorSide: null as 'affirmative' | 'negative' | null,
    tier: 'connected' as 'inform' | 'connected' | 'empowered' | null,
    token: 'tok' as string | null,
    loading: false,
  },
}));
vi.mock('@/hooks/useUserRole', () => ({ useUserRole: () => role.current }));

const SEATS: DebateSpeakerInfo[] = [
  { id: 'spk-aff', role: 'affirmative', displayName: 'Ada', livekitIdentity: 'aff' },
  { id: 'spk-mod', role: 'moderator', displayName: 'Mo', livekitIdentity: 'mod' },
  { id: 'spk-neg', role: 'negative', displayName: 'Grace', livekitIdentity: 'neg' },
];

const STORE_SPEAKERS: DebateSpeakerRow[] = [
  {
    id: 'spk-aff',
    debate_id: 'deb-1',
    user_id: 'user-aff',
    role: 'affirmative',
    display_name: 'Ada',
    bonus_time_seconds: 60,
    prep_time_seconds: 240,
    livekit_identity: 'aff',
  },
  {
    id: 'spk-mod',
    debate_id: 'deb-1',
    user_id: 'user-mod',
    role: 'moderator',
    display_name: 'Mo',
    bonus_time_seconds: 0,
    prep_time_seconds: 0,
    livekit_identity: 'mod',
  },
  {
    id: 'spk-neg',
    debate_id: 'deb-1',
    user_id: 'user-neg',
    role: 'negative',
    display_name: 'Grace',
    bonus_time_seconds: 60,
    prep_time_seconds: 240,
    livekit_identity: 'neg',
  },
];

function completedSegment(): DebateSegmentRow {
  return {
    id: 'seg-7',
    debate_id: 'deb-1',
    segment_type: 'affirmative_rebuttal_2',
    speaker_id: 'spk-aff',
    sequence_order: 7,
    allocated_seconds: 180,
    bonus_seconds_used: 0,
    actual_start: new Date(Date.now() - 300_000).toISOString(),
    actual_end: new Date(Date.now() - 120_000).toISOString(),
    status: 'completed',
    end_time: new Date(Date.now() - 120_000).toISOString(),
    prep_time_end_time: null,
    paused_remaining_seconds: null,
    prep_speaker_id: null,
    prep_started_at: null,
    prep_paused_at: null,
    prep_pool_seconds_used: 0,
    prep_bonus_seconds_used: 0,
  };
}

/** Segment 1, running, the affirmative's. */
function activeSegment(): DebateSegmentRow {
  return {
    ...completedSegment(),
    id: 'seg-1',
    segment_type: 'affirmative_constructive',
    sequence_order: 1,
    allocated_seconds: 360,
    actual_end: null,
    status: 'active',
    end_time: new Date(Date.now() + 200_000).toISOString(),
  };
}

/** Segment 1, not yet run — what the moderator is offered `Start AC` against. */
function upcomingSegment(): DebateSegmentRow {
  return {
    ...activeSegment(),
    actual_start: null,
    actual_end: null,
    status: 'upcoming',
    end_time: null,
  };
}

function seed(args: {
  status: 'scheduled' | 'live' | 'completed' | 'cancelled';
  segments?: DebateSegmentRow[];
  speakers?: DebateSpeakerRow[];
}) {
  useDebateStore.setState({
    debate: { id: 'deb-1', status: args.status, livekit_room_name: 'room-1', between_segments: 'prep', idle_warning_expires_at: null },
    segments: Object.fromEntries((args.segments ?? []).map(s => [s.id, s])),
    speakers: Object.fromEntries((args.speakers ?? STORE_SPEAKERS).map(s => [s.id, s])),
    snapshotError: null,
  });
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

/**
 * The seat is the only thing that says who the viewer is — there is no
 * `isModerator` prop any more, because the join page and the seat could
 * disagree about one fact.
 */
function render(over: { speakerId?: string } = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <DebateRoom
        debateId="deb-1"
        token="livekit-token"
        serverUrl="wss://example.invalid"
        speakers={SEATS}
        speakerId={over.speakerId ?? 'spk-aff'}
        topic="Resolved: municipal broadband"
      />,
    ),
  );
  return container;
}

const q = (el: HTMLElement, sel: string) => el.querySelector(sel);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Only the shell's 200ms tick, so a render that outlives the test cannot
  // setState outside act(). Date and React's scheduler are left alone.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  // NotesPanel and TranscriptPanel each load from the API on mount.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ notes: [], entries: [] }) })),
  );
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  useDebateStore.getState().reset();
  useNotesStore.setState({ notes: [] });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('DebateRoom — the cockpit mounted', () => {
  it('shows a speaker the waiting room in the stage zone, with both panels open', () => {
    seed({ status: 'scheduled' });
    const el = render();

    const stage = q(el, '[data-zone="stage"]');
    expect(stage).not.toBeNull();
    // Inside the stage, not above the page — and for a speaker, not only for
    // the moderator: a speaker needs to know the other side has arrived too.
    expect(stage!.querySelector('[data-waiting-room]')).not.toBeNull();
    // Beside the tiles, not instead of them — see below.
    expect(el.querySelector('[data-stage]')).not.toBeNull();

    expect(q(el, '[data-zone="transcript"]')!.getAttribute('data-collapsed')).toBe('false');
    expect(q(el, '[data-zone="notes"]')!.getAttribute('data-collapsed')).toBe('false');
  });

  /**
   * The fix for "nobody has a mic, camera or self-view until segment 1 starts".
   * The waiting room once replaced the stage, and `TileControls` — the only
   * mic, camera and device UI in the app, and the only place a refused device
   * says so — lives on the viewer's own tile. Removing the tile removed all of
   * it, for the whole of the window in which people are checking their setup.
   */
  it('gives every seat its own tile, mic and camera before kickoff', () => {
    seed({ status: 'scheduled' });
    const el = render();
    const stage = q(el, '[data-zone="stage"]')!;

    for (const seat of SEATS) {
      expect(stage.querySelector(`[data-seat-id="${seat.id}"]`)).not.toBeNull();
    }

    // The viewer's own tile carries the controls; nobody else's does.
    const own = stage.querySelector('[data-seat-id="spk-aff"]')!;
    expect(own.querySelector('[data-testid="toggle-mute"]')).not.toBeNull();
    expect(own.querySelector('[data-testid="open-devices"]')).not.toBeNull();
    expect(
      stage.querySelector('[data-seat-id="spk-neg"]')!.querySelector('[data-testid="toggle-mute"]'),
    ).toBeNull();
  });

  it('keeps tiles, transcript and notes on a completed debate, with no End control', () => {
    seed({ status: 'completed', segments: [completedSegment()] });
    const el = render();

    // Review Focus 5. Nothing is endable and nothing looks as though it is:
    // the control is absent, not disabled.
    expect(q(el, '[data-control="advance"]')).toBeNull();

    const stage = q(el, '[data-zone="stage"]');
    expect(stage!.querySelector('[data-waiting-room]')).toBeNull();
    expect(stage!.querySelector('[data-stage]')).not.toBeNull();
    for (const seat of SEATS) {
      expect(stage!.querySelector(`[data-seat-id="${seat.id}"]`)).not.toBeNull();
    }

    expect(el.textContent).toContain('Transcript will appear here when speakers begin.');
    expect(q(el, '[aria-label="Export notes as PDF"]')).not.toBeNull();
  });

  it('offers End to the seat whose segment is running, and not to the other one', () => {
    seed({ status: 'live', segments: [activeSegment()] });
    const mine = render({ speakerId: 'spk-aff' });
    const end = q(mine, '[data-control="advance"]');
    expect(end).not.toBeNull();
    expect(end!.getAttribute('data-action')).toBe('end');
    expect(end!.textContent).toContain("I'm finished");

    act(() => root!.unmount());
    container!.remove();

    // Same debate, same running segment, the other seat's account. A debater
    // who does not hold the floor is offered nothing: start is the
    // moderator's, and this is not their segment to end.
    role.current = { ...role.current, userId: 'user-neg' };
    const theirs = render({ speakerId: 'spk-neg' });
    expect(q(theirs, '[data-control="advance"]')).toBeNull();
    role.current = { ...role.current, userId: 'user-aff' };
  });

  /**
   * The moderator's third zone was a tabbed panel — Run of show beside Notes —
   * and the `N` shortcut therefore meant two different things depending on who
   * was looking. The controls moved to the header and the footer, so the zone
   * is the same notes panel for every seat and `N` means one thing.
   */
  it('gives the moderator a Notes panel and no tabs', () => {
    role.current = { ...role.current, userId: 'user-mod', userRole: 'moderator' };
    seed({ status: 'live', segments: [activeSegment()] });
    const el = render({ speakerId: 'spk-mod' });

    const aside = q(el, '[data-zone-content="notes"]')!;
    expect(aside.querySelector('[aria-label="Add note"]')).not.toBeNull();
    expect(aside.querySelector('[role="tablist"]')).toBeNull();
    expect(aside.querySelector('[data-run-of-show]')).toBeNull();

    // The zone is labelled for what it holds, and so is the footer hint.
    expect(q(el, '[data-zone="notes"]')!.getAttribute('aria-label')).toBe('Notes');
    expect(el.textContent).toContain('N notes');

    // The moderator may end any active segment, so they get the control on
    // somebody else's speech — and it must not say "I'm finished" about it.
    const advance = q(el, '[data-control="advance"]')!;
    expect(advance.textContent).toContain('End segment');
    expect(advance.textContent).not.toContain("I'm finished");

    // 🔴 Repeat travels the same two components as the action and nothing
    // else asserts it arrives: the shell's own test pins `repeat: null`
    // throughout. A running segment is a repeatable one, and it is named for
    // what it retakes.
    const repeat = q(el, '[data-control="repeat"]');
    expect(repeat).not.toBeNull();
    expect(repeat!.textContent).toContain('Repeat AC');
    role.current = { ...role.current, userId: 'user-aff', userRole: 'speaker' };
  });

  /**
   * The advance control belongs at the right-hand end of the rail row, beside
   * the seven segments it moves the debate through — not in the footer, where
   * the speaker's End used to sit two feet of screen from the clock it stops.
   */
  it('puts the advance control in the header, not the footer', () => {
    role.current = { ...role.current, userId: 'user-mod', userRole: 'moderator' };
    seed({ status: 'live', segments: [upcomingSegment()] });
    const el = render({ speakerId: 'spk-mod' });

    const header = el.querySelector('header')!;
    const footer = el.querySelector('footer')!;
    const slot = q(el, '[data-advance-slot]');
    expect(slot).not.toBeNull();
    expect(header.contains(slot!)).toBe(true);
    expect(footer.querySelector('[data-advance-slot]')).toBeNull();

    // Named for the segment it starts, off the canonical table.
    const advance = q(el, '[data-control="advance"]')!;
    expect(advance.getAttribute('data-action')).toBe('start');
    expect(advance.textContent).toContain('Start AC');
    role.current = { ...role.current, userId: 'user-aff', userRole: 'speaker' };
  });

  /**
   * Ending a debate is what releases the egress, the Mux stream and the
   * transcription worker, and it is the moderator's alone. `isModerator` is
   * the strict seat match, so a viewer whose seat cannot be read — who falls
   * back to the `moderator` *viewerRole* — is not offered it.
   */
  it('puts End debate in the footer for the moderator only', () => {
    role.current = { ...role.current, userId: 'user-mod', userRole: 'moderator' };
    seed({ status: 'live', segments: [activeSegment()] });
    const mod = render({ speakerId: 'spk-mod' });
    const footer = mod.querySelector('footer')!;
    expect(footer.querySelector('[data-end-debate]')).not.toBeNull();
    expect(footer.querySelector('[data-end="cancelled"]')).not.toBeNull();

    act(() => root!.unmount());
    container!.remove();
    role.current = { ...role.current, userId: 'user-aff', userRole: 'speaker' };

    const speaker = render({ speakerId: 'spk-aff' });
    expect(q(speaker, '[data-end-debate]')).toBeNull();

    act(() => root!.unmount());
    container!.remove();

    // A seat that cannot be read: `viewerRole` falls back to 'moderator' and
    // nothing recedes, but the debate is still not this person's to end.
    const unknown = render({ speakerId: 'spk-nobody' });
    expect(q(unknown, '[data-end-debate]')).toBeNull();
  });

  it('says a cancelled debate was cancelled, rather than waiting for participants', () => {
    seed({ status: 'cancelled' });
    const el = render();
    const stage = q(el, '[data-zone="stage"]')!;
    expect(stage.textContent).toContain('This debate was cancelled');
    expect(stage.querySelector('[data-waiting-room]')).toBeNull();
  });

  it('sends nobody to the observer page any more', () => {
    seed({ status: 'live', segments: [completedSegment()] });
    const el = render();
    expect(el.querySelector('a[href="/debates/deb-1"]')).toBeNull();
  });

  /**
   * 🔴 The room's height cannot be a utility class.
   *
   * `@livekit/components-styles`, imported at the top of DebateRoom, carries
   * `.lk-room-container { height: 100% }`, and `useLiveKitRoom` puts that
   * class on the same element as ours. Both selectors are one class, so the
   * cascade is decided by source order — and Next serves the LiveKit sheet
   * AFTER the Tailwind one. `h-screen` loses, `height: 100%` resolves against
   * a `<body>` with no height, and the room becomes `auto`: the page then
   * grows with the transcript and every `h-full` beneath it collapses.
   *
   * Measured in Edge at 1512×900 with 200 transcript lines: document height
   * 13812px against a 808px viewport, the footer's End control 13808px down,
   * and the transcript's own scroller never engaging. Setting the height
   * inline instead was 808px and no page scroll.
   *
   * jsdom applies no stylesheets, so this asserts the shape of the fix rather
   * than the geometry: the height is on the element, where no stylesheet can
   * reach it. The browser harness is the geometry proof.
   */
  it('sets the room height inline, where a later stylesheet cannot override it', () => {
    seed({ status: 'live', segments: [activeSegment()] });
    const el = render();

    const room = el.querySelector('[data-lk-room]') as HTMLElement | null;
    expect(room).not.toBeNull();
    expect(room!.style.height).not.toBe('');
  });
});

/**
 * A two-person debate: the chair holds the moderator seat AND the affirmative
 * one, and joins on the affirmative link — which they must, because
 * `lib/transcription/worker.ts` attributes every line by the publishing
 * identity, so joining as the chair would file their own constructive under
 * the chair.
 *
 * 🔴 What this pins is that the rail follows the ACCOUNT's seats and not the
 * joined one. Keyed on the joined seat, as it was, this person loses Start,
 * Repeat, Pause and End debate — the entire rail, in the one sitting where
 * they are the only person who has it.
 */
describe('DebateRoom — the moderator is also debating', () => {
  /** The same three seats, with the chair's id on two of them. */
  const DUAL_SEATED: DebateSpeakerRow[] = STORE_SPEAKERS.map(s =>
    s.id === 'spk-aff' ? { ...s, user_id: 'user-mod', display_name: 'Mo' } : s,
  );

  function seedDual(segments: DebateSegmentRow[]) {
    seed({ status: 'live', segments });
    useDebateStore.setState({ speakers: Object.fromEntries(DUAL_SEATED.map(s => [s.id, s])) });
    role.current = { ...role.current, userId: 'user-mod', userRole: 'moderator' };
  }

  afterEach(() => {
    role.current = {
      ...role.current,
      userId: 'user-aff',
      userRole: 'speaker',
      moderatorSide: null,
    };
  });

  /**
   * #218. The chair who also debates read as `'moderator'`, so the two
   * surfaces that key on "is this person arguing" both refused them: the
   * rebuttal checklist here, and the transcript's quote popup (covered in
   * `TranscriptPanel.test.tsx`). They spent a sitting unable to quote the
   * other side.
   */
  describe('the surfaces a debater has', () => {
    it('gives a chair who also debates the rebuttal checklist', () => {
      seedDual([activeSegment()]);
      role.current = { ...role.current, moderatorSide: 'affirmative' };
      const el = render({ speakerId: 'spk-aff' });

      expect(el.textContent).toContain('Rebuttal checklist');
    });

    it('withholds it from a chair who does not debate', () => {
      seed({ status: 'live', segments: [activeSegment()] });
      role.current = { ...role.current, userId: 'user-mod', userRole: 'moderator' };
      const el = render({ speakerId: 'spk-mod' });

      expect(el.textContent).not.toContain('Rebuttal checklist');
    });

    it('still gives an ordinary speaker the rebuttal checklist', () => {
      seed({ status: 'live', segments: [activeSegment()] });
      const el = render({ speakerId: 'spk-aff' });

      expect(el.textContent).toContain('Rebuttal checklist');
    });
  });

  it('keeps the rail for a chair who joined on their speaking seat', () => {
    seedDual([upcomingSegment()]);
    const el = render({ speakerId: 'spk-aff' });

    // Start is a moderator control and nothing else offers it.
    const advance = q(el, '[data-control="advance"]');
    expect(advance).not.toBeNull();
    expect(advance!.textContent).toMatch(/start/i);
  });

  it('keeps End debate, which keys on the same fact', () => {
    seedDual([activeSegment()]);
    const el = render({ speakerId: 'spk-aff' });

    expect(q(el, '[data-end-debate]')).not.toBeNull();
  });


  /**
   * The floor still belongs to the seat they joined on: only the authority is
   * the account's. Their own segment is running, so the control is the
   * speaker's wording even though they are the moderator.
   */
  it("reads I'm finished on their own running segment", () => {
    seedDual([activeSegment()]);
    const el = render({ speakerId: 'spk-aff' });

    expect(q(el, '[data-control="advance"]')!.textContent).toMatch(/i'm finished/i);
  });

  /** And an ordinary speaker, who holds no moderator seat, still gets none of it. */
  it('gives a speaker who holds no moderator seat no rail', () => {
    seed({ status: 'live', segments: [upcomingSegment()] });
    const el = render({ speakerId: 'spk-aff' });

    expect(q(el, '[data-control="advance"]')).toBeNull();
    expect(q(el, '[data-end-debate]')).toBeNull();

  });

  /**
   * #214. The chair joins on their speaking seat, so nothing ever connects on
   * the moderator seat's identity: the waiting room showed a row that stayed
   * `Waiting...` for the whole sitting, and the stage gave a third of itself
   * to a tile that never showed a face.
   */
  describe('the seat they did not join on is not on screen', () => {
    it('lists one waiting row for the chair, not two', () => {
      seed({ status: 'scheduled', speakers: DUAL_SEATED });
      role.current = { ...role.current, userId: 'user-mod', userRole: 'moderator' };
      const el = render({ speakerId: 'spk-aff' });

      const rows = el.querySelectorAll('[data-waiting-room] li');
      expect(rows.length).toBe(2);
      expect(Array.from(rows).some(r => /moderator/.test(r.textContent ?? ''))).toBe(false);
    });

    it('gives the stage one tile for the chair, not two', () => {
      seed({ status: 'live', segments: [activeSegment()], speakers: DUAL_SEATED });
      role.current = { ...role.current, userId: 'user-mod', userRole: 'moderator' };
      const el = render({ speakerId: 'spk-aff' });

      expect(el.querySelector('[data-seat-id="spk-mod"]')).toBeNull();
      expect(el.querySelector('[data-seat-id="spk-aff"]')).not.toBeNull();
      expect(el.querySelector('[data-seat-id="spk-neg"]')).not.toBeNull();
    });

    /**
     * 🔴 Hiding the row must not cost them the rail. `isModerator` resolves at
     * the account level and is untouched by this — the whole point of #177.
     */
    it('leaves the chair every moderator control', () => {
      seedDual([upcomingSegment()]);
      const el = render({ speakerId: 'spk-aff' });

      expect(el.querySelector('[data-seat-id="spk-mod"]')).toBeNull();
      expect(q(el, '[data-control="advance"]')!.textContent).toMatch(/start/i);
      expect(q(el, '[data-end-debate]')).not.toBeNull();
    });

    /**
     * 🔴 And a seat nobody holds is still shown. "A seat that silently
     * vanished from the grid is how a debate ran recording nothing on
     * 2026-12-02" — that rule is right, it is just not about this case.
     */
    it('keeps every seat on the stage while they are all still unclaimed', () => {
      const unclaimed = STORE_SPEAKERS.map(s => ({ ...s, user_id: null }));
      seed({ status: 'live', segments: [activeSegment()], speakers: unclaimed });
      const el = render({ speakerId: 'spk-aff' });

      for (const s of STORE_SPEAKERS) {
        expect(el.querySelector(`[data-seat-id="${s.id}"]`)).not.toBeNull();
      }
    });
  });
});
