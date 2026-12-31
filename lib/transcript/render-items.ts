/**
 * Pure construction of the transcript panel's render list: segment headers
 * interleaved with speaker cards, where consecutive entries from the same
 * speaker are shown as one card.
 *
 * Kept free of React so it can be unit-tested, the same split as
 * `lib/debate/teardown-rules.ts`.
 */

import { groupIntoParagraphs } from './paragraphs';

export interface RenderSegment {
  id: string;
  name: string;
  /** ISO timestamp, or null if the segment has not started. */
  actual_start: string | null;
  allocated_seconds: number;
}

export interface RenderEntryRow {
  /** Database id. Absent or synthetic for an entry that arrived over broadcast. */
  id?: string;
  speaker_id: string;
  text: string;
  spoken_at: string;
  debate_time_mmss: string;
}

/**
 * One transcript row inside a card.
 *
 * A card can cover many rows, and each keeps its own id and time, because a
 * quoted note anchors to the row the words came from — not to the card.
 */
export interface TranscriptPart {
  id?: string;
  text: string;
  debateTimeMmss: string;
}

export type RenderItem =
  | { type: 'header'; segment: RenderSegment }
  | {
      type: 'entry';
      speakerId: string;
      /** The card's own heading time — when this speaker's turn began. */
      debateTimeMmss: string;
      spokenAt: string;
      /**
       * The card's speech: a list of paragraphs, each a list of the rows that
       * fall in it (#217). Never a re-joined string — see `paragraphs.ts`.
       */
      paragraphs: TranscriptPart[][];
    };

/**
 * What the merge loop below builds: the same card, before its rows are
 * grouped into paragraphs. Grouping is a single pass at the end, so the loop
 * stays the one thing that decides where a card starts and stops.
 */
type WorkingItem =
  | { type: 'header'; segment: RenderSegment }
  | {
      type: 'entry';
      speakerId: string;
      debateTimeMmss: string;
      spokenAt: string;
      parts: TranscriptPart[];
    };

/** Latest segment whose `actual_start` is at or before `spokenAt`. */
export function findSegmentForEntry(
  spokenAt: string,
  sortedSegments: RenderSegment[],
): RenderSegment | null {
  const spokenMs = new Date(spokenAt).getTime();
  let best: RenderSegment | null = null;
  for (const seg of sortedSegments) {
    if (!seg.actual_start) continue;
    if (new Date(seg.actual_start).getTime() <= spokenMs) best = seg;
  }
  return best;
}

/** Sort segments by start time, dropping any that have not started. */
export function sortStartedSegments(segments: RenderSegment[]): RenderSegment[] {
  return [...segments]
    .filter(s => s.actual_start !== null)
    .sort((a, b) => new Date(a.actual_start!).getTime() - new Date(b.actual_start!).getTime());
}

export function buildTranscriptRenderItems(
  entries: RenderEntryRow[],
  segments: RenderSegment[],
): RenderItem[] {
  const sortedSegments = sortStartedSegments(segments);
  const items: WorkingItem[] = [];
  let lastSegmentId: string | null = null;
  let lastEntrySpeakerId: string | null = null;

  for (const entry of entries) {
    const seg = findSegmentForEntry(entry.spoken_at, sortedSegments);
    if (seg && seg.id !== lastSegmentId) {
      items.push({ type: 'header', segment: seg });
      lastSegmentId = seg.id;
      lastEntrySpeakerId = null;
    }

    if (lastEntrySpeakerId === entry.speaker_id) {
      const lastItem = items[items.length - 1];
      if (lastItem?.type === 'entry') {
        // Append, never flatten. Each row stays addressable so a quote taken
        // from it anchors to the row the words came from rather than to the
        // speaker's first words (issue #132). Where the card then breaks into
        // paragraphs is decided below, after the merge.
        lastItem.parts = [
          ...lastItem.parts,
          { id: entry.id, text: entry.text, debateTimeMmss: entry.debate_time_mmss },
        ];
      }
    } else {
      items.push({
        type: 'entry',
        speakerId: entry.speaker_id,
        debateTimeMmss: entry.debate_time_mmss,
        spokenAt: entry.spoken_at,
        parts: [{ id: entry.id, text: entry.text, debateTimeMmss: entry.debate_time_mmss }],
      });
      lastEntrySpeakerId = entry.speaker_id;
    }
  }

  // One pass at the end: a card's rows become its paragraphs. Doing it here
  // rather than inside the loop keeps the break rule out of the merge rule —
  // the break rule is the half that will change again when the pause signal
  // arrives (#217).
  return items.map(item => {
    if (item.type !== 'entry') return item;
    const { parts, ...rest } = item;
    return { ...rest, paragraphs: groupIntoParagraphs(parts) };
  });
}
