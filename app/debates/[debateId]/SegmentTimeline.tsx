'use client';

import { useEffect, useState } from 'react';
import { useDebateStore } from '@/store/debateStore';
import { useShallow } from 'zustand/react/shallow';
import { LD_SEGMENTS, getSegmentBySequence, type LDSegmentType } from '@/lib/debate/segments';
import { serverNow } from '@/lib/debate/clock';
import { prepElapsedMs, prepPoolNamed, prepStanding } from '@/lib/debate/prep-charge';
import { usePlaybackOffsetMs } from '@/hooks/usePlaybackOffset';
import { segmentAtPlayhead, segmentStatusAtPlayhead, type PlayheadStatus } from '@/lib/debate/segment-at';

// Map segment type to abbreviation from the canonical LD_SEGMENTS list
const SEGMENT_ABBREV: Record<LDSegmentType, string> = Object.fromEntries(
  LD_SEGMENTS.map(s => [s.segmentType, s.abbreviation]),
) as Record<LDSegmentType, string>;

// Map segment type to full display name from the canonical LD_SEGMENTS list
const SEGMENT_DISPLAY_NAME: Record<LDSegmentType, string> = Object.fromEntries(
  LD_SEGMENTS.map(s => [s.segmentType, s.displayName]),
) as Record<LDSegmentType, string>;

interface SegmentTimelineProps {
  className?: string;
  variant?: 'desktop' | 'mobile';
}

/**
 * SegmentTimeline — reads useDebateStore and renders the 7 Lincoln-Douglas segments
 * as a row of pills.  Highlights the active segment with a 1-Hz progress fill.
 *
 * Callers (ObserverShell, DesktopLayout, MobileLayout) are responsible for invoking
 * useObserverDebateSync or useDebateSync before rendering this component.
 *
 * This component does NOT call useObserverDebateSync itself — it is a pure reader
 * of the shared Zustand store.
 */
