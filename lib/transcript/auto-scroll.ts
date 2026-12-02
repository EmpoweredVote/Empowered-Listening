/**
 * Whether the live transcript should follow new rows to the bottom.
 *
 * 🔴 Not while someone is selecting text in it. Reported live on 2026-12-02:
 * a speaker trying to quote a line into their rebuttal checklist could only do
 * it when nobody was talking. Two things went wrong while speech was arriving,
 * and both are this decision:
 *
 *   1. Each new chunk auto-scrolled the panel, moving the text out from under
 *      the cursor mid-drag.
 *   2. That scroll fired the container's `scroll` event, and
 *      `TranscriptSelectionPopup` dismisses itself on exactly that event —
 *      so the "+ Rebuttal" button was destroyed as fast as it appeared.
 *
 * The popup's dismiss-on-scroll is right: it is `position: fixed` and would be
 * left pointing at nothing if the text scrolled away under it. What was wrong
 * is that the panel scrolled itself while someone was working in it.
 *
 * So the hold is on the scrolling, not on the dismissal. While a selection is
 * being made or is waiting to be filed, new rows still arrive and render — the
 * view just stops chasing them, and catches up when the selection is released.
 */
export function shouldAutoScroll(input: {
  /** The viewer has not scrolled up to read back. */
  followingLive: boolean;
  /** A selection is in progress, or a popup is open waiting to be used. */
  selectionHeld: boolean;
}): boolean {
  return input.followingLive && !input.selectionHeld;
}
