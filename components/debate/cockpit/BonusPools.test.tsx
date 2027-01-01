// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BonusPools, type FloorBar, type PrepLive } from './BonusPools';
import type { BonusPool } from '@/lib/debate/bonus-pools';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const POOLS: BonusPool[] = [
  { speakerId: 'a', role: 'affirmative', displayName: 'Chris', poolSeconds: 38, remainingSeconds: 28, draining: true, prepSeconds: 185 },
  { speakerId: 'n', role: 'negative', displayName: 'Andrews', poolSeconds: 22, remainingSeconds: 22, draining: false, prepSeconds: 240 },
];

function render(
  pools: BonusPool[],
  mySpeakerId: string | null,
  floor: FloorBar | null = null,
  prep: PrepLive | null = null,
) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <BonusPools pools={pools} mySpeakerId={mySpeakerId} floor={floor} prep={prep} />,
    ),
  );
  return container;
}

const reading = (el: HTMLElement, role: 'affirmative' | 'negative', which: 'prep' | 'bonus') =>
  el.querySelector<HTMLElement>(`[data-pool-role="${role}"] [data-${which}-remaining]`)!;

const bar = (el: HTMLElement, role: 'affirmative' | 'negative') =>
  el.querySelector<HTMLElement>(`[data-pool-role="${role}"] [data-pool-bar]`);

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('BonusPools', () => {
  it('renders both pools, each carrying its role', () => {
    const el = render(POOLS, null);
    expect(el.querySelector('[data-pool-role="affirmative"]')).not.toBeNull();
    expect(el.querySelector('[data-pool-role="negative"]')).not.toBeNull();
  });

  it("marks the viewer's own pool and no other", () => {
    const el = render(POOLS, 'n');
    const mine = el.querySelectorAll('[data-mine="true"]');
    expect(mine).toHaveLength(1);
    expect(mine[0].getAttribute('data-pool-role')).toBe('negative');
  });

  /** A spent pool is information; it must not disappear. */
  it('still renders a pool at zero, as 0:00', () => {
    const spent = [{ ...POOLS[0], remainingSeconds: 0 }, POOLS[1]];
    const el = render(spent, null);
    expect(el.querySelector('[data-pool-role="affirmative"]')?.textContent).toContain('0:00');
  });

  it("gives the viewer's own pool a visible cue, and no other pool one", () => {
    const el = render(POOLS, 'n');
    expect(el.querySelector('[data-pool-role="negative"]')?.textContent).toContain('You');
    expect(el.querySelector('[data-pool-role="affirmative"]')?.textContent).not.toContain('You');
  });

  it('mutes a spent pool', () => {
    const spent = [{ ...POOLS[0], remainingSeconds: 0, draining: false }, POOLS[1]];
    const el = render(spent, null);
    const box = el.querySelector('[data-pool-role="affirmative"]')!;
    expect(box.getAttribute('data-spent')).toBe('true');
    expect(box.className).toContain('opacity-60');
    expect(el.querySelector('[data-pool-role="negative"]')?.getAttribute('data-spent')).toBeNull();
  });

  /** Spent-but-still-draining (segment not yet ended) must not read as the loudest state. */
  it('mutes a spent pool even while the clock is still on it', () => {
    const spent = [{ ...POOLS[0], remainingSeconds: 0, draining: true }, POOLS[1]];
    const box = render(spent, null).querySelector('[data-pool-role="affirmative"]')!;
    expect(box.getAttribute('data-spent')).toBe('true');
    expect(box.className).not.toContain('bg-red-800');
  });

  /**
   * After end_segment charges, a pool can be stored as 0.
   *
   * This used to also assert an empty bar, guarding a `poolSeconds > 0`
   * divide-by-zero in the fraction behind it. That fraction is gone with
   * #240: the line no longer measures the bonus pool at all, it measures the
   * running segment, and it comes in already computed as `barPercent`. So
   * there is no division here any more to guard — only the reading.
   */
  it('renders a pool stored as zero seconds as 0:00', () => {
    const empty = [{ ...POOLS[0], poolSeconds: 0, remainingSeconds: 0, draining: false }, POOLS[1]];
    const box = render(empty, null).querySelector('[data-pool-role="affirmative"]') as HTMLElement;
    expect(box.textContent).toContain('0:00');
  });

  it('falls back to the role when a seat has no name', () => {
    const el = render([{ ...POOLS[0], displayName: '' }, POOLS[1]], null);
    expect(el.querySelector('[data-pool-role="affirmative"]')?.textContent).toContain('Affirmative');
  });

  it('says in words which pool is draining', () => {
    const el = render(POOLS, null);
    expect(el.querySelector('[data-pool-role="affirmative"]')?.textContent).toContain('using bonus time');
    expect(el.querySelector('[data-pool-role="negative"]')?.textContent).not.toContain('using bonus time');
  });
});

