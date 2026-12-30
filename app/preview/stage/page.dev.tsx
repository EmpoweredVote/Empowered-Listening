'use client';

// ⚠ LOCAL DEVELOPMENT ONLY. The `.dev.tsx` extension makes this a page only
// under `next dev` (`pageExtensions` in next.config.ts); a production build has
// no /preview routes.
//
// The cockpit stage, in the real shell, so the layout rules of #216 can be
// measured on the shipped component rather than on a reproduction of it.
// `scripts/measure/stage-cq.html` is a hand-written copy of the shell's nesting
// and is what the design document's numbers were taken from; it cannot tell
// anyone that the component and the stylesheet actually landed. This page can:
// it renders the real `CockpitShell` with the real `CockpitStage` inside it,
// and `scripts/measure/stage-live.mjs` drives it.
//
// Everything here is sample data from `mocks/preview-debate.ts` — three seats
// carrying role labels rather than names — with four toggles over it:
//
//   seats    3 | 2        three seats, or the #214 shape: a chair who debates,
//                         whose moderator seat `redundantChairSeatIds` hides
//   status   live | scheduled | completed   `listening.debates.status`, which
//                         is the whole of the stage's `live` prop
//   segment  speech | CX | gap   which segment is running, or none
//   clock    running | paused     `status = 'paused'` on the running segment
//
// Each is reflected on the page root as `data-preview-<name>`, and each button
// carries `data-preview-set="<name>:<value>"`, which is how the measurement
// script drives the page without knowing what the controls look like.
//
// 🔴 No LiveKit connection: `connect` is false and the token is empty, so every
// `SpeakerTile` reads "Waiting...". That is what a harness can show, and it is
// why two of the design's checks — whether a face is large enough to read and
// whether the mute button is large enough to press — stay outstanding after the
// measured pass. See the design's Verification section.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { LiveKitRoom } from '@livekit/components-react';
import { CockpitShell } from '@/components/debate/cockpit/CockpitShell';
import { CockpitStage, type StageSeat } from '@/components/debate/cockpit/CockpitStage';
import { advanceSlot } from '@/lib/debate/advance-slot';
import { floorRoleNow } from '@/lib/debate/floor-role';
import { redundantChairSeatIds } from '@/lib/debate/seat-presentation';
import { useDebateStore, type DebateSegmentRow, type DebateSpeakerRow } from '@/store/debateStore';
import { buildPreviewSnapshot, PREVIEW_DEBATE_ID, PREVIEW_TOPIC } from '@/mocks/preview-debate';

type SeatCount = '3' | '2';
type DebateStatus = 'live' | 'scheduled' | 'completed';
type Phase = 'speech' | 'cx' | 'gap';
type Clock = 'running' | 'paused';

interface Toggles {
  seats: SeatCount;
  status: DebateStatus;
  segment: Phase;
  clock: Clock;
}

const DEFAULT_TOGGLES: Toggles = { seats: '3', status: 'live', segment: 'speech', clock: 'running' };

/**
 * The accounts behind the seats. The viewer is the affirmative, so the stage
 * must feature the negative — a featured seat equal to `mySeatId` is a failure
 * the measurement script raises on.
 *
 * In the two-seat shape the viewer's account also holds the moderator seat,
 * which is exactly what #214 hides from the stage. The moderator seat is still
 * in the store, as it is in a real debate; only the stage drops it.
 */
const VIEWER_USER = 'preview-user-viewer';
const OTHER_USERS: Record<string, string> = {
  negative: 'preview-user-negative',
  moderator: 'preview-user-moderator',
};

interface HarnessSnapshot {
  debate: ReturnType<typeof buildPreviewSnapshot>['debate'];
  segments: DebateSegmentRow[];
  speakers: DebateSpeakerRow[];
}

/**
 * Which segment each toggle runs, and how far into it.
 *
 * 🔴 `speech` is the **viewer's own** speech — First Affirmative Rebuttal,
 * and the viewer is the affirmative. The opponent speaking is the case the
 * stage already got right before #216; holding the floor is the case it used
 * to flatten, so that is the one worth being able to look at. `floorRoleNow`
 * answers `affirmative` here, which is the viewer's own role, and the stage
 * must still feature the negative — a debater's featured seat does not read
 * the floor at all.
 */
