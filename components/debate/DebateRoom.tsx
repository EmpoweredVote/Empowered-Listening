'use client';

import { useMemo } from 'react';
import { LiveKitRoom, RoomAudioRenderer } from '@livekit/components-react';
import type { RoomOptions } from 'livekit-client';
import '@livekit/components-styles';
import { readDevicePreference } from '@/lib/debate/device-preference';
import type { DebateSpeakerInfo } from './speaker-info';
import { WaitingRoom } from './WaitingRoom';
import { CockpitShell } from './cockpit/CockpitShell';
import { CockpitStage, type StageSeat } from './cockpit/CockpitStage';
import { EndDebateControl } from './cockpit/EndDebateControl';
import { TranscriptPanel } from '@/components/transcript/TranscriptPanel';
import { NotesPanel } from '@/components/notes/NotesPanel';
import { useDebateSync } from '@/hooks/useDebateSync';
import { useMicAutoPublish } from '@/hooks/useMicAutoPublish';
import { useUserRole } from '@/hooks/useUserRole';
import { useDebateStore } from '@/store/debateStore';
import { authFetch } from '@/lib/auth/client-session';
import { advanceSlot } from '@/lib/debate/advance-slot';

import { resolveParticipantRole } from '@/lib/debate/user-role';
import { redundantChairSeatIds } from '@/lib/debate/seat-presentation';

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
 * One page per seat: the LiveKit tiles, the live transcript, and the notes
 * panel — the same three zones for everybody, moderator included. Until this
 * landed a speaker ran a debate out of two tabs, the second of which they had
 * to remember to mute because it played the broadcast back into their own
 * microphone.
 *
 * What varies by role is not a zone but which controls appear in the chrome:
 * the header's advance slot (`advanceSlot` decides), its prep buttons, and
 * the footer's End debate. All three key on the strict seat match.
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
  const { userId, userRole, moderatorSide, token } = useUserRole();

  const debateStatus = useDebateStore(s => s.debate?.status ?? 'scheduled');
  // Before the snapshot lands there is no debate row, and the safe reading is
  // the one that offers nothing: a prep control rendered on a debate that
  // turns out not to run prep would be refused by `listening.start_prep`
  // anyway, and offering it is worse than waiting a beat for the truth.
  const betweenSegments = useDebateStore(s => s.debate?.between_segments ?? 'moderator');
  const storeSpeakers = useDebateStore(s => s.speakers);
  const storeSegments = useDebateStore(s => s.segments);
  const activeSegment = useDebateStore(s => s.getActiveSegment());

  // The seat is the one the join link claimed, not "a seat this account holds":
  // one account can hold two seats in a debate, and the floor belongs to a seat.
  const mySeat = speakers.find(s => s.id === speakerId) ?? null;
  // An unknown seat never holds the floor, and 'moderator' is the role for
  // which nothing ever recedes — the safe default when the seat cannot be read.
  const viewerRole: 'affirmative' | 'negative' | 'moderator' = mySeat?.role ?? 'moderator';
  // The moderator's *controls*, though, are not given away on a fallback. An
  // unreadable seat gets nothing it cannot use: no Start, no Repeat, no prep
  // buttons and no End debate. 🔴 Both `advanceSlot` and `EndDebateControl`
  // key on this and never on `viewerRole`.
  //
  // 🔴 **Not `mySeat.role`.** Authority belongs to *holding* the moderator
  // seat, not to having joined on it. A chair who is also debating joins on
  // their speaking link — they must, because the transcript attributes every
  // line by the publishing identity — and keying this on the joined seat lost
  // them Start, Repeat, Pause and End debate: the entire rail, in the one
  // sitting where they are the only person who has it.
  //
  // The floor still belongs to the seat above; only the authority is the
  // account's. This also closes a gap between code and comment that predates
  // two-person debates: `advance-slot.ts` has always documented `isModerator`
  // as "holds the moderator SEAT" — the account-level reading — and the two
  // agreed only while nobody held both.
  // 🔴 The account's seats come from the STORE, not from the `speakers` prop:
  // `DebateSpeakerInfo` carries no `user_id` on purpose, and its own comment
  // says where to go for one. `resolveParticipantRole` is reused rather than
  // restated so the precedence among several seats stays in one place.
  //
  // The seat reading is kept as the first half of the OR so an ordinary chair
  // has the rail from the first paint, before the snapshot lands. Once it
  // does, the two agree.
  const isModerator =
    mySeat?.role === 'moderator' ||
    resolveParticipantRole(Object.values(storeSpeakers), userId) === 'moderator';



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

  // A chair who debates holds two seats and joins on the speaking one, so the
  // moderator seat's identity is never claimed: it showed as a permanent
  // `Waiting...` row and a permanent dead tile (#214).
  //
  // 🔴 Presentation only, and from the STORE, which is the only place a seat
  // carries a `user_id` — `DebateSpeakerInfo` deliberately does not, and the
  // decision cannot be made without one. Before the snapshot lands the store
  // is empty, so nothing is hidden and the room shows every seat, which is
  // the safe direction to be wrong in.
  const hiddenSeatIds = redundantChairSeatIds(Object.values(storeSpeakers));
  const visibleSeats = speakers.filter(s => !hiddenSeatIds.has(s.id));

  const stageSeats: StageSeat[] = visibleSeats.map(s => ({
    id: s.id,
    role: s.role,
    livekitIdentity: s.livekitIdentity,
    displayName: s.displayName,
  }));

  // What the rail's advance control offers — Start, End, Take prep, I'm ready
  // or nothing, plus Repeat, Give prep and Pause for the moderator.
  //
  // 🔴 Decided here rather than in the shell because it needs `userId`, and
  // this is the component that has one. The shell reads the store but holds no
  // identity, and handing it one to serve a single prop would make a second
  // source of truth about who the viewer is — the bug `speakerId` already
  // exists to prevent.
  //
  // `advanceSlot` calls `canEndSegment` itself; the seat match inside it is on
  // `debate_speakers.id`, which is what `speaker_id` points at — matching on
  // `user_id` alone would authorise the wrong seat where one account holds
  // two. The route and `listening.end_segment` apply the rule again; this one
  // only decides whether to render the control.
  const slot = advanceSlot({
    debateStatus,
    betweenSegments,
    segments: Object.values(storeSegments),
    speakers: Object.values(storeSpeakers),
    userId,
    viewerRole,
    isModerator,
    mySpeakerId: mySeat?.id ?? null,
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

  /**
   * The moderator turning one debater's microphone on or off while the clock
   * is stopped.
   *
   * Nothing is stored here and nothing is assumed: LiveKit broadcasts the new
   * permission and the tile reads it back from the room, so a refusal leaves
   * the button showing what is true rather than what was asked for.
   */
  const setSeatMic = async (seatId: string, canPublish: boolean): Promise<string | null> => {
    try {
      const res = await authFetch(`/api/debates/${debateId}/mic`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speakerId: seatId, canPublish }),
      });
      if (res.ok) return null;
      // 409 is every way of being refused, answered with one message on
      // purpose — including the one that will actually happen: the debate was
      // resumed from another tab while this button was on screen.
      if (res.status === 409) return 'That microphone can only be changed while a segment is paused.';
      if (res.status === 401) return 'Your sign-in has expired. Reload the page.';
      return 'That microphone could not be changed. Try again in a moment.';
    } catch {
      return 'That microphone could not be changed. Check your connection.';
    }
  };


  return (
    <CockpitShell
      debateId={debateId}
      viewerRole={viewerRole}
      mySpeakerId={mySeat?.id ?? null}
      topic={topic}
      slot={slot}
      stage={
        // No scroller here: the focusable zone in `CockpitShell` is the
        // scrolling element, so that `V` lands somewhere the arrow keys work.
        <div
          className="grid h-full min-h-0 gap-2 p-2"
          // The waiting room takes what it needs; the tiles take the rest and
          // no more, so the stage's height cap still holds (see `CockpitStage`).
          style={{ gridTemplateRows: beforeKickoff ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)' }}
        >
          {beforeKickoff && <WaitingRoom speakers={visibleSeats} />}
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
              // Only the moderator is handed one, and the tile offers it only
              // while a segment is paused. The route checks all of it again in
              // SQL — this pool bypasses RLS, so a gate that lives in a
              // component is not a gate.
              onModeratorMicToggle={isModerator ? setSeatMic : undefined}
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
          moderatorSide={moderatorSide}
          token={token}
        />
      }
      // Notes for every seat. The moderator's zone was a tabbed panel with
      // the run of show behind one tab and notes behind the other, so `N` and
      // the zone's label meant one thing for a debater and another for the
      // moderator. The controls moved to the header and this footer, beside
      // the clocks and the pools they move.
      aside={<NotesPanel debateId={debateId} />}
      controls={<EndDebateControl debateId={debateId} isModerator={isModerator} />}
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