/**
 * The two lines (#240). Before this there were nine: one under each of the
 * seven rail boxes and one in each pool box, all of them filling a grey
 * track. Now there are two, one per debater, and only the one whose side
 * holds the floor has anything in it — so the moving line *is* the answer to
 * "whose turn is it".
 */
describe('BonusPools — the floor line', () => {
  const AFF: FloorBar = { side: 'affirmative', barPercent: 40, inBonus: false };

  it('gives the line to the side holding the floor, and to no other', () => {
    const el = render(POOLS, null, AFF);
    expect(bar(el, 'affirmative')).not.toBeNull();
    expect(bar(el, 'negative')).toBeNull();
  });

  it('follows the floor when it moves to the other side', () => {
    const el = render(POOLS, null, { side: 'negative', barPercent: 10, inBonus: false });
    expect(bar(el, 'affirmative')).toBeNull();
    expect(bar(el, 'negative')).not.toBeNull();
  });

  it('paints the line in that side’s own colour', () => {
    expect(bar(render(POOLS, null, AFF), 'affirmative')!.className).toContain('bg-blue-500');
    const neg = render(POOLS, null, { side: 'negative', barPercent: 10, inBonus: false });
    expect(bar(neg, 'negative')!.className).toContain('bg-violet-500');
  });

  /**
   * 🔴 The whole point of the change: grow from nothing, left to right. A grey
   * track behind it reads as a second line that is always full, which is what
   * made nine lines feel like nine lines.
   */
  it('has no track behind it — the line grows from nothing', () => {
    const el = render(POOLS, null, AFF);
    const row = el.querySelector<HTMLElement>('[data-pool-role="affirmative"] [data-pool-track]')!;
    expect(row.className).not.toContain('bg-white/20');
    expect(bar(el, 'affirmative')!.style.width).toBe('40%');
  });

  /**
   * Carried over from the rail it replaces: the bar stops reading as the
   * side's colour at the moment the box stops being that colour. The box is
   * already red here (`draining`), so a blue line on it would be the one part
   * of the pivot that had not happened.
   */
  it('turns the line white in bonus time', () => {
    const el = render(POOLS, null, { side: 'affirmative', barPercent: 80, inBonus: true });
    const b = bar(el, 'affirmative')!;
    expect(b.className).toContain('bg-white');
    expect(b.className).not.toContain('bg-blue-500');
  });

  /**
   * 🔴 The row is reserved whether or not anything is in it. This is fixed
   * chrome above the stage: a line that appears at kickoff would shove the
   * rail, both clocks and the whole stage down mid-debate, and jsdom cannot
   * see that — so it is pinned here instead.
   */
  it('reserves the line row when nobody holds the floor', () => {
    const el = render(POOLS, null, null);
    for (const role of ['affirmative', 'negative'] as const) {
      expect(el.querySelector(`[data-pool-role="${role}"] [data-pool-track]`)).not.toBeNull();
      expect(bar(el, role)).toBeNull();
    }
  });

  it('draws nothing while a segment has no bar to draw', () => {
    const el = render(POOLS, null, { side: 'affirmative', barPercent: null, inBonus: false });
    expect(bar(el, 'affirmative')).toBeNull();
    expect(el.querySelector('[data-pool-role="affirmative"] [data-pool-track]')).not.toBeNull();
  });
});

/**
 * The prep pools, which the deleted `PrepControls` used to carry.
 *
 * It rendered `prep_time_seconds` for both debaters under their bonus pools,
 * through every segment, and nothing replaced it. After that, the only
 * readings of the number left anywhere were the owner's own *Take prep*
 * button — between segments, and only theirs — and the countdown while a prep
 * actually runs. So a moderator could not see how much prep either debater had
 * left, a debater could never see their opponent's, and nobody could see their
 * own during a segment. In Lincoln-Douglas, knowing what the other side has
 * left is part of deciding how to spend your own.
 */
