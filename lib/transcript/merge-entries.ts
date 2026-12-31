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
  // 🔴 Every `incoming` row is kept, and the utterance key only decides which
  // `existing` rows it displaces. Keying the snapshot side as well would drop
  // one of two database rows that share the key — and nothing forbids that
  // pair. There is no unique constraint on `(speaker_id, spoken_at)`, and
  // `spoken_at` is the websocket handler's own `receivedAt` at millisecond
  // resolution, so a socket delivering a backlog in one event-loop turn can
  // stamp two utterances from one speaker identically. Losing one would put a
  // line in the database, the moderator review page and the exported PDF but
  // not the panel, with nothing on screen to say so — worse than the
  // duplicate this key exists to prevent.
  const displaced = new Set(incoming.map(utteranceKey));
  const kept = existing.filter(entry => !displaced.has(utteranceKey(entry)));

  return [...incoming, ...kept].sort(byTime);
}

/**
 * ⚠ `Date.parse` of an unusable timestamp is NaN, and a comparator that
 * returns NaN does not misplace one row — it makes the order of the whole
 * array implementation-defined. Sorting such a row to the front is a visible,
 * bounded wrong answer; scrambling the transcript is not.
 */
function byTime(a: TranscriptEntryRow, b: TranscriptEntryRow): number {
  const left = Date.parse(a.spoken_at);
  const right = Date.parse(b.spoken_at);
  return (Number.isNaN(left) ? 0 : left) - (Number.isNaN(right) ? 0 : right);
}
