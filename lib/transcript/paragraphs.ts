/**
 * Where a speaker card breaks into paragraphs.
 *
 * A seven-minute constructive arrives as several dozen short transcript rows
 * — median nine words — which `buildTranscriptRenderItems` merges into one
 * card. Rendered as a single block that is 600 words with no visual rest in
 * it. This module decides which of those row boundaries become paragraph
 * breaks.
 *
 * 🔴 A paragraph is a GROUP OF ROWS, never a re-joined string. Each row keeps
 * its own id and time because a quoted note anchors to the row its words came
 * from, not to the card (issues #132, #133). Breaks therefore fall only at row
 * boundaries: nothing inside a row has a time of its own.
 *
 * 🔴 This reads no timestamp at all — not `spoken_at`, not `ended_at`. The
 * pause break is deferred until after the next sitting provides real spans
 * (#217). `spoken_at` is an arrival time carrying its socket's latency, and
 * across the 2026-12-29 sitting the implied speaking rate between consecutive
 * rows reaches 8 words/second, so any pause threshold below about four
 * seconds would be reading that jitter rather than a pause. When the pause
 * arrives it belongs here, in this one function, and nowhere else.
 *
 * Kept free of React so it can be unit-tested, the same split as
 * `render-items.ts` and `final-entry.ts`.
 */

/**
 * Words a paragraph must reach before it may close.
 *
 * 45, measured against the 2026-12-29 sitting: on the 598-word constructive it
 * gives ten paragraphs of 39 to 100 words. 30 starts fragmenting, 60 lets a
 * paragraph run past 100. The sentence *count* was tried as the threshold and
 * is inert — 3, 4 or 5 sentences all produce much the same output, because a
 * nine-word row already carries 2.15 terminators. Word count is what controls
 * paragraph size; the sentence boundary only chooses where the break lands.
 */
export const PARAGRAPH_WORD_FLOOR = 45;

/**
 * How far past the floor a paragraph may run while waiting for a sentence to
 * end, before it breaks anyway. Twice the floor.
 *
 * Without this the fallback is decided once per card — "does any row here end
 * a sentence?" — and a single stray terminator turns the strict rule on for
 * every other row. A mostly-unpunctuated 600-word card then comes back as two
 * paragraphs of 45 and 555 words: the wall this module exists to remove,
 * worst on exactly the long constructives it was written for. Deepgram does
 * not promise a terminator per row, so the mixed card is not hypothetical.
 */
const CEILING_FACTOR = 2;

/** A sentence terminator, allowing a closing quote or bracket after it. */
const ENDS_SENTENCE = /[.!?]["')\]]*$/;

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length;
}

function endsSentence(text: string): boolean {
  return ENDS_SENTENCE.test(text.trim());
}

/**
 * Group a card's rows into paragraphs.
 *
 * A paragraph closes when it has reached `wordFloor` **and** the row just
 * added ends a sentence. If no row in the card ends a sentence — the
 * unpunctuated case, which is every card recorded before Deepgram's
 * `smart_format` was turned on on 2026-12-16, so 282 of the 471 rows in
 * production — the sentence condition is dropped and the floor alone breaks
 * it. Either way a paragraph breaks once it reaches twice the floor, which is
 * what keeps a card that is only *partly* punctuated from coming back as one
 * block. A trailing paragraph below half the floor is folded back into the
 * one before it, so a speech never ends on a two-word stub.
 *
 * Every row comes back exactly once, in order.
 */
export function groupIntoParagraphs<T extends { text: string }>(
  rows: T[],
  wordFloor: number = PARAGRAPH_WORD_FLOOR,
): T[][] {
  if (rows.length === 0) return [];

  // Decided once for the whole card, not per row: a card with no punctuation
  // anywhere would otherwise never break at all.
  const needsSentenceEnd = rows.some(r => endsSentence(r.text));

  const groups: T[][] = [];
  let current: T[] = [];
  let currentWords = 0;

  for (const r of rows) {
    current.push(r);
    currentWords += wordCount(r.text);

    const longEnough = currentWords >= wordFloor;
    const atSentenceEnd = !needsSentenceEnd || endsSentence(r.text);
    // The backstop: a paragraph that has run twice the floor without finding a
    // sentence to end on breaks anyway, at the row boundary it has reached.
    const overCeiling = currentWords >= wordFloor * CEILING_FACTOR;

    if ((longEnough && atSentenceEnd) || overCeiling) {
      groups.push(current);
      current = [];
      currentWords = 0;
    }
  }

  if (current.length > 0) {
    groups.push(current);
  }

  // Fold a short tail back. Only the last group can be short — every other
  // group closed by reaching the floor.
  if (groups.length > 1) {
    const tail = groups[groups.length - 1];
    const tailWords = tail.reduce((n, r) => n + wordCount(r.text), 0);
    if (tailWords < wordFloor / 2) {
      groups.splice(groups.length - 2, 2, [...groups[groups.length - 2], ...tail]);
    }
  }

  return groups;
}
