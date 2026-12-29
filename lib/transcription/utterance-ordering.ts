/**
 * Does `UtteranceEnd` ever arrive before the last `is_final` of its own
 * utterance? (#209)
 *
 * `UtteranceEnd` is the row boundary: the connection flushes the buffer the
 * moment one arrives. Deepgram computes it from *interim* word timings, while
 * the words themselves are committed by separate `is_final` messages, and
 * nothing documents the order of the two. If a boundary can land first, the
 * flush writes a row without the tail of its own sentence and those words
 * become the head of the next row, stamped at their own arrival — the #138
 * defect returning by another route, intermittent, and looking like Deepgram
 * mis-hearing a pause rather than like a bug here.
 *
 * 🔴 This is instrumentation with a planned death, not a feature. The answer
 * decides what happens to `FinalChunk.speechFinal`, which is carried on every
 * chunk although nothing reads it, purely as the lever for this case. When
 * #209 closes, this module, its wiring in `DeepgramLiveConnection` and that
 * field all go together.
 *
 * The probe is pure and keeps no I/O: the connection logs what it returns.
 */

/** The stream time, in seconds, up to which finals have carried words. */
function committedEndOf(message: unknown): number | null {
  const msg = message as {
    start?: unknown;
    duration?: unknown;
    channel?: { alternatives?: Array<{ words?: Array<{ end?: unknown }> }> };
  };

  // The last word is the honest commit point. A final's window can run past
  // its own last word, so reading `start + duration` where words exist would
  // count uncommitted time as committed and report a clean run either way.
  const words = msg.channel?.alternatives?.[0]?.words;
  if (Array.isArray(words) && words.length > 0) {
    const end = words[words.length - 1]?.end;
    if (typeof end === 'number' && Number.isFinite(end)) return end;
  }

  // No words: a silent span, which commits its window and no words with it.
  if (
    typeof msg.start === 'number' && Number.isFinite(msg.start) &&
    typeof msg.duration === 'number' && Number.isFinite(msg.duration)
  ) {
    return msg.start + msg.duration;
  }

  return null;
}

/**
 * How far `last_word_end` may run past the commit point before it counts.
 *
 * `last_word_end` comes off interim timings and a final's word end is
 * recomputed, so the two disagree by a few milliseconds on a stream that is
 * behaving. The shortest real word is worth about a tenth of a second, so
 * this sits an order of magnitude below the thing being looked for.
 *
 * 🔑 It only shapes the `early` flag and the counts. Every observation
 * carries its raw `lagSec`, and the connection logs that number on every
 * boundary, so a verdict can be re-taken from the logs at a different
 * threshold without sitting another debate.
 */
export const ORDERING_TOLERANCE_SEC = 0.05;

export interface OrderingObservation {
  /** Deepgram's `last_word_end` for this boundary. */
  lastWordEndSec: number;
  /** Stream time up to which `is_final` messages had carried words. */
  committedToSec: number;
  /** `lastWordEndSec - committedToSec`. Negative is comfortable. */
  lagSec: number;
  /** The boundary ran past the committed words by more than the tolerance. */
  early: boolean;
}

export interface OrderingSummary {
  utteranceEnds: number;
  early: number;
  /** The largest lag seen, early or not; `null` before the first boundary. */
  maxLagSec: number | null;
}

export class UtteranceOrderingProbe {
  private committedToSec = 0;
  private utteranceEnds = 0;
  private earlyCount = 0;
  private maxLagSec: number | null = null;

  /** Record a `Results` message whose `is_final` is true. */
  noteFinal(message: unknown): void {
    const end = committedEndOf(message);
    if (end === null) return;
    // Monotonic: finals arrive in order, and a message that does not advance
    // the frontier must not retract it.
    if (end > this.committedToSec) this.committedToSec = end;
  }

  /** Record an `UtteranceEnd`, and say how it sat against the finals. */
  noteUtteranceEnd(lastWordEndSec: number): OrderingObservation {
    const lagSec = lastWordEndSec - this.committedToSec;
    const early = lagSec > ORDERING_TOLERANCE_SEC;

    this.utteranceEnds += 1;
    if (early) this.earlyCount += 1;
    if (this.maxLagSec === null || lagSec > this.maxLagSec) this.maxLagSec = lagSec;

    return { lastWordEndSec, committedToSec: this.committedToSec, lagSec, early };
  }

  summary(): OrderingSummary {
    return {
      utteranceEnds: this.utteranceEnds,
      early: this.earlyCount,
      maxLagSec: this.maxLagSec,
    };
  }

  /**
   * A new socket restarts Deepgram's stream clock at zero.
   *
   * The counts are the run's record and survive; the commit point cannot,
   * because thirty seconds carried into a stream that starts at zero puts the
   * frontier ahead of every timing on it, and every boundary then measures as
   * comfortably in order.
   */
  reset(): void {
    this.committedToSec = 0;
  }
}
