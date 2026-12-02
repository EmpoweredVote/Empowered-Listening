'use client';

import { useRemoteParticipants, useLocalParticipant, VideoTrack, useTracks } from '@livekit/components-react';
import { Track } from 'livekit-client';
import type { Participant } from 'livekit-client';
import { TileControls } from './TileControls';
import { useMicStore } from '@/store/micStore';
import { useDebateStore } from '@/store/debateStore';
import { shouldPublishMic, isSilentOnOwnSegment, mediaStartFailureMessage } from '@/lib/debate/mic-rules';
import { LD_SEGMENTS } from '@/lib/debate/segments';

interface SpeakerTileProps {
  expectedIdentity: string;
  displayName: string;
  /**
   * Which seat this tile is. Your own tile gets real controls; everyone
   * else's keeps the read-only status pills.
   *
   * A speaker's mic is on the segment schedule, so their mute is not a second
   * write to the same switch — it is an input to `shouldPublishMic`, which
   * `useMicAutoPublish` already consults. See `lib/debate/mic-rules.ts`.
   */
  role?: 'affirmative' | 'negative' | 'moderator' | 'panelist';
}

export function SpeakerTile({ expectedIdentity, displayName, role }: SpeakerTileProps) {
  const remoteParticipants = useRemoteParticipants();
  const { localParticipant } = useLocalParticipant();

  const isLocal = localParticipant?.identity === expectedIdentity;

  const participant: Participant | undefined = isLocal
    ? localParticipant
    : remoteParticipants.find(p => p.identity === expectedIdentity);

  const videoTracks = useTracks([Track.Source.Camera]).filter(
    t => t.participant.identity === expectedIdentity,
  );
  const videoRef = videoTracks[0];
  const micOn = participant?.isMicrophoneEnabled ?? false;
  const cameraOn = participant?.isCameraEnabled ?? false;

  // Your own tile gets the control menu; every other tile stays read-only.
  const ownTile = isLocal && !!localParticipant && !!role;

  const selfMuted = useMicStore(s => s.selfMuted);
  const setSelfMuted = useMicStore(s => s.setSelfMuted);
  const setDeviceError = useMicStore(s => s.setDeviceError);
  const deviceError = useMicStore(s => s.deviceError);
  const activeSegment = useDebateStore(s => s.getActiveSegment());

  // Would the schedule give this seat the floor if they had not muted
  // themselves? That is the one state where being muted costs them the floor,
  // and the only one worth shouting about.
  const segmentMeta = activeSegment
    ? LD_SEGMENTS.find(s => s.segmentType === activeSegment.segment_type)
    : null;
  const scheduleWantsMe =
    !!role &&
    shouldPublishMic({
      segmentStatus: activeSegment?.status,
      activeSpeakerRole: segmentMeta?.activeSpeakerRole,
      myRole: role,
      selfMuted: false,
    });

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-slate-900">
      {videoRef ? (
        <VideoTrack trackRef={videoRef} className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-slate-400">
          {participant ? 'Camera off' : 'Waiting...'}
        </div>
      )}

      <div className="absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 text-sm text-white">
        {displayName}
      </div>

      <div className="absolute bottom-2 right-2 flex items-center gap-1">
        {ownTile ? (
          <TileControls
            role={role}
            // 🔴 The real publish state, for every role — never the intent.
            // Reporting `selfMuted` showed a confident green "Mic on" when
            // the mic had failed to publish, which is the one failure this
            // whole feature exists to make visible.
            isMuted={!micOn}
            // The moderator's mic is manual, so for them intent and reality
            // are the same thing. A speaker's differ whenever the schedule,
            // rather than the person, is why the mic is off.
            selfMuted={role === 'moderator' ? !micOn : selfMuted}
            onToggleMute={() => {
              if (role === 'moderator') {
                // The moderator's mic is manual and off the schedule, so it is
                // toggled directly — nothing else is writing to it.
                //
                // 🔴 The rejection is not discarded. `void` here meant a
                // browser refusing the microphone produced no log, no message
                // and no change — a button that looked broken. Reported live
                // on 2026-12-02.
                setDeviceError(null);
                localParticipant.setMicrophoneEnabled(!micOn).catch((err: unknown) => {
                  console.error('[mic] the moderator microphone could not be started:', err);
                  setDeviceError(mediaStartFailureMessage('microphone', err));
                });
              } else {
                // A speaker's is the schedule's decision; this only records
                // the intent that useMicAutoPublish reads.
                setSelfMuted(!selfMuted, activeSegment?.id);
              }
            }}
            cameraOn={cameraOn}
            onToggleCamera={() => {
              // 🔴 Not `void`. The same discarded rejection as the mic: this
              // is the control someone reaches for when their child walks in
              // behind them, and it failing in silence is the worst moment
              // available for that. Reported live on 2026-12-02 as a camera
              // that would not switch off.
              setDeviceError(null);
              localParticipant.setCameraEnabled(!cameraOn).catch((err: unknown) => {
                console.error('[camera] the camera could not be switched:', err);
                setDeviceError(mediaStartFailureMessage('camera', err));
              });
            }}
            // Silent while the floor is yours, whatever the cause — muted on
            // purpose, permission revoked, or a device that went away and
            // left `setMicrophoneEnabled` rejecting into the console.
            mutedOnOwnSegment={isSilentOnOwnSegment({ scheduleWantsMe, micLive: micOn })}
            // A refused microphone, in words. Shown wherever it happened —
            // not only during your own segment, because a moderator who
            // cannot unmute needs to know immediately, not at the buzzer.
            errorMessage={deviceError}
          />
        ) : (
          <Pill on={micOn} onLabel="mic on" offLabel="mic off" />
        )}
      </div>
    </div>
  );
}

/**
 * The read-only status pill, for everyone else's tile.
 *
 * It used to double as the moderator's own mic button, keeping the same shape
 * either way so the row would not jump when it became interactive. That cost a
 * whole debate's moderator transcript on 2026-12-01: the control read as a
 * label and was never pressed. Your own tile renders TileControls instead,
 * which looks like what it is.
 */
function Pill({ on, onLabel, offLabel }: { on: boolean; onLabel: string; offLabel: string }) {
  const label = on ? onLabel : offLabel;
  const colour = on ? 'bg-emerald-600' : 'bg-slate-700';
  return (
    <span
      className={`rounded-full px-2 py-1 text-xs text-white ${colour}`}
      aria-label={label}
    >
      {label}
    </span>
  );
}

