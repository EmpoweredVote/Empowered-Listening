'use client';

import { useMemo, useState } from 'react';
import { LiveKitRoom, RoomAudioRenderer } from '@livekit/components-react';
import type { RoomOptions } from 'livekit-client';
import '@livekit/components-styles';
import { readDevicePreference } from '@/lib/debate/device-preference';
import type { DebateSpeakerInfo } from './speaker-info';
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
  /**
   * The `debate_speakers` row this person joined as — the seat, not the user.
   *
   * 🔴 This is also the only thing that says whether the viewer is the
   * moderator. There used to be an `isModerator` prop beside it, set by which
   * join page rendered the room, and the two could disagree: opening
   * `/join/speaker/<id>?s=<the moderator's seat>` gave a viewer whose panels
   * never receded (correct) but whose third zone was a notes panel with no run
   * of show (wrong). One fact, one source.
   */
  speakerId: string;
  topic: string | null;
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
}: {
  debateId: string;
  speakers: DebateSpeakerInfo[];
  speakerId: string;
  topic: string | null;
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
  // The *run of show*, though, is not given away on a fallback: an unreadable
  // seat gets the notes panel it can use rather than controls it cannot.
  const isModerator = mySeat?.role === 'moderator';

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

  // Before the first segment the stage carries the waiting room *above* the
  // tiles, for every seat — a speaker needs to know the other side has arrived
  // as much as the moderator does. A debate with no store row yet reads
  // 'scheduled', so this is also what shows before the snapshot lands.
  //
  // 🔴 **The tiles render before kickoff too, and that is not cosmetic.**
  // `TileControls` — the mute button, the camera toggle, the device pickers and
  // the "your browser refused the microphone" message — lives on the viewer's
  // own tile and is the only such control in the app. The waiting room briefly
  // replaced the stage outright, which meant nobody could see themselves, mute
  // themselves, pick a camera or find out that a device had failed until the
  // moderator pressed Start. That is the first ten minutes of every sitting,
  // and exactly the window in which a device problem is worth finding. If the
  // waiting room ever moves back into the stage's place, the mic and camera
  // have to move with it.
  //
  // A *completed* debate keeps its tiles: the page stays useful afterwards
  // rather than collapsing, and the control bar's End is already gone because
  // `canEndSegment` requires an active segment. A *cancelled* one says so —
  // `abandon-watch` can cancel a debate mid-sitting, and "Waiting for
  // participants" is the wrong thing to tell a room it has just emptied.
  const beforeKickoff = debateStatus === 'scheduled';
  const cancelled = debateStatus === 'cancelled';

  return (
    <CockpitShell
      debateId={debateId}
      viewerRole={viewerRole}
      isModerator={isModerator}
      mySpeakerId={mySeat?.id ?? null}
      topic={topic}
      asideLabel={isModerator ? 'Run of show' : 'Notes'}
      stage={
        // No scroller here: the focusable zone in `CockpitShell` is the
        // scrolling element, so that `V` lands somewhere the arrow keys work.
        <div
          className="grid h-full min-h-0 gap-2 p-2"
          // The waiting room takes what it needs; the tiles take the rest and
          // no more, so the stage's height cap still holds (see `CockpitStage`).
          style={{ gridTemplateRows: beforeKickoff ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)' }}
        >
          {beforeKickoff && <WaitingRoom speakers={speakers} />}
          {cancelled ? (
            <section className="mx-auto w-full max-w-md self-start rounded-lg border border-slate-700 bg-slate-900 p-4 text-slate-200">
              <h2 className="text-sm font-semibold text-slate-100">This debate was cancelled</h2>
              <p className="mt-1 text-sm text-slate-400">
                Nothing more will be recorded. The transcript and any notes you took are still
                here.
              </p>
            </section>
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
          // 🔴 The *take*, which is not the same thing as the segment.
          // `listening.repeat_segment` rewrites `status`, `end_time` and
          // `actual_start` on the row it already has — the id does not move —
          // so a control that remembers a press by segment id stays spent
          // through the retake, which is exactly the person who needs it.
          //
          // `actual_start` is the take: `start_segment` and `repeat_segment`
          // are the only two things that write it, both as `NOW()` in the same
          // statement that sets `status = 'active'`, so it is never null on an
          // active segment and changes on every transition into one and at no
          // other time — prep does not touch it. The client sees the new value
          // because `useDebateSync` reloads the whole snapshot rather than
          // patching a cached row.
          takeKey={
            activeSegment ? `${activeSegment.id}#${activeSegment.actual_start ?? 'unstarted'}` : null
          }
          canEnd={canEnd}
          viewerRole={viewerRole}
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
      // 🔴 Inline, not `h-screen`. `useLiveKitRoom` puts `lk-room-container`
      // on this same element, and `@livekit/components-styles` — imported at
      // the top of this file — defines `.lk-room-container { height: 100% }`.
      // One class each, so source order decides, and Next serves the LiveKit
      // sheet after the Tailwind one: `h-screen` loses. `height: 100%` against
      // a `<body>` with no height is `auto`, so the room grows with the
      // transcript, every `h-full` beneath it collapses, and the footer that
      // holds "I'm finished" ends up thousands of pixels down the page. That
      // is what happened in the 2026-12-02 sitting. An inline style is the
      // only declaration no stylesheet can reach.
      style={{ height: '100dvh' }}
      className="bg-slate-950"
    >
      <RoomAudioRenderer />
      <InnerRoom debateId={debateId} speakers={speakers} speakerId={speakerId} topic={topic} />
    </LiveKitRoom>
  );
}
