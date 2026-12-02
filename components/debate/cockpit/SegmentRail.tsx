import type { RailItem } from '@/lib/debate/segment-rail';

function formatClock(totalSeconds: number): string {
  const mm = Math.floor(totalSeconds / 60);
  const ss = (totalSeconds % 60).toString().padStart(2, '0');
  return `${mm}:${ss}`;
}

const PHASE_TONE: Record<RailItem['phase'], string> = {
  done: 'bg-gray-800 text-gray-300',
  now: 'bg-blue-700 text-white ring-2 ring-white',
  upcoming: 'bg-gray-900 text-gray-500',
};

/**
 * The seven Lincoln-Douglas segments as a rail of boxes. Presentational only:
 * it takes `items` and renders. It reads no store, runs no interval and calls no
 * clock — the cockpit computes the items from server timestamps and passes them
 * down.
 *
 * Under a finished segment sits the time it actually ran, emphasised when it
 * exceeded its allotment, because that overrun came out of a speaker's bonus
 * pool. Read left to right by the last segment, the row is a record of where the
 * debate's time went.
 *
 * Every box reserves the height of that elapsed line, filled or not. Without it
 * each completing segment would add a line and shove the whole header down in
 * the middle of a debate.
 *
 * The two CX boxes share an abbreviation and differ only by direction, so each
 * box is focusable and carries the full display name as its accessible name and
 * as a tooltip — reachable by keyboard and screen reader, not by hover alone.
 */
export function SegmentRail({ items }: { items: RailItem[] }) {
  return (
    <ol className="flex gap-2">
      {items.map(item => {
        const elapsed = item.elapsedSeconds !== null ? formatClock(item.elapsedSeconds) : null;
        const label = elapsed
          ? `${item.displayName}, ran ${elapsed}${item.overran ? ', over its allotted time' : ''}`
          : item.displayName;
        return (
          <li
            key={item.segmentId}
            tabIndex={0}
            role="group"
            aria-label={label}
            title={item.displayName}
            data-phase={item.phase}
            data-overran={item.overran ? 'true' : undefined}
            aria-current={item.phase === 'now' ? 'step' : undefined}
            className={`flex-1 rounded px-3 py-2 text-center ${PHASE_TONE[item.phase]}`}
          >
            <div className="text-sm font-semibold uppercase tracking-wide">{item.abbreviation}</div>
            {/* Reserved on every item so a segment completing does not reflow the rail. */}
            <div
              className={`h-4 font-mono text-xs tabular-nums ${item.overran ? 'font-bold text-red-300' : ''}`}
            >
              {elapsed ?? '\u00A0'}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
