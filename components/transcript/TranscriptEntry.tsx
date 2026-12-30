'use client';

import type { TranscriptPart } from '@/lib/transcript/render-items';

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
 */
export function TranscriptEntry({ entry, speaker }: TranscriptEntryProps) {
  const role = speaker?.role ?? 'moderator';
  const roleLabel = ROLE_LABELS[role];
  const labelColor = speaker ? ROLE_COLORS[role] : 'text-slate-400';
  const displayName = speaker?.displayName ?? 'Unknown';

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
            {paragraph.map((part, idx) => (
              <span
                key={part.id ?? `${entry.speakerId}-${part.debateTimeMmss}-${idx}`}
                data-transcript-entry-time={part.debateTimeMmss}
                {...(isUuid(part.id) ? { 'data-transcript-entry-id': part.id } : {})}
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
