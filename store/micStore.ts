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
  /**
   * Why the microphone is not live when someone asked for it.
   *
   * 🔴 The moderator's toggle used to discard the promise from
   * `setMicrophoneEnabled` with `void`. Reported live on 2026-12-02 as "I am
   * muted whether I press mute or not": the browser was refusing the
   * microphone, nothing was logged, nothing was shown, and the button simply
   * appeared not to work.
   */
  deviceError: string | null;
  setDeviceError: (message: string | null) => void;
}

export const useMicStore = create<MicState>(set => ({
  selfMuted: false,
  mutedInSegmentId: null,
  setSelfMuted: (muted, activeSegmentId) =>
    set({
      selfMuted: muted,
      mutedInSegmentId: muted ? (activeSegmentId ?? null) : null,
    }),
  deviceError: null,
  setDeviceError: message => set({ deviceError: message }),
}));
