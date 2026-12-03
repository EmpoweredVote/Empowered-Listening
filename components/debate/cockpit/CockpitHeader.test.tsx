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
  prepOwner: null,
  paused: false,
  timerState: 'normal',
  advance: { debateId: 'deb-1', action: null, repeat: null, grantPrep: null, pause: null },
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

  it('the prep clock counts down the pool and the bonus as one number', () => {
    // 4:00 pool + 1:00 bonus = 5:00 on the first reading; one number, not two.
    const el = render({ prepMs: 300_000 });
    expect(el.querySelector('[data-prep-clock]')!.textContent).toBe('5:00');
    expect(el.querySelectorAll('[data-prep-clock]')).toHaveLength(1);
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