const PHASE_RUNS: Record<Phase, { through: number; elapsedSeconds: number | null }> = {
  speech: { through: 5, elapsedSeconds: 90 }, // First Affirmative Rebuttal — the viewer's
  cx: { through: 4, elapsedSeconds: 30 }, // Cross-Examination (Affirmative questions Negative)
  gap: { through: 5, elapsedSeconds: null }, // that speech is over and nothing has started
};

/** How long a gap has lasted when nothing is running. */
const GAP_SECONDS = 20;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Segments 1..`through` run back to back, the last of them either still
 * running (`elapsedSeconds` set) or finished `GAP_SECONDS` ago. Everything
 * after it is untouched and upcoming.
 *
 * Built by walking backwards from the last one, the way the shared fixture
 * does, so every earlier segment carries a real start and end rather than a
 * status with no times behind it.
 */
function runTimeline(
  segments: DebateSegmentRow[],
  nowMs: number,
  through: number,
  elapsedSeconds: number | null,
): DebateSegmentRow[] {
  if (through < 1) {
    return segments.map(s => ({
      ...s,
      status: 'upcoming' as const,
      actual_start: null,
      actual_end: null,
      end_time: null,
    }));
  }

  const seconds = new Map(segments.map(s => [s.sequence_order, s.allocated_seconds]));
  const last = seconds.get(through) ?? 0;
  const starts = new Map<number, number>();
  let start =
    elapsedSeconds === null
      ? nowMs - (GAP_SECONDS + last) * 1000 // it finished GAP_SECONDS ago
      : nowMs - elapsedSeconds * 1000; // it is still running
  starts.set(through, start);
  for (let seq = through - 1; seq >= 1; seq--) {
    start -= (seconds.get(seq) ?? 0) * 1000;
    starts.set(seq, start);
  }

  return segments.map(s => {
    const seq = s.sequence_order;
    if (seq > through) {
      return { ...s, status: 'upcoming' as const, actual_start: null, actual_end: null, end_time: null };
    }
    const startedMs = starts.get(seq)!;
    const endsMs = startedMs + s.allocated_seconds * 1000;
    if (seq === through && elapsedSeconds !== null) {
      return {
        ...s,
        status: 'active' as const,
        actual_start: iso(startedMs),
        actual_end: null,
        end_time: iso(endsMs),
      };
    }
    return {
      ...s,
      status: 'completed' as const,
      actual_start: iso(startedMs),
      actual_end: iso(endsMs),
      end_time: null,
    };
  });
}

/**
 * The snapshot the four toggles describe, built out of the shared preview
 * fixture rather than a second mock module.
 *
 * 🔴 `status` is applied first and the other two only under `live`. A
 * `scheduled` debate with a segment running is not a state the server can
 * produce, and a harness that renders impossible states measures nothing; the
 * segment and clock controls are disabled while the status is not `live`.
 */
function buildHarnessSnapshot(nowMs: number, toggles: Toggles): HarnessSnapshot {
  const base = buildPreviewSnapshot(nowMs);

  const speakers: DebateSpeakerRow[] = base.speakers.map(s => {
    if (s.role === 'affirmative') return { ...s, user_id: VIEWER_USER };
    // The chair who debates: one account on two seats (#214).
    if (s.role === 'moderator' && toggles.seats === '2') return { ...s, user_id: VIEWER_USER };
    return { ...s, user_id: OTHER_USERS[s.role] ?? null };
  });

  const run = PHASE_RUNS[toggles.segment];
  let segments =
    toggles.status === 'scheduled'
      ? // Nothing has started. `floorRoleNow` answers null, and the stage is
        // not live either way, so it flattens.
        runTimeline(base.segments, nowMs, 0, null)
      : toggles.status === 'completed'
        ? // Every segment has run. The floor is the last one that started; the
          // stage flattens anyway, because it is not live.
          runTimeline(base.segments, nowMs, base.segments.length, null)
        : // The gap is the case `floorRoleNow` exists for: nothing is running,
          // and the stage must still feature the most recent floor.
          runTimeline(base.segments, nowMs, run.through, run.elapsedSeconds);

  if (toggles.status === 'live' && toggles.clock === 'paused') {
    segments = segments.map(s =>
      s.status === 'active'
        ? {
            ...s,
            status: 'paused' as const,
            paused_remaining_seconds: Math.max(
              0,
              Math.round(((s.end_time ? Date.parse(s.end_time) : nowMs) - nowMs) / 1000),
            ),
          }
        : s,
    );
  }

  return { debate: { ...base.debate, status: toggles.status }, segments, speakers };
}

const noopSubscribe = () => () => {};

