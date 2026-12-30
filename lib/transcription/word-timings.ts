/**
 * Where one committed Deepgram result sits on the stream clock.
 *
 * `transcript_entries.spoken_at` records when an utterance started and nothing
 * about when it stopped, which blocks two readings of the transcript at once:
 * a paragraph break on a pause (#217) cannot tell a long sentence from a short
 * one followed by silence, and crosstalk (#223) renders as two sequential
 * speeches because a row has no span to intersect with another speaker's. The
 * measurement for both already arrives and is thrown away — Deepgram's words
 * carry their own `start` and `end`.
 *
 * This is the #209 probe's `committedEndOf`, restored and widened to both ends.
 * That module was deleted in #222 when the ordering question it answered
 * closed; see `8b8b5ad:lib/transcription/utterance-ordering.ts` for the
 * original and the reasoning preserved below.
 *
 * 🔴 These are offsets on Deepgram's own stream clock, which restarts at zero
 * on every socket — they are not a wall clock and cannot be compared across
 * connections. Only a difference taken between two results of the SAME socket
 * means anything. `UtteranceBuffer` is where that difference is taken, and it
 * is safe there because an utterance never spans a socket: `scheduleReconnect`
 * empties the buffer synchronously before reconnecting.
 */

/** One result's span on the stream clock. Either end may be unreadable. */
export interface WordTimings {
  /** Stream seconds at the first word of this result. */
  startSec: number | null;
  /** Stream seconds at the last word of this result. */
  endSec: number | null;
}

const NONE: WordTimings = { startSec: null, endSec: null };

/** A finite number, or null. Deepgram's `null` and `undefined` both land here. */
function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Read the span of one `Results` message.
 *
 * Each end resolves on its own: a malformed message may still give a usable
 * start, and the caller decides what an incomplete pair is worth.
 */
export function wordTimingsOf(message: unknown): WordTimings {
  const msg = message as {
    start?: unknown;
    duration?: unknown;
    channel?: { alternatives?: Array<{ words?: Array<{ start?: unknown; end?: unknown }> }> };
  };

  const words = msg.channel?.alternatives?.[0]?.words;
  if (Array.isArray(words) && words.length > 0) {
    // 🔑 The words are the honest span. A final's own window can run past its
    // last word, so reading `start + duration` where words exist would count
    // trailing silence as speech — and for #217, whose whole subject is
    // silence, that is the one error that matters.
    return {
      startSec: finite(words[0]?.start),
      endSec: finite(words[words.length - 1]?.end),
    };
  }

  // No words: a silent span, which commits its window and no words with it.
  const start = finite(msg.start);
  const duration = finite(msg.duration);
  if (start === null || duration === null) return NONE;

  return { startSec: start, endSec: start + duration };
}
