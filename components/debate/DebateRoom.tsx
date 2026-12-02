'use client';

import { useMemo, useState } from 'react';
import { LiveKitRoom, RoomAudioRenderer } from '@livekit/components-react';
import type { RoomOptions } from 'livekit-client';
import '@livekit/components-styles';
import { readDevicePreference } from '@/lib/debate/device-preference';
import type { DebateSpeakerInfo } from './ParticipantGrid';
import { WaitingRoom } from './WaitingRoom';
import { CockpitShell } from './cockpit/CockpitShell';
import { CockpitStage, type StageSeat } from './cockpit/CockpitStage';
import { CockpitControls } from './cockpit/CockpitControls';
import { RunOfShowZone } from './cockpit/RunOfShow';
import { TranscriptPanel } from '@/components/transcript/TranscriptPanel';
import { NotesPanel } from '@/components/notes/NotesPanel';
import { useDebateSync } from '@/hooks/useDebateSync';
import { useMicAutoPublish } from '@/hooks/useMicAutoPublish';
import { useUserRole } from '@/hooks/useUserRole';
import { useDebateStore } from '@/store/debateStore';
import { canEndSegment } from '@/lib/debate/end-segment-authz';
import { LD_SEGMENTS } from '@/lib/debate/segments';

interface DebateRoomProps {
  debateId: string;
  token: string;
  serverUrl: string;
  speakers: DebateSpeakerInfo[];
  /** The `debate_speakers` row this person joined as — the seat, not the user. */
  speakerId: string;
  topic: string | null;
  /** true => this tab is the moderator's; the third zone is the run of show. */
  isModerator?: boolean;
}

/** segment_type → who holds the floor, read from the canonical table. */
const SEGMENT_FLOOR = new Map(LD_SEGMENTS.map(s => [s.segmentType, s.activeSpeakerRole]));

/** segment_type → display name, for the transcript's segment dividers. */
const SEGMENT_DISPLAY_NAME = Object.fromEntries(
  LD_SEGMENTS.map(s => [s.segmentType, s.displayName]),
);

/**
 * The speaker cockpit, mounted.
 *
 * One page per seat: the LiveKit tiles, the live transcript, and — by role —
 * the speaker's notes and rebuttal checklist or the moderator's run of show.
 * Until this landed a speaker ran a debate out of two tabs, the second of
 * which they had to remember to mute because it played the broadcast back into
 * their own microphone.
 *
 * 🔴 **There is no HLS player here and there must never be one.** The echo
 * loop that muting the second tab used to prevent comes straight back the
 * moment one appears, inside a single tab, with nothing left to mute. The
 * video on this page is LiveKit and only LiveKit. `/debates/[debateId]` keeps
 * the HLS player, and keeps it alone, which is also what lets the observer
 * delay (#151) land there without touching a speaker surface.
 *
 * Everything this component does is wiring. The decisions live in pure
 * functions the shell and the stage call: `resolveCockpitPanels`,
 * `stageLayout`, `segmentTimerState`, `bonusPools`, `segmentRailItems`,
 * `canEndSegment`.
 */