describe('BonusPools — prep remaining', () => {
  it('shows both debaters their prep pools, not just the viewer their own', () => {
    const el = render(POOLS, 'n');
    expect(el.querySelector('[data-pool-role="affirmative"] [data-prep-remaining]')?.textContent)
      .toContain('3:05');
    expect(el.querySelector('[data-pool-role="negative"] [data-prep-remaining]')?.textContent)
      .toContain('4:00');
  });

  /** Spent is information too — the same bargain the bonus pool makes. */
  it('still shows a prep pool that is gone, as 0:00', () => {
    const el = render([{ ...POOLS[0], prepSeconds: 0 }, POOLS[1]], null);
    expect(el.querySelector('[data-pool-role="affirmative"] [data-prep-remaining]')?.textContent)
      .toContain('0:00');
  });

  /** A negative pool is not a thing the server writes, but a clamp is cheap. */
  it('never shows a negative prep pool', () => {
    const el = render([{ ...POOLS[0], prepSeconds: -5 }, POOLS[1]], null);
    expect(el.querySelector('[data-pool-role="affirmative"] [data-prep-remaining]')?.textContent)
      .toContain('0:00');
  });

  /**
   * 🔴 One more number on a dense row, not a new line on it. The pools row is
   * fixed chrome above the stage: a line that appears only sometimes moves the
   * rail and the clock mid-segment, and jsdom cannot see that. The prep
   * reading sits on the same baseline as the bonus reading, which is also why
   * it is always rendered rather than conditionally.
   */
  it('puts the prep reading on the row the bonus reading is on', () => {
    const el = render(POOLS, null);
    const prep = el.querySelector('[data-pool-role="affirmative"] [data-prep-remaining]')!;
    const bonus = el.querySelector('[data-pool-role="affirmative"] [data-bonus-remaining]')!;
    expect(prep.parentElement).toBe(bonus.parentElement);
  });

  it('labels the prep reading so the two numbers cannot be confused', () => {
    const el = render(POOLS, null);
    const prep = el.querySelector('[data-pool-role="negative"] [data-prep-remaining]')!;
    expect(prep.textContent).toMatch(/prep/i);
  });
});

/**
 * The two readings (#241). They were a 10px "Prep 4:00" next to a base-size
 * bare number, so the bigger one looked like the important one and the bare
 * one did not say what it was. Now they are the same size, both muted until
 * a pool is actually being spent, and both labelled.
 */
describe('BonusPools — the two readings', () => {
  const prepRunning: PrepLive = { speakerId: 'a', prepSeconds: 150, bonusSeconds: 38, spending: 'pool' };

  it('sets both readings at the same size', () => {
    const el = render(POOLS, null);
    const prep = reading(el, 'negative', 'prep');
    const bonus = reading(el, 'negative', 'bonus');
    const size = (n: HTMLElement) => n.className.match(/text-(xs|sm|base|lg|\[\d+px\])/)?.[0];
    expect(size(prep)).toBeDefined();
    expect(size(prep)).toBe(size(bonus));
  });

  it('labels the bonus reading, so a bare number cannot be mistaken for the prep one', () => {
    const el = render(POOLS, null);
    expect(reading(el, 'negative', 'bonus').textContent).toMatch(/bonus/i);
    expect(reading(el, 'negative', 'prep').textContent).toMatch(/prep/i);
  });

  it('mutes both readings while neither pool is being spent', () => {
    const el = render(POOLS, null);
    expect(reading(el, 'negative', 'prep').className).toContain('opacity-60');
    expect(reading(el, 'negative', 'bonus').className).toContain('opacity-60');
  });

  /** Label and number together: a bright number under a grey label is half a signal. */
  it('brightens the whole bonus reading while the segment eats the bonus pool', () => {
    const el = render(POOLS, null);
    const bonus = reading(el, 'affirmative', 'bonus');
    expect(bonus.className).not.toContain('opacity-60');
    expect(reading(el, 'affirmative', 'prep').className).toContain('opacity-60');
  });

  /**
   * 🔴 The reading the big clock is showing. Before this the box held the
   * stored number through the whole prep and only caught up at the end, so
   * the two disagreed for four minutes and then jumped.
   */
  it('counts the prep reading down live, and brightens it, during that debater’s prep', () => {
    const el = render(POOLS, null, null, prepRunning);
    const prep = reading(el, 'affirmative', 'prep');
    expect(prep.textContent).toContain('2:30');
    expect(prep.className).not.toContain('opacity-60');
  });

  it('hands the brightness to the bonus reading once the prep pivots into bonus', () => {
    const el = render(POOLS, null, null, { speakerId: 'a', prepSeconds: 0, bonusSeconds: 25, spending: 'bonus' });
    expect(reading(el, 'affirmative', 'prep').textContent).toContain('0:00');
    expect(reading(el, 'affirmative', 'prep').className).toContain('opacity-60');
    const bonus = reading(el, 'affirmative', 'bonus');
    expect(bonus.textContent).toContain('0:25');
    expect(bonus.className).not.toContain('opacity-60');
  });

  it('leaves the other debater’s box alone during a prep', () => {
    const el = render(POOLS, null, null, prepRunning);
    const prep = reading(el, 'negative', 'prep');
    expect(prep.textContent).toContain('4:00');
    expect(prep.className).toContain('opacity-60');
  });
});
