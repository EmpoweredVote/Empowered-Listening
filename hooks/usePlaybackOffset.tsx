'use client';

/**
 * How far behind the room this surface is, shared with everything that draws
 * a time on it.
 *
 * 🔑 A context rather than a prop because the consumers are scattered —
 * TranscriptPanel, SegmentTimeline and NoteInput each need the same number,
 * and each is rendered several components below the one that measures it.
 *
 * 🔴 The default is 0, and that is the whole safety story for the speaker and
 * moderator surfaces. `DebateRoom` renders TranscriptPanel with no provider
 * above it, so it reads 0, the delay line becomes a pass-through, and nothing
 * about the live cockpit changes. Only `/debates/[debateId]` installs a
 * provider. Do not give this a non-zero default.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { serverNow } from '@/lib/debate/clock';
import {
  PROVISIONAL_OFFSET_MS,
  measurePlaybackOffset,
  nextPlaybackOffset,
} from '@/lib/debate/playback-offset';

const PlaybackOffsetContext = createContext<number>(0);

/** How far behind the picture is, in ms. 0 when nothing is being watched. */
export function usePlaybackOffsetMs(): number {
  return useContext(PlaybackOffsetContext);
}

export function PlaybackOffsetProvider({
  offsetMs,
  children,
}: {
  offsetMs: number;
  children: ReactNode;
}) {
  return (
    <PlaybackOffsetContext.Provider value={offsetMs}>
      {children}
    </PlaybackOffsetContext.Provider>
  );
}

export interface MeasuredPlaybackOffset {
  offsetMs: number;
  /**
   * Hand this to a player; it calls back with the wall clock of the frame on
   * screen, or null when it cannot say.
   */
  reportPlayingDate: (playingDateMs: number | null) => void;
}

/**
 * Hold a measured playback offset, starting from a provisional one.
 *
 * 🔴 It starts at `PROVISIONAL_OFFSET_MS` rather than 0 when a live stream is
 * expected. The player needs a second or two to attach, parse a manifest and
 * have a program date to report, and transcript lines arrive throughout — at
 * 0 those few seconds of speech would go straight to the screen ahead of the
 * video, which is the bug, just briefly. Guessing high and correcting down
 * costs a small pause at the top of the page; guessing 0 costs the spoiler.
 *
 * `expectLiveVideo` is false when the debate is running without video, or is
 * a completed recording whose transcript is all history: there is nothing to
 * stay in step with, so holding lines back would be delay for its own sake.
 */
export function useMeasuredPlaybackOffset(expectLiveVideo: boolean): MeasuredPlaybackOffset {
  const [measuredMs, setMeasuredMs] = useState<number | null>(null);

  // The setter is referentially stable so a player can keep it in an effect
  // dependency list without re-attaching on every render.
  const expectRef = useRef(expectLiveVideo);
  useEffect(() => {
    expectRef.current = expectLiveVideo;
  });

  const reportPlayingDate = useCallback((playingDateMs: number | null) => {
    if (!expectRef.current) return;
    const candidate = measurePlaybackOffset({
      serverNowMs: serverNow(),
      playingDateMs,
    });
    setMeasuredMs((prev) => nextPlaybackOffset(prev, candidate));
  }, []);

  const offsetMs = !expectLiveVideo
    ? 0
    : measuredMs ?? PROVISIONAL_OFFSET_MS;

  return { offsetMs, reportPlayingDate };
}
