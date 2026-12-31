'use client';

// ⚠ LOCAL DEVELOPMENT ONLY. The `.dev.tsx` extension makes this a page only
// under `next dev` (`pageExtensions` in next.config.ts); a production build has
// no /preview routes.
//
// What a viewer sees at /debates/[debateId], with sample data instead of a
// database. It reuses the real viewer components — SegmentTimeline (reading the
// real debate store), TranscriptEntry and NotesPanel — inside the same
// three-panel layout as app/debates/[debateId]/DesktopLayout.tsx. What it
// cannot reuse is the data plumbing: the real page needs the database, Supabase
// Realtime and Mux, none of which a checkout without credentials can reach.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { SegmentTimeline } from '@/app/debates/[debateId]/SegmentTimeline';
import { TranscriptEntry } from '@/components/transcript/TranscriptEntry';
import { NotesPanel } from '@/components/notes/NotesPanel';
import { PreviewBar } from '@/components/preview/PreviewBar';
import { useDebateStore } from '@/store/debateStore';
import { LD_SEGMENTS } from '@/lib/debate/segments';
import { buildTranscriptRenderItems } from '@/lib/transcript/render-items';
import {
  PREVIEW_DEBATE_ID,
  PREVIEW_TOPIC,
  buildPreviewSnapshot,
  buildPreviewTranscript,
} from '@/mocks/preview-debate';

const SEGMENT_NAME = Object.fromEntries(LD_SEGMENTS.map((s) => [s.segmentType, s.displayName]));
const noopSubscribe = () => () => {};

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s === 0 ? `${m} min` : `${m}:${String(s).padStart(2, '0')}`;
}

export default function ViewerPreviewPage() {
  // The snapshot is timed from the moment the page opens, so build it only in
  // the browser: a server-rendered copy would carry a different clock.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [snapshot] = useState(() => (typeof window === 'undefined' ? null : buildPreviewSnapshot(Date.now())));

  useEffect(() => {
    if (!snapshot) return;
    useDebateStore.getState().setInitialSnapshot(snapshot);
    return () => useDebateStore.getState().reset();
  }, [snapshot]);

  const { renderItems, speakers } = useMemo(() => {
    if (!snapshot) return { renderItems: [], speakers: {} as Record<string, { displayName: string; role: 'affirmative' | 'negative' | 'moderator' }> };
    const segments = snapshot.segments.map((s) => ({
      id: s.id,
      name: SEGMENT_NAME[s.segment_type] ?? s.segment_type,
      actual_start: s.actual_start,
      allocated_seconds: s.allocated_seconds,
    }));
    return {
      renderItems: buildTranscriptRenderItems(buildPreviewTranscript(snapshot.segments), segments),
      speakers: Object.fromEntries(
        snapshot.speakers.map((s) => [
          s.id,
          { displayName: s.display_name, role: s.role as 'affirmative' | 'negative' | 'moderator' },
        ]),
      ),
    };
  }, [snapshot]);

  if (!mounted || !snapshot) return <div className="h-screen bg-slate-950" />;

  return (
    <div className="flex h-screen flex-col bg-slate-950 text-slate-100">
      <PreviewBar current="viewer" />

      {/* Header: debate topic + segment timeline (real component, real store) */}
      <header className="shrink-0 border-b border-slate-800 bg-slate-950 px-4 py-2">
        <h1 className="mb-1 truncate text-sm font-semibold text-slate-200">{PREVIEW_TOPIC}</h1>
        <SegmentTimeline variant="desktop" />
      </header>

      <Group orientation="horizontal" className="min-h-0 flex-1">
        {/* Video panel */}
        <Panel defaultSize={60} minSize={35}>
          <div className="relative flex h-full w-full items-center justify-center bg-black">
            <span className="absolute left-3 top-3 flex items-center gap-1.5 rounded bg-red-600 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" aria-hidden />
              Live
            </span>
            <div className="text-center text-slate-400">
              <svg aria-hidden viewBox="0 0 24 24" className="mx-auto mb-3 h-12 w-12 text-slate-600" fill="none" stroke="currentColor" strokeWidth={1.5}>
                <rect x="2" y="5" width="15" height="14" rx="2" />
                <path d="M17 10l5-3v10l-5-3" strokeLinejoin="round" />
              </svg>
              <p className="text-sm">The live video plays here.</p>
              <p className="mt-1 text-xs text-slate-500">No stream in preview: video comes from Mux.</p>
            </div>
          </div>
        </Panel>

        <Separator className="w-1 cursor-col-resize bg-slate-800 transition-colors hover:bg-blue-600" />

        {/* Transcript panel: the real TranscriptEntry cards, built by the real render-item builder */}
        <Panel defaultSize={25} minSize={15}>
          <div role="region" aria-label="Transcript panel" className="flex h-full flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-3 py-2">
              <h2 className="text-sm font-semibold text-slate-200">Transcript</h2>
              <span className="text-xs text-slate-500">Sample lines</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {renderItems.map((item, idx) =>
                item.type === 'header' ? (
                  <div key={`header-${item.segment.id}`} className="mb-1 mt-3 border-b border-slate-700 px-2 py-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                      {item.segment.name} — {formatDuration(item.segment.allocated_seconds)}
                    </span>
                  </div>
                ) : (
                  <TranscriptEntry
                    key={item.paragraphs[0]?.[0]?.id ?? idx}
                    entry={{ speakerId: item.speakerId, debateTimeMmss: item.debateTimeMmss, paragraphs: item.paragraphs }}
                    speaker={speakers[item.speakerId]}
                  />
                ),
              )}
            </div>
          </div>
        </Panel>

        <Separator className="w-1 cursor-col-resize bg-slate-800 transition-colors hover:bg-blue-600" />

        {/* Notes panel: the real component; signed out it shows its sign-in prompt */}
        <Panel defaultSize={15} minSize={10}>
          <div role="region" aria-label="Notes panel" className="h-full overflow-hidden">
            <NotesPanel debateId={PREVIEW_DEBATE_ID} />
          </div>
        </Panel>
      </Group>

      <footer className="shrink-0 border-t border-slate-800 px-4 py-2 text-xs text-slate-500">
        Shortcuts: Space play/pause &middot; T transcript &middot; N notes &middot; F fullscreen
      </footer>
    </div>
  );
}
