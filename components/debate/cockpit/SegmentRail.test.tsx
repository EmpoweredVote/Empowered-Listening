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
  side: (s.activeSpeakerRole === 'both' ? 'negative' : s.activeSpeakerRole) as 'affirmative' | 'negative',
  remainingSeconds: null,
  barPercent: null,
  inBonus: false,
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

    // Segment 1 is the affirmative's, 2 is a cross-examination the Negative
    // runs, 3 the negative's. The CX now takes its questioner's colour and
    // so is indistinguishable from segment 3 — which is the point of #215,
    // and why only two tints appear here where there used to be three.
    const aff = currentBox(0);
    const cx = currentBox(1);
    const neg = currentBox(2);
    expect([aff.side, cx.side, neg.side]).toEqual(['affirmative', 'negative', 'negative']);
    expect(aff.className).not.toBe(neg.className);
    expect(cx.className).toBe(neg.className);
  });
});

/**
 * #215. "I ALSO want the timer in the blue box, underneath the AC (which
 * should change to Affirmative Constructive when it's blue/active) ... The
 * line should match the color of the section color and there should be no
 * line if you are not speaking."
 */
describe('SegmentRail — the active box', () => {
  /** Segment 3 (NC) running, with the given live reading. */
  function live(over: Partial<RailItem> = {}) {
    return render(
      ITEMS.map((item, i) =>
        i === 2
          ? {
              ...item,
              phase: 'now' as const,
              elapsedSeconds: null,
              remainingSeconds: 229,
              barPercent: 45,
              inBonus: false,
              ...over,
            }
          : { ...item, phase: i < 2 ? ('done' as const) : ('upcoming' as const) },
      ),
    );
  }

  const nowBox = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-phase="now"]')!;

  it('spells the running segment out in full, and abbreviates the rest', () => {
    const el = live();
    expect(nowBox(el).textContent).toContain(LD_SEGMENTS[2].displayName);

    const upcoming = el.querySelectorAll('[data-phase="upcoming"]')[0];
    expect(upcoming.textContent).toContain(LD_SEGMENTS[3].abbreviation);
    expect(upcoming.textContent).not.toContain(LD_SEGMENTS[3].displayName);
  });

  it('counts the segment down inside its own box', () => {
    expect(nowBox(live()).querySelector('[data-rail-clock]')!.textContent).toBe('3:49');
  });

  /**
   * #240. Seven tracks under seven boxes answered nothing at a glance. The
   * segment's progress is now the line in the speaking debater's pool box —
   * one of exactly two lines on the cockpit — and `BonusPools` owns the
   * tests for it. The rail keeps the name and the clock.
   */
  it('draws no line under any segment', () => {
    const el = live({ barPercent: 45 });
    expect(el.querySelector('[data-rail-track]')).toBeNull();
    expect(el.querySelector('[data-rail-bar]')).toBeNull();
  });

  it('gives the space the line vacated to the segment name', () => {
    const name = nowBox(live()).querySelector<HTMLElement>('[data-rail-name]')!;
    expect(name.className).toContain('text-base');
    expect(name.className).not.toContain('text-sm');
  });

  /** "There should be no line if you are not speaking." */
  it('gives no bar and no clock to a box that is not running', () => {
    const el = live();
    for (const box of el.querySelectorAll('[data-phase="done"], [data-phase="upcoming"]')) {
      expect(box.querySelector('[data-rail-bar]')).toBeNull();
      expect(box.querySelector('[data-rail-clock]')).toBeNull();
    }
  });

  /** The bar half of this moved to BonusPools with #240; the box is still red. */
  it('turns the box red once the bonus is being spent', () => {
    const el = live({ inBonus: true, remainingSeconds: 44, barPercent: 73 });
    const box = nowBox(el);
    expect(box.getAttribute('data-in-bonus')).toBe('true');
    expect(box.className).toContain('red');
    expect(box.querySelector('[data-rail-clock]')!.textContent).toBe('0:44');
  });

  /**
   * 🔴 The rail sits above the stage. A box that grows when its clock
   * appears shoves everything under it down, mid-debate.
   */
  it('reserves the clock row on every box, running or not', () => {
    const el = live();
    const boxes = el.querySelectorAll<HTMLElement>('[data-phase]');
    expect(boxes.length).toBe(7);
    for (const box of boxes) {
      expect(box.querySelector('[data-rail-figure]')).not.toBeNull();
    }
  });

  it('keeps the boxes out of the tab order with a clock in one of them', () => {
    for (const box of live().querySelectorAll('[data-phase]')) {
      expect(box.hasAttribute('tabindex')).toBe(false);
      expect(box.querySelector('[tabindex], button, a')).toBeNull();
    }
  });

  it('tints a cross-examination by the side running it', () => {
    const el = render(
      ITEMS.map((item, i) => ({
        ...item,
        side: i === 1 ? ('negative' as const) : item.side,
        phase: i === 1 ? ('now' as const) : ('upcoming' as const),
      })),
    );
    const box = el.querySelector('[data-phase="now"]')!;
    expect(box.getAttribute('data-side')).toBe('negative');
    expect(box.className).toContain('violet');
  });
});
