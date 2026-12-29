/**
 * Which panels the speaker cockpit shows open.
 *
 * The cockpit is one page: video tiles, a live transcript, and the speaker's
 * notes and rebuttal checklist. The transcript and the notes fold away; the
 * stage does not. This module decides only what they do on their own. The
 * shell that renders it owns the override state.
 *
 * ## What they do on their own is: nothing
 *
 * 🔴 **The panels used to recede while the viewer held the floor** — both
 * folded during your own speech, notes folded during either
 * cross-examination — "so the speech is what is in front of them". It read
 * well and it was wrong in the room. Chris Andrews, mid-sitting on
 * 2026-12-29 (#221): his panels collapsed when he started speaking and he
 * did not like it. He had touched nothing, so there was no choice of his to
 * carry forward; the default did it to him, at the one moment he had no
 * attention to spare for working out why the screen had changed.
 *
 * So the default is both panels open, always, and what the speaker is
 * looking at stays on screen until they change it. A page that rearranges
 * itself as the floor moves is a page you have to re-read.
 *
 * ⚠ This was a reversal of a designed behaviour, decided by Chris on
 * 2026-12-29, not a tidy-up. Putting the fold back is another decision, and
 * cross-examination is where the argument for it is strongest: it is the one
 * segment where both people are talking and neither is writing.
 *
 * ## Overrides and staleness
 *
 * A speaker may fold or open a panel by hand, and that choice now survives a
 * change of segment — which is the whole of #221. It survives the gap
 * between segments too: a segment completing, prep running, and the next one
 * starting are one continuous stretch as far as the panels are concerned,
 * because otherwise the carry-forward would do nothing in a `prep` debate.
 *
 * 🔴 **A pause still reopens both panels, and that rule is deliberately
 * kept.** Someone who collapsed their notes to concentrate should get them
 * back when the room stops — nobody is delivering a speech while the clock
 * is stopped — nor should the pause's own choice follow them back into the
 * speech when it resumes. That is the only boundary an override does not
 * cross, and it is why this is not simply "delete the staleness rule".
 *
 * Staleness is decided here, by comparison, rather than by clearing state in
 * the shell. That keeps this function pure, and it means a reload with no
 * override in memory derives the default with no special case.
 */

export interface PanelOverride {
  /** The scope the choice was made in — see `overrideScope`. */
  scope: 'paused' | 'running';
  transcript: boolean | null;
  notes: boolean | null;
}

export interface PanelState {
  transcript: boolean;
  notes: boolean;
}

/**
 * How far a manual choice reaches: until the clock stops, or until it starts
 * again.
 *
 * Coarser than the phase it replaced, which was `(segment id, status)` and
 * threw a speaker's choice away at every segment boundary. The only
 * distinction left is the one with a reason behind it.
 */
export function overrideScope(segmentStatus: string | null): 'paused' | 'running' {
  return segmentStatus === 'paused' ? 'paused' : 'running';
}

export interface CockpitFocusInput {
  segmentStatus: 'upcoming' | 'active' | 'completed' | 'paused' | null;
  override: PanelOverride | null;
}

const BOTH_OPEN: PanelState = { transcript: true, notes: true };

export function resolveCockpitPanels(input: CockpitFocusInput): PanelState {
  // An override from the other side of a pause is not an opinion about this
  // side of it.
  const override = input.override;
  if (!override || override.scope !== overrideScope(input.segmentStatus)) {
    return BOTH_OPEN;
  }

  return {
    transcript: override.transcript ?? BOTH_OPEN.transcript,
    notes: override.notes ?? BOTH_OPEN.notes,
  };
}
