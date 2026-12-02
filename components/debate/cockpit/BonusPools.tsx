import type { BonusPool } from '@/lib/debate/bonus-pools';

/**
 * Both bonus pools, for everyone. Presentational only: it takes `pools` and
 * renders them. It reads no store and runs no interval — the cockpit shell owns
 * the single tick and passes fresh pools down, so every clock on the screen
 * reads the same instant. Display only; the server enforces.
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
        return (
          <div
            key={pool.speakerId}
            data-pool-role={pool.role}
            data-mine={pool.speakerId === mySpeakerId ? 'true' : undefined}
            data-draining={pool.draining ? 'true' : undefined}
            className={`flex-1 rounded px-3 py-2 ${
              pool.draining ? 'bg-red-800 text-white' : 'bg-gray-800 text-gray-100'
            }`}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-xs uppercase tracking-wide">{pool.displayName}</span>
              <span className="font-mono tabular-nums">
                {mm}:{ss}
              </span>
            </div>
            <div className="mt-1 h-1 w-full overflow-hidden rounded bg-white/20">
              <div className="h-full bg-current" style={{ width: `${percent}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