export default function StagePreviewPage() {
  // The snapshot is timed from the moment it is built, so build it only in the
  // browser: a server-rendered copy would carry a different clock.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  // Toggles and snapshot move together, and the clock is read where the change
  // happens — the initializer and the click handler. A snapshot rebuilt in an
  // effect would be a setState inside one, and reading the clock while
  // rendering is the impurity React 19's lint rules exist to catch. Built only
  // in the browser: a server-rendered copy would carry a different clock.
  const [{ toggles, snapshot }, setHarness] = useState<{
    toggles: Toggles;
    snapshot: HarnessSnapshot | null;
  }>(() => ({
    toggles: DEFAULT_TOGGLES,
    snapshot: typeof window === 'undefined' ? null : buildHarnessSnapshot(Date.now(), DEFAULT_TOGGLES),
  }));

  const setToggles = (next: Toggles) =>
    setHarness({ toggles: next, snapshot: buildHarnessSnapshot(Date.now(), next) });

  useEffect(() => {
    if (!snapshot) return;
    useDebateStore.getState().setInitialSnapshot(snapshot);
  }, [snapshot]);

  useEffect(() => () => useDebateStore.getState().reset(), []);

  if (!mounted || !snapshot) return <div className="h-screen bg-slate-950" />;

  return (
    <div
      className="flex h-screen flex-col bg-slate-950 text-slate-100"
      // The seat the viewer holds, so the measurement script can raise on a
      // featured seat equal to it without knowing the fixture's seat ids.
      data-preview-my-seat={snapshot.speakers.find(s => s.role === 'affirmative')?.id ?? ''}
      data-preview-seats={toggles.seats}
      data-preview-status={toggles.status}
      data-preview-segment={toggles.segment}
      data-preview-clock={toggles.clock}
    >
      <StoreReady snapshot={snapshot} />
      <HarnessBar toggles={toggles} onChange={setToggles} />
      {/*
        The shell fills what the bar leaves, exactly as it fills the viewport in
        a real sitting: `min-h-0` so the stage's height cap is against a box
        with a definite height rather than against the content.
      */}
      <div className="min-h-0 flex-1">
        <LiveKitRoom connect={false} token="" serverUrl="" data-lk-theme="default" style={{ height: '100%' }}>
          <HarnessCockpit snapshot={snapshot} seats={toggles.seats} />
        </LiveKitRoom>
      </div>
    </div>
  );
}

/**
 * The real shell, fed the way `DebateRoom` feeds it: the same `advanceSlot`
 * call, the same `floorRoleNow` call, and the same `redundantChairSeatIds`
 * filter in front of the stage seats.
 */
function HarnessCockpit({
  snapshot,
  seats,
}: {
  snapshot: HarnessSnapshot;
  seats: SeatCount;
}) {
  const storeSpeakers = useDebateStore(s => s.speakers);
  const storeSegments = useDebateStore(s => s.segments);

  // Before the first `setInitialSnapshot` lands the store is empty; read the
  // snapshot itself so the first paint is not a seatless stage.
  const speakerRows = Object.values(storeSpeakers).length
    ? Object.values(storeSpeakers)
    : snapshot.speakers;
  const segmentRows = Object.values(storeSegments).length
    ? Object.values(storeSegments)
    : snapshot.segments;

  const mySeat = speakerRows.find(s => s.role === 'affirmative') ?? null;
  const hiddenSeatIds = redundantChairSeatIds(speakerRows);
  const stageSeats: StageSeat[] = speakerRows
    .filter(s => !hiddenSeatIds.has(s.id))
    .map(s => ({
      id: s.id,
      role: s.role,
      livekitIdentity: s.livekit_identity,
      displayName: s.display_name,
    }));

  // The viewer holds the moderator seat too in the two-seat shape, which is
  // what gives a chair who debates the moderator's controls (#218).
  const isModerator = seats === '2';

  const slot = advanceSlot({
    debateStatus: snapshot.debate.status,
    betweenSegments: snapshot.debate.between_segments ?? 'moderator',
    segments: segmentRows,
    speakers: speakerRows,
    userId: VIEWER_USER,
    viewerRole: 'affirmative',
    isModerator,
    mySpeakerId: mySeat?.id ?? null,
  });

  return (
    <CockpitShell
      debateId={PREVIEW_DEBATE_ID}
      viewerRole="affirmative"
      mySpeakerId={mySeat?.id ?? null}
      topic={PREVIEW_TOPIC}
      slot={slot}
      stage={
        // The same wrapper `DebateRoom` gives the stage: no scroller, `p-2`,
        // and a single `minmax(0, 1fr)` row. The waiting room is not rendered
        // here — it is not what this harness measures.
        <div className="grid h-full min-h-0 gap-2 p-2" style={{ gridTemplateRows: 'minmax(0, 1fr)' }}>
          <CockpitStage
            seats={stageSeats}
            mySeatId={mySeat?.id ?? null}
            floorRole={floorRoleNow(segmentRows)}
            live={snapshot.debate.status === 'live'}
          />
        </div>
      }
      transcript={<Placeholder label="Transcript" note="The real panel needs the database." />}
      aside={<Placeholder label="Notes" note="The real panel needs an account." />}
      controls={<span className="text-xs text-slate-500">End debate sits here.</span>}
    />
  );
}

