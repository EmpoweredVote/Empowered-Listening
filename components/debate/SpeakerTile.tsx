'use client';

import { useRemoteParticipants, useLocalParticipant, VideoTrack, useTracks } from '@livekit/components-react';
import { Track } from 'livekit-client';
import type { Participant } from 'livekit-client';
import { TileControls } from './TileControls';
import { ModeratorMicToggle } from './ModeratorMicToggle';
import { MicIcon } from './MicIcon';
import { canOfferMicControl } from '@/lib/debate/moderator-mic';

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
  /**
   * Fill the box the parent gives, instead of deriving height from width.
   *
   * 🔴 The default (`aspect-video w-full`) makes the tile's height a function
   * of the stage's width, and nothing caps it. In the cockpit that put the
   * non-featured tiles below the fold during a cross-examination — the one
   * moment you most need to see the person questioning you. `CockpitStage`
   * passes `fill` and hands this a 16:9 box it has already fitted inside the
   * grid cell, so the name and `TileControls` sit on the picture rather than
   * under it. `object-contain` because a camera that is not 16:9 should
   * letterbox inside that box rather than be cropped by `object-cover`.
   */
  fill?: boolean;
  /**
   * The moderator's microphone control for THIS seat, while a segment is
   * paused. Passed only when the viewer holds the moderator seat; its absence
   * is how every other tile stays read-only.
   *
   * Resolves to a message to show, or null when the change went through.
   */
  onModeratorMicToggle?: (canPublish: boolean) => Promise<string | null>;
}

export function SpeakerTile({
  expectedIdentity,
  displayName,
  role,
  fill = false,
  onModeratorMicToggle,
}: SpeakerTileProps) {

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

  // Only while the clock is stopped, only on a debating seat, and only for
  // someone who is actually in the room — the rule, and why, are in
  // `lib/debate/moderator-mic.ts`. The route applies every condition again in
  // SQL; this decides whether a button exists, not whether it would work.
  const offerMicControl = canOfferMicControl({
    isModerator: !!onModeratorMicToggle,
    segmentStatus: activeSegment?.status,
    seatRole: role ?? 'panelist',
    participantPresent: !!participant,
  });

  return (
    <div
      className={`relative w-full overflow-hidden rounded-lg bg-slate-900 ${
        fill ? 'h-full min-h-0' : 'aspect-video'
      }`}
    >

      {videoRef ? (
        <VideoTrack
          trackRef={videoRef}
          className={`h-full w-full ${fill ? 'object-contain' : 'object-cover'}`}
        />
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
        ) : offerMicControl && onModeratorMicToggle ? (
          <ModeratorMicToggle
            displayName={displayName}
            // 🔴 What LiveKit ALLOWS, not whether a microphone is open.
            // `micOn` is the track's state and the person owns it — they may
            // be muted by choice with every permission they need. The control
            // grants and revokes permission, so it has to read permission, or
            // pressing it on someone who muted themselves would report a
            // change that never happened.
            canPublish={participant?.permissions?.canPublish ?? false}
            onToggle={onModeratorMicToggle}
          />
        ) : (
          <MicBadge on={micOn} />
        )}

      </div>
    </div>
  );
}

/**
 * The read-only microphone badge, for everyone else's tile.
 *
 * Same picture as the control on your own tile, so one fact reads the same
 * way across the grid -- it used to say "mic on" in words beside a tile that
 * said it with an icon, which is two presentations of one thing side by side.
 *
 * 🔴 It is deliberately NOT a button and must never look like one: no ring,
 * no hover, no cursor change, no caret. Those affordances are the only thing
 * separating this from the real control now that they share an icon, and a
 * status badge that reads as a control is how a moderator ran a whole debate
 * beside a mic toggle they never pressed (2026-12-01).
 */
function MicBadge({ on }: { on: boolean }) {
  const label = on ? 'microphone on' : 'microphone off';
  const colour = on ? 'bg-emerald-600' : 'bg-slate-700';
  return (
    <span
      className={`flex items-center rounded-full px-2 py-1.5 text-white ${colour}`}
      role="img"
      aria-label={label}
      data-mic-badge={on ? 'on' : 'off'}
    >
      <MicIcon live={on} className="h-3.5 w-3.5" />
    </span>
  );
}