function InnerRoom({
  debateId,
  speakers,
  speakerId,
  topic,
  isModerator,
}: {
  debateId: string;
  speakers: DebateSpeakerInfo[];
  speakerId: string;
  topic: string | null;
  isModerator: boolean;
}) {
  useMicAutoPublish();

  // 🔴 `userIdFromToken` under the hood — `external_id` first, then `sub`.
  // Reading the raw `sub` off a WorkOS token matches no `debate_speakers.user_id`
  // and would silently classify a speaker as an observer: no checklist, no End
  // control, and no error anywhere saying why.
  const { userId, userRole, token } = useUserRole();

  const debateStatus = useDebateStore(s => s.debate?.status ?? 'scheduled');
  const storeSpeakers = useDebateStore(s => s.speakers);
  const storeSegments = useDebateStore(s => s.segments);
  const activeSegment = useDebateStore(s => s.getActiveSegment());

  // Which tab of the moderator's third zone is showing. Held here rather than
  // inside the zone so that a fold and unfold does not reset it.
  const [runOfShowTab, setRunOfShowTab] = useState<'controls' | 'notes'>('controls');

  // The seat is the one the join link claimed, not "a seat this account holds":
  // one account can hold two seats in a debate, and the floor belongs to a seat.
  const mySeat = speakers.find(s => s.id === speakerId) ?? null;
  // An unknown seat never holds the floor, and 'moderator' is the role for
  // which nothing ever recedes — the safe default when the seat cannot be read.
  const viewerRole: 'affirmative' | 'negative' | 'moderator' = mySeat?.role ?? 'moderator';

  // Only a running segment has a floor. Prep (`paused`) hands it to nobody:
  // the speaker is building their case, not delivering it, so no tile is
  // featured and the stage does not widen.
  const floorRole =
    activeSegment?.status === 'active'
      ? SEGMENT_FLOOR.get(activeSegment.segment_type) ?? null
      : null;
  // 'both' is cross-examination, which is answering rather than speaking, so it
  // deliberately does not widen the stage. An exact match is the whole rule.
  const wide = floorRole !== null && floorRole === viewerRole;

  const stageSeats: StageSeat[] = speakers.map(s => ({
    id: s.id,
    role: s.role,
    livekitIdentity: s.livekitIdentity,
    displayName: s.displayName,
  }));

  // 🔴 The seat match is on `debate_speakers.id`, which is what `speaker_id`
  // points at. Matching on `user_id` alone would authorise the wrong seat where
  // one account holds two. The route and `listening.end_segment` apply the same
  // rule again; this one only decides whether to render the control.
  const canEnd = canEndSegment({
    segment: activeSegment,
    speakers: Object.values(storeSpeakers),
    userId,
  });

  const speakersMap = Object.fromEntries(
    Object.values(storeSpeakers).map(s => [
      s.id,
      { displayName: s.display_name, role: s.role as 'affirmative' | 'negative' | 'moderator' },
    ]),
  );

  const segmentsArray = Object.values(storeSegments)
    .sort((a, b) => a.sequence_order - b.sequence_order)
    .map(s => ({
      id: s.id,
      name: SEGMENT_DISPLAY_NAME[s.segment_type] ?? s.segment_type,
      actual_start: s.actual_start,
      allocated_seconds: s.allocated_seconds,
    }));

  // Before the first segment the stage holds the waiting room instead of the
  // tiles, for every seat — a speaker needs to know the other side has arrived
  // as much as the moderator does. A *completed* debate keeps its tiles: the
  // page stays useful afterwards rather than collapsing, and the control bar's
  // End is already gone because `canEndSegment` requires an active segment.
  const beforeKickoff = debateStatus !== 'live' && debateStatus !== 'completed';

  return (
    <CockpitShell
      viewerRole={viewerRole}
      mySpeakerId={mySeat?.id ?? null}
      topic={topic}
      asideLabel={isModerator ? 'Run of show' : 'Notes'}
      stage={
        <div className="h-full overflow-y-auto p-2">
          {beforeKickoff ? (
            <WaitingRoom speakers={speakers} />
          ) : (
            <CockpitStage
              seats={stageSeats}
              mySeatId={mySeat?.id ?? null}
              floorRole={floorRole}
              wide={wide}
            />
          )}
        </div>
      }
      transcript={
        <TranscriptPanel
          debateId={debateId}
          speakers={speakersMap}
          segments={segmentsArray}
          userRole={userRole}
          token={token}
        />
      }
      aside={
        isModerator ? (
          <RunOfShowZone debateId={debateId} tab={runOfShowTab} onTabChange={setRunOfShowTab} />
        ) : (
          <NotesPanel debateId={debateId} />
        )
      }
      controls={
        <CockpitControls
          debateId={debateId}
          segmentId={activeSegment?.id ?? null}
          canEnd={canEnd}
        />
      }
    />
  );
}

export function DebateRoom({
  debateId,
  token,
  serverUrl,
  speakers,
  speakerId,
  topic,
  isModerator = false,
}: DebateRoomProps) {
  useDebateSync(debateId);

  // The devices this person chose last time, applied as capture defaults
  // rather than switched after connecting.
  //
  // 🔴 `connect video` acquires the camera as the room connects, so a
  // post-connect switch shows the wrong camera for the first seconds and then
  // visibly jumps. Read once, on mount: a change made later goes through
  // `switchActiveDevice` in useDevicePreference, not through a reconnect.
  const options = useMemo<RoomOptions>(() => {
    const { audioDeviceId, videoDeviceId } = readDevicePreference();
    return {
      ...(audioDeviceId ? { audioCaptureDefaults: { deviceId: audioDeviceId } } : {}),
      ...(videoDeviceId ? { videoCaptureDefaults: { deviceId: videoDeviceId } } : {}),
    };
  }, []);

  return (
    <LiveKitRoom
      token={token}
      serverUrl={serverUrl}
      connect
      video
      options={options}
      data-lk-theme="default"
      className="h-screen bg-slate-950"
    >
      <RoomAudioRenderer />
      <InnerRoom
        debateId={debateId}
        speakers={speakers}
        speakerId={speakerId}
        topic={topic}
        isModerator={isModerator}
      />
    </LiveKitRoom>
  );
}
