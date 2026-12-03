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
  /**
   * Moderator only; null hides it. Starts the coming window's prep on its
   * owner's behalf, for the case where that seat is unclaimed or gone and
   * nobody else on any screen can start it.
   */
  grantPrep: SlotDecision['grantPrep'];
  /**
   * Moderator only; null hides it. Pause and Resume alternate on this one
   * control, which is why its key is built from the state of the clock it
   * stops rather than from the segment: a key fixed per segment would spend
   * Resume on the press that paused.
   */
  pause: SlotDecision['pause'];
}

/**
 * Where a press goes. The prep controls do not post to the segment route, and
 * `ready` posts to it with a body that says `start` rather than its own kind —
 * both are decided here, once, rather than at each call site.
 */
interface SlotRequest {
  path: string;
  body: { action: string };
}

function requestFor(debateId: string, action: SlotAction): SlotRequest {
  const segment = `/api/debates/${debateId}/segments/${action.segmentId}`;
  switch (action.kind) {
    case 'take_prep':
      // The route names no seat and no duration: the window decides whose
      // prep it is, and the pools decide how long it can last.
      return { path: `/api/debates/${debateId}/prep`, body: { action: 'start' } };
    case 'ready':
      // 🔴 **One call, and it is `start_segment`.** That function was widened
      // to authorise the owner of a prep running for this segment, and it
      // charges the prep itself. Ending the prep first would clear
      // `prep_speaker_id`, and the start that followed would refuse the very
      // person who pressed the button.
      return { path: segment, body: { action: 'start' } };
    default:
      return { path: segment, body: { action: action.kind } };
  }
}

/**
 * What Repeat says while its press is in flight. The primary action's busy
 * label comes down with the decision (`SlotAction.busyLabel`), because it is
 * role-aware — the moderator is ending somebody else's speech — and this
 * component derives no wording. Repeat is moderator-only, so it has no role
 * to vary with and the one word lives here.
 */
const REPEATING = 'Repeating…';

/** The same, for the moderator's grant: one action, so one word, and it lives here. */
const GRANTING = 'Granting…';

/**
 * The one filled button on the rail: whatever moves the debate on.
 *
 * 🔴 **Its fill says which pool a prep would spend.** `advanceSlot` decides
 * that — `SlotAction.spending`, from `prepStanding`, the only copy of the
 * pivot rule — and this maps it to the tone the cockpit already uses for
 * bonus time being spent: `BonusPools` fills a draining pool `bg-red-800
 * text-white`, and `CockpitHeader`'s `PREP_TONE` takes the same red for the
 * prep clock the moment it pivots. So a `Take prep 0:18` that will cost
 * bonus is red *before* the press, and the clock it hands over to is red from
 * its first reading: one event, announced once, not news broken after the
 * decision was made.
 *
 * Every other action, and a prep still inside its pool, keeps the green:
 * there is one way forward and it should look like one thing.
 */
const PRIMARY = 'rounded px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50';
const PRIMARY_TONE: Record<'pool' | 'bonus', string> = {
  pool: 'bg-emerald-600 hover:bg-emerald-500',
  bonus: 'bg-red-800 hover:bg-red-700',
};

/**
 * The quiet secondary stack. Repeat, Give prep and Pause share it because
 * none of them is the way forward: they are a retake, a repair and a stop.
 * One filled button on the rail, and it is whatever moves the debate on.
 */
const QUIET =
  'rounded border border-slate-600 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50';

/** Which control holds the lock below. Four, and none is interchangeable. */
type Presser = 'primary' | 'retake' | 'grant' | 'pause';

