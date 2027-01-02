/**
 * Asking the transcript to show a particular line.
 *
 * A rebuttal-checklist item knows which transcript row its words came from —
 * `notes.source_transcript_entry_id`, recorded since #132 and #133 — but the
 * checklist and the transcript are siblings on every surface that has both
 * (`DebateRoom`, the observer's `DesktopLayout` and `MobileLayout`, and
 * `app/preview/viewer`), and never parent and child. So the click has to
 * travel sideways.
 *
 * It travels as a window event, which is the idiom this app already uses for
 * exactly this shape: `NotesPanel` listens for `notes:focus-input`. The
 * payoff over a store or a prop chain is that a second consumer costs a
 * subscription and nothing else — and there is a second consumer.
 * `CockpitShell` listens too, because a folded transcript zone stays
 * *mounted, clipped and `inert`*, so a scroll into it succeeds against a
 * zero-size box and the speaker sees nothing happen (#243).
 *
 * The name and the payload live here so that neither is a string typed in
 * two places.
 */

/**
 * 🔴 Only a real row id may be revealed.
 *
 * `TranscriptEntry` writes `data-transcript-entry-id` for a uuid and nothing
 * else: a row that arrived over the broadcast channel is given a synthetic
 * `${speakerId}-${spokenAt}` id, which is not a row anyone can link to, and
 * not a safe value to drop into an attribute selector either. Refusing here
 * keeps that one rule in one place rather than at each listener.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const TRANSCRIPT_REVEAL_EVENT = 'transcript:reveal';

/**
 * How long the revealed row stays lit.
 *
 * Long enough to find after a smooth scroll, short enough that the gold is
 * gone before it becomes part of how the panel looks.
 */
export const REVEAL_HIGHLIGHT_MS = 2500;

export interface TranscriptRevealDetail {
  /** `transcript_entries.id` — always a uuid; see `UUID_RE` above. */
  entryId: string;
}

/**
 * Ask whoever is listening to show `entryId`. A non-uuid is dropped.
 *
 * Guarded against there being no `window`, because every page in this app
 * renders per request (audit F6-03) and this module is imported by
 * components that run on the server first.
 */
export function requestTranscriptReveal(entryId: string): void {
  if (typeof window === 'undefined') return;
  if (!UUID_RE.test(entryId)) return;

  window.dispatchEvent(
    new CustomEvent<TranscriptRevealDetail>(TRANSCRIPT_REVEAL_EVENT, {
      detail: { entryId },
    }),
  );
}

/** Subscribe to reveal requests. Returns its own unsubscribe. */
export function onTranscriptReveal(
  fn: (detail: TranscriptRevealDetail) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};

  const handler = (event: Event) => {
    const detail = (event as CustomEvent<TranscriptRevealDetail>).detail;
    if (detail) fn(detail);
  };

  window.addEventListener(TRANSCRIPT_REVEAL_EVENT, handler);
  return () => window.removeEventListener(TRANSCRIPT_REVEAL_EVENT, handler);
}
