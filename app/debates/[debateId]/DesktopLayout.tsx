'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Group, Panel, Separator, useDefaultLayout, type LayoutStorage } from 'react-resizable-panels';
import HlsPlayer from './HlsPlayer';
import { SegmentTimeline } from './SegmentTimeline';
import { TranscriptPanel } from '@/components/transcript/TranscriptPanel';
import { NotesPanel } from '@/components/notes/NotesPanel';
import { useDebateStore } from '@/store/debateStore';
import { useUserRole } from '@/hooks/useUserRole';
import { LD_SEGMENTS } from '@/lib/debate/segments';

interface DesktopLayoutProps {
  debateId: string;
  hlsUrl: string | null;
  /** Text shown in the video area when hlsUrl is null. */
  videoPlaceholder: string;
  status: 'live' | 'completed' | 'scheduled';
  topic: string | null;
  /** Passed straight to the player — see HlsPlayer's own prop doc (#151). */
  onPlayingDate?: (playingDateMs: number | null) => void;
}

// Map segment_type to display name from canonical LD_SEGMENTS list
const SEGMENT_DISPLAY_NAME = Object.fromEntries(
  LD_SEGMENTS.map(s => [s.segmentType, s.displayName]),
);

// useDefaultLayout defaults to the global localStorage, which does not exist when
// this client component is server-rendered on Node 22 (pinned in .node-version).
// On the server, hand it a no-op storage; in the browser, use real localStorage.
const noopLayoutStorage: LayoutStorage = {
  getItem: () => null,
  setItem: () => {},
};
const layoutStorage: LayoutStorage =
  typeof window === 'undefined' ? noopLayoutStorage : window.localStorage;

const noopSubscribe = () => () => {};

export default function DesktopLayout({ debateId, hlsUrl, videoPlaceholder, status, topic, onPlayingDate }: DesktopLayoutProps) {
  // SSR hydration guard — react-resizable-panels reads localStorage for sizes.
  // Rendering a skeleton on first pass prevents hydration mismatch.
  // useSyncExternalStore returns false on the server and during hydration,
  // then true on the client, without setting state in an effect.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);

  // Speakers get the transcript-selection affordance; everyone else does not.
  const { userRole, moderatorSide, token } = useUserRole();

  // Build speakers map and segments array from debate store for TranscriptPanel
  const storeSpeakers = useDebateStore(s => s.speakers);
  const storeSegments = useDebateStore(s => s.segments);

  const speakersMap = Object.fromEntries(
    Object.values(storeSpeakers).map(s => [
      s.id,
      {
        displayName: s.display_name,
        role: s.role as 'affirmative' | 'negative' | 'moderator',
      },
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

  // Panel size persistence via useDefaultLayout hook (v4 replacement for autoSaveId prop)
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'observer-desktop-layout-v1',
    storage: layoutStorage,
  });

  // Refs for keyboard shortcuts
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const transcriptPanelRef = useRef<HTMLDivElement>(null);
  const notesPanelRef = useRef<HTMLDivElement>(null);

  // Keyboard shortcut handler
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      // Guard: skip when user is typing in an input or editable element
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }

      switch (e.key) {
        case ' ': {
          e.preventDefault(); // REQUIRED — Space scrolls page without this
          const video = videoContainerRef.current?.querySelector('video');
          if (video) {
            if (video.paused) {
              void video.play();
            } else {
              video.pause();
            }
          }
          break;
        }
        case 't':
        case 'T':
          transcriptPanelRef.current?.focus();
          break;
        case 'n':
        case 'N':
          window.dispatchEvent(new CustomEvent('notes:focus-input'));
          notesPanelRef.current?.focus();
          break;
        case 'f':
        case 'F':
          void videoContainerRef.current?.requestFullscreen();
          break;
      }
    }

    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, []);

  if (!mounted) {
    return <div className="h-screen bg-slate-950" />;
  }

  return (
    <div className="flex flex-col h-screen bg-slate-950 text-slate-100">
      {/* Header: debate topic + segment timeline */}
      <header className="shrink-0 px-4 py-2 border-b border-slate-800 bg-slate-950">
        <h1 className="text-sm font-semibold text-slate-200 truncate mb-1">
          {topic ?? 'Debate'}
        </h1>
        <SegmentTimeline variant="desktop" />
      </header>

      {/* Three-panel resizable layout */}
      <Group
        orientation="horizontal"
        className="flex-1 min-h-0"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
      >
        {/* Video panel */}
        <Panel defaultSize={60} minSize={35}>
          <div
            ref={videoContainerRef}
            className="relative h-full w-full bg-black"
          >
            {hlsUrl ? (
              <HlsPlayer
                src={hlsUrl}
                badgeLabel={status === 'completed' ? 'Recorded' : undefined}
                onPlayingDate={onPlayingDate}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-slate-400">
                {videoPlaceholder}
              </div>
            )}
          </div>
        </Panel>

        <Separator className="w-1 cursor-col-resize bg-slate-800 hover:bg-blue-600 transition-colors" />

        {/* Transcript panel */}
        <Panel defaultSize={25} minSize={15}>
          <div
            ref={transcriptPanelRef}
            tabIndex={0}
            role="region"
            aria-label="Transcript panel"
            className="h-full overflow-hidden focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <TranscriptPanel
              debateId={debateId}
              speakers={speakersMap}
              segments={segmentsArray}
              userRole={userRole}
              moderatorSide={moderatorSide}
              token={token}
            />
          </div>
        </Panel>

        <Separator className="w-1 cursor-col-resize bg-slate-800 hover:bg-blue-600 transition-colors" />

        {/* Notes panel */}
        <Panel defaultSize={15} minSize={10}>
          <div
            ref={notesPanelRef}
            tabIndex={0}
            role="region"
            aria-label="Notes panel"
            className="h-full overflow-hidden focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <NotesPanel debateId={debateId} />
          </div>
        </Panel>
      </Group>

      {/* Footer: keyboard shortcut hints */}
      <footer className="shrink-0 border-t border-slate-800 px-4 py-2 text-xs text-slate-500">
        Shortcuts: Space play/pause &middot; T transcript &middot; N notes &middot; F fullscreen
      </footer>
    </div>
  );
}
