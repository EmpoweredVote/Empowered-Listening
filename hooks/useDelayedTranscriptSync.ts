'use client';

/**
 * `useTranscriptSync`, held back to whatever the viewer is actually watching.
 *
 * On the observer page the transcript and the video are the same debate
 * arriving by two roads of very different length: Deepgram → server →
 * Supabase broadcast is under a second, LiveKit egress → RTMP → Mux → HLS is
 * five to thirty. Side by side that reads as the transcript predicting the
 * future — you read the rebuttal, then watch it delivered (#151).
 *
 * This hook is the join. Every message waits in a delay line for as long as
 * the picture is behind, measured from the player's own program date, and is
 * then handed to the same callbacks as before.
 *
 * 🔴 The delay is 0 wherever no `PlaybackOffsetProvider` is mounted, which is
 * every surface except `/debates/[debateId]`. Speakers and the moderator are
 * in the LiveKit room on WebRTC and hear the words as they are said; holding
 * their transcript back would cost the rebuttal checklist its whole point.
 * At 0 this is a pass-through: the callback fires inside the broadcast
 * handler, with no queue and no timer.
 */

import { useCallback, useEffect, useRef } from 'react';
import { useTranscriptSync, type FinalEntry, type InterimEntry } from './useTranscriptSync';
import { usePlaybackOffsetMs } from './usePlaybackOffset';
import { serverNow } from '@/lib/debate/clock';
import { enqueueDelayed, drainDue, type Delayed } from '@/lib/transcript/delay-line';

/**
 * How often the queue is checked for messages that have come due.
 *
 * Fine enough that a line lands within a frame or two of the word it belongs
 * to — well under the threshold at which a reader would notice — and coarse
 * enough that an idle debate is not re-rendering the panel sixty times a
 * second for nothing.
 */
export const DRAIN_TICK_MS = 250;

/** One queued broadcast message, tagged with which callback it belongs to. */
type Pending =
  | { kind: 'final'; entry: FinalEntry }
  | { kind: 'interim'; entry: InterimEntry };

export function useDelayedTranscriptSync(
  debateId: string,
  onFinal: (entry: FinalEntry) => void,
  onInterim: (entry: InterimEntry) => void,
): void {
  const offsetMs = usePlaybackOffsetMs();

  // Everything below lives in refs. The queue changing must not re-render the
  // panel — only a message being *released* may, and that happens through the
  // caller's own setState inside onFinal/onInterim.
  const queueRef = useRef<Delayed<Pending>[]>([]);
  const offsetRef = useRef(offsetMs);

  const finalRef = useRef(onFinal);
  const interimRef = useRef(onInterim);
  // Mirrored in an effect rather than during render: `react-hooks/refs`
  // forbids the latter, and the same pattern is in `useTranscriptSync`. A
  // message arriving between render and effect reads an offset one tick old,
  // which is smaller than the hysteresis the offset is held to anyway.
  useEffect(() => {
    offsetRef.current = offsetMs;
    finalRef.current = onFinal;
    interimRef.current = onInterim;
  });

  const deliver = useCallback((pending: Pending) => {
    if (pending.kind === 'final') finalRef.current(pending.entry);
    else interimRef.current(pending.entry);
  }, []);

  const accept = useCallback(
    (pending: Pending) => {
      // A pass-through, not a zero-length queue. Nothing is waiting, nothing
      // can be waiting, and routing through the tick would add up to a
      // quarter-second of lag to a surface that has none to spare.
      if (offsetRef.current <= 0 && queueRef.current.length === 0) {
        deliver(pending);
        return;
      }
      queueRef.current = enqueueDelayed(
        queueRef.current,
        pending,
        serverNow(),
        offsetRef.current,
      );
    },
    [deliver],
  );

  const handleFinal = useCallback(
    (entry: FinalEntry) => accept({ kind: 'final', entry }),
    [accept],
  );
  const handleInterim = useCallback(
    (entry: InterimEntry) => accept({ kind: 'interim', entry }),
    [accept],
  );

  useTranscriptSync(debateId, handleFinal, handleInterim);

  useEffect(() => {
    const timer = setInterval(() => {
      if (queueRef.current.length === 0) return;
      const { released, remaining } = drainDue(queueRef.current, serverNow());
      if (released.length === 0) return;
      queueRef.current = remaining;
      for (const pending of released) deliver(pending);
    }, DRAIN_TICK_MS);

    return () => {
      clearInterval(timer);
      // 🔴 Dropped, not flushed. Unmount is the viewer leaving the page or
      // switching surface; delivering held lines into a component on its way
      // out would set state on it after it has gone. The DB snapshot is the
      // record, and the next mount loads it.
      queueRef.current = [];
    };
  }, [deliver]);
}
