'use client';

import { useEffect, useLayoutEffect, useRef, useCallback, useState } from 'react';
import { onTranscriptReveal, REVEAL_HIGHLIGHT_MS } from '@/lib/transcript/reveal';
import { useTranscriptSync, type FinalEntry, type InterimEntry } from '@/hooks/useTranscriptSync';
import { TranscriptEntry } from './TranscriptEntry';
import { TranscriptSelectionPopup } from './TranscriptSelectionPopup';
import type { UserRole } from '@/hooks/useUserRole';
import { viewerDebates } from '@/lib/debate/user-role';
import type { TranscriptEntryRow } from '@/app/api/debates/[debateId]/transcript/route';
import { buildTranscriptRenderItems, sortStartedSegments } from '@/lib/transcript/render-items';
import { finalEntryToRow } from '@/lib/transcript/final-entry';
import { mergeEntries } from '@/lib/transcript/merge-entries';
import { shouldAutoScroll } from '@/lib/transcript/auto-scroll';
import {
  INTERIM_PRUNE_POLL_MS,
  NO_INTERIMS,
  dropInterim,
  putInterim,
  pruneInterims,
  type InterimState,
} from '@/lib/transcript/interim-state';
import { useDelayedTranscriptSync } from '@/hooks/useDelayedTranscriptSync';

interface Speaker {
  displayName: string;
  role: 'affirmative' | 'negative' | 'moderator';
}

interface DebateSegment {
  id: string;
  name: string;
  actual_start: string | null;  // ISO timestamp or null if not yet started
  allocated_seconds: number;
}

interface TranscriptPanelProps {
  debateId: string;
  speakers: Record<string, Speaker>;  // speakerId (UUID) → speaker info
  segments: DebateSegment[];          // ordered array from debate store
  /** Viewer's role, as `resolveParticipantRole` answers it. */
  userRole?: UserRole;
  /**
   * The side this viewer also speaks for, if they hold a moderator seat too
   * (`useUserRole().moderatorSide`).
   *
   * 🔴 Needed because `userRole` alone cannot answer "does this person
   * debate": the moderator seat takes precedence, so a chair who argues reads
   * as `'moderator'` and lost the quote popup for a whole sitting (#218).
   */
  moderatorSide?: 'affirmative' | 'negative' | null;
  token?: string | null;
}

/** Format seconds as "m:ss" — e.g., 480 → "8:00", 65 → "1:05" */
function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Find which segment an entry belongs to (latest segment whose actual_start <= spoken_at) */
function findSegmentForEntry(
  spokenAt: string,
  sortedSegments: DebateSegment[],
): DebateSegment | null {
  const spokenMs = new Date(spokenAt).getTime();
  let best: DebateSegment | null = null;
  for (const seg of sortedSegments) {
    if (!seg.actual_start) continue;
    if (new Date(seg.actual_start).getTime() <= spokenMs) {
      best = seg;
    }
  }
  return best;
}

/**
 * TranscriptPanel — live-updating transcript panel.
 *
 * 1. On mount: loads DB snapshot via GET /api/debates/[debateId]/transcript
 * 2. Subscribes to Supabase broadcast channel for live updates
 * 3. Renders segment header dividers between LD segments
 * 4. Auto-scrolls to bottom; shows "Back to live" button when scrolled up
 */
