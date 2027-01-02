'use client';

import type { TranscriptPart } from '@/lib/transcript/render-items';
import { paragraphTimeMarks } from '@/lib/transcript/paragraph-times';

interface TranscriptEntryProps {
  entry: {
    speakerId: string;
    /** The card's heading time — when this speaker's turn began. */
    debateTimeMmss: string;
    /**
     * The transcript rows this card covers, grouped into paragraphs. Each row
     * stays addressable wherever it falls: a quoted note anchors to the row
     * its words came from, not to the card and not to the paragraph.
     */
    paragraphs: TranscriptPart[][];
  };
  speaker: {
    displayName: string;
    role: 'affirmative' | 'negative' | 'moderator';
  } | undefined;
  /**
   * The row a rebuttal item has just jumped to, lit while the reader finds
   * it (#243). `TranscriptPanel` owns it and clears it after
   * `REVEAL_HIGHLIGHT_MS`.
   */
  revealedEntryId?: string | null;
}

const ROLE_LABELS: Record<'affirmative' | 'negative' | 'moderator', string> = {
  affirmative: 'Aff',
  negative: 'Neg',
  moderator: 'Mod',
};

const ROLE_COLORS: Record<'affirmative' | 'negative' | 'moderator', string> = {
  affirmative: 'text-blue-400',
  negative: 'text-amber-400',
  moderator: 'text-slate-400',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Only a real row id may become a rebuttal note's anchor:
 * `notes.source_transcript_entry_id` is a uuid with a foreign key to
 * `transcript_entries(id)`, and the notes POST schema validates `.uuid()`.
 * A synthetic broadcast id would fail both.
 */
function isUuid(value: string | undefined): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * TranscriptEntry — renders one speaker card: a heading, then the speech.
 *
 * Layout:
 *   [mm:ss]  Name · Role   (speaker label, color-coded by role)
 *   Body text...           (neutral slate-100)
 *
 * Each row inside the card carries `data-transcript-entry-id` when it has a
 * persisted id, and `data-transcript-entry-time` always, so
 * TranscriptSelectionPopup can anchor and date a rebuttal note from the row a
 * selection actually started in (issues #132, #133). The rows are inline
 * spans inside the paragraph they fall in, so a long speech reads as several
 * paragraphs while every row stays separately addressable. Where the breaks
 * go is `lib/transcript/paragraphs.ts` (#217); this component only draws
 * them.
 *
 * A paragraph also carries its own faded time once a minute has passed
 * (#243) — which paragraphs is `lib/transcript/paragraph-times.ts`, and this
 * component only draws that too.
 *
 * 🔴 The time mark is `select-none`, and that is load-bearing rather than
 * tidy. It sits inside the `<p>` but outside every row span, so a selection
 * that *starts* on it resolves both `closest('[data-transcript-entry-id]')`
 * and `closest('[data-transcript-entry-time]')` to null in
 * `TranscriptSelectionPopup`: the note is filed with no anchor and no time,
 * which is #101 and #133 over again, and with no jump button on the note
 * most likely to want one. The cost, accepted: times cannot be copied out
 * of the transcript by hand.
 *
 * ⚠ The anchor half of that guard is about DOM position, so it holds
 * everywhere. The other half — keeping "3:10" out of the quoted text — is
 * browser-specific: Chrome and WebKit leave `user-select: none` text out of
 * `Selection.toString()`, Gecko historically does not. So on Firefox a
 * selection dragged across a paragraph boundary can still carry the mark
 * into the quote. Cosmetic, and the note still anchors correctly.
 */
export function TranscriptEntry({ entry, speaker, revealedEntryId }: TranscriptEntryProps) {
  const role = speaker?.role ?? 'moderator';
  const roleLabel = ROLE_LABELS[role];
  const labelColor = speaker ? ROLE_COLORS[role] : 'text-slate-400';
  const displayName = speaker?.displayName ?? 'Unknown';
  const timeMarks = paragraphTimeMarks(entry.paragraphs, entry.debateTimeMmss);

  return (
    <div className="px-3 py-2 space-y-0.5">
      <div className={`text-xs font-medium ${labelColor}`}>
        {entry.debateTimeMmss}&nbsp;&nbsp;{displayName} · {roleLabel}
      </div>
      <div className="space-y-2">
        {entry.paragraphs.map((paragraph, pIdx) => (
          <p
            key={
              paragraph[0]?.id ??
              `${entry.speakerId}-${paragraph[0]?.debateTimeMmss}-${pIdx}`
            }
            className="text-sm text-slate-100 leading-snug"
          >
            {timeMarks[pIdx] && (
              <span
                data-paragraph-time={timeMarks[pIdx]}
                className="mr-1.5 select-none font-mono text-xs text-slate-500"
              >
                {timeMarks[pIdx]}
              </span>
            )}
            {paragraph.map((part, idx) => (
              <span
                key={part.id ?? `${entry.speakerId}-${part.debateTimeMmss}-${idx}`}
                data-transcript-entry-time={part.debateTimeMmss}
                {...(isUuid(part.id) ? { 'data-transcript-entry-id': part.id } : {})}
                // A wash, not a ring: a row is an inline span, and a ring on
                // one that wraps across three lines draws three boxes.
                // 🔴 Gold on the background only — `text-amber-400` is
                // `ROLE_COLORS.negative` above, so amber body text inside an
                // Affirmative card would read as the wrong speaker.
                className={
                  part.id && part.id === revealedEntryId
                    ? 'rounded-sm bg-amber-400/10 transition-colors'
                    : undefined
                }
              >
                {idx > 0 ? ' ' : ''}
                {part.text}
              </span>
            ))}
          </p>
        ))}
      </div>
    </div>
  );
}
