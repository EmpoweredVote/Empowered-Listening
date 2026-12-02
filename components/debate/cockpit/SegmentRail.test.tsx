// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SegmentRail } from './SegmentRail';
import { LD_SEGMENTS } from '@/lib/debate/segments';
import type { RailItem } from '@/lib/debate/segment-rail';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const ITEMS: RailItem[] = LD_SEGMENTS.map((s, i) => ({
  segmentId: `seg-${s.sequenceOrder}`,
  abbreviation: s.abbreviation,
  displayName: s.displayName,
  allocatedSeconds: s.allocatedSeconds,
  elapsedSeconds: i === 0 ? 390 : i === 1 ? 150 : null,
  overran: i === 0,
  phase: i < 2 ? 'done' : i === 2 ? 'now' : 'upcoming',
  side: s.activeSpeakerRole,
}));

function render(items: RailItem[]) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<SegmentRail items={items} />));
  return container;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('SegmentRail', () => {
  it('renders seven boxes, each carrying its phase', () => {
    const boxes = render(ITEMS).querySelectorAll('[data-phase]');
    expect(boxes).toHaveLength(7);
    expect(Array.from(boxes).map(b => b.getAttribute('data-phase'))).toEqual([
      'done', 'done', 'now', 'upcoming', 'upcoming', 'upcoming', 'upcoming',
    ]);
  });

  it('shows a done item\'s elapsed time as text, and flags only the one that overran', () => {
    const boxes = render(ITEMS).querySelectorAll('[data-phase]');
    expect(boxes[0].textContent).toContain('6:30');
    expect(boxes[0].getAttribute('data-overran')).toBe('true');
    expect(boxes[1].textContent).toContain('2:30');
    expect(boxes[1].hasAttribute('data-overran')).toBe(false);
    // A running segment shows no time yet.
    expect(boxes[2].textContent).not.toMatch(/\d:\d\d/);
  });

  it('exposes each full display name by keyboard and to assistive technology', () => {
    const boxes = render(ITEMS).querySelectorAll('[data-phase]');
    LD_SEGMENTS.forEach((s, i) => {
      expect(boxes[i].getAttribute('aria-label')).toContain(s.displayName);
      expect(boxes[i].getAttribute('tabindex')).toBe('0');
    });
    // The two CX boxes read the same on screen but not to a screen reader.
    expect(boxes[1].getAttribute('aria-label')).not.toBe(boxes[3].getAttribute('aria-label'));
  });
});
