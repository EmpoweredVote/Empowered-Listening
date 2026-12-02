'use client';

import React, { useRef, useState } from 'react';
import { useDebateStore } from '@/store/debateStore';
import { authFetch } from '@/lib/auth/client-session';
import { LD_SEGMENTS } from '@/lib/debate/segments';
import {
  END_DEBATE_IDLE,
  endDebateView,
  endFailed,
  endSucceeded,
  pressEnd,
  type EndDebateState,
  type EndOutcome,
} from '@/lib/debate/end-debate-state';

interface ModeratorPanelProps {
  debateId: string;
}

/**
 * The moderator's run of show: start / end / repeat, prep per speaker, end
 * debate, cancel.
 *
 * It renders inside the cockpit's third zone (`RunOfShowZone`) and nowhere
 * else, so its surfaces are the dark ones that zone uses. It was a white card
 * on a light page until the cockpit landed; a white card dropped into
 * `slate-900` is the one thing on the page that does not belong to it.
 *
 * No clocks: the cockpit header carries the segment clock, the prep clock and
 * both bonus pools, for every seat. `SegmentTimer`, `PrepTimeDisplay` and
 * `BonusTimeDisplay` were deleted when it did.
 */

export function ModeratorPanel({ debateId }: ModeratorPanelProps) {

  // Track which speaker has an active prep session.
  // Cleared when prep ends (by either speaker clicking end, or the server resetting
  // segment status to 'active' via Realtime — we could sync from store.status but
  // local state is simpler since the moderator is the one driving).
  const [prepSpeakerId, setPrepSpeakerId] = useState<string | null>(null);
  // See lib/debate/end-debate-state.ts — a successful end is terminal here,
  // which is the whole point: the control must not go back to looking
  // untouched (#95).
  const [endState, setEndState] = useState<EndDebateState>(END_DEBATE_IDLE);
  // Shared across both PrepButtons — prevents concurrent prep API calls (double-click / both buttons).
  const prepBusyRef = useRef(false);
  // Blocks a second segment call while one is in flight. Two concurrent
  // `start` calls on 2026-11-18 both saw `livekit_egress_id IS NULL` and both
  // ran the Mux bootstrap, leaving two live streams behind (#99). A disabled
  // attribute alone does not close that window; a ref set synchronously does.
  const segmentBusyRef = useRef(false);
  const [segmentBusy, setSegmentBusy] = useState(false);

  const segments = useDebateStore(s => s.segments);
  const speakers = useDebateStore(s => s.speakers);
  const debateStatus = useDebateStore(s => s.debate?.status);
  const active = useDebateStore(s => s.getActiveSegment());
  const activeStatus = active?.status;

  // If the server resets the segment status away from 'paused' (e.g., via repeat
  // or end_segment), clear prepSpeakerId — prep is no longer active.
  if (prepSpeakerId && activeStatus !== 'paused') {
    // Use a setTimeout 0 for safety.
    setTimeout(() => setPrepSpeakerId(null), 0);
  }

  const allSegments = Object.values(segments).sort((a, b) => a.sequence_order - b.sequence_order);
  const nextUpcoming = allSegments.find(s => s.status === 'upcoming');
  const affSpeaker = Object.values(speakers).find(s => s.role === 'affirmative');
  const negSpeaker = Object.values(speakers).find(s => s.role === 'negative');

  function post(path: string, body: unknown) {
    return authFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async function call(path: string, body: unknown) {
    const res = await post(path, body);
    if (!res.ok) alert(`Error: ${await res.text()}`);
    return res;
  }

  /** Segment start / end / repeat — one at a time. */
  async function segmentAction(action: 'start' | 'end' | 'repeat', segment: { id: string }) {
    if (segmentBusyRef.current) return;
    segmentBusyRef.current = true;
    setSegmentBusy(true);
    try {
      await call(`/api/debates/${debateId}/segments/${segment.id}`, { action });
    } finally {
      segmentBusyRef.current = false;
      setSegmentBusy(false);
    }
  }

  async function endDebate(outcome: EndOutcome) {
    // Refused here rather than relying on the disabled attribute, so a press
    // that lands before React has re-rendered still cannot reach the route.
    const next = pressEnd(endState, debateStatus, outcome);
    if (next === endState) return;

    const verb = outcome === 'completed' ? 'finish' : 'cancel';
    if (!window.confirm(
      `This will ${verb} the debate and release the LiveKit egress, the Mux stream and the transcription worker. Continue?`,
    )) return;

    setEndState(next);
    try {
      const res = await post(`/api/debates/${debateId}/end`, { outcome });
      if (res.ok) {
        // Deliberately terminal. The debate's status will also arrive over
        // Realtime, but the moderator should not have to wait for that to
        // know the press landed.
        setEndState(s => endSucceeded(s));
      } else {
        const reason = await res.text().catch(() => res.statusText);
        setEndState(s => endFailed(s, reason));
      }
    } catch (err) {
      // A network failure means the teardown may not have run at all, so it
      // has to read as unfinished rather than as silence.
      setEndState(s => endFailed(s, err instanceof Error ? err.message : String(err)));
    }
  }

  const endView = endDebateView(endState, debateStatus);

  const activeMeta = active ? LD_SEGMENTS.find(m => m.segmentType === active.segment_type) : null;
  const upcomingMeta = nextUpcoming ? LD_SEGMENTS.find(m => m.segmentType === nextUpcoming.segment_type) : null;
  const displayMeta = activeMeta ?? upcomingMeta;

  return (
    <aside className="rounded-lg border border-slate-700 bg-slate-900 p-4 text-slate-200">
      <header className="mb-4">
        <h2 className="text-base font-semibold text-slate-100">Moderator controls</h2>
        <p className="text-sm text-slate-400">
          {displayMeta
            ? `Segment ${displayMeta.sequenceOrder}/7 — ${displayMeta.displayName}`
            : 'Debate complete'}
        </p>
      </header>

      <div className="flex flex-wrap gap-2">
        {active && (
          <>
            <button
              onClick={() => segmentAction('end', active)}
              disabled={segmentBusy}
              className="rounded bg-slate-700 px-3 py-1.5 text-sm text-white hover:bg-slate-600 disabled:opacity-50">
              End segment
            </button>
            <button
              onClick={() => segmentAction('repeat', active)}
              disabled={segmentBusy}
              className="rounded bg-amber-600 px-3 py-1.5 text-sm text-white disabled:opacity-50">
              Repeat segment
            </button>
          </>
        )}
        {nextUpcoming && !active && (
          <button
            onClick={() => segmentAction('start', nextUpcoming)}
            disabled={segmentBusy}
            className="rounded bg-emerald-600 px-3 py-1.5 text-sm text-white disabled:opacity-50">
            {segmentBusy ? 'Starting…' : `Start segment ${nextUpcoming.sequence_order}/7`}
          </button>
        )}
      </div>

      <div className="mt-4 border-t border-slate-700 pt-4">
        <h3 className="text-sm font-semibold text-slate-200">Prep time</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {affSpeaker && (
            <PrepButton
              debateId={debateId}
              speaker={affSpeaker}
              segmentActive={!!active}
              prepSpeakerId={prepSpeakerId}
              prepBusyRef={prepBusyRef}
              onPrepStart={() => setPrepSpeakerId(affSpeaker.id)}
              onPrepEnd={() => setPrepSpeakerId(null)}
            />
          )}
          {negSpeaker && (
            <PrepButton
              debateId={debateId}
              speaker={negSpeaker}
              segmentActive={!!active}
              prepSpeakerId={prepSpeakerId}
              prepBusyRef={prepBusyRef}
              onPrepStart={() => setPrepSpeakerId(negSpeaker.id)}
              onPrepEnd={() => setPrepSpeakerId(null)}
            />
          )}
        </div>
      </div>

      {/* Ending a debate is what releases the LiveKit egress, the Mux stream
          and the transcription worker. Closing the tab does not, which is how
          one egress ran for six hours against an empty room. Kept in its own
          section, away from "End segment", because the two are a bad pair to
          confuse. */}
      <div className="mt-4 border-t border-slate-700 pt-4">
        <h3 className="text-sm font-semibold text-slate-200">End debate</h3>
        <p className="mt-1 text-xs text-slate-400">
          Releases the LiveKit egress, the Mux stream and the transcription worker. Closing this tab does not,
          and an egress left running keeps billing for an empty room.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            onClick={() => endDebate('completed')}
            disabled={endView.disabled}
            aria-busy={endState.phase === 'ending'}
            className="rounded bg-slate-700 px-3 py-1.5 text-sm text-white hover:bg-slate-600 disabled:opacity-50">
            {endView.finishLabel}
          </button>
          <button
            onClick={() => endDebate('cancelled')}
            disabled={endView.disabled}
            aria-busy={endState.phase === 'ending'}
            className="rounded border border-red-500 px-3 py-1.5 text-sm text-red-400 hover:bg-red-950 disabled:opacity-50">
            {endView.cancelLabel}
          </button>
        </div>

        {/* The acknowledgement the button press used to lack. `role="status"`
            so a screen reader hears it without the focus moving. */}
        {endView.status && (
          <p
            role="status"
            aria-live="polite"
            className={`mt-2 text-xs ${
              endView.status.tone === 'error'
                ? 'font-medium text-red-400'
                : endView.status.tone === 'done'
                  ? 'text-emerald-400'
                  : 'text-slate-400'
            }`}>
            {endView.status.message}
          </p>
        )}
      </div>
    </aside>
  );
}

interface PrepButtonProps {
  debateId: string;
  speaker: { id: string; display_name: string; prep_time_seconds: number };
  segmentActive: boolean;
  prepSpeakerId: string | null;
  prepBusyRef: React.RefObject<boolean>;
  onPrepStart: () => void;
  onPrepEnd: () => void;
}

function PrepButton({
  debateId, speaker, segmentActive, prepSpeakerId, prepBusyRef, onPrepStart, onPrepEnd,
}: PrepButtonProps) {
  const isThisSpeakersPrep = prepSpeakerId === speaker.id;
  const isAnyPrepActive = prepSpeakerId !== null;
  const action: 'start' | 'end' = isThisSpeakersPrep ? 'end' : 'start';

  async function go() {
    // Shared ref blocks concurrent calls from double-click or pressing both buttons.
    if (prepBusyRef.current) return;
    prepBusyRef.current = true;
    // Optimistic update — immediately disables the other button before fetch returns.
    if (action === 'start') onPrepStart();
    else onPrepEnd();

    const res = await authFetch(`/api/debates/${debateId}/prep`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, speakerId: speaker.id }),
    });
    if (!res.ok) {
      // Revert optimistic update on failure.
      if (action === 'start') onPrepEnd();
      else onPrepStart();
      alert(`Prep action failed: ${await res.text().catch(() => res.statusText)}`);
    }
    prepBusyRef.current = false;
  }

  const disabled =
    !segmentActive ||
    (action === 'start' && speaker.prep_time_seconds <= 0) ||
    (action === 'start' && isAnyPrepActive);

  return (
    <button
      onClick={go}
      disabled={disabled}
      className="rounded border border-slate-600 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50">
      {action === 'start' ? 'Start' : 'End'} prep — {speaker.display_name} ({speaker.prep_time_seconds}s pool)
    </button>
  );
}
