import { AdvanceSlot, type AdvanceSlotProps } from './AdvanceSlot';
import { BonusPools } from './BonusPools';
import { PrepControls, type PrepControlsProps } from './PrepControls';
import { SegmentRail } from './SegmentRail';
import type { BonusPool } from '@/lib/debate/bonus-pools';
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
   * Milliseconds left of the four minutes of prep, or null when prep is not
   * running.
   *
   * 🔴 While prep runs this is the clock that is moving, so it takes the big
   * readout and the segment clock drops to a muted line beside it. Nothing
   * ends prep on the server — the moderator does — so this is the only thing
   * on any surface telling them how much of it is left. Without it the frozen
   * segment clock was the whole story, and a stopped clock in the plain tone
   * reads as a broken one.
   */
  prepMs: number | null;
  timerState: SegmentTimerState;
  /**
   * Everything the prep row needs beyond `pools`, which it shares with
   * `BonusPools` so that a button and the pool it spends from are the same
   * column of the same row. The moderator-only buttons live here, under the
   * pools, rather than in a panel two clicks away from the clocks they move.
   */
  prep: Omit<PrepControlsProps, 'pools'>;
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
  timerState,
  prep,
  advance,
}: CockpitHeaderProps) {
  const overrun = clockMs !== null && clockMs < 0;
  const clock = clockMs === null ? '—' : overrun ? `+${formatMMSS(-clockMs)}` : formatMMSS(clockMs);
  const inPrep = prepMs !== null;

  return (
    <header className="shrink-0 border-b border-slate-800 bg-slate-950 px-4 py-2">
      <div className="flex items-baseline justify-between gap-4">
        <h1 className="truncate text-sm font-semibold text-slate-200">{topic ?? 'Debate'}</h1>
        <div className="flex shrink-0 items-baseline gap-3">
          {/* Deliberately not `aria-live`, here or below: these readings change
              five times a second, and a polite region announcing them would
              talk over everything else a screen reader has to say. */}
          {inPrep ? (
            <>
              {/* The segment clock, frozen where the buzzer stopped it. Small
                  and muted, so a stopped clock does not read as the page's
                  headline — but still on screen, because it is what the
                  speaker comes back to. */}
              <span
                data-segment-clock
                className="font-mono text-xs tabular-nums text-slate-500"
                title={`${segmentLabel ?? 'The segment'} is paused with ${clock} left`}
              >
                {segmentLabel ?? 'Segment'} {clock}
              </span>
              <span className="text-xs uppercase tracking-wide text-sky-300">Prep</span>
              <span data-prep-clock className="font-mono text-4xl tabular-nums text-sky-300">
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

      <div className="mt-2">
        <BonusPools pools={pools} mySpeakerId={mySpeakerId} />
        <PrepControls pools={pools} {...prep} />
      </div>
    </header>
  );
}