export function TranscriptPanel({
  debateId,
  speakers,
  segments,
  userRole,
  moderatorSide,
  token,
}: TranscriptPanelProps) {
  const [entries, setEntries] = useState<TranscriptEntryRow[]>([]);
  const [interims, setInterims] = useState<InterimState>(NO_INTERIMS);
  const [showModerator, setShowModerator] = useState(true);
  const [isFollowingLive, setIsFollowingLive] = useState(true);
  /** True while a transcript selection is being dragged or waits to be filed. */
  const [selectionHeld, setSelectionHeld] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The row currently lit by a reveal. */
  const [revealedId, setRevealedId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const isFollowingLiveRef = useRef(true);

  // Keep ref in sync with state (to avoid stale closure in callbacks)
  useEffect(() => {
    isFollowingLiveRef.current = isFollowingLive;
  }, [isFollowingLive]);

  // Load initial snapshot from DB
  useEffect(() => {
    fetch(`/api/debates/${debateId}/transcript`)
      .then(async r => {
        if (!r.ok) {
          const body = await r.text().catch(() => '');
          throw new Error(`Transcript fetch failed (${r.status}): ${body || r.statusText}`);
        }
        return r.json() as Promise<{ entries: TranscriptEntryRow[] }>;
      })
      .then(data => {
        // 🔴 Merged, not assigned (#236). The response is the whole debate now,
        // so it is in flight for longer, and a line committed while it was
        // would be dropped by a plain `setEntries(data.entries)` — present in
        // neither the snapshot nor the state it overwrote. The key is the
        // utterance, not the row id; see lib/transcript/merge-entries.ts.
        setEntries(prev => mergeEntries(prev, data.entries));
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : 'Failed to load transcript';
        setLoadError(msg);
        console.error('[TranscriptPanel] snapshot error:', err);
      });
  }, [debateId]);

  // Scroll to bottom when entries or interims change while following live.
  //
  // 🔴 Not while someone is selecting text in the panel -- see
  // lib/transcript/auto-scroll.ts. Chasing new rows during a selection moved
  // the text under the cursor and fired the scroll event that dismisses the
  // '+ Rebuttal' popup, so quoting a line only worked when nobody was talking.
  useEffect(() => {
    if (shouldAutoScroll({ followingLive: isFollowingLiveRef.current, selectionHeld }) && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries, interims, selectionHeld]);

  // Catch up once the selection is released, so letting go does not leave the
  // reader stranded mid-transcript with live speech running on without them.
  useEffect(() => {
    if (!selectionHeld && isFollowingLiveRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [selectionHeld]);

  // 🔴 #243. A rebuttal item's timestamp asks the transcript to show the line
  // it quotes. Three things have to happen in this order, and the order is
  // the whole of it.
  //
  // The target is resolved in `entries`, never in the DOM: with "Hide
  // moderator" on, a moderator row — which a note can perfectly well anchor
  // to — is not rendered at all, so the DOM cannot be asked what it is.
  //
  // Follow-live is released BEFORE the scroll, because the panel chases every
  // new row and every interim to the bottom; leaving it on throws the reader
  // back to the live edge a moment after they arrive, which is worse than not
  // moving them. Releasing it also raises "Back to live ↓", which is the way
  // back.
  //
  // 🔴 A target that is in no row changes NOTHING — not even follow-live. A
  // jump that silently drops the reader out of live and moves nothing is
  // worse than one that does nothing at all.
  //
  // ⚠ Two ways to reach it, and an earlier version of this comment claimed
  // only the first:
  //
  //  1. A note quoting a line that was never persisted. There is no row to
  //     go to, ever; a spinner would be pretending there is one.
  //  2. A click that beats the snapshot. `entries` starts empty and is
  //     filled by the fetch above, which since #236 carries the whole debate
  //     and so is in flight for longer, while the checklist renders from the
  //     notes store on its own schedule. So in the first moments of a page
  //     a jump is a dead click, and clicking again a second later works.
  //     On the cockpit the zone still unfolds, because `CockpitShell`
  //     subscribes unconditionally — the screen changes, but not in the way
  //     that was asked for.
  //
  // (2) is worth closing by holding the id and retrying once the snapshot
  // merges; it is not closed here. Measured cost: one dead click, only in
  // the seconds before the transcript arrives, and self-correcting.
  //
  // The observer delay (#151) needs no handling here. The rebuttal checklist
  // renders only for a debater, a debater's surfaces mount no
  // `PlaybackOffsetProvider`, and the snapshot fetch is not delayed in any
  // case — so a persisted row, the only kind a note can anchor to, is always
  // already present. See the design doc, §7.2.
  useEffect(() => {
    return onTranscriptReveal(({ entryId }) => {
      const target = entries.find(e => e.id === entryId);
      if (!target) return;

      if (!showModerator && speakers[target.speaker_id]?.role === 'moderator') {
        setShowModerator(true);
      }

      isFollowingLiveRef.current = false;
      setIsFollowingLive(false);
      setRevealedId(entryId);
    });
  }, [entries, speakers, showModerator]);

  // The scroll and the fade both hang off the lit row, in one effect that
  // sets no state of its own — `react-hooks/set-state-in-effect` refuses the
  // two-state version, and this is the better shape anyway.
  //
  // It has to be an effect rather than part of the handler above: turning the
  // moderator back on only puts that row in the DOM on the next render, and
  // scrolling to a row that does not exist yet finds nothing.
  //
  // The timeout's cleanup is what both re-arms the fade for a second reveal
  // and cancels it on unmount. Revealing the row that is already lit does not
  // re-scroll, because `revealedId` has not changed — by then the reader is
  // looking at it.
  useLayoutEffect(() => {
    if (!revealedId) return;

    scrollRef.current
      ?.querySelector(`[data-transcript-entry-id="${revealedId}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });

    const id = setTimeout(() => setRevealedId(null), REVEAL_HIGHLIGHT_MS);
    return () => clearTimeout(id);
  }, [revealedId]);

  // Handle scroll: pause auto-scroll when user scrolls up
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    if (atBottom !== isFollowingLiveRef.current) {
      isFollowingLiveRef.current = atBottom;
      setIsFollowingLive(atBottom);
    }
  }, []);

  // Broadcast callbacks
  // 🔴 The mirror of the snapshot merge, and the half that bites hardest here
  // (#236). The worker INSERTs before it broadcasts, so a row can already be in
  // the snapshot; behind a delayed video the broadcast copy is then held five
  // to thirty seconds (#151) and released long after the snapshot merged.
  // Appending it blind renders the utterance twice, under two different React
  // keys — uuid and synthetic — so React cannot collapse them.
  //
  // 🔴 Not `mergeEntries(prev, [newEntry])`: there the incoming row wins, which
  // would overwrite the database row's uuid with the synthetic id and strip the
  // quote anchor off a line that already had one. Here the row already on
  // screen is the one to keep.
  const onFinal = useCallback((entry: FinalEntry) => {
    const newEntry: TranscriptEntryRow = finalEntryToRow(entry);
    setEntries(prev =>
      prev.some(e => e.speaker_id === entry.speakerId && e.spoken_at === entry.spokenAt)
        ? prev
        : [...prev, newEntry],
    );
    setInterims(prev => dropInterim(prev, entry.speakerId));
  }, []);

  // 🔴 Stamped with the arrival time, never with `spoken_at`. On the observer
  // page this callback runs when the delay line releases the message, which is
  // as far behind the words as the video is (#151) — the staleness window is
  // counted from there. See `lib/transcript/interim-state.ts`.
  const onInterim = useCallback((entry: InterimEntry) => {
    setInterims(prev => putInterim(prev, entry.speakerId, entry.text, Date.now()));
  }, []);

  // 🔴 Not `useTranscriptSync` directly. On the observer page the picture is
  // five to thirty seconds behind the room while these messages are under a
  // second behind it, so delivering them as they arrive shows the viewer a
  // rebuttal before they watch it delivered (#151). This wrapper holds each
  // message for however far behind the video currently is — and that is 0 on
  // the speaker and moderator surfaces, where it is the old hook exactly.
  useDelayedTranscriptSync(debateId, onFinal, onInterim);

  // 🔴 #220. Two erasers for a partial, because the final that was supposed to
  // replace it may never arrive, and neither eraser covers the other's case.
  //
  // The clock catches a speaker who trails off inside a segment. It has to be
  // an interval rather than a check at render time: a dead partial produces no
  // messages by definition, so without a tick nothing would re-render to
  // notice it had gone quiet.
  useEffect(() => {
    const id = setInterval(
      () => setInterims(prev => pruneInterims(prev, Date.now())),
      INTERIM_PRUNE_POLL_MS,
    );
    return () => clearInterval(id);
  }, []);

  // The segment change catches a speaker cut off by the floor moving, which
  // happens before the clock above could run out. It matters more than it
  // looks: the partials render after every committed row AND after every
  // segment header, so one carried across a boundary is not just stale, it is
  // filed under a segment in which it was never spoken.
  //
  // Adjusted during render rather than in an effect — React's own pattern for
  // resetting state when a prop changes, and `react-hooks/set-state-in-effect`
  // refuses the effect form. It is also the better of the two here: an effect
  // would paint the stale partial once under the new segment's header before
  // clearing it, which is the exact frame this is meant to prevent.
  const startedSegments = sortStartedSegments(segments);
  const currentSegmentId = startedSegments[startedSegments.length - 1]?.id ?? null;
  const [lastSegmentId, setLastSegmentId] = useState(currentSegmentId);
  if (lastSegmentId !== currentSegmentId) {
    setLastSegmentId(currentSegmentId);
    setInterims(NO_INTERIMS);
  }

  // The moderator is in the transcript, because they run the debate out loud
  // and a record without them is not a record of what happened. But a reader
  // following the argument often wants only the two speakers, so it can be
  // turned off. Filtering happens before the merge below, so hiding the
  // moderator correctly rejoins a speaker's lines either side of them.
  const visibleEntries = showModerator
    ? entries
    : entries.filter(e => speakers[e.speaker_id]?.role !== 'moderator');

  // Segment headers interleaved with speaker cards. See
  // `lib/transcript/render-items.ts` — a card covers many rows and keeps each
  // one addressable, which is what lets a quote anchor to the right line.
  const renderItems = buildTranscriptRenderItems(visibleEntries, segments);

  const hasInterims = Object.keys(interims).length > 0;
  const isEmpty = visibleEntries.length === 0 && !hasInterims;
  const moderatorHasSpoken = entries.some(e => speakers[e.speaker_id]?.role === 'moderator');

  const scrollToBottom = useCallback(() => {
    isFollowingLiveRef.current = true;
    setIsFollowingLive(true);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, []);

  return (
    <div className="relative h-full flex flex-col">
      {/* Only offered once the moderator has actually said something — a toggle
          for an empty category is noise. */}
      {moderatorHasSpoken && (
        <div className="shrink-0 flex justify-end border-b border-slate-800 px-3 py-1.5">
          <button
            type="button"
            onClick={() => setShowModerator(v => !v)}
            aria-pressed={showModerator}
            className={`rounded-full px-2.5 py-1 text-xs transition ${
              showModerator
                ? 'bg-slate-700 text-slate-100 hover:bg-slate-600'
                : 'bg-slate-900 text-slate-500 hover:text-slate-300'
            }`}
          >
            {showModerator ? 'Hide moderator' : 'Show moderator'}
          </button>
        </div>
      )}

      {/* Scrollable content area */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto min-h-0"
      >
        {loadError && (
          <div className="px-3 py-2 text-xs text-red-400">
            {loadError}
          </div>
        )}

        {isEmpty && !loadError && (
          <p className="px-3 py-4 text-slate-500 text-sm">
            Transcript will appear here when speakers begin.
          </p>
        )}

        {renderItems.map((item, idx) => {
          if (item.type === 'header') {
            return (
              <div
                key={`header-${item.segment.id}`}
                className="py-2 px-2 mt-3 mb-1 border-b border-slate-700"
              >
                <span className="text-slate-400 text-xs font-semibold uppercase tracking-wide">
                  {item.segment.name} — {formatDuration(item.segment.allocated_seconds)}
                </span>
              </div>
            );
          }
          const speaker = speakers[item.speakerId];
          return (
            <TranscriptEntry
              key={item.paragraphs[0]?.[0]?.id ?? idx}
              entry={{
                speakerId: item.speakerId,
                debateTimeMmss: item.debateTimeMmss,
                paragraphs: item.paragraphs,
              }}
              speaker={speaker}
              revealedEntryId={revealedId}
            />
          );
        })}

        {/* Interim (partial) results — rendered at bottom, ephemeral */}
        {hasInterims && (
          <div className="px-3 py-2 space-y-1">
            {Object.entries(interims).map(([speakerId, { text }]) => {
              const speaker = speakers[speakerId];
              // Interims are rendered apart from the merged list, so the
              // moderator filter has to be applied here too — otherwise
              // hiding them still leaks their speech while they are talking.
              if (!showModerator && speaker?.role === 'moderator') return null;
              return (
                <p key={speakerId} className="text-slate-400 italic text-sm leading-snug">
                  {speaker?.displayName ?? 'Unknown'}: {text}
                </p>
              );
            })}
          </div>
        )}
      </div>

      {/* Back to live button — shown when user has scrolled up */}
      {!isFollowingLive && (
        <div className="absolute bottom-2 right-2">
          <button
            onClick={scrollToBottom}
            className="bg-blue-600 hover:bg-blue-500 text-white text-xs px-3 py-1.5 rounded-full shadow-lg transition-colors"
          >
            Back to live ↓
          </button>
        </div>
      )}

      {/* Debaters only: turn a transcript selection into a rebuttal note. */}
      {viewerDebates(userRole, moderatorSide) && token && (
        <TranscriptSelectionPopup
          debateId={debateId}
          token={token}
          containerRef={scrollRef}
          onHoldChange={setSelectionHeld}
        />
      )}
    </div>
  );
}
