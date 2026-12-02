import type { RailItem } from '@/lib/debate/segment-rail';

function formatClock(totalSeconds: number): string {
  const mm = Math.floor(totalSeconds / 60);
  const ss = (totalSeconds % 60).toString().padStart(2, '0');
  return `${mm}:${ss}`;
}

const DONE_TONE = 'bg-gray-800 text-gray-300';
const UPCOMING_TONE = 'bg-gray-900 text-gray-500';

/**
 * The current segment, tinted by which side holds the floor. The spec asks for
 * it and `RailItem.side` existed for it; until now every `now` box was the same
 * blue whoever was speaking.
 *
 * Not red and not amber: both belong to the clock (red_mode and warning), and a
 * rail box that borrows either reads as a state of the timer rather than as
 * whose turn it is. Cross-examination belongs to both sides at once, so it
 * takes neither colour.
 */
const NOW_TONE: Record<RailItem['side'], string> = {
  affirmative: 'bg-blue-700 text-white',
  negative: 'bg-violet-700 text-white',
  both: 'bg-slate-600 text-white',
};

/**
 * The seven Lincoln-Douglas segments as a rail of boxes. Presentational only:
 * it takes `items` and renders. It reads no store, runs no interval and calls no
 * clock — the cockpit computes the items from server timestamps and passes them
 * down.
 *
 * Under a finished segment sits the time it actually ran, emphasised when that
 * segment cost its speaker bonus time. Read left to right by the last segment,
 * the row is a record of where the debate's time went.
 *
 * Every box reserves the height of that elapsed line, filled or not. Without it
 * each completing segment would add a line and shove the whole header down in
 * the middle of a debate. The boxes are all the same height for the same
 * reason — the current one is marked by its tint and its ring, not by being
 * taller, because a rail that grows at kickoff moves everything under it.
 *
 * 🔴 **These boxes are not focusable and must not become so.** They are
 * information, not controls, and seven stops in front of every actual control
 * on the page is a worse bargain than it looks — WCAG's "focusable but not
 * operable" trap, paid for on every Tab of every sitting. The full name, the
 * allotment and what the segment used reach a pointer through `title` and
 * assistive technology through `aria-label`, which is what a `listitem` is
 * allowed to carry. For the same reason there is no `role="group"` here: it
 * overrode the implicit `listitem` and took the items out of the list.
 */
export function SegmentRail({ items }: { items: RailItem[] }) {
  return (
    <ol className="flex gap-2">
      {items.map(item => {
        const elapsed = item.elapsedSeconds !== null ? formatClock(item.elapsedSeconds) : null;
        // The whole of what hover and a screen reader get: which segment, how
        // long it had, and — once it is over — what it actually took.
        const label = [
          item.displayName,
          `${formatClock(item.allocatedSeconds)} allotted`,
          elapsed && `ran ${elapsed}${item.overran ? ', into bonus time' : ''}`,
        ]
          .filter(Boolean)
          .join(' — ');
        return (
          <li
            key={item.segmentId}
            aria-label={label}
            title={label}
            data-phase={item.phase}
            data-side={item.phase === 'now' ? item.side : undefined}
            data-overran={item.overran ? 'true' : undefined}
            aria-current={item.phase === 'now' ? 'step' : undefined}
            className={`flex-1 rounded px-3 py-2 text-center ${
              item.phase === 'now'
                ? `${NOW_TONE[item.side]} ring-2 ring-white`
                : item.phase === 'done'
                  ? DONE_TONE
                  : UPCOMING_TONE
            }`}
          >
            <div className="text-sm font-semibold uppercase tracking-wide">{item.abbreviation}</div>
            {/* Reserved on every item so a segment completing does not reflow the rail. */}
            <div
              className={`h-4 font-mono text-xs tabular-nums ${item.overran ? 'font-bold text-red-300' : ''}`}
            >
              {elapsed ?? ' '}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
