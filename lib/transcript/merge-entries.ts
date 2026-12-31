/**
 * Union of the transcript rows already on screen with a snapshot from
 * `GET /api/debates/[debateId]/transcript`.
 *
 * Pure and separate for the same reason `final-entry.ts`, `render-items.ts`
 * and `interim-state.ts` are: it is where a mapping can be got wrong silently.
 *
 * Why a merge at all (#236): the panel used to do `setEntries(data.entries)`,
 * which *replaces*. A line committed between mount and the response arriving
 * was dropped — present in neither the snapshot that was already in flight nor
 * the state it overwrote. That window used to hold fifty rows' worth of
 * response; since #236 it holds the whole debate, so it is wider.
 *
 * 🔴 **The key is `(speaker_id, spoken_at)`, never `id`.** The same utterance
 * carries two different ids depending on how it reached the panel: the database
 * row has a uuid, while a broadcast row is given the synthetic
 * `speakerId-spokenAt` by `finalEntryToRow`. Keying on `id` would therefore
 * keep both copies and render the line twice — a duplicated row in place of a
 * dropped one, which is not an improvement. `final-entry.ts` already names this
 * pair as the unique one, and says why: one speaker cannot begin two utterances
 * at once. Two speakers talking across each other are a different key, which is
 * what #223 is about and what this must not flatten.
 */
import type { TranscriptEntryRow } from '@/app/api/debates/[debateId]/transcript/route';

function utteranceKey(entry: TranscriptEntryRow): string {
  return `${entry.speaker_id}\u0000${entry.spoken_at}`;
}

/**
 * `incoming` wins a collision: it is the database's own row, so it carries the
 * real id and `confidence_score`, which a broadcast row cannot.
 *
 * Neither argument is mutated, and the result is ordered by `spoken_at` so a
 * row that arrives late but was spoken early lands where it was said rather
 * than at the bottom.
 */
export function mergeEntries(
  existing: TranscriptEntryRow[],
  incoming: TranscriptEntryRow[],
): TranscriptEntryRow[] {
  const byKey = new Map<string, TranscriptEntryRow>();
  for (const entry of existing) byKey.set(utteranceKey(entry), entry);
  for (const entry of incoming) byKey.set(utteranceKey(entry), entry);

  return [...byKey.values()].sort(
    (a, b) => Date.parse(a.spoken_at) - Date.parse(b.spoken_at),
  );
}
