import type { BonusPool } from '@/lib/debate/bonus-pools';

const ROLE_LABEL: Record<BonusPool['role'], string> = {
  affirmative: 'Affirmative',
  negative: 'Negative',
};

/**
 * The running segment's bar, moved here from under every rail box (#240).
 *
 * 🔴 **There are exactly two lines on the cockpit now, and only one of them
 * ever moves.** There used to be nine — one under each of the seven segments
 * plus one in each pool box — and a row of part-filled tracks answers no
 * question at a glance. The line that is moving now *is* the answer to
 * "whose turn is it", which is why it is keyed on the floor's side rather
 * than drawn in both boxes.
 *
 * Straight off `RailItem`: `barPercent` already grows left to right through
 * the allotment and then shrinks as the bonus pool drains, which is exactly
 * the fill-then-deflate this asks for. `CockpitHeader` reads it off the
 * running rail item, so there is no second computation of it anywhere.
 */
export interface FloorBar {
  /**
   * Whose box the line belongs in. The **questioner's** side through a
   * cross-examination, the same rule the rail tints by (#215) — a CX is the
   * questioner's to run, so it is their line that moves.
   */
  side: BonusPool['role'];
  /** 0–100, or null when no segment is running. */
  barPercent: number | null;
  /** The allotment is spent and the overrun is coming out of a pool. */
  inBonus: boolean;
}

/**
 * Bright, not the rail box's own `*-700`. The line sits on `bg-gray-800`
 * rather than on a tinted box, so it needs to carry the side on its own.
 */
const BAR_TONE: Record<BonusPool['role'], string> = {
  affirmative: 'bg-blue-500',
  negative: 'bg-violet-500',
};

/**
 * A prep in progress, as the pool boxes need it (#241).
 *
 * 🔴 **Both numbers come from `prepPoolsStanding`, which derives them from
 * `prepStanding` — the single copy of the pivot rule.** The same countdown is
 * now on screen twice, in the big clock and in the debater's own box, and the
 * only way two readings of one number stay equal is by not computing it
 * twice.
 */
export interface PrepLive {
  /** Whose prep it is. Only that debater's box reads live. */
  speakerId: string;
  /** Live seconds left of their prep pool; 0 once the bonus has taken over. */
  prepSeconds: number;
  /** Live seconds left of their bonus pool; untouched until the pivot. */
  bonusSeconds: number;
  /** Which of the two the prep is spending, so the right one lights up. */
  spending: 'pool' | 'bonus';
}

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
  floor,
  prep,
}: {
  pools: BonusPool[];
  mySpeakerId: string | null;
  /** The running segment's line, or null when no segment is running. */
  floor: FloorBar | null;
  /** A prep in progress, or null. */
  prep: PrepLive | null;
}) {
  return (
    <div className="flex gap-3">
      {pools.map(pool => {
        const spent = pool.remainingSeconds <= 0;
        // 🔴 This debater's prep, if one is running. While it is, both
        // readings come from the live standing rather than the stored row:
        // the server debits neither pool until the prep ends, so the stored
        // numbers sit still for four minutes while the big clock counts down,
        // and then jump. The box and the clock now read the same instant.
        const myPrep = prep && prep.speakerId === pool.speakerId ? prep : null;
        const prepReading = myPrep ? myPrep.prepSeconds : pool.prepSeconds;
        const bonusReading = myPrep ? myPrep.bonusSeconds : pool.remainingSeconds;
        // Lit means "this pool is the one being spent right now" — and the
        // label lights with the number, because a bright figure under a grey
        // word is half a signal.
        const prepLit = myPrep !== null && myPrep.spending === 'pool';
        const bonusLit = myPrep !== null ? myPrep.spending === 'bonus' : pool.draining && !spent;
        const seconds = Math.ceil(bonusReading);
        const bonusMM = Math.floor(seconds / 60);
        const bonusSS = (seconds % 60).toString().padStart(2, '0');
        // Only the side holding the floor has a line; the other box keeps the
        // reserved row and nothing in it.
        const hasFloor = floor !== null && floor.side === pool.role && floor.barPercent !== null;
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
              <span className="flex shrink-0 items-baseline gap-3">
                <span
                  data-prep-remaining
                  className={`font-mono text-sm uppercase tracking-wide tabular-nums ${prepLit ? '' : 'opacity-60'}`}
                >
                  Prep {formatPool(prepReading)}
                </span>
                <span
                  data-bonus-remaining
                  className={`font-mono text-sm uppercase tracking-wide tabular-nums ${bonusLit ? '' : 'opacity-60'}`}
                >
                  Bonus {bonusMM}:{bonusSS}
                </span>
              </span>
            </div>
            {pool.draining && !spent && (
              <div className="text-[10px] uppercase tracking-wide">using bonus time</div>
            )}
            {/* 🔴 Reserved whether or not it holds a line, and that is the
                whole reason it is a div with a height rather than a
                conditional. This row is fixed chrome above the stage: a line
                that appeared at kickoff would push the rail, both clocks and
                the stage itself down in the middle of a debate. No track
                behind the bar — it grows from nothing, left to right. */}
            <div data-pool-track className="mt-1 h-1 w-full overflow-hidden rounded">
              {hasFloor && (
                <div
                  data-pool-bar
                  // White in bonus, so the line stops reading as the side's
                  // colour at the moment the box stops being that colour —
                  // the box is already red by then. Carried over from the
                  // rail bar this replaces.
                  className={`h-full rounded ${floor.inBonus ? 'bg-white' : BAR_TONE[pool.role]}`}
                  style={{ width: `${floor.barPercent}%` }}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
