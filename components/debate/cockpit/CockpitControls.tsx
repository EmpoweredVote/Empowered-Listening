'use client';

import { useRef, useState } from 'react';
import { authFetch } from '@/lib/auth/client-session';

/**
 * The control bar at the foot of the cockpit.
 *
 * It carries the speaker's "I'm finished" control (#136) and nothing else. Mic
 * and camera stay on the viewer's own tile, where `TileControls` already is — a
 * second device picker here would duplicate #142/#146/#147.
 *
 * 🔴 The shortcut hint is not here. `CockpitShell`'s footer renders one, named
 * for whatever the third zone actually holds (`N notes`, or `N run of show` for
 * a moderator). A second hint here read "N add a note" on every page, which was
 * both a duplicate and, for a moderator, a description of something the key
 * does not do.
 *
 * With `canEnd` false the control is not rendered, rather than rendered
 * disabled: on a completed debate nothing is endable and nothing should look
 * as though it is. The rule that decides `canEnd` is `canEndSegment`; the
 * caller applies it and passes the boolean, and the route enforces it again.
 *
 * It is a plain one-press control on every segment, the last included. A
 * confirmation on one segment out of seven teaches people to click through
 * confirmations. For a debater the label says finishing, not stopping; for the
 * moderator, who is ending somebody else's speech, it says what it does.
 */
export interface CockpitControlsProps {
  debateId: string;
  segmentId: string | null;
  canEnd: boolean;
  /**
   * Whose voice the control speaks in. `canEndSegment` is true for the
   * moderator on *any* active segment, so without this a moderator read
   * "I'm finished" about somebody else's speech. The control stays — the
   * aside is tabbed, so Run of show can be behind the Notes tab, and this bar
   * is the moderator's always-visible End — only the wording changes.
   */
  viewerRole: 'affirmative' | 'negative' | 'moderator';
}

/** The same press, named for who is making it. */
const END_LABEL: Record<CockpitControlsProps['viewerRole'], { idle: string; busy: string }> = {
  affirmative: { idle: "I'm finished", busy: 'Finishing…' },
  negative: { idle: "I'm finished", busy: 'Finishing…' },
  moderator: { idle: 'End segment', busy: 'Ending…' },
};

export function CockpitControls({ debateId, segmentId, canEnd, viewerRole }: CockpitControlsProps) {
  // Same double-click guard as ModeratorPanel's segmentBusy: a ref set
  // synchronously closes the window a disabled attribute leaves open until
  // React re-renders.
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function finish() {
    if (!segmentId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch(`/api/debates/${debateId}/segments/${segmentId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'end' }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        setError(typeof body?.error === 'string' ? body.error : res.statusText || 'Could not end the segment');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4" data-cockpit-controls>
      {canEnd && segmentId && (
        <button
          type="button"
          data-control="end-segment"
          onClick={() => void finish()}
          disabled={busy}
          aria-busy={busy}
          className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
          {busy ? END_LABEL[viewerRole].busy : END_LABEL[viewerRole].idle}
        </button>
      )}
      {error && (
        <p role="alert" className="text-xs font-medium text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
