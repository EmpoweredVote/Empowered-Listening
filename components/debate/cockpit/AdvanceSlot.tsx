'use client';

import { useRef, useState } from 'react';
import { authFetch } from '@/lib/auth/client-session';
import type { SlotAction } from '@/lib/debate/advance-slot';

/**
 * The control at the right-hand end of the segment rail that advances the
 * debate — one slot, showing at most one action, whoever is entitled to take
 * it. A speaker ending early and a moderator starting the next segment are the
 * same job seen from two seats, so they share a place on the page.
 *
 * It renders a decision it does not make. `advanceSlot` (`lib/debate/advance-slot.ts`)
 * decides what is offered and what it is called — including the role-aware end
 * label and the abbreviation in `Start NC` — and this component renders that
 * and POSTs it. Re-deriving either here would be a second place for the two to
 * disagree.
 *
 * Timers are server-authoritative: this renders and posts, it never enforces.
 * It starts no interval — `CockpitShell` owns the single 200ms tick.
 */
export interface AdvanceSlotProps {
  debateId: string;
  /** The one thing available now, or null. Null renders no button. */
  action: SlotAction | null;
  /**
   * Identifies the *take*, not the segment — what a press is remembered
   * against — built by the caller as `${segment.id}#${segment.actual_start}`.
   * Null when nothing is running.
   *
   * 🔴 These are different things and the difference is load-bearing.
   * `listening.repeat_segment` reuses the row: it rewrites `status`,
   * `end_time` and `actual_start` and leaves the id alone. Keyed on the
   * segment id, a speaker who ended a bad take with "I'm finished" could not
   * end the retake — and a retake is precisely the thing that person needs to
   * end. `actual_start` is the one column that moves on every transition into
   * `active` and at no other time.
   *
   * A null here falls back to the action's own segment id, which is still
   * spent for its own segment and merely blind to a repeat: it degrades to
   * the old bug rather than to a control that could re-arm under a press in
   * flight.
   */
  takeKey: string | null;
  /**
   * Moderator only; null hides it. Decided upstream because its target can
   * differ from the primary action's — once a segment completes the slot
   * reads `Start NC` while Repeat still points at the take that just ended,
   * which is the moment a moderator most wants a retake. That is why it names
   * its object: `Repeat AC`, not `Repeat`.
   */
  repeat: { segmentId: string; label: string } | null;
}

/**
 * What the press says while it is in flight. Keyed on the kind rather than on
 * the viewer's role: `SlotAction` carries one label, and a neutral progress
 * word is true in either seat — the moderator is ending somebody else's
 * speech, and "Ending…" describes that as honestly as it describes a speaker
 * finishing their own.
 */
const BUSY_LABEL: Record<SlotAction['kind'] | 'repeat', string> = {
  start: 'Starting…',
  end: 'Ending…',
  repeat: 'Repeating…',
};

/**
 * One control's press bookkeeping, keyed on the take the press was made on.
 *
 * 🔴 **This component never unmounts**, so both pieces of state are keyed
 * rather than reset. `CockpitHeader` renders the slot unconditionally — only
 * the buttons inside it are conditional — so React reconciles the same
 * instance at the same position for the whole page and nothing ever clears
 * state it holds. A plain boolean `busy` left a speaker who ended their
 * constructive carrying a dead button through every segment after it, with the
 * double-click ref still set so the handler would have returned early even had
 * it been enabled. Keying means there is no reset to forget, nothing to do
 * during render and no effect: a press is spent for exactly the take it ended,
 * and a new take is a new press.
 *
 * 🔴 The primary action and Repeat get one of these each. They can be live at
 * the same time against different segments, so a single shared busy flag would
 * disable the wrong control.
 */
