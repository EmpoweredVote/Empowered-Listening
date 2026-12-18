'use client';

import { useEffect, useState } from 'react';
import { useObserverDebateSync } from '@/hooks/useObserverDebateSync';
import { streamPollIntervalMs, isPlayable } from '@/lib/debate/stream-poll-rules';
import {
  PlaybackOffsetProvider,
  useMeasuredPlaybackOffset,
} from '@/hooks/usePlaybackOffset';
import DesktopLayout from './DesktopLayout';
import { MobileLayout } from './MobileLayout';

interface ObserverShellProps {
  debateId: string;
  initialStatus: 'live' | 'completed' | 'scheduled';
  initialPlaybackId: string | null;
  initialRecordingPending: boolean;
  topic: string;
}

interface StreamState {
  status: 'live' | 'completed' | 'scheduled';
  mux_playback_id: string | null;
  recording_pending: boolean;
}

export default function ObserverShell({
  debateId,
  initialStatus,
  initialPlaybackId,
  initialRecordingPending,
  topic,
}: ObserverShellProps) {
  // Wire the anon Realtime + snapshot hook — populates useDebateStore for SegmentTimeline
  useObserverDebateSync(debateId);

  const [stream, setStream] = useState<StreamState>({
    status: initialStatus,
    mux_playback_id: initialPlaybackId,
    recording_pending: initialRecordingPending,
  });

  // Poll /api/debates/[debateId]/stream (no auth headers — the endpoint is
  // anonymous) until there is something to play. See `streamPollIntervalMs`
  // for why going live is not on its own a reason to stop (issue #134).
  const pollMs = streamPollIntervalMs(stream);

  useEffect(() => {
    if (pollMs === null) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/debates/${debateId}/stream`);
        if (res.ok) {
          const data = (await res.json()) as {
            status: string;
            mux_playback_id: string | null;
            recording_pending?: boolean;
          };
          const status = data.status as 'live' | 'completed' | 'scheduled';
          setStream({
            status,
            mux_playback_id: data.mux_playback_id,
            recording_pending: data.recording_pending ?? false,
          });
        }
      } catch {
        // Network error — continue polling on next interval
      }
    }, pollMs);

    return () => clearInterval(timer);
  }, [debateId, pollMs]);

  // Compute HLS URL: only when live/completed AND playback ID exists.
  // The server picks the right ID: the live stream while live, the recording once completed.
  const hlsUrl = isPlayable(stream)
    ? `https://stream.mux.com/${stream.mux_playback_id}.m3u8`
    : null;

  // How far behind the room this page is, and the handle the players report
  // through. Everything that draws a time reads it from the provider below:
  // the transcript holds its lines to it, the segment timeline counts down
  // against it, and a note is stamped at it (#151).
  //
  // 🔴 Only while a LIVE stream is playing. A completed debate's transcript
  // is history that arrived long ago — the snapshot carries all of it and the
  // broadcast is silent — and a debate running without video has nothing to
  // stay in step with. In both cases a delay would be delay for its own sake.
  const { offsetMs, reportPlayingDate } = useMeasuredPlaybackOffset(
    hlsUrl !== null && stream.status === 'live',
  );

  // Text shown in the video area when there is nothing to play.
  //
  // A live debate with no playback id is not an error the viewer can act on —
  // it means this debate is running without video (egress unavailable). The
  // transcript beside it is still live, so say that rather than "unavailable",
  // which reads as though the whole page has failed.
  const videoPlaceholder =
    stream.status === 'scheduled' ? 'Waiting for debate to start…'
      : stream.status === 'completed'
        ? stream.recording_pending
          ? 'The recording is processing. It will appear here shortly.'
          : 'No recording is available for this debate.'
        : 'This debate is running without video. The live transcript is updating below.';

  return (
    // ⚠ Both layouts are mounted and only hidden by a media query, so both
    // players run and both report. They are playing the same stream, so their
    // readings agree to well within the hysteresis and last-report-wins is
    // harmless — but if these are ever collapsed to one mounted layout, this
    // is one of the places that gets simpler rather than one that breaks.
    <PlaybackOffsetProvider offsetMs={offsetMs}>
      {/* Desktop layout — md+ screens */}
      <div className="hidden md:block h-screen bg-slate-950 text-slate-100">
        <DesktopLayout
          debateId={debateId}
          hlsUrl={hlsUrl}
          videoPlaceholder={videoPlaceholder}
          status={stream.status}
          topic={topic}
          onPlayingDate={reportPlayingDate}
        />
      </div>

      {/* Mobile (< md) */}
      <div className="md:hidden h-screen">
        <MobileLayout
          debateId={debateId}
          hlsUrl={hlsUrl}
          videoPlaceholder={videoPlaceholder}
          status={stream.status}
          topic={topic}
          onPlayingDate={reportPlayingDate}
        />
      </div>
    </PlaybackOffsetProvider>
  );
}
