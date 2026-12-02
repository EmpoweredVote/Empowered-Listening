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

  it('gives hover and assistive technology the name, the allotment and what it used', () => {
    const boxes = render(ITEMS).querySelectorAll('[data-phase]');
    LD_SEGMENTS.forEach((s, i) => {
      const label = boxes[i].getAttribute('aria-label')!;
      expect(label).toContain(s.displayName);
      // The spec asks hover for the allotment too, not only the name.
      expect(label).toContain(`${Math.floor(s.allocatedSeconds / 60)}:00 allotted`);
      expect(boxes[i].getAttribute('title')).toBe(label);
    });
    // The first segment is finished and overran, so its label says what it took.
    expect(boxes[0].getAttribute('aria-label')).toContain('ran 6:30, into bonus time');
    expect(boxes[1].getAttribute('aria-label')).toContain('ran 2:30');
    expect(boxes[1].getAttribute('aria-label')).not.toContain('bonus');
    // The two CX boxes read the same on screen but not to a screen reader.
    expect(boxes[1].getAttribute('aria-label')).not.toBe(boxes[3].getAttribute('aria-label'));
  });

  /**
   * `role="group"` overrode the implicit `listitem`, so the list had no items
   * in the accessibility tree and `aria-current="step"` sat on a group. The
   * seven tab stops it came with sat in front of every real control on the
   * page, for boxes that do nothing when you reach them.
   */
  it('leaves the list items as list items, and out of the tab order', () => {
    const boxes = render(ITEMS).querySelectorAll('[data-phase]');
    for (const box of boxes) {
      expect(box.getAttribute('role')).toBeNull();
      expect(box.hasAttribute('tabindex')).toBe(false);
    }
    expect(boxes[2].getAttribute('aria-current')).toBe('step');
  });

  /** The spec's tint, and the reason `RailItem.side` exists. */
  it('tints the current segment by the side that holds the floor', () => {
    /** The box for segment `i`, rendered as the current one, torn down again. */
    function currentBox(i: number): { side: string | null; className: string } {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const r = createRoot(host);
      act(() =>
        r.render(
          <SegmentRail items={ITEMS.map((item, n) => ({ ...item, phase: n === i ? 'now' : 'upcoming' }))} />,
        ),
      );
      const box = host.querySelectorAll('[data-phase]')[i];
      const result = { side: box.getAttribute('data-side'), className: box.className };
      act(() => r.unmount());
      host.remove();
      return result;
    }

    // Segment 1 is the affirmative's, 2 is a cross-examination, 3 the negative's.
    const aff = currentBox(0);
    const cx = currentBox(1);
    const neg = currentBox(2);
    expect([aff.side, cx.side, neg.side]).toEqual(['affirmative', 'both', 'negative']);
    expect(new Set([aff.className, cx.className, neg.className]).size).toBe(3);
  });
});
