import { BonusPools } from './BonusPools';
import { SegmentRail } from './SegmentRail';
import type { BonusPool } from '@/lib/debate/bonus-pools';
import type { RailItem } from '@/lib/debate/segment-rail';
import type { SegmentTimerState } from '@/lib/debate/timer-state';

/**
 * The top of the speaker cockpit: the topic, the rail of seven segments, the
 * segment clock, and both bonus pools.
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
  timerState: SegmentTimerState;
}

export function CockpitHeader({
  topic,
  railItems,
  pools,
  mySpeakerId,
  segmentLabel,
  clockMs,
  timerState,
}: CockpitHeaderProps) {
  const overrun = clockMs !== null && clockMs < 0;
  const clock = clockMs === null ? '—' : overrun ? `+${formatMMSS(-clockMs)}` : formatMMSS(clockMs);

  return (
    <header className="shrink-0 border-b border-slate-800 bg-slate-950 px-4 py-2">
      <div className="flex items-baseline justify-between gap-4">
        <h1 className="truncate text-sm font-semibold text-slate-200">{topic ?? 'Debate'}</h1>
        <div className="flex shrink-0 items-baseline gap-3">
          <span className="text-xs uppercase tracking-wide text-slate-400">
            {segmentLabel ?? 'Not started'}
          </span>
          {/* Deliberately not `aria-live`: this reading changes five times a
              second, and a polite region announcing it would talk over
              everything else a screen reader has to say. */}
          <span
            data-segment-clock
            className={`font-mono text-3xl tabular-nums ${CLOCK_TONE[timerState]}`}
          >
            {clock}
          </span>
        </div>
      </div>

      <div className="mt-2">
        <SegmentRail items={railItems} />
      </div>

      <div className="mt-2">
        <BonusPools pools={pools} mySpeakerId={mySpeakerId} />
      </div>
    </header>
  );
}
