import { AdvanceSlot, type AdvanceSlotProps } from './AdvanceSlot';
import { BonusPools, type FloorBar, type PrepLive } from './BonusPools';
import { SegmentRail } from './SegmentRail';
import type { BonusPool } from '@/lib/debate/bonus-pools';
import type { PrepPool } from '@/lib/debate/prep-charge';
import type { RailItem } from '@/lib/debate/segment-rail';
import type { SegmentTimerState } from '@/lib/debate/timer-state';

/**
 * The top of the speaker cockpit: the topic, the rail of seven segments, the
 * segment clock, the prep clock, and both bonus pools.
 *
 * Presentational only. It reads no store, calls no clock and runs no interval —
 * `CockpitShell` owns the single 200ms tick and hands down values already
 * computed from `serverNow()`. Four components each polling the clock is how
 * two readouts on one screen end up a second apart, and a speaker paces their
 * speech by whichever one they happen to be looking at.
 */

const CLOCK_TONE: Record<SegmentTimerState, string> = {
  normal: 'text-slate-100',
  warning: 'text-amber-300',
  red_mode: 'text-red-400',
  expired: 'text-red-400',
};

/**
 * The prep clock is sky while it is spending the prep pool, and takes the
 * page's red the moment it starts spending bonus — the same red as an overrun,
 * because it means the same thing. There is no amber step: prep has no
 * warning band, only "free" and "costing you".
 *
 * 🔴 The label takes this too, not just the digits. The label is what names
 * the pool, so a `Bonus ·` still in sky would be the one part of the pivot
 * that had not happened.
 */
const PREP_TONE: Record<SegmentTimerState, string> = {
  normal: 'text-sky-300',
  warning: 'text-sky-300',
  red_mode: 'text-red-400',
  expired: 'text-red-400',
};

/**
 * The running segment's line, for the pool box of whoever's side holds the
 * floor. Null when nothing is running, which leaves both boxes with the
 * reserved row and no line in it.
 */
function floorBar(items: RailItem[]): FloorBar | null {
  const now = items.find(i => i.phase === 'now');
  return now ? { side: now.side, barPercent: now.barPercent, inBonus: now.inBonus } : null;
}

