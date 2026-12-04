/**
 * What the idle check-in banner shows, as a pure function of the debate.
 *
 * 🔴 The status is part of the rule, not decoration. `endDebate` clears
 * `idle_warning_expires_at`, but it is not the only path that finishes a
 * debate: `listening.end_segment` flips the row to `completed` when the last
 * segment completes and leaves the column alone. A stale deadline on a debate
 * that is already over must show nothing, so the render point decides — which
 * covers every path that finishes a debate, including ones not written yet.
 *
 * 🔴 `nowMs` is `serverNow()`, supplied by the caller. The deadline is written
 * by Postgres, so counting down to it on the browser's own clock would show a
 * wrong number on a machine whose clock is wrong.
 */
export interface IdleCheckInView {
  visible: boolean;
  /** Whole seconds left, floored at 0. */
  secondsLeft: number;
  /** True past the deadline: render "Ending now...", never a negative. */
  ending: boolean;
}

const HIDDEN: IdleCheckInView = { visible: false, secondsLeft: 0, ending: false };

export function idleCheckInView(
  status: string | undefined,
  warningExpiresAt: string | null,
  nowMs: number,
): IdleCheckInView {
  if (status !== 'live' || !warningExpiresAt) return HIDDEN;
  const deadlineMs = Date.parse(warningExpiresAt);
  if (!Number.isFinite(deadlineMs)) return HIDDEN;

  const leftMs = deadlineMs - nowMs;
  if (leftMs <= 0) return { visible: true, secondsLeft: 0, ending: true };
  return { visible: true, secondsLeft: Math.floor(leftMs / 1000), ending: false };
}
