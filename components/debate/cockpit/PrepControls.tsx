'use client';

import { useRef, useState } from 'react';
import { authFetch } from '@/lib/auth/client-session';
import type { BonusPool } from '@/lib/debate/bonus-pools';
import type { DebateSpeakerRow } from '@/store/debateStore';

/**
 * Prep, on the cockpit header's bonus-pools row — one control per debater,
 * directly under the pool it spends from.
 *
 * It used to be a pair of buttons in a tabbed moderator panel, two clicks and
 * a context switch away from the clocks they change. A moderator deciding
 * whether to grant prep is reading the pools; the control belongs where that
 * reading happens.
 *
 * Timers are server-authoritative: this renders and posts, it never enforces.
 * It starts no interval — `CockpitShell` owns the single 200ms tick — and it
 * keeps no copy of whose prep is running. The panel it replaces did keep one,
 * in `useState`, and it drifted: a reload lost it, and the server clearing the
 * pause did not clear it.
 *
 * 🔴 **The reader rule.** Prep is running when the segment is `paused` with a
 * `prep_time_end_time`. `prep_speaker_id` names *which seat* it belongs to; it
 * never decides *that* prep is running. The column is not self-clearing —
 * `listening.start_segment`, `repeat_segment` and `end_segment` each take a
 * segment out of prep and leave the owner behind — so a segment running
 * normally can carry a stale owner, and a control keyed on
 * `prep_speaker_id !== null` would render a phantom prep beside a live clock.
 * That is why `prepRunning` is its own prop rather than something derived here
 * from the owner.
 */
export interface PrepControlsProps {
  debateId: string;
  /** Both debaters' pools, in the order the row above renders them. */
  pools: BonusPool[];
  /** Every seat, for `prep_time_seconds`. The moderator's own seat is not a pool. */
  speakers: DebateSpeakerRow[];
  /**
   * 🔴 `segment.status === 'paused' && segment.prep_time_end_time !== null`,
   * decided by the caller against the active segment. See the reader rule
   * above: this is the only thing that says prep is running.
   */
  prepRunning: boolean;
  /**
   * `segment.prep_speaker_id` — whose prep it is, and nothing more. Null while
   * `prepRunning` is true is a real state: a prep already under way when the
   * column landed has no recorded owner.
   */
  prepSpeakerId: string | null;
  /** `segment.status === 'active'`. Prep can only be started against one. */
  segmentActive: boolean;
  isModerator: boolean;
}

function formatPool(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

export function PrepControls({
  debateId,
  pools,
  speakers,
  prepRunning,
  prepSpeakerId,
  segmentActive,
  isModerator,
}: PrepControlsProps) {
  // The same synchronous guard the prep buttons in the moderator panel this
  // replaces carried, and shared across both for the same reason: `disabled`
  // does not take effect until React re-renders, so a double-click, or a
  // press on each button in the same frame, reached the route twice.
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function press(speakerId: string, action: 'start' | 'end') {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch(`/api/debates/${debateId}/prep`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, speakerId }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        setError(
          typeof body?.error === 'string'
            ? body.error
            : res.statusText || 'The press did not land',
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    // 🔴 Unlike the advance slot, a landed press comes straight back. The two
    // prep actions alternate on the same button — the moderator who just
    // started prep is the one who ends it — so holding the press spent would
    // leave the only control that ends prep disabled until the component
    // happened to remount.
    busyRef.current = false;
    setBusy(false);
  }

  // Whose prep, and only when there is one. Null here covers both "no prep"
  // and "prep whose owner was never recorded"; the two are told apart by
  // `prepRunning`.
  const owner = prepRunning ? prepSpeakerId : null;
  // 🔴 Owner-less means "no button here can claim it", not "the column is
  // null". `start_prep_time` takes whatever `p_speaker_id` a moderator sends,
  // so a running prep can name a seat that is not a debater — a moderator's
  // own seat id, say. Matching only on `null` left that prep with no notice
  // and no end button anywhere, while the header's prep clock counted down;
  // nothing ends prep server-side, so that is a debate stranded in prep.
  const unattributed = prepRunning && !pools.some(p => p.speakerId === prepSpeakerId);

  return (
    // 🔴 Reserved, not collapsed. Prep is startable only while a segment is
    // `active`, so buttons that appeared and vanished would reflow the header
    // at every segment boundary — moving the rail and the clock above them.
    // Fixed height, the same bargain `SegmentRail` makes for its elapsed line.
    <div data-prep-controls className="mt-1 flex h-7 items-center gap-3">
      {/* A prep already under way when `prep_speaker_id` landed names nobody.
          It is still prep, and saying so without a seat is the honest reading
          — the alternative, picking a seat, is the confusion this column was
          added to end. */}
      {unattributed && (
        <span
          data-prep-state="unattributed"
          className="shrink-0 text-[10px] uppercase tracking-wide text-sky-300"
        >
          Prep running
        </span>
      )}
      {pools.map(pool => {
        const speaker = speakers.find(s => s.id === pool.speakerId);
        const prepSeconds = speaker?.prep_time_seconds ?? 0;
        const name = speaker?.display_name || pool.displayName || pool.role;
        const mine = prepRunning && (unattributed || owner === pool.speakerId);
        const action: 'start' | 'end' = mine ? 'end' : 'start';
        const disabled =
          busy ||
          (action === 'start' && (!segmentActive || prepRunning || prepSeconds <= 0));

        return (
          <div
            key={pool.speakerId}
            data-prep-seat={pool.role}
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            {/* Everyone on the cockpit sees this; only the moderator gets the
                button beside it. The state is information, not participation. */}
            {owner === pool.speakerId && (
              <span
                data-prep-state="owned"
                className="truncate text-[10px] uppercase tracking-wide text-sky-300"
              >
                Prep · {name}
              </span>
            )}
            {isModerator && (
              <button
                type="button"
                data-prep-button={pool.speakerId}
                data-prep-action={action}
                onClick={() => void press(pool.speakerId, action)}
                disabled={disabled}
                aria-busy={busy}
                aria-label={`${action === 'start' ? 'Start' : 'End'} prep for ${name}`}
                className="ml-auto shrink-0 rounded border border-slate-600 px-2 py-0.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                {action === 'start' ? `Start prep ${formatPool(prepSeconds)}` : 'End prep'}
              </button>
            )}
          </div>
        );
      })}
      {/* In the row's own reserved height, so a failure does not grow the
          header and shift the rail and the clock mid-segment. */}
      {error && (
        <p role="alert" className="min-w-0 shrink truncate text-xs font-medium text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
