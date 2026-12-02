import { describe, expect, it } from 'vitest';
import { shouldAutoScroll } from './auto-scroll';

describe('shouldAutoScroll', () => {
  it('follows new rows while nobody is selecting', () => {
    expect(shouldAutoScroll({ followingLive: true, selectionHeld: false })).toBe(true);
  });

  /**
   * 🔴 The bug. A speaker quoting a line into their rebuttal checklist could
   * only do it when nobody was talking: every arriving chunk scrolled the
   * panel, which moved the text under the cursor and fired the scroll event
   * that dismisses the "+ Rebuttal" popup. Reported live on 2026-12-02.
   */
  it('stops following while a selection is being made or waiting to be filed', () => {
    expect(shouldAutoScroll({ followingLive: true, selectionHeld: true })).toBe(false);
  });

  /** Reading back is still reading back — a selection does not change that. */
  it('does not start following just because a selection ended', () => {
    expect(shouldAutoScroll({ followingLive: false, selectionHeld: false })).toBe(false);
    expect(shouldAutoScroll({ followingLive: false, selectionHeld: true })).toBe(false);
  });
});
