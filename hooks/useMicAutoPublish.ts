'use client';

import { useEffect } from 'react';
import { useLocalParticipant } from '@livekit/components-react';
import { useDebateStore } from '@/store/debateStore';
import { useMicStore } from '@/store/micStore';
import { LD_SEGMENTS } from '@/lib/debate/segments';
import { shouldPublishMic, nextSelfMuted } from '@/lib/debate/mic-rules';

/**
 * Enables/disables the local mic based on debate state in the Zustand store.
 *
 * Two triggers:
 *   1. Store change (active segment or speakers update) — primary path.
 *   2. LiveKit participantPermissionsChanged — handles the race where the store
 *      update arrives before canPublishSources is updated on the LiveKit server.
 *      When the permission change arrives, we re-evaluate and retry setMicrophoneEnabled.
 *
 * A speaker's own mute is folded into the same decision rather than writing to
 * the same switch from a second place — see `lib/debate/mic-rules.ts`.
 */
export function useMicAutoPublish(): void {
  const { localParticipant } = useLocalParticipant();
  const active = useDebateStore(s => s.getActiveSegment());
  const speakers = useDebateStore(s => s.speakers);

  useEffect(() => {
    if (!localParticipant) return;

    const check = () => {
      const localSpeaker = Object.values(speakers).find(
        s => s.livekit_identity === localParticipant.identity,
      );
      if (!localSpeaker || localSpeaker.role === 'moderator') return;

      // A self-mute expires at the segment boundary. Evaluated here, where the
      // active segment is already known, so a new segment starts you live.
      const mic = useMicStore.getState();
      const selfMuted = nextSelfMuted(
        { mutedInSegmentId: mic.mutedInSegmentId, selfMuted: mic.selfMuted },
        active?.id,
      );
      if (selfMuted !== mic.selfMuted) {
        mic.setSelfMuted(selfMuted, active?.id);
      }

      const meta = active ? LD_SEGMENTS.find(s => s.segmentType === active.segment_type) : null;
      const shouldHaveMic = shouldPublishMic({
        segmentStatus: active?.status,
        activeSpeakerRole: meta?.activeSpeakerRole,
        myRole: localSpeaker.role,
        selfMuted,
        // Read here, inside `check`, and never lifted into a React value: this
        // is the one input the SERVER changes, and `participantPermissionsChanged`
        // below is the event that brings us back to re-read it. It decides the
        // answer only while a segment is paused — see `shouldPublishMic`.
        canPublishGranted: localParticipant.permissions?.canPublish ?? false,
      });


      // Failures were silently dropped by `void`. A refused microphone is the
      // single most visible thing that can go wrong for a speaker, and it used
      // to leave no trace anywhere to find it by.
      if (shouldHaveMic && !localParticipant.isMicrophoneEnabled) {
        localParticipant.setMicrophoneEnabled(true).catch((err: unknown) => {
          console.error('[mic] enabling the microphone failed:', err);
        });
      } else if (!shouldHaveMic && localParticipant.isMicrophoneEnabled) {
        localParticipant.setMicrophoneEnabled(false).catch((err: unknown) => {
          console.error('[mic] disabling the microphone failed:', err);
        });
      }
    };

    check();
    const unsubscribeMic = useMicStore.subscribe(check);
    localParticipant.on('participantPermissionsChanged', check);
    return () => {
      unsubscribeMic();
      localParticipant.off('participantPermissionsChanged', check);
    };
  }, [localParticipant, active, speakers]);
}
