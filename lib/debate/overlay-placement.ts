/**
 * Where a portalled overlay goes, given the control it belongs to.
 *
 * 🔴 An overlay portalled to `document.body` has no layout relationship to
 * the thing it belongs to, so it has to be told where that thing is — and
 * being told is not enough. Anchoring the overlay's bottom edge to the
 * trigger's top edge puts it off the top of the viewport whenever the
 * trigger is higher up the page than the overlay is tall. That is the
 * normal case here: the speaker tiles are the first row of the grid, so a
 * tile's controls sit about 198px down the page against a menu of about
 * 320px, and the part that disappears is the top — the mute action, the
 * camera toggle, and the microphone list. The camera list survives, which
 * reads as "it only offers me video options".
 *
 * So the side is chosen, not assumed, and the overlay is given an explicit
 * maximum height for the side it got. Content taller than that scrolls
 * inside the overlay instead of leaving the screen.
 */

export interface TriggerRect {
  top: number;
  bottom: number;
  right: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface OverlayPlacement {
  /** Set when the overlay opens downward. Viewport coordinates, for `position: fixed`. */
  top?: number;
  /** Set when the overlay opens upward. */
  bottom?: number;
  right: number;
  maxHeight: number;
}

/** The space between the trigger and the overlay. */
const GAP = 8;
/** The space kept between the overlay and the edge of the window. */
const MARGIN = 8;

export function placeOverlay(trigger: TriggerRect, viewport: ViewportSize): OverlayPlacement {
  const spaceAbove = trigger.top - GAP - MARGIN;
  const spaceBelow = viewport.height - trigger.bottom - GAP - MARGIN;

  // Align the overlay's right edge with the trigger's, without letting a
  // trigger flush against the window edge push it outside.
  const right = Math.max(MARGIN, viewport.width - trigger.right);

  if (spaceBelow >= spaceAbove) {
    return { top: trigger.bottom + GAP, right, maxHeight: Math.max(1, spaceBelow) };
  }

  return {
    bottom: viewport.height - trigger.top + GAP,
    right,
    maxHeight: Math.max(1, spaceAbove),
  };
}
