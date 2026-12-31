// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { FinalEntry, InterimEntry } from '@/hooks/useTranscriptSync';

/**
 * The broadcast hook is the seam. Mocking it hands the test the two callbacks
 * TranscriptPanel registers, so a "line arrived from Deepgram" is one call
 * rather than a Supabase channel.
 */
const sync = vi.hoisted(() => ({
  onFinal: null as ((e: FinalEntry) => void) | null,
  onInterim: null as ((e: InterimEntry) => void) | null,
}));

vi.mock('@/hooks/useTranscriptSync', () => ({
  useTranscriptSync: (
    _debateId: string,
    onFinal: (e: FinalEntry) => void,
    onInterim: (e: InterimEntry) => void,
  ) => {
    sync.onFinal = onFinal;
    sync.onInterim = onInterim;
  },
}));

/**
 * The popup renders nothing until a real DOM selection exists, so its
 * presence cannot be read off the page. Stood in for by a marker: the
 * question these tests ask is whether the panel *mounts* it, which is the
 * whole of the #218 decision.
 */
vi.mock('./TranscriptSelectionPopup', () => ({
  TranscriptSelectionPopup: () => <div data-quote-popup />,
}));

import { TranscriptPanel } from './TranscriptPanel';
import { PlaybackOffsetProvider } from '@/hooks/usePlaybackOffset';
import { resetClock } from '@/lib/debate/clock';
import { INTERIM_STALE_MS } from '@/lib/transcript/interim-state';

const NOW = Date.parse('2026-12-16T19:00:00.000Z');
const SPEAKER = 'speaker-aff';

const speakers = {
  [SPEAKER]: { displayName: 'Ada', role: 'affirmative' as const },
};

let container: HTMLDivElement;
let root: Root;

interface TestSegment {
  id: string;
  name: string;
  actual_start: string | null;
  allocated_seconds: number;
}

/** A segment that started `offsetMs` after NOW. */
function segment(id: string, startedAfterMs: number): TestSegment {
  return {
    id,
    name: id.toUpperCase(),
    actual_start: new Date(NOW + startedAfterMs).toISOString(),
    allocated_seconds: 420,
  };
}

let currentOffset: number | null = null;

function render(offsetMs: number | null, segments: TestSegment[]) {
  const panel = (
    <TranscriptPanel debateId="d" speakers={speakers} segments={segments} />
  );
  act(() => {
    root.render(
      offsetMs === null
        ? panel
        : <PlaybackOffsetProvider offsetMs={offsetMs}>{panel}</PlaybackOffsetProvider>,
    );
  });
}

/** Render the panel, optionally behind a video that is `offsetMs` behind. */
function mount(offsetMs: number | null, segments: TestSegment[] = []) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  currentOffset = offsetMs;
  render(offsetMs, segments);
  return container;
}

/** Re-render the mounted panel with a different set of segments. */
function setSegments(segments: TestSegment[]) {
  render(currentOffset, segments);
}

function sendFinal(text: string, spokenAt = new Date(NOW).toISOString()) {
  act(() => {
    sync.onFinal?.({ speakerId: SPEAKER, text, spokenAt, debateTimeMmss: '00:10' });
  });
}

function sendInterim(text: string) {
  act(() => {
    sync.onInterim?.({ speakerId: SPEAKER, text });
  });
}

/** Move both clocks forward and let the panel's drain tick run. */
function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetClock();
  sync.onFinal = null;
  sync.onInterim = null;
  // The panel loads a DB snapshot on mount; an empty one keeps these tests
  // about the live path.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ entries: [] }) })),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('TranscriptPanel without a delayed video', () => {
  // Speakers and the moderator are in the LiveKit room on WebRTC and hear the
  // words as they are said. Nothing about them changes, and a panel rendered
  // outside a PlaybackOffsetProvider must behave exactly as it always has.
  it('shows a final line the moment it arrives', () => {
    mount(null);
    sendFinal('the resolution is affirmed');
    expect(container.textContent).toContain('the resolution is affirmed');
  });

  it('shows an interim the moment it arrives', () => {
    mount(null);
    sendInterim('the resolution is');
    expect(container.textContent).toContain('the resolution is');
  });
});

