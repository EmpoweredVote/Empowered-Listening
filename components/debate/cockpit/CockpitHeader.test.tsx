// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CockpitHeader, type CockpitHeaderProps } from './CockpitHeader';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const BASE: CockpitHeaderProps = {
  topic: 'A topic',
  railItems: [],
  pools: [],
  mySpeakerId: null,
  segmentLabel: null,
  clockMs: null,
  prepMs: null,
  prepSpending: null,
  prepOwner: null,
  prepLive: null,
  paused: false,
  timerState: 'normal',
  advance: { debateId: 'deb-1', action: null, repeat: null, pause: null },
};

function render(props: Partial<CockpitHeaderProps>): HTMLElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<CockpitHeader {...BASE} {...props} />));
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe('CockpitHeader clock', () => {
  it('the header shows the prep clock as the big readout when no segment is running', () => {
    const el = render({ prepMs: 125_000, prepOwner: 'Ada' });
    const prep = el.querySelector('[data-prep-clock]')!;
    expect(prep.textContent).toBe('2:05');
    expect(prep.className).toContain('text-4xl');
    expect(el.querySelector('[data-segment-clock]')).toBeNull();
    expect(el.textContent).toContain('Ada');
  });

  /**
   * 🔴 The two pools are never added together. A prep that has just begun
   * reads `4:00` — the prep pool — and not `5:00`. Chris's call, 2026-12-03:
   * a single number hides the moment one pool becomes the other, which is
   * precisely what the red treatment exists to announce.
   */
  it('the prep clock counts the prep pool down, never the two pools summed', () => {
    const el = render({ prepMs: 240_000, prepSpending: 'pool', prepOwner: 'Ada' });
    expect(el.querySelector('[data-prep-clock]')!.textContent).toBe('4:00');
    expect(el.querySelector('[data-prep-clock]')!.textContent).not.toBe('5:00');
    expect(el.querySelectorAll('[data-prep-clock]')).toHaveLength(1);
    expect(el.querySelector('[data-prep-label]')!.textContent).toBe('Prep · Ada');
  });

  /**
   * 🔴 The pivot. The clock does not keep falling through 0:00 — it starts
   * the bonus pool, and the label says which pool is being spent, because
   * that is the whole point of showing two numbers instead of one.
   */
  it('says Bonus, and counts the bonus pool, once the prep pool is gone', () => {
    const el = render({ prepMs: 60_000, prepSpending: 'bonus', prepOwner: 'Ada' });
    expect(el.querySelector('[data-prep-clock]')!.textContent).toBe('1:00');
    expect(el.querySelector('[data-prep-label]')!.textContent).toBe('Bonus · Ada');
    expect(el.textContent).not.toContain('Prep · Ada');
  });

  /** An unreadable seat still gets the pool's name, which is the useful half. */
  it('names the pool even when the seat cannot be read', () => {
    expect(
      render({ prepMs: 20_000, prepSpending: 'bonus' }).querySelector('[data-prep-label]')!
        .textContent,
    ).toBe('Bonus');
  });

  it('the prep clock is red when the page is, and not otherwise', () => {
    const calm = render({ prepMs: 100_000, timerState: 'normal' });
    expect(calm.querySelector('[data-prep-clock]')!.className).not.toContain('text-red');
    act(() => root!.render(<CockpitHeader {...BASE} prepMs={30_000} timerState="expired" />));
    expect(container!.querySelector('[data-prep-clock]')!.className).toContain('text-red-400');
  });

  it('a paused debate says so in the header, not just by a stopped clock', () => {
    const el = render({ segmentLabel: 'Negative Constructive', clockMs: 312_000, paused: true });
    const badge = el.querySelector('[data-paused]');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toMatch(/paused/i);
    // The frozen clock is still the big readout.
    expect(el.querySelector('[data-segment-clock]')!.textContent).toBe('5:12');
  });

  it('says nothing about a pause when the debate is not paused', () => {
    const el = render({ segmentLabel: 'Negative Constructive', clockMs: 312_000 });
    expect(el.querySelector('[data-paused]')).toBeNull();
  });
});
