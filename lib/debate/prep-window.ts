import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';
import { LD_SEGMENTS, type BetweenSegments } from './segments';

export interface PrepWindow {
  segmentId: string;
  ownerRole: 'affirmative' | 'negative';
  /** The owning seat. Always present — the row is created with the debate. */
  ownerSpeakerId: string;
  /** null until somebody claims that seat. The moderator can still grant the prep. */
  ownerUserId: string | null;
}

/**
 * The prep window open right now, or null. A window exists only when the
 * debate's setting is `prep`, no segment is running, and the next upcoming
 * segment has a prep owner whose seat exists.
 */
export function prepWindow(input: {
  betweenSegments: BetweenSegments;
  segments: DebateSegmentRow[];
  speakers: DebateSpeakerRow[];
}): PrepWindow | null {
  const { betweenSegments, segments, speakers } = input;
  if (betweenSegments !== 'prep') return null;
  if (segments.some(s => s.status === 'active' || s.status === 'paused')) return null;

  const next = segments
    .filter(s => s.status === 'upcoming')
    .sort((a, b) => a.sequence_order - b.sequence_order)[0];
  if (!next) return null;

  const definition = LD_SEGMENTS.find(s => s.segmentType === next.segment_type);
  const ownerRole = definition?.prepOwnerRole;
  if (!ownerRole) return null;

  const seat = speakers.find(s => s.role === ownerRole);
  if (!seat) return null;

  return {
    segmentId: next.id,
    ownerRole,
    ownerSpeakerId: seat.id,
    ownerUserId: seat.user_id,
  };
}
