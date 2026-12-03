import type { BonusPool } from '@/lib/debate/bonus-pools';

const ROLE_LABEL: Record<BonusPool['role'], string> = {
  affirmative: 'Affirmative',
  negative: 'Negative',
};

/** `m:ss`, floored and clamped — the format the deleted prep controls used. */
function formatPool(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

/**
 * Both bonus pools, for everyone. Presentational only: it takes `pools` and
 * renders them. It reads no store and runs no interval — the cockpit shell owns
 * the single tick and passes fresh pools down, so every clock on the screen
 * reads the same instant. Display only; the server enforces.
 *
 * A spent pool stays on screen as `0:00` in a muted treatment: a speaker needs
 * to know the pool is gone, not that the readout is. Muted wins over draining —
 * between the pool reaching zero and the server ending the segment the clock is
 * still "on" that pool, and that moment must not read as the loudest state.
 *
 * 🔴 **Each box carries two numbers: the bonus pool and the prep pool.** The
 * prep reading is the one the deleted `PrepControls` used to hold, and nothing
 * replaced it — so for a while a moderator could not see how much prep either
 * debater had left, a debater could never see their opponent's, and nobody
 * could see their own during a segment. In Lincoln-Douglas, what the other
 * side has left to think with is part of deciding how to spend your own.
 *
 * It sits on the bonus reading's own baseline rather than on a line of its
 * own. This row is fixed chrome above the stage; a line that comes and goes
 * moves the rail and the clock mid-segment, and no test in this repo can see
 * that (see `scripts/measure-cockpit/`). For the same reason it is always
 * rendered, never conditional on there being prep left.
 */
export function BonusPools({
  pools,
  mySpeakerId,
}: {
  pools: BonusPool[];
  mySpeakerId: string | null;
}) {
  return (
    <div className="flex gap-3">
      {pools.map(pool => {
        const seconds = Math.ceil(pool.remainingSeconds);
        const mm = Math.floor(seconds / 60);
        const ss = (seconds % 60).toString().padStart(2, '0');
        const fraction = pool.poolSeconds > 0 ? pool.remainingSeconds / pool.poolSeconds : 0;
        const percent = Math.min(100, Math.max(0, fraction * 100));
        const spent = pool.remainingSeconds <= 0;
        const mine = pool.speakerId === mySpeakerId;
        const tone = spent
          ? 'bg-gray-800 text-gray-400 opacity-60'
          : pool.draining
            ? 'bg-red-800 text-white'
            : 'bg-gray-800 text-gray-100';
        // A seat nobody has claimed has no name; the role still says whose pool it is.
        const label = pool.displayName || ROLE_LABEL[pool.role];
        return (
          <div
            key={pool.speakerId}
            data-pool-role={pool.role}
            data-mine={mine ? 'true' : undefined}
            data-draining={pool.draining && !spent ? 'true' : undefined}
            data-spent={spent ? 'true' : undefined}
            className={`flex-1 rounded px-3 py-2 ${tone} ${mine ? 'ring-2 ring-white' : ''}`}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-xs uppercase tracking-wide">
                {label}
                {mine && <span className="ml-1 font-semibold">(You)</span>}
              </span>
              {/* `shrink-0`, so the name truncates before either number does.
                  Prep first, bonus last: the bonus reading is the one that
                  moves, and it keeps the right-hand edge it has always had. */}
              <span className="flex shrink-0 items-baseline gap-2">
                <span
                  data-prep-remaining
                  className="font-mono text-[10px] uppercase tracking-wide tabular-nums opacity-70"
                >
                  Prep {formatPool(pool.prepSeconds)}
                </span>
                <span data-bonus-remaining className="font-mono tabular-nums">
                  {mm}:{ss}
                </span>
              </span>
            </div>
            {pool.draining && !spent && (
              <div className="text-[10px] uppercase tracking-wide">using bonus time</div>
            )}
            <div className="mt-1 h-1 w-full overflow-hidden rounded bg-white/20">
              <div className="h-full bg-current" style={{ width: `${percent}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
