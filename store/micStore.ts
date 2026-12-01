import { create } from 'zustand';

/**
 * Whether this participant has muted themselves, and during which segment.
 *
 * Deliberately not persisted anywhere. Self-mute is within-segment working
 * state — the same reasoning as the rebuttal checkboxes (decision 05-05) —
 * and `nextSelfMuted` expires it at the segment boundary so a forgotten mute
 * cannot cost someone their own segment.
 */
interface MicState {
  selfMuted: boolean;
  /** The segment the mute was set during, or null when not muted. */
  mutedInSegmentId: string | null;
  setSelfMuted: (muted: boolean, activeSegmentId: string | undefined) => void;
}

export const useMicStore = create<MicState>(set => ({
  selfMuted: false,
  mutedInSegmentId: null,
  setSelfMuted: (muted, activeSegmentId) =>
    set({
      selfMuted: muted,
      mutedInSegmentId: muted ? (activeSegmentId ?? null) : null,
    }),
}));