/**
 * Says when the STORE carries the combination the toggles describe.
 *
 * 🔴 The toggle attributes on the root are written from React state in the
 * commit the click causes; `setInitialSnapshot` runs in an effect one commit
 * later, and the shell reads the store. So for one commit the page advertises
 * a combination the stage is not showing yet, and a measurement gated on the
 * toggle alone could read the previous one. This compares what the store holds
 * against the snapshot that was handed to it, and the measurement script waits
 * for it rather than for the toggle.
 *
 * Rendered as a sibling of the bar so that subscribing to the store does not
 * re-render the page around the cockpit.
 */
function StoreReady({ snapshot }: { snapshot: HarnessSnapshot }) {
  const debateStatus = useDebateStore(s => s.debate?.status ?? null);
  const segments = useDebateStore(s => s.segments);
  const speakers = useDebateStore(s => s.speakers);

  const signature = (status: string | null, segs: DebateSegmentRow[], seats: DebateSpeakerRow[]) =>
    [
      status,
      seats.length,
      segs
        .slice()
        .sort((a, b) => a.sequence_order - b.sequence_order)
        .map(s => `${s.sequence_order}${s.status}${s.actual_start ?? '-'}`)
        .join(','),
    ].join('|');

  const ready =
    signature(debateStatus, Object.values(segments), Object.values(speakers)) ===
    signature(snapshot.debate.status, snapshot.segments, snapshot.speakers);

  return <span hidden data-preview-ready={ready ? 'true' : 'false'} />;
}

function Placeholder({ label, note }: { label: string; note: string }) {
  return (
    <div className="flex h-full flex-col gap-1 p-3 text-xs text-slate-500">
      <span className="font-semibold uppercase tracking-wide text-slate-400">{label}</span>
      <span>{note}</span>
    </div>
  );
}

const GROUPS: Array<{
  name: keyof Toggles;
  label: string;
  values: readonly string[];
  liveOnly?: boolean;
}> = [
  { name: 'seats', label: 'Seats', values: ['3', '2'] },
  { name: 'status', label: 'Status', values: ['live', 'scheduled', 'completed'] },
  { name: 'segment', label: 'Segment', values: ['speech', 'cx', 'gap'], liveOnly: true },
  { name: 'clock', label: 'Clock', values: ['running', 'paused'], liveOnly: true },
];

/**
 * The harness's own bar, rather than the shared `PreviewBar`: that one is a
 * switcher between the three role previews and marks one of them current, and
 * this page is not one of the three. It carries the same sample-data sentence,
 * which is the part that matters.
 */
function HarnessBar({
  toggles,
  onChange,
}: {
  toggles: Toggles;
  onChange: (next: Toggles) => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 bg-brand-yellow px-4 py-2 text-sm text-gray-900">
      <span className="font-bold">Stage harness</span>
      <span className="text-gray-800">
        Sample data, on this computer only. No LiveKit connection, so every tile is waiting.
      </span>
      {GROUPS.map(({ name, label, values, liveOnly }) => {
        const disabled = liveOnly === true && toggles.status !== 'live';
        return (
          <div key={name} role="group" aria-label={label} className="flex items-center gap-1">
            <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-gray-800">
              {label}
            </span>
            {values.map(value => (
              <button
                key={value}
                type="button"
                data-preview-set={`${name}:${value}`}
                disabled={disabled}
                aria-pressed={toggles[name] === value}
                onClick={() => onChange({ ...toggles, [name]: value })}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  toggles[name] === value
                    ? 'bg-gray-900 text-white'
                    : 'text-gray-900 hover:bg-brand-yellow-hover'
                }`}
              >
                {value}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}