function formatMMSS(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export interface CockpitHeaderProps {
  topic: string | null;
  railItems: RailItem[];
  pools: BonusPool[];
  mySpeakerId: string | null;
  /** The running segment's display name, or null when none is running. */
  segmentLabel: string | null;
  /**
   * Milliseconds left in the running segment. Negative once the deadline is
   * behind the clock, which reads as `+m:ss` — the overrun the server will
   * charge to the speaker's bonus pool. Null when no segment is running.
   */
  clockMs: number | null;
  /**
   * Milliseconds left of **the pool now being spent** — the prep pool, or,
   * once that is gone, the bonus pool — or null when prep is not running.
   *
   * 🔴 **Never the two added together.** The clock counts the prep pool down
   * to zero, pivots, and counts the bonus pool down in red: `4:00 → 0:00`,
   * then `1:00 → 0:00`, not one `5:00`. A single number hides the moment one
   * pool becomes the other, which is exactly what the red exists to announce.
   * Chris's call, 2026-12-03, overriding an earlier decision to merge them.
   *
   * `CockpitShell` computes it with `prepStanding`, the one copy of that
   * rule, which the rail's *Take prep* label also calls — so the button and
   * the clock it hands over to cannot disagree. While prep runs it is the
   * only thing moving, so it takes the big readout, and nothing ends prep on
   * the server but the moderator (or the budget's own expiry), so this is the
   * only thing on any surface telling them how much is left.
   */
  prepMs: number | null;
  /**
   * Which pool `prepMs` is counting down, or null when prep is not running.
   * It is what the label says out loud: `Prep · <name>` or `Bonus · <name>`.
   */
  prepSpending: PrepPool | null;
  /** Whose prep it is, by display name. Null if the seat cannot be found. */
  prepOwner: string | null;
  /**
   * The same prep, as the two pool readings need it: both pools live, and
   * which one is being spent. Null when no prep is running.
   *
   * 🔴 It is the same countdown `prepMs` shows, derived from the same
   * `prepStanding` in `CockpitShell` -- not worked out again here. The big
   * clock and the debater's own box now show one number in two places, and
   * they have to agree to the second.
   */
  prepLive: PrepLive | null;
  /**
   * The moderator pressed Pause.
   *
   * 🔴 A pause is unbounded and charges nobody, so nothing but the page stops
   * a moderator forgetting one while the egress bills. A stopped clock on its
   * own reads as a broken clock; this says it is stopped on purpose.
   */
  paused: boolean;
  timerState: SegmentTimerState;
  /**
   * What the rail's advance control offers, decided by `advanceSlot` in
   * `DebateRoom` — the only place that holds the viewer's identity, which the
   * decision needs.
   *
   * 🔴 It sits at the right-hand end of the *rail* row, not beside the clock
   * and not on the rail boxes themselves. The boxes are information and must
   * stay unfocusable; the thing that moves the debate from one of them to the
   * next belongs at the end of the row they make, where the debate is read
   * left to right.
   */
  advance: AdvanceSlotProps;
}

export function CockpitHeader({
  topic,
  railItems,
  pools,
  mySpeakerId,
  segmentLabel,
  clockMs,
  prepMs,
  prepSpending,
  prepOwner,
  prepLive,
  paused,
  timerState,
  advance,
}: CockpitHeaderProps) {
  const overrun = clockMs !== null && clockMs < 0;
  const clock = clockMs === null ? '—' : overrun ? `+${formatMMSS(-clockMs)}` : formatMMSS(clockMs);
  const inPrep = prepMs !== null;

  return (
    <header className="shrink-0 border-b border-slate-800 bg-slate-950 px-4 py-2">
      <div className="flex items-baseline justify-between gap-4">
        {/* The one line on the cockpit that says what the argument is about,
            and it used to be smaller than the segment names. Roughly twice
            the old size (14px → 30px) and bold. `min-w-0` with `truncate`, so
            a long statement gives up width rather than pushing the clock. */}
        <h1 className="min-w-0 truncate text-3xl font-bold text-slate-100">{topic ?? 'Debate'}</h1>
        <div className="flex shrink-0 items-baseline gap-3">
          {/* Deliberately not `aria-live`, here or below: these readings change
              five times a second, and a polite region announcing them would
              talk over everything else a screen reader has to say. */}
          {/* Above both clocks: the moderator can stop a speech or, since
              #163, the prep between segments, and either reads the same. */}
          {paused && (
            <span
              data-paused
              role="status"
              className="rounded bg-amber-400 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-slate-950"
            >
              Paused
            </span>
          )}
          {inPrep ? (
            <>
              {/* 🔴 The label names the pool, because the pivot is the thing
                  worth seeing: a debater who has rolled into bonus is
                  spending the cushion that lets them run long later, and a
                  clock that only got smaller would never have said so. */}
              <span
                data-prep-label
                className={`text-xs uppercase tracking-wide ${PREP_TONE[timerState]}`}
              >
                {prepSpending === 'bonus' ? 'Bonus' : 'Prep'}
                {prepOwner ? ` · ${prepOwner}` : ''}
              </span>
              <span
                data-prep-clock
                className={`font-mono text-4xl tabular-nums ${PREP_TONE[timerState]}`}
              >
                {formatMMSS(prepMs)}
              </span>
            </>
          ) : (
            <>
              <span className="text-xs uppercase tracking-wide text-slate-400">
                {segmentLabel ?? 'Not started'}
              </span>
              <span
                data-segment-clock
                className={`font-mono text-4xl tabular-nums ${CLOCK_TONE[timerState]}`}
              >
                {clock}
              </span>
            </>
          )}
        </div>
      </div>

      {/* The rail and, at its right-hand end, the one control that moves the
          debate along it. `min-w-0` on the rail so the seven boxes give up
          width before the slot does — the slot already reserves its own. */}
      <div className="mt-2 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <SegmentRail items={railItems} />
        </div>
        <AdvanceSlot {...advance} />
      </div>

      {/* 🔴 The floor line is read off the running rail item, not computed
          again. `barPercent` already fills through the allotment and deflates
          through the bonus pool, and one source for it is what stops the line
          and the rail's own clock disagreeing a few inches apart (#215). */}
      <div className="mt-2">
        <BonusPools pools={pools} mySpeakerId={mySpeakerId} floor={floorBar(railItems)} prep={prepLive} />
      </div>
    </header>
  );
}
