'use client';

import { create } from 'zustand';
import type { BetweenSegments, LDSegmentType } from '@/lib/debate/segments';
import { serverNow } from '@/lib/debate/clock';

export interface DebateSegmentRow {
  id: string;
  debate_id: string;
  segment_type: LDSegmentType;
  speaker_id: string | null;  // null for CX (both speakers)
  sequence_order: number;
  allocated_seconds: number;
  bonus_seconds_used: number;
  actual_start: string | null;
  actual_end: string | null;
  status: 'upcoming' | 'active' | 'completed' | 'paused';
  end_time: string | null;                   // from 02-01 migration
  prep_time_end_time: string | null;         // from 02-01 migration
  paused_remaining_seconds: number | null;   // from 02-01 migration
  /**
   * *Which seat* a prep clock belongs to. It never decides *that* prep is
   * running.
   *
   * 🔴 **The reader rule is `status === 'upcoming' && prep_started_at !== null`.**
   * Prep hangs on the segment it is prep *for*, so a running prep sits on an
   * `upcoming` row and leaves it upcoming; the segment begins for real when
   * prep ends.
   *
   * 🔴 **`paused` no longer means prep.** Nothing writes that state for prep
   * any more — `listening.start_prep_time`, which did, is dropped — and it is
   * being given a new and unrelated meaning: a moderator-pressed Pause for
   * interruptions, which debits nobody. A reader that still tests
   * `status === 'paused' && prep_time_end_time !== null` is reading the old
   * model and will be wrong about both states.
   *
   * Written by `listening.start_prep` and cleared by `listening.charge_prep`,
   * which every path that stops a prep clock goes through, so it survives a
   * moderator's reload — which the React state it replaced did not — and no
   * longer goes stale on a segment that has moved on.
   *
   * Read `prep_started_at` for whether prep is running, then read this for
   * whose it is.
   */
  prep_speaker_id: string | null;
  /**
   * When the prep before this segment started, on the server's clock, or null
   * when no prep is running. This is the whole of the accounting: the charge
   * is computed from it at the moment prep ends, by whichever path ends it, so
   * that correctness never depends on the server's force-end timer firing.
   */
  prep_started_at: string | null;
  /**
   * When the moderator paused that prep, or null when it is not paused (#163).
   *
   * 🔴 **A paused prep is still a prep.** The reader rule above is unchanged:
   * the row stays `upcoming` with `prep_started_at` set, so every control that
   * keys on "is there a prep here" still finds it. What changes is the clock —
   * read elapsed time through `prepElapsedMs`, which stops at this stamp,
   * rather than `now - prep_started_at`, which would keep counting through a
   * pause the server charges to nobody.
   */
  prep_paused_at: string | null;
  /** Seconds of prep before this segment drawn from the speaker's 4-minute pool. Accumulates across takes. */
  prep_pool_seconds_used: number;
  /**
   * Seconds of prep before this segment that spilled into the speaker's
   * 60-second bonus pool once the prep pool was empty. Deliberately separate
   * from `bonus_seconds_used`, which `repeat_segment` refunds: a retake must
   * not hand back seconds the debater genuinely spent thinking.
   */
  prep_bonus_seconds_used: number;
}

export interface DebateSpeakerRow {
  id: string;
  debate_id: string;
  user_id: string | null;
  role: 'affirmative' | 'negative' | 'moderator' | 'panelist';
  display_name: string;
  bonus_time_seconds: number;
  prep_time_seconds: number;
  livekit_identity: string;
}

export interface DebateRow {
  id: string;
  status: 'scheduled' | 'live' | 'completed' | 'cancelled';
  livekit_room_name: string | null;
  between_segments: BetweenSegments;
  idle_warning_expires_at: string | null;
}

interface DebateStoreState {
  debate: DebateRow | null;
  segments: Record<string, DebateSegmentRow>;   // keyed by segment id
  speakers: Record<string, DebateSpeakerRow>;   // keyed by speaker id
  snapshotError: string | null;                 // surface-able error from snapshot fetch

  // Derived getters (as plain fns — call with useDebateStore.getState())
  getActiveSegment(): DebateSegmentRow | null;
  getSegmentBySequenceOrder(n: number): DebateSegmentRow | null;
  computeRemainingMs(): number;          // main segment timer remaining; 0 when none active or paused

  // Realtime sync actions
  setInitialSnapshot(args: { debate: DebateRow; segments: DebateSegmentRow[]; speakers: DebateSpeakerRow[] }): void;
  setSnapshotError(message: string | null): void;
  applyDebateUpdate(row: DebateRow): void;
  applySegmentUpdate(row: DebateSegmentRow): void;
  applySpeakerUpdate(row: DebateSpeakerRow): void;
  reset(): void;
}

export const useDebateStore = create<DebateStoreState>((set, get) => ({
  debate: null,
  segments: {},
  speakers: {},
  snapshotError: null,

  getActiveSegment() {
    const segs = Object.values(get().segments);
    return segs.find(s => s.status === 'active' || s.status === 'paused') ?? null;
  },
  getSegmentBySequenceOrder(n) {
    return Object.values(get().segments).find(s => s.sequence_order === n) ?? null;
  },
  computeRemainingMs() {
    const active = get().getActiveSegment();
    if (!active || !active.end_time || active.status !== 'active') return 0;
    // serverNow(), never Date.now(): end_time is written on the server's
    // clock, so a browser whose clock is wrong counts down to the wrong
    // moment — and this value also drives auto-expire, so it decides when a
    // speaker is cut off, not just what they are shown.
    return Math.max(0, new Date(active.end_time).getTime() - serverNow());
  },

  setInitialSnapshot({ debate, segments, speakers }) {
    set({
      debate,
      segments: Object.fromEntries(segments.map(s => [s.id, s])),
      speakers: Object.fromEntries(speakers.map(s => [s.id, s])),
      snapshotError: null,  // clear on successful load
    });
  },
  setSnapshotError(message) {
    set({ snapshotError: message });
  },
  applyDebateUpdate(row) {
    set({ debate: row });
  },
  applySegmentUpdate(row) {
    set(state => ({ segments: { ...state.segments, [row.id]: row } }));
  },
  applySpeakerUpdate(row) {
    set(state => ({ speakers: { ...state.speakers, [row.id]: row } }));
  },
  reset() {
    set({ debate: null, segments: {}, speakers: {}, snapshotError: null });
  },
}));