describe('TranscriptPanel behind a delayed video', () => {
  // 🔴 #151. The observer's picture is ~9s behind the room, so a line that
  // reaches the browser now is a line they will not hear for another nine
  // seconds. Showing it reads as the transcript predicting the future.
  it('holds a final line until the video reaches it', () => {
    mount(9_000);
    sendFinal('the resolution is affirmed');

    expect(container.textContent).not.toContain('the resolution is affirmed');

    advance(8_000);
    expect(container.textContent).not.toContain('the resolution is affirmed');

    advance(1_500);
    expect(container.textContent).toContain('the resolution is affirmed');
  });

  // An interim is the half-said sentence scrolling under the speaker. Held by
  // the same amount it keeps doing exactly that, just in step with the audio;
  // released early it is the loudest spoiler on the page, because it updates
  // several times a second.
  it('holds an interim until the video reaches it', () => {
    mount(9_000);
    sendInterim('the resolution is');

    expect(container.textContent).not.toContain('the resolution is');

    advance(9_500);
    expect(container.textContent).toContain('the resolution is');
  });

  it('keeps the order of lines held together', () => {
    mount(9_000);
    sendFinal('first line', new Date(NOW).toISOString());
    advance(1_000);
    sendFinal('second line', new Date(NOW + 1_000).toISOString());

    // Each line is due nine seconds after it arrived, so they come out a
    // second apart, in the order they went in — not together at the end.
    advance(8_500);
    expect(container.textContent).toContain('first line');
    expect(container.textContent).not.toContain('second line');

    advance(1_000);
    const firstAt = container.textContent!.indexOf('first line');
    const secondAt = container.textContent!.indexOf('second line');
    expect(firstAt).toBeGreaterThanOrEqual(0);
    expect(secondAt).toBeGreaterThan(firstAt);
  });

  // 🔴 A final clears the speaker's interim. If the final is held and the
  // clearing is not, the interim vanishes nine seconds before its replacement
  // lands and the panel goes blank mid-sentence.
  it('does not clear an interim before the final that replaces it is shown', () => {
    mount(9_000);
    sendInterim('the resolution');
    advance(9_500);
    expect(container.textContent).toContain('the resolution');

    sendFinal('the resolution is affirmed');
    advance(1_000);
    expect(container.textContent).toContain('the resolution');

    advance(9_000);
    expect(container.textContent).toContain('the resolution is affirmed');
  });
});

/**
 * 🔴 #220. A partial is cleared by the final that replaces it, and nothing
 * else — so a partial that never receives its final stays on screen. In the
 * sitting of 2026-12-29 `Alright. Do that.` was still showing two segments
 * later, rendered below the current segment's header as though it had just
 * been said. The partials are drawn after every committed row and after every
 * header, so a stale one is not merely old: it is filed under the wrong
 * segment.
 *
 * Two independent erasers, because neither covers the other's case. The clock
 * catches a speaker who simply trails off inside a segment; the segment change
 * catches one whose words were cut off by the floor moving, which can happen
 * before the clock runs out.
 */
describe('TranscriptPanel interim expiry', () => {
  it('drops a partial that has gone quiet', () => {
    mount(null);
    sendInterim('Alright. Do that.');
    expect(container.textContent).toContain('Alright. Do that.');

    advance(INTERIM_STALE_MS + 1_500);

    expect(container.textContent).not.toContain('Alright. Do that.');
  });

  it('keeps a partial alive while it is still being revised', () => {
    mount(null);
    sendInterim('I think the');
    advance(INTERIM_STALE_MS - 1_000);
    sendInterim('I think the resolution');
    advance(INTERIM_STALE_MS - 1_000);

    // Well past the window in total, but never that long without a revision.
    expect(container.textContent).toContain('I think the resolution');
  });

  it('clears a partial when the floor moves to the next segment', () => {
    mount(null, [segment('ac', 0)]);
    sendInterim('Alright. Do that.');
    expect(container.textContent).toContain('Alright. Do that.');

    setSegments([segment('ac', 0), segment('nc', 1_000)]);

    expect(container.textContent).not.toContain('Alright. Do that.');
  });

  it('leaves a partial alone while the same segment is still running', () => {
    mount(null, [segment('ac', 0)]);
    sendInterim('mid sentence');

    // A re-render with the same segments must not blank the line.
    setSegments([segment('ac', 0)]);

    expect(container.textContent).toContain('mid sentence');
  });

  /**
   * 🔴 The window is measured from when the message ARRIVED, never from when
   * it was spoken. An observer's partial is released from the delay line up to
   * thirty seconds after the words were said (#151); timing the window from
   * the speech would expire every one of them on the frame it appeared.
   */
  it('gives an observer a full window after the delay line releases the partial', () => {
    mount(9_000);
    sendInterim('held behind the video');

    advance(9_500);
    expect(container.textContent).toContain('held behind the video');

    // Still well inside the window, counted from the release and not from
    // the nine-second-old moment the words were spoken.
    advance(INTERIM_STALE_MS - 2_000);
    expect(container.textContent).toContain('held behind the video');

    advance(2_500);
    expect(container.textContent).not.toContain('held behind the video');
  });
});

/**
 * #218. Chris, holding the moderator seat and the affirmative seat in the
 * sitting of 2026-12-29: "I didn't have the ability to highlight text and
 * turn it into the rebuttal section or track for a note." He was debating.
 * He just was not a `'speaker'` — `resolveParticipantRole` gives the
 * moderator seat precedence.
 */
