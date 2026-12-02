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
  /**
   * 🔴 **This component never unmounts, so both of these are keyed on the
   * segment the press was made on rather than reset when the segment moves.**
   *
   * `DebateRoom` passes it as the shell's `controls` prop and the footer
   * renders it unconditionally — only the `<button>` below is conditional — so
   * React reconciles the same instance at the same position for the whole
   * page, and nothing ever clears state it holds. A plain boolean `busy` left
   * a speaker who ended their constructive with "I'm finished" carrying a dead
   * button reading "Finishing…" through every segment after it, with the
   * double-click ref still set so the handler would have returned early even
   * had it been enabled — which defeats the whole of #136. A failed press left
   * its red text in the footer just as long.
   *
   * Keying on the segment rather than resetting on a change means there is no
   * reset to forget, nothing to do during render, and no effect: a press is
   * spent for exactly the segment it ended, and a new segment is a new press.
   */
  // The segment a press is in flight or spent for. The ref is the same
  // double-click guard as ModeratorPanel's `segmentBusy` — set synchronously,
  // it closes the window `disabled` leaves open until React re-renders.
  const pressedRef = useRef<string | null>(null);
  const [pressedOn, setPressedOn] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ segmentId: string; message: string } | null>(null);

  const busy = pressedOn !== null && pressedOn === segmentId;
  const error = failure && failure.segmentId === segmentId ? failure.message : null;

  /**
   * 🔴 A successful press never gives the control back *for its own segment*.
   * It stays disabled until Realtime reports the segment completed, which is a
   * beat after the 200 comes back, not the same moment.
   *
   * Clearing it in a `finally` re-armed the button inside that window, and a
   * second press there reached the route, found the segment already
   * `completed`, failed `canEndSegment`, failed the moderator-role check for a
   * speaker, and 403'd into a red "Not authorized to end this segment" beside
   * a segment that had ended perfectly. The UAT runbook asks the tester to
   * press it twice (§4 step 13), so it was going to be seen on the night.
   */
  async function finish() {
    const id = segmentId;
    if (!id || pressedRef.current === id) return;
    pressedRef.current = id;
    setPressedOn(id);
    setFailure(null);
    try {
      const res = await authFetch(`/api/debates/${debateId}/segments/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'end' }),
      });
      // Deliberately leaves the press spent: the segment is over, and the only
      // correct next state for this control on *this* segment is gone.
      if (res.ok) return;
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      setFailure({
        segmentId: id,
        message:
          typeof body?.error === 'string'
            ? body.error
            : res.statusText || 'Could not end the segment',
      });
    } catch (err) {
      setFailure({ segmentId: id, message: err instanceof Error ? err.message : String(err) });
    }
    // Reached only when the press failed, and then the control has to come
    // back — the segment is still running and somebody still has to end it.
    // Guarded, so a failure arriving after the segment moved on cannot undo a
    // press already made on the next one.
    if (pressedRef.current === id) pressedRef.current = null;
    setPressedOn(prev => (prev === id ? null : prev));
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
