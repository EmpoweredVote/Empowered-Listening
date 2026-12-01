'use client';

import { useEffect, useState } from 'react';
import { useObserverDebateSync } from '@/hooks/useObserverDebateSync';
import { streamPollIntervalMs, isPlayable } from '@/lib/debate/stream-poll-rules';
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
    <>
      {/* Desktop layout — md+ screens */}
      <div className="hidden md:block h-screen bg-slate-950 text-slate-100">
        <DesktopLayout
          debateId={debateId}
          hlsUrl={hlsUrl}
          videoPlaceholder={videoPlaceholder}
          status={stream.status}
          topic={topic}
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
        />
      </div>
    </>
  );
}
