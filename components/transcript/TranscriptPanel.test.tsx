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

import { TranscriptPanel } from './TranscriptPanel';
import { PlaybackOffsetProvider } from '@/hooks/usePlaybackOffset';
import { resetClock } from '@/lib/debate/clock';

const NOW = Date.parse('2026-12-16T19:00:00.000Z');
const SPEAKER = 'speaker-aff';

const speakers = {
  [SPEAKER]: { displayName: 'Ada', role: 'affirmative' as const },
};

let container: HTMLDivElement;
let root: Root;

/** Render the panel, optionally behind a video that is `offsetMs` behind. */
function mount(offsetMs: number | null) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  const panel = (
    <TranscriptPanel debateId="d" speakers={speakers} segments={[]} />
  );

  act(() => {
    root.render(
      offsetMs === null
        ? panel
        : <PlaybackOffsetProvider offsetMs={offsetMs}>{panel}</PlaybackOffsetProvider>,
    );
  });
  return container;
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
