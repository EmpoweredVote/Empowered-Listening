'use client';

import { useRef, useState } from 'react';
import { authFetch } from '@/lib/auth/client-session';
import type { SlotAction, SlotDecision } from '@/lib/debate/advance-slot';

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
  /**
   * The one thing available now, or null. Null renders no button.
   *
   * 🔴 It carries its own `takeKey` — what a press on it is remembered
   * against — and so does `repeat`. There is deliberately no `takeKey` prop
   * here: the two controls can point at different segments, and a key
   * borrowed from the other collapses to a string the debate returns to
   * between segments, which spends a press for ever. `advanceSlot` builds
   * each from its own target's `actual_start`, which is the only column that
   * moves on every transition into `active`.
   */
  action: SlotAction | null;
  /**
   * Moderator only; null hides it. Decided upstream because its target can
   * differ from the primary action's — once a segment completes the slot
   * reads `Start NC` while Repeat still points at the take that just ended,
   * which is the moment a moderator most wants a retake. That is why it names
   * its object: `Repeat AC`, not `Repeat`.
   */
  repeat: SlotDecision['repeat'];
}

/**
 * What Repeat says while its press is in flight. The primary action's busy
 * label comes down with the decision (`SlotAction.busyLabel`), because it is
 * role-aware — the moderator is ending somebody else's speech — and this
 * component derives no wording. Repeat is moderator-only, so it has no role
 * to vary with and the one word lives here.
 */
const REPEATING = 'Repeating…';

/** Which control holds the lock below. Two, and they are not interchangeable. */
type Presser = 'primary' | 'retake';

/**
 * 🔴 **One call at a time against one segment, across both controls.**
 *
 * While a segment is running `advanceSlot` aims the primary (`end`) and
 * Repeat at the *same row*. Pressed in the same frame, with `repeat` landing
 * first, the take restarts and the `end` immediately completes the restarted
 * take — a speaker cut off mid-sentence in front of an audience. Both RPCs
 * lock the row, so `bonus_time_seconds + SUM(bonus_seconds_used) = 60`
 * survives it; the take does not.
 *
 * The panel this replaces could not do it: one `segmentBusyRef` covered
 * start, end and repeat together. Splitting the bookkeeping per control was
 * still right — the two genuinely aim at different segments once one
 * completes, and a shared flag would disable the wrong one — so the guard is
 * scoped to the *segment* rather than shared outright.
 *
 * 🔴 Held only while a call is in flight, and released whether it lands or
 * fails. A lock held past a successful end would kill Repeat on the take that
 * just ended, which is the moment a moderator most wants it. Each control
 * keeps its own press spent per take; that is a different question and is
 * `usePress`'s.
 *
 * The ref is what actually guards: `disabled` does not take effect until
 * React re-renders, so two clicks in one frame both pass the render that
 * decides it. The state exists only so the other control can *look*
 * unavailable.
 */
function useSegmentLock() {
  const ref = useRef<{ owner: Presser; segmentId: string } | null>(null);
  const [held, setHeld] = useState<{ owner: Presser; segmentId: string } | null>(null);

  return {
    /** False when a call is already in flight against this segment. */
    claim(owner: Presser, segmentId: string): boolean {
      if (ref.current?.segmentId === segmentId) return false;
      ref.current = { owner, segmentId };
      setHeld({ owner, segmentId });
      return true;
    },
    release(owner: Presser, segmentId: string) {
      if (ref.current?.owner === owner && ref.current.segmentId === segmentId) ref.current = null;
      setHeld(prev => (prev?.owner === owner && prev.segmentId === segmentId ? null : prev));
    },
    /** Held by the *other* control, against this same segment. */
    blocks(owner: Presser, segmentId: string | null): boolean {
      return held !== null && segmentId !== null && held.segmentId === segmentId && held.owner !== owner;
    },
  };
}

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
function usePress(debateId: string, owner: Presser, lock: ReturnType<typeof useSegmentLock>) {
  // The ref is the same double-click guard the moderator panel this replaces
  // carried — set synchronously, it closes the window `disabled` leaves open
  // until React re-renders.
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
    // The other control may already have a call in flight against this very
    // segment. Checked synchronously, before anything is sent.
    if (!lock.claim(owner, segmentId)) return;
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
    } finally {
      // 🔴 In a `finally`, so the successful `return` above releases it too.
      // The lock covers the window in which two calls could overlap and
      // nothing more — this control's own press stays spent below.
      lock.release(owner, segmentId);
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

export function AdvanceSlot({ debateId, action, repeat }: AdvanceSlotProps) {
  const lock = useSegmentLock();
  const primary = usePress(debateId, 'primary', lock);
  const retake = usePress(debateId, 'retake', lock);

  // Each control's key is its own target's, straight off the decision. Neither
  // is derived here and neither is borrowed from the other — see
  // `takeKeyFor` in `lib/debate/advance-slot.ts` for why that matters.
  const actionKey = action?.takeKey ?? null;
  const repeatKey = repeat?.takeKey ?? null;

  const actionBusy = primary.busyOn(actionKey);
  const repeatBusy = retake.busyOn(repeatKey);
  // 🔴 Disabled is wider than busy, and only on the same segment. A control
  // the *other* one has a call in flight against is unavailable, but nothing
  // of its own is in flight — so it is disabled while keeping its own label
  // and `aria-busy`. Saying "Repeating…" because an End is in flight would be
  // a lie about what is happening to the take.
  const actionDisabled = actionBusy || lock.blocks('primary', action?.segmentId ?? null);
  const repeatDisabled = repeatBusy || lock.blocks('retake', repeat?.segmentId ?? null);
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
            disabled={actionDisabled}
            aria-busy={actionBusy}
            className="rounded bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {actionBusy ? action.busyLabel : action.label}
          </button>
        )}
        {/* A correction, and it must not read as the way forward: quiet beside
            the primary, never a second filled button. */}
        {repeat && (
          <button
            type="button"
            data-control="repeat"
            onClick={() => void retake.press(repeat.segmentId, repeatKey!, 'repeat')}
            disabled={repeatDisabled}
            aria-busy={repeatBusy}
            className="rounded border border-slate-600 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            {repeatBusy ? REPEATING : repeat.label}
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
