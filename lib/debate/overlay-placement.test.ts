import { describe, expect, it } from 'vitest';
import { placeOverlay } from './overlay-placement';

const VIEWPORT = { width: 1000, height: 720 };

describe('placeOverlay', () => {
  /**
   * 🔴 The bug this exists for. The moderator tile is in the first grid row,
   * so its trigger sits about 198px down the page, and the menu is about
   * 320px tall. Anchoring the menu's bottom to the trigger's top put its
   * first 130px above the viewport — Mute, the camera toggle and the whole
   * microphone list, in that order — leaving only the camera list on screen.
   */
  it('opens downward when the space above the trigger cannot hold the overlay', () => {
    const place = placeOverlay({ top: 198, bottom: 226, right: 500 }, VIEWPORT);
    expect(place.top).toBe(234);
    expect(place.bottom).toBeUndefined();
  });

  it('opens upward when there is more room above', () => {
    const place = placeOverlay({ top: 600, bottom: 628, right: 500 }, VIEWPORT);
    expect(place.bottom).toBe(720 - 600 + 8);
    expect(place.top).toBeUndefined();
  });

  /**
   * The overlay scrolls inside the space it was given rather than running off
   * either edge. Without this a long device list reintroduces the same bug on
   * a short window.
   */
  it('limits the height to the space on the side it chose', () => {
    expect(placeOverlay({ top: 198, bottom: 226, right: 500 }, VIEWPORT).maxHeight).toBe(
      720 - 226 - 8 - 8,
    );
    expect(placeOverlay({ top: 600, bottom: 628, right: 500 }, VIEWPORT).maxHeight).toBe(
      600 - 8 - 8,
    );
  });

  it('aligns the right edge with the trigger', () => {
    expect(placeOverlay({ top: 600, bottom: 628, right: 840 }, VIEWPORT).right).toBe(160);
  });

  /** A trigger flush with the right edge must not be given a negative offset. */
  it('keeps the overlay inside the right margin', () => {
    expect(placeOverlay({ top: 600, bottom: 628, right: 1000 }, VIEWPORT).right).toBe(8);
  });

  /**
   * A window short enough that neither side fits still has to render
   * something usable — the larger side, scrolling, never nothing.
   */
  it('still returns a usable height in a very short window', () => {
    const place = placeOverlay({ top: 40, bottom: 68, right: 500 }, { width: 1000, height: 120 });
    expect(place.maxHeight).toBeGreaterThan(0);
  });
});
