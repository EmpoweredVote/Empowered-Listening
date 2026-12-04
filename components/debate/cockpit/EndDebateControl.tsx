'use client';

import { useState } from 'react';
import { authFetch } from '@/lib/auth/client-session';
import { useDebateStore } from '@/store/debateStore';
import {
  END_DEBATE_IDLE,
  END_DEBATE_TIMEOUT_MESSAGE,
  END_DEBATE_TIMEOUT_MS,
  endDebateView,
  endFailed,
  endSucceeded,
  pressEnd,
  type EndDebateState,
  type EndOutcome,
} from '@/lib/debate/end-debate-state';

/**
 * Finish and Cancel, in the cockpit footer.
 *
 * Ending a debate is what releases the LiveKit egress, the Mux stream and the
 * transcription worker. Closing the tab does not — one egress ran 6h18m
 * against an empty room — and the abandon watcher only catches a room that has
 * emptied, so Cancel is the moderator's only way to stop a debate on purpose.
 * Both buttons live here for that reason.
 *
 * The footer is `shrink-0` chrome, so there is no standing explanatory
 * paragraph: every pixel it gained would come out of the video. The
 * `window.confirm` names what is released before anything happens, which is
 * where that sentence is actually read.
 *
 * Timers are server-authoritative and this starts none; it renders and posts.
 * The state machine is `lib/debate/end-debate-state.ts`, shared with the panel
 * this replaces: a successful end is terminal, so the control never goes back
 * to looking untouched (#95).
 */
export interface EndDebateControlProps {
  debateId: string;
  /** The strict seat match — never `viewerRole`, which falls back to moderator. */
  isModerator: boolean;
}

export function EndDebateControl({ debateId, isModerator }: EndDebateControlProps) {
  const [endState, setEndState] = useState<EndDebateState>(END_DEBATE_IDLE);
  const debateStatus = useDebateStore(s => s.debate?.status);

  if (!isModerator) return null;

  async function endDebate(outcome: EndOutcome) {
    // Refused here rather than relying on `disabled`, so a press that lands
    // before React has re-rendered still cannot reach the route.
    const next = pressEnd(endState, debateStatus, outcome);
    if (next === endState) return;

    const verb = outcome === 'completed' ? 'finish' : 'cancel';
    if (!window.confirm(
      `This will ${verb} the debate and release the LiveKit egress, the Mux stream and the transcription worker. Continue?`,
    )) return;

    setEndState(next);

    // Without this the request can hang for ever, and "Releasing the video
    // stream…" reads like progress the whole time (#158). The budget outlasts
    // the server's own worst case, so reaching it means the server is not
    // answering rather than merely working — see END_DEBATE_TIMEOUT_MS.
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Told here rather than in the `catch`, so the moderator learns of it
      // even if the abort never surfaces as a rejection. `endFailed` only acts
      // on an `ending` state, so the rejection that follows is a no-op.
      setEndState(s => endFailed(s, END_DEBATE_TIMEOUT_MESSAGE));
      controller.abort();
    }, END_DEBATE_TIMEOUT_MS);

    try {
      const res = await authFetch(`/api/debates/${debateId}/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outcome }),
        signal: controller.signal,
      });
      if (res.ok) {
        setEndState(s => endSucceeded(s));
      } else {
        const reason = await res.text().catch(() => res.statusText);
        setEndState(s => endFailed(s, reason));
      }
    } catch (err) {
      // A network failure means the teardown may not have run at all, so it
      // has to read as unfinished rather than as silence. A timeout says less
      // than that: the request may well have been served, so it points at the
      // one thing that can settle it rather than claiming the debate is live.
      setEndState(s => endFailed(
        s,
        timedOut
          ? END_DEBATE_TIMEOUT_MESSAGE
          : err instanceof Error ? err.message : String(err),
      ));
    } finally {
      clearTimeout(timer);
    }
  }

  const view = endDebateView(endState, debateStatus);

  return (
    <div data-end-debate className="flex items-center gap-2">
      <button
        type="button"
        data-end="completed"
        onClick={() => void endDebate('completed')}
        disabled={view.disabled}
        aria-busy={endState.phase === 'ending'}
        className="shrink-0 rounded bg-slate-700 px-3 py-1 text-xs text-white hover:bg-slate-600 disabled:opacity-50"
      >
        {view.finishLabel}
      </button>
      <button
        type="button"
        data-end="cancelled"
        onClick={() => void endDebate('cancelled')}
        disabled={view.disabled}
        aria-busy={endState.phase === 'ending'}
        className="shrink-0 rounded border border-red-500 px-3 py-1 text-xs text-red-400 hover:bg-red-950 disabled:opacity-50"
      >
        {view.cancelLabel}
      </button>
      {/* The acknowledgement the press used to lack. `role="status"` so a
          screen reader hears it without focus moving. Truncated, not wrapped,
          so it cannot grow the footer — and `title` carries the rest, because
          the server's reason is the moderator's only diagnostic for why a
          debate did not end and clipping it left nowhere to read it. */}
      {view.status && (
        <p
          role="status"
          aria-live="polite"
          title={view.status.message}
          className={`min-w-0 truncate text-xs ${
            view.status.tone === 'error'
              ? 'font-medium text-red-400'
              : view.status.tone === 'done'
                ? 'text-emerald-400'
                : 'text-slate-400'
          }`}
        >
          {view.status.message}
        </p>
      )}
    </div>
  );
}