export function SegmentTimeline({ className = '', variant = 'desktop' }: SegmentTimelineProps) {
  // Subscribe to store slices — re-renders when these change via Realtime
  // useShallow: this selector builds a NEW array each call. Under zustand 5
  // (which delegates to React's useSyncExternalStore) an unstable reference
  // infinite-loops with "getSnapshot should be cached"; zustand 4 tolerated it.
  const segments = useDebateStore(
    useShallow(s =>
      Object.values(s.segments).sort((a, b) => a.sequence_order - b.sequence_order),
    ),
  );
  const speakers = useDebateStore(s => s.speakers);
  const debateStatus = useDebateStore(s => s.debate?.status ?? null);

  // 1-Hz tick drives progress fill on the active segment.  "now" lives in state
  // so render stays pure (no clock read in render).  serverNow() so the fill
  // tracks the same deadline the speakers' timers do.
  const [serverTickMs, setServerTickMs] = useState(() => serverNow());
  useEffect(() => {
    const iv = setInterval(() => setServerTickMs(serverNow()), 1000);
    return () => clearInterval(iv);
  }, []);

  // 🔴 On the observer page the picture is five to thirty seconds behind the
  // room, so every clock on this component has to run at the playhead rather
  // than at real time — otherwise the header counts down a segment the viewer
  // is still watching begin (#151). `usePlaybackOffsetMs` is 0 everywhere
  // else, which makes `now` exactly `serverNow()` and leaves the speaker and
  // moderator surfaces untouched.
  const playbackOffsetMs = usePlaybackOffsetMs();
  const now = serverTickMs - playbackOffsetMs;

  // Which segment is on screen, and how each pill should be drawn.
  //
  // Live, that is the row's own `status`, which is the only thing that knows
  // about a pause. Behind a delayed video it has to be reconstructed from
  // `actual_start`/`actual_end` against the playhead, because the row's status
  // describes the room and the viewer is not in the room yet.
  const liveActive = segments.find(s => s.status === 'active' || s.status === 'paused') ?? null;
  const delayed = playbackOffsetMs > 0;
  const activeSegment = delayed ? segmentAtPlayhead(segments, now) : liveActive;

  // A pause is only in force at the playhead if the segment the room has
  // paused is the one the viewer is watching. Otherwise it belongs to a
  // segment they have not reached, and painting it here would freeze a
  // countdown that is, for them, still running.
  const pausedAtPlayhead =
    liveActive?.status === 'paused' && liveActive.id === activeSegment?.id;

  const statusOf = (seg: {
    id: string;
    status: PlayheadStatus;
    actual_start: string | null;
    actual_end: string | null;
  }): PlayheadStatus =>
    delayed
      ? segmentStatusAtPlayhead(seg, segments, now, pausedAtPlayhead ? 'paused' : 'active')
      : seg.status;

  const activeStatus: PlayheadStatus | null = activeSegment ? statusOf(activeSegment) : null;

  // Compute progress percentage for the active segment
  let progressPct = 0;
  if (activeSegment && activeStatus === 'active' && activeSegment.end_time) {
    const remainingMs = Math.max(0, new Date(activeSegment.end_time).getTime() - now);
    const totalMs = activeSegment.allocated_seconds * 1000;
    progressPct = totalMs > 0 ? Math.max(0, Math.min(100, ((totalMs - remainingMs) / totalMs) * 100)) : 0;
  } else if (activeSegment && activeStatus === 'paused') {
    // Paused — show elapsed up to paused point (no animation)
    progressPct = 50; // static midpoint indicator; actual remaining is in paused_remaining_seconds
  }

  // Prep is running when a segment is still `upcoming` and has a start stamp.
  // `prep_speaker_id` only says whose seat it is. A `paused` segment is never
  // prep: that is the moderator's Pause, which costs nobody anything.
  const prepSegment = segments.find(s => s.status === 'upcoming' && s.prep_started_at !== null) ?? null;
  let prepNote: string | null = null;
  if (prepSegment) {
    const owner = prepSegment.prep_speaker_id ? speakers[prepSegment.prep_speaker_id] : undefined;
    // The charge is only booked when prep ends, so the pools on the speaker
    // row are still whole: what is left is simply what has not run yet.
    //
    // 🔴 **The two pools are never added together here either.** `prepStanding`
    // is the one copy of the pivot rule and the cockpit calls it too, so an
    // observer reads the number the debater is reading — the prep pool down to
    // zero, then the bonus pool, which is the point at which the debater's
    // clock goes red. Chris's call, 2026-12-03.
    // Frozen while the moderator has the prep paused (#163), exactly as the
    // debater's own clock is.
    const elapsedS = prepElapsedMs(prepSegment, now) / 1000;
    const standing = prepStanding(elapsedS, owner?.prep_time_seconds ?? 0, owner?.bonus_time_seconds ?? 0);
    // 🔴 **Floored, like every other clock on every other surface.** This
    // ceiled once, which put it a whole second ahead of the cockpit at the
    // pivot: half a second into the bonus pool the debater read `0:59` and
    // the audience read `1:00`. An observer is supposed to read what the
    // debater reads, and that includes rounding the same way.
    const leftS = Math.max(0, Math.floor(standing.remaining));
    const side = owner ? owner.role.charAt(0).toUpperCase() + owner.role.slice(1) : '';
    const who = owner ? `${owner.display_name} (${side})` : 'A debater';
    // A seat that cannot be read has no pools to pivot between; call it prep.
    // `prepPoolNamed` is the same guard the cockpit's label uses, and it is
    // on the word rather than on `prepStanding`.
    const pool =
      owner && prepPoolNamed(standing, owner.bonus_time_seconds) === 'bonus' ? 'bonus' : 'prep';
    const clock = `${Math.floor(leftS / 60)}:${String(leftS % 60).padStart(2, '0')} left`;
    prepNote = prepSegment.prep_paused_at
      ? `${who}'s ${pool} time is paused · ${clock}`
      : `${who} is using ${pool} time · ${clock}`;
  }

  // Determine active speaker display name
  let activeSpeakerName = '';
  let activeSegmentDisplayName = '';
  if (activeSegment) {
    activeSegmentDisplayName = SEGMENT_DISPLAY_NAME[activeSegment.segment_type] ?? activeSegment.segment_type;
    if (activeSegment.speaker_id === null) {
      activeSpeakerName = 'Cross-Examination';
    } else {
      const speaker = speakers[activeSegment.speaker_id];
      activeSpeakerName = speaker?.display_name ?? '';
    }
  }

  // If the store is empty (loading or debate not started), use LD_SEGMENTS as placeholders
  const pillData = segments.length > 0
    ? segments
    : LD_SEGMENTS.map(ldSeg => ({
        id: ldSeg.segmentType,
        sequence_order: ldSeg.sequenceOrder,
        segment_type: ldSeg.segmentType,
        speaker_id: null as string | null,
        status: 'upcoming' as const,
        allocated_seconds: ldSeg.allocatedSeconds,
        end_time: null as string | null,
        paused_remaining_seconds: null as number | null,
        debate_id: '',
        bonus_seconds_used: 0,
        actual_start: null as string | null,
        actual_end: null as string | null,
        prep_time_end_time: null as string | null,
      }));

  // Variant-specific classes
  const containerClass = variant === 'mobile'
    ? `sticky top-0 z-10 bg-slate-950/95 backdrop-blur flex flex-col gap-1 p-2 ${className}`
    : `flex flex-col gap-2 p-3 ${className}`;

  const pillsRowClass = variant === 'mobile'
    ? 'flex flex-row gap-1 overflow-x-auto'
    : 'flex flex-row gap-2';

  const pillBaseClass = variant === 'mobile'
    ? 'relative shrink-0 px-2 py-1 rounded text-xs font-medium overflow-hidden transition-all'
    : 'relative px-3 py-2 rounded text-sm font-medium overflow-hidden transition-all';

  return (
    <div className={containerClass} role="region" aria-label="Debate segment timeline">
      {/* Segment pills row */}
      <div className={pillsRowClass}>
        {pillData.map(seg => {
          const pillStatus = statusOf(seg);
          const isActive = pillStatus === 'active';
          const isPaused = pillStatus === 'paused';
          const isCompleted = pillStatus === 'completed';
          const abbrev = SEGMENT_ABBREV[seg.segment_type] ?? '?';

          // Pill visual state classes
          let pillClass = '';
          if (isActive) {
            pillClass = 'bg-blue-600 text-white ring-2 ring-blue-400';
          } else if (isPaused) {
            pillClass = 'bg-amber-600 text-white ring-2 ring-amber-300';
          } else if (isCompleted) {
            pillClass = 'bg-slate-700 text-slate-300 opacity-70';
          } else {
            pillClass = 'bg-slate-800 text-slate-500';
          }

          // Progress fill for active segment
          const showProgress = (isActive || isPaused) && seg.id === activeSegment?.id;

          return (
            <div
              key={seg.id}
              className={`${pillBaseClass} ${pillClass}`}
              aria-current={isActive || isPaused ? 'step' : undefined}
              title={SEGMENT_DISPLAY_NAME[seg.segment_type] ?? seg.segment_type}
            >
              {/* Progress fill overlay (behind text, z-0) */}
              {showProgress && isActive && (
                <div
                  className="absolute inset-0 bg-blue-400/30 transition-none"
                  style={{ width: `${progressPct}%` }}
                  aria-hidden="true"
                />
              )}
              {showProgress && isPaused && (
                <div
                  className="absolute inset-0 bg-amber-400/30"
                  style={{ width: `${progressPct}%` }}
                  aria-hidden="true"
                />
              )}
              {/* Pill label (above progress fill) */}
              <span className="relative z-10">{abbrev}</span>
            </div>
          );
        })}
      </div>

      {/* Status row — current phase name and active speaker */}
      <div
        className="text-xs text-slate-400 px-1 min-h-[1.25rem]"
        aria-live="polite"
        aria-atomic="true"
      >
        {activeSegment ? (
          <span>
            <span className="font-medium text-slate-200">{activeSegmentDisplayName}</span>
            {activeSpeakerName && (
              <>
                <span className="mx-1 text-slate-600">·</span>
                <span>{activeSpeakerName}</span>
              </>
            )}
            {activeStatus === 'paused' && (
              <span className="ml-1 text-amber-400" data-paused-status>(Paused)</span>
            )}
          </span>
        ) : prepNote ? (
          <span className="text-amber-400" data-prep-status>{prepNote}</span>
        ) : segments.length === 0 ? (
          <span>Waiting for debate to begin...</span>
        ) : debateStatus === 'completed' || segments.every(s => s.status === 'completed') ? (
          <span>Debate complete</span>
        ) : (
          // Nothing active and no prep claimed, but the debate is not over: the
          // gap between segments, or a live debate before its first one.
          <span data-between-status>Waiting for the next segment to begin...</span>
        )}
      </div>
    </div>
  );
}
