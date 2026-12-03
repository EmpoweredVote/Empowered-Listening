// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BonusPools } from './BonusPools';
import type { BonusPool } from '@/lib/debate/bonus-pools';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const POOLS: BonusPool[] = [
  { speakerId: 'a', role: 'affirmative', displayName: 'Chris', poolSeconds: 38, remainingSeconds: 28, draining: true, prepSeconds: 185 },
  { speakerId: 'n', role: 'negative', displayName: 'Andrews', poolSeconds: 22, remainingSeconds: 22, draining: false, prepSeconds: 240 },
];

function render(pools: BonusPool[], mySpeakerId: string | null) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<BonusPools pools={pools} mySpeakerId={mySpeakerId} />));
  return container;
}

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

  /** After end_segment charges, a pool can be stored as 0 — the fraction guard. */
  it('renders a pool stored as zero seconds as 0:00 with an empty bar', () => {
    const empty = [{ ...POOLS[0], poolSeconds: 0, remainingSeconds: 0, draining: false }, POOLS[1]];
    const box = render(empty, null).querySelector('[data-pool-role="affirmative"]') as HTMLElement;
    expect(box.textContent).toContain('0:00');
    expect(box.querySelector<HTMLElement>('[style]')?.style.width).toBe('0%');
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