/**
 * 🔴 **One call at a time against one segment, across every control.**
 *
 * While a segment is running `advanceSlot` aims the primary (`end`), Repeat
 * and Pause at the *same row*. Pressed in the same frame, with `repeat`
 * landing first, the take restarts and the `end` immediately completes the
 * restarted take — a speaker cut off mid-sentence in front of an audience.
 * Both RPCs lock the row, so `bonus_time_seconds + SUM(bonus_seconds_used) =
 * 60` survives it; the take does not. Between segments the moderator's Start
 * and Give prep are the pair that collide, on the row that is next.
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
  // 🔴 **A claim per segment, not one claim in total.** A single slot was
  // overwritten by a claim against a *different* segment, and a third press
  // then found a claim that no longer named the row it was about to touch —
  // so two RPCs went out against it. Reachable between segments, where three
  // controls aim at two rows: Start and Give prep at the segment that is next,
  // Repeat at the one that just ended.
  //
  // A map rather than a flat refusal, because those two rows are genuinely
  // independent: refusing every claim while one is outstanding would also kill
  // the Repeat that belongs beside a Start, which is a thing moderators do.
  //
  // The map in the ref is what guards; the one in state exists only so the
  // other control can *look* unavailable, and `blocks` reads that copy.
  const ref = useRef(new Map<string, Presser>());
  const [held, setHeld] = useState<ReadonlyMap<string, Presser>>(() => new Map());

  return {
    /** False when a call is already in flight against this segment. */
    claim(owner: Presser, segmentId: string): boolean {
      if (ref.current.has(segmentId)) return false;
      ref.current.set(segmentId, owner);
      setHeld(new Map(ref.current));
      return true;
    },
    release(owner: Presser, segmentId: string) {
      if (ref.current.get(segmentId) !== owner) return;
      ref.current.delete(segmentId);
      setHeld(new Map(ref.current));
    },
    /** Held by the *other* control, against this same segment. */
    blocks(owner: Presser, segmentId: string | null): boolean {
      if (segmentId === null) return false;
      const by = held.get(segmentId);
      return by !== undefined && by !== owner;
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
 * 🔴 The primary action, Repeat, Give prep and Pause get one of these each.
 * They can be live at the same time against different segments, so a single
 * shared busy flag would disable the wrong control.
 */
function usePress(owner: Presser, lock: ReturnType<typeof useSegmentLock>) {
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
  async function press(segmentId: string, key: string, request: SlotRequest) {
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
      const res = await authFetch(request.path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.body),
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

export function AdvanceSlot({ debateId, action, repeat, grantPrep, pause }: AdvanceSlotProps) {
  const lock = useSegmentLock();
  const primary = usePress('primary', lock);
  const retake = usePress('retake', lock);
  const grant = usePress('grant', lock);
  const hold = usePress('pause', lock);

  // Each control's key is its own target's, straight off the decision. None is
  // derived here and none is borrowed from another — see `takeKeyFor`,
  // `prepKeyFor` and `pauseKeyFor` in `lib/debate/advance-slot.ts` for why
  // that matters, and for what each is built from.
  const actionKey = action?.takeKey ?? null;
  const repeatKey = repeat?.takeKey ?? null;
  const grantKey = grantPrep?.takeKey ?? null;
  const pauseKey = pause?.takeKey ?? null;

  const actionBusy = primary.busyOn(actionKey);
  const repeatBusy = retake.busyOn(repeatKey);
  const grantBusy = grant.busyOn(grantKey);
  const pauseBusy = hold.busyOn(pauseKey);
  // 🔴 Disabled is wider than busy, and only on the same segment. A control
  // another one has a call in flight against is unavailable, but nothing of
  // its own is in flight — so it is disabled while keeping its own label and
  // `aria-busy`. Saying "Repeating…" because an End is in flight would be a
  // lie about what is happening to the take.
  const actionDisabled = actionBusy || lock.blocks('primary', action?.segmentId ?? null);
  const repeatDisabled = repeatBusy || lock.blocks('retake', repeat?.segmentId ?? null);
  const grantDisabled = grantBusy || lock.blocks('grant', grantPrep?.segmentId ?? null);
  const pauseDisabled = pauseBusy || lock.blocks('pause', pause?.segmentId ?? null);
  const error =
    primary.errorOn(actionKey) ??
    retake.errorOn(repeatKey) ??
    grant.errorOn(grantKey) ??
    hold.errorOn(pauseKey);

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
            onClick={() =>
              void primary.press(action.segmentId, actionKey!, requestFor(debateId, action))
            }
            disabled={actionDisabled}
            aria-busy={actionBusy}
            data-spending={action.spending}
            className={`${PRIMARY} ${PRIMARY_TONE[action.spending ?? 'pool']}`}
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
            onClick={() =>
              void retake.press(repeat.segmentId, repeatKey!, {
                path: `/api/debates/${debateId}/segments/${repeat.segmentId}`,
                body: { action: 'repeat' },
              })
            }
            disabled={repeatDisabled}
            aria-busy={repeatBusy}
            className={QUIET}
          >
            {repeatBusy ? REPEATING : repeat.label}
          </button>
        )}
        {/* The moderator starting somebody else's prep for them. Quiet beside
            Repeat, because it is a repair rather than the way forward: the
            ordinary case is the owner pressing Take prep on their own screen. */}
        {grantPrep && (
          <button
            type="button"
            data-control="grant-prep"
            onClick={() =>
              void grant.press(grantPrep.segmentId, grantKey!, {
                path: `/api/debates/${debateId}/prep`,
                body: { action: 'start' },
              })
            }
            disabled={grantDisabled}
            aria-busy={grantBusy}
            className={QUIET}
          >
            {grantBusy ? GRANTING : grantPrep.label}
          </button>
        )}
        {/* Quiet for a different reason: a pause is unbounded and charges
            nobody, so it must not read as a step the debate takes. */}
        {pause && (
          <button
            type="button"
            data-control="pause"
            data-action={pause.kind}
            onClick={() =>
              void hold.press(pause.segmentId, pauseKey!, {
                path: `/api/debates/${debateId}/pause`,
                body: { action: pause.kind },
              })
            }
            disabled={pauseDisabled}
            aria-busy={pauseBusy}
            className={QUIET}
          >
            {pauseBusy ? pause.busyLabel : pause.label}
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