describe('TranscriptPanel quote popup', () => {
  function mountAs(
    userRole: 'speaker' | 'moderator' | 'observer' | 'anonymous',
    moderatorSide: 'affirmative' | 'negative' | null,
    token: string | null = 'tok',
  ) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <TranscriptPanel
          debateId="d"
          speakers={speakers}
          segments={[]}
          userRole={userRole}
          moderatorSide={moderatorSide}
          token={token}
        />,
      );
    });
    return container.querySelector('[data-quote-popup]');
  }

  it('offers it to an ordinary speaker', () => {
    expect(mountAs('speaker', null)).not.toBeNull();
  });

  it('offers it to a chair who also debates', () => {
    expect(mountAs('moderator', 'affirmative')).not.toBeNull();
  });

  it('withholds it from an ordinary chair', () => {
    expect(mountAs('moderator', null)).toBeNull();
  });

  it('withholds it from an observer', () => {
    expect(mountAs('observer', null)).toBeNull();
  });

  /** The popup writes notes with a bearer token; without one there is none. */
  it('withholds it from a debater with no token', () => {
    expect(mountAs('moderator', 'affirmative', null)).toBeNull();
  });
});

/**
 * #236. The snapshot used to replace state rather than merge into it, so a
 * line committed between mount and the response arriving was dropped. These
 * cases hold the response open deliberately, because that window is what the
 * bug lives in — and it is wider now that the response is the whole debate
 * rather than its oldest fifty rows.
 */
describe('TranscriptPanel snapshot load', () => {
  /** Replace the stubbed fetch with one the test resolves by hand. */
  function deferSnapshot() {
    let release!: (entries: unknown[]) => void;
    const settled = new Promise<unknown[]>(resolve => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ entries: await settled }) })),
    );
    return async (entries: unknown[]) => {
      release(entries);
      // Two microtask turns: one for `r.json()`, one for the `.then` that sets state.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    };
  }

  function dbRow(spokenAt: string, text: string, id = `te-${text}`) {
    return {
      id,
      speaker_id: SPEAKER,
      spoken_at: spokenAt,
      ended_at: null,
      debate_time_mmss: '00:04',
      text,
      confidence_score: 0.9,
    };
  }

  it('keeps a line that arrived while the snapshot was loading', async () => {
    const resolveSnapshot = deferSnapshot();
    mount(null);

    sendFinal('Said while the snapshot was in flight.');
    await resolveSnapshot([dbRow('2026-12-16T18:59:00.000Z', 'From the database.')]);

    expect(container.textContent).toContain('From the database.');
    expect(container.textContent).toContain('Said while the snapshot was in flight.');
  });

  it('shows an utterance once when it is in the snapshot and the broadcast', async () => {
    const resolveSnapshot = deferSnapshot();
    mount(null);

    const spokenAt = new Date(NOW).toISOString();
    sendFinal('Said once.', spokenAt);
    await resolveSnapshot([dbRow(spokenAt, 'Said once.', 'te-7')]);

    expect(container.textContent?.match(/Said once\./g) ?? []).toHaveLength(1);
  });

  /**
   * 🔴 The other half of the same race, and the half that actually bites on
   * the observer page. The worker INSERTs before it broadcasts, so a row can
   * be in the snapshot already; behind a delayed video the broadcast copy is
   * then held for five to thirty seconds (#151) and released long after the
   * snapshot merged. An `onFinal` that appends blind renders it twice, under
   * two different React keys — uuid and synthetic — so React cannot collapse
   * them.
   *
   * Before #236 this was mostly out of reach: the snapshot was the oldest
   * fifty rows, so in a long sitting the recent rows were never in it.
   * Serving the whole debate puts them there, which is what makes this ours.
   */
  it('shows an utterance once when the snapshot held it and the delay line releases it later', async () => {
    const resolveSnapshot = deferSnapshot();
    mount(9_000);

    const spokenAt = new Date(NOW).toISOString();
    sendFinal('Said once.', spokenAt);
    await resolveSnapshot([dbRow(spokenAt, 'Said once.', 'te-7')]);

    expect(container.textContent).toContain('Said once.');

    advance(9_500);

    expect(container.textContent?.match(/Said once\./g) ?? []).toHaveLength(1);
  });

  /**
   * The database row must survive that collapse, not the broadcast copy: its
   * id is the uuid `buildTranscriptRenderItems` puts into a quoted note's
   * `source_transcript_entry_id`. Keeping the synthetic id would strip the
   * quote anchor off a line that already had one.
   */
  it('keeps the database row, not the broadcast copy, when both exist', async () => {
    const resolveSnapshot = deferSnapshot();
    mount(9_000);

    const spokenAt = new Date(NOW).toISOString();
    sendFinal('Said once.', spokenAt);
    await resolveSnapshot([dbRow(spokenAt, 'Said once.', 'cdd3f0f4-0e04-4a6e-9a0e-3a1d6c5a7b21')]);
    advance(9_500);

    expect(container.innerHTML).toContain('cdd3f0f4-0e04-4a6e-9a0e-3a1d6c5a7b21');
  });
});
