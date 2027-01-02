/**
 * Which paragraphs of a speaker card carry a time, and which time.
 *
 * A card's heading says when the speaker took the floor, and until now that
 * was the only time on it. NC ran about seven minutes under a single
 * timestamp in the sitting of 2026-12-31: #217 had already broken the wall
 * into paragraphs and they read well, but with no time on any of them there
 * was no way back to a moment you remembered. This module labels breaks that
 * already exist; it never moves one.
 *
 * 🔴 This reads times, and `paragraphs.ts` deliberately does not. That is not
 * an inconsistency between the two, it is the split: where a paragraph
 * *breaks* is a question about words, and the pause signal that will refine
 * it belongs there, in one function, when real spans arrive. What a paragraph
 * is *labelled* is a question about time, and it lives here. Keep them apart.
 *
 * Kept free of React so it can be unit-tested, the same split as
 * `render-items.ts`, `paragraphs.ts` and `final-entry.ts`.
 */

/**
 * How long must pass before a paragraph carries a time of its own.
 *
 * 60, from Chris: "every minute or so, when a new paragraph is created".
 * Paragraphs run 39 to 100 words, so on the measured 598-word constructive
 * they arrive every 25 to 60 seconds and a mark on each would be ten of them
 * — competing with the bright per-speaker CX labels that the same sitting
 * singled out as the best part of the transcript. At 60 seconds that speech
 * gets five or six. Exported because the playtest of 2027-01-05 is the first
 * real reading of it and retuning it should be a one-line change.
 */
export const PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS = 60;

/**
 * `mm:ss` to seconds, or `NaN`.
 *
 * 🔴 Deliberately a local copy of the private helper in
 * `lib/notes/align-notes-to-transcript.ts`, not an import of it. Four lines
 * are cheaper than a dependency from `lib/transcript` on `lib/notes`, which
 * points the wrong way: the transcript knows nothing about notes.
 *
 * `lastIndexOf` rather than a split, because `debate_time_mmss` is
 * `\d{1,3}:\d{2}` — elapsed time from the debate's start, so a long sitting
 * reaches three digits of minutes and `100:35` must parse.
 */
function mmssToSeconds(mmss: string): number {
  const colonIdx = mmss.lastIndexOf(':');
  if (colonIdx === -1) return NaN;
  const minutes = parseInt(mmss.slice(0, colonIdx), 10);
  const seconds = parseInt(mmss.slice(colonIdx + 1), 10);
  if (isNaN(minutes) || isNaN(seconds)) return NaN;
  return minutes * 60 + seconds;
}

/**
 * One entry per paragraph, in order: the `mm:ss` to draw, or `null` for none.
 *
 * A paragraph is marked when its **first row** is `minGapSeconds` or more
 * after the last mark shown *in this card*. The comparison point starts at
 * the card's heading time and moves to each mark as it is shown — not to
 * every paragraph — so marks land at least a gap apart instead of drifting
 * relative to the heading. The first paragraph therefore never carries one:
 * its first row is the heading time.
 *
 * Two readings show nothing and leave the comparison point alone:
 *
 * - An unparseable time. The row is still drawn; only its label is skipped,
 *   and the next paragraph is still measured against the last real mark.
 * - A time that goes backwards. `debate_time_mmss` is elapsed time from
 *   `debates.actual_start` (`computeDebateTimeMmss`), so it is monotonic
 *   across the whole debate and this should not happen. The rule is here so
 *   that a clock repair cannot paint every paragraph of a card with a mark.
 *
 * An unparseable heading means there is no baseline yet, in which case the
 * first paragraph with a readable time becomes the baseline silently rather
 * than marking.
 */
export function paragraphTimeMarks(
  paragraphs: { debateTimeMmss: string }[][],
  headingMmss: string,
  minGapSeconds: number = PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS,
): (string | null)[] {
  const headingSeconds = mmssToSeconds(headingMmss);
  let lastMarkSeconds: number | null = isNaN(headingSeconds) ? null : headingSeconds;

  return paragraphs.map(paragraph => {
    const first = paragraph[0];
    if (!first) return null;

    const seconds = mmssToSeconds(first.debateTimeMmss);
    if (isNaN(seconds)) return null;

    if (lastMarkSeconds === null) {
      lastMarkSeconds = seconds;
      return null;
    }

    if (seconds - lastMarkSeconds < minGapSeconds) return null;

    lastMarkSeconds = seconds;
    return first.debateTimeMmss;
  });
}
