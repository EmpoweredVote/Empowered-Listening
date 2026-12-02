// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BonusPools } from './BonusPools';
import type { BonusPool } from '@/lib/debate/bonus-pools';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const POOLS: BonusPool[] = [
  { speakerId: 'a', role: 'affirmative', displayName: 'Chris', poolSeconds: 38, remainingSeconds: 28, draining: true },
  { speakerId: 'n', role: 'negative', displayName: 'Andrews', poolSeconds: 22, remainingSeconds: 22, draining: false },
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
});
