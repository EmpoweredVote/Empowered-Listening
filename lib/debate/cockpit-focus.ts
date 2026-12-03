/**
 * Which panels the speaker cockpit shows open, given who holds the floor.
 *
 * The cockpit is one page: video tiles, a live transcript, and the speaker's
 * notes and rebuttal checklist. While the viewer holds the floor the panels
 * step back so the speech is what is in front of them; while the other side
 * speaks they come forward so the viewer can write. This module decides only
 * the default. The shell that renders it owns the override state.
 *
 * Cross-examination is its own case, not "the viewer holds the floor". Both
 * sides answer during CX, so the speaker is answering, not writing: the
 * transcript stays open and the notes collapse, whichever side the viewer is on.
 *
 * A stopped clock (`segmentStatus === 'paused'` — the moderator pressed Pause)
 * opens both panels whatever the segment type, because nobody is delivering a
 * speech while it is stopped. Prep needs no rule of its own: it runs between
 * segments, with no segment active at all, which is already both-open.
 *
 * ## Overrides and staleness
 *
 * A speaker may fold or open a panel by hand. That choice is only an opinion
 * about the phase it was made in, so the override carries a `phaseKey`: the
 * active segment id and its status together. The override applies only while
 * that key still matches the current phase.
 *
 * 🔴 A pause counts as a change of phase even though the segment id does not
 * move. Someone who collapsed their notes to concentrate should get them back
 * when the room stops, so an override made while speaking must not survive
 * into the pause — nor the pause's back into the speech when it resumes.
 *
 * Staleness is decided here, by comparison, rather than by clearing state in
 * the shell. That keeps this function pure, and it means a reload with no
 * override in memory derives the default with no special case.
 */

import { LD_SEGMENTS, type LDSegmentType } from './segments';

export interface PanelOverride {
  phaseKey: string;
  transcript: boolean | null;
  notes: boolean | null;
}

export interface PanelState {
  transcript: boolean;
  notes: boolean;
}

/**
 * Identifies one phase of the debate: the segment and its status. Encoded as
 * JSON so a null id, a null status and an id that happens to look like one
 * cannot collide.
 */
export function phaseKey(segmentId: string | null, segmentStatus: string | null): string {
  return JSON.stringify([segmentId, segmentStatus]);
}

export interface CockpitFocusInput {
  viewerRole: 'affirmative' | 'negative' | 'moderator';
  segmentType: LDSegmentType | null;
  segmentStatus: 'upcoming' | 'active' | 'completed' | 'paused' | null;
  activeSegmentId: string | null;
  override: PanelOverride | null;
}

const BOTH_OPEN: PanelState = { transcript: true, notes: true };
const BOTH_FOLDED: PanelState = { transcript: false, notes: false };
const TRANSCRIPT_ONLY: PanelState = { transcript: true, notes: false };

/**
 * The panels the viewer should see before any manual choice is applied.
 *
 * Only an `active` segment is a speaking phase. Anything else (no segment,
 * a pause, or a segment that is upcoming or completed) leaves the panels open.
 */
function defaultPanels(input: CockpitFocusInput): PanelState {
  // A moderator never holds the floor, so nothing should ever recede.
  if (input.viewerRole === 'moderator') return BOTH_OPEN;
  if (input.segmentStatus !== 'active' || input.segmentType === null) return BOTH_OPEN;

  // Read the schedule from the canonical table; never hard-code which side speaks.
  const segment = LD_SEGMENTS.find((s) => s.segmentType === input.segmentType);
  if (!segment) return BOTH_OPEN;

  if (segment.activeSpeakerRole === 'both') return TRANSCRIPT_ONLY;
  if (segment.activeSpeakerRole === input.viewerRole) return BOTH_FOLDED;
  return BOTH_OPEN;
}

export function resolveCockpitPanels(input: CockpitFocusInput): PanelState {
  const defaults = defaultPanels(input);

  // An override from another phase is not an opinion about this one.
  const override = input.override;
  if (!override || override.phaseKey !== phaseKey(input.activeSegmentId, input.segmentStatus)) {
    return defaults;
  }

  return {
    transcript: override.transcript ?? defaults.transcript,
    notes: override.notes ?? defaults.notes,
  };
}