function usePress(debateId: string) {
  // The ref is the same double-click guard as `ModeratorPanel`'s
  // `segmentBusy` — set synchronously, it closes the window `disabled` leaves
  // open until React re-renders.
  const pressedRef = useRef<string | null>(null);
  const [pressedOn, setPressedOn] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  /**
   * 🔴 A successful press never gives the control back *for its own take*. It
   * stays disabled until Realtime reports the transition, which is a beat
   * after the 200 comes back, not the same moment.
   *
   * Clearing it in a `finally` re-armed the button inside that window, and a
   * second press there reached the route, found the segment already
   * `completed`, failed `canEndSegment` and 403'd into a red "Not authorized
   * to end this segment" beside a segment that had ended perfectly.
   */
  async function press(segmentId: string, key: string, action: 'start' | 'end' | 'repeat') {
    // Both read once, by the caller, at the moment of the press: the id the
    // call goes to and the take it is remembered against. Everything below
    // uses these, never the props, so a segment that moves while the request
    // is in flight cannot make the bookkeeping disagree with the call that was
    // actually sent.
    if (pressedRef.current === key) return;
    pressedRef.current = key;
    setPressedOn(key);
    setFailure(null);
    try {
      const res = await authFetch(`/api/debates/${debateId}/segments/${segmentId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      // Deliberately leaves the press spent: the take is over, and the only
      // correct next state for this control on *this* take is gone.
      if (res.ok) return;
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      setFailure({
        key,
        message:
          typeof body?.error === 'string' ? body.error : res.statusText || 'The press did not land',
      });
    } catch (err) {
      setFailure({ key, message: err instanceof Error ? err.message : String(err) });
    }
    // Reached only when the press failed, and then the control has to come
    // back — the debate has not moved and somebody still has to move it.
    // Guarded both ways, so a failure arriving after the debate moved on
    // cannot undo a press already made on the take after it.
    if (pressedRef.current === key) pressedRef.current = null;
    setPressedOn(prev => (prev === key ? null : prev));
  }

  return {
    press,
    busyOn: (key: string | null) => key !== null && pressedOn === key,
    errorOn: (key: string | null) =>
      failure && key !== null && failure.key === key ? failure.message : null,
  };
}

export function AdvanceSlot({ debateId, action, takeKey, repeat }: AdvanceSlotProps) {
  const primary = usePress(debateId);
  const retake = usePress(debateId);

  // The take the primary press is remembered against, falling back to the
  // segment itself when nothing is running (a `start`, whose segment has no
  // `actual_start` yet).
  const actionKey = action ? (takeKey ?? action.segmentId) : null;
  // Repeat's own take. Its target can differ from the primary's, and a
  // successful repeat rewrites that segment's `actual_start` — so the take key
  // moves with it and the control comes back for the retake it just made.
  const repeatKey = repeat ? `repeat:${repeat.segmentId}#${takeKey ?? ''}` : null;

  const actionBusy = primary.busyOn(actionKey);
  const repeatBusy = retake.busyOn(repeatKey);
  const error = primary.errorOn(actionKey) ?? retake.errorOn(repeatKey);

  return (
    // 🔴 Reserved, not collapsed. The rail sits beside this slot, and a slot
    // that shrank to nothing would resize all seven boxes every time the
    // debate changed state — the same reason the rail reserves blank height
    // under its own boxes.
    <div
      data-advance-slot
      className="flex min-w-[9rem] shrink-0 flex-col items-end justify-center gap-1"
    >
      <div className="flex items-center gap-2">
        {/* Absent, not disabled: when nothing is available nothing should look
            as though it is. */}
        {action && (
          <button
            type="button"
            data-control="advance"
            data-action={action.kind}
            onClick={() => void primary.press(action.segmentId, actionKey!, action.kind)}
            disabled={actionBusy}
            aria-busy={actionBusy}
            className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {actionBusy ? BUSY_LABEL[action.kind] : action.label}
          </button>
        )}
        {/* A correction, and it must not read as the way forward: quiet beside
            the primary, never a second filled button. */}
        {repeat && (
          <button
            type="button"
            data-control="repeat"
            onClick={() => void retake.press(repeat.segmentId, repeatKey!, 'repeat')}
            disabled={repeatBusy}
            aria-busy={repeatBusy}
            className="rounded border border-slate-600 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            {repeatBusy ? BUSY_LABEL.repeat : repeat.label}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs font-medium text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
