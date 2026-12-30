/**
 * One broadcast `final` message, shaped as a transcript row.
 *
 * A committed utterance reaches the panel twice over its life: live, as a
 * Supabase broadcast, and on any later load, as a row from
 * `GET /api/debates/[debateId]/transcript`. The two must agree on every field
 * a reader looks at, or a renderer sees one thing during the sitting and
 * another on reload.
 *
 * Pure and separate for the same reason `render-items.ts` and
 * `interim-state.ts` are: it is where a mapping can be got wrong silently.
 */
import type { TranscriptEntryRow } from '@/app/api/debates/[debateId]/transcript/route';
import type { FinalEntry } from '@/hooks/useTranscriptSync';

export function finalEntryToRow(entry: FinalEntry): TranscriptEntryRow {
  return {
    // A broadcast carries no database id. Speaker plus the moment they started
    // is unique, because one speaker cannot begin two utterances at once.
    id: `${entry.speakerId}-${entry.spokenAt}`,
    speaker_id: entry.speakerId,
    spoken_at: entry.spokenAt,
    // 🔴 `?? null`, never `?: undefined`. An older server mid-deploy
    // broadcasts no `endedAt` at all, and a missing key is not the same shape
    // as an absent measurement — a reader would have two unmeasured cases to
    // tell apart where the database gives it one.
    ended_at: entry.endedAt ?? null,
    debate_time_mmss: entry.debateTimeMmss,
    text: entry.text,
    // Not broadcast. The database row carries Deepgram's confidence; nothing
    // on the panel reads it, and inventing one here would be a lie with a
    // number on it.
    confidence_score: null,
  };
}
