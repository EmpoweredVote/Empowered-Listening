// Stands in for: GET /api/debates/[debateId]/observer-snapshot and
// GET /api/debates/[debateId]/transcript — served by the API, but reading them
// needs database access. Used only by the local-only role previews
// (app/preview/*/page.dev.tsx), never by a real page.
//
// Speakers carry role labels, not names, and transcript lines are marked as
// sample text, so nothing here can be mistaken for a real debate.

import { LD_SEGMENTS } from '@/lib/debate/segments';
import type { DebateRow, DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';
import type { RenderEntryRow } from '@/lib/transcript/render-items';

export const PREVIEW_DEBATE_ID = 'preview';
export const PREVIEW_TOPIC = 'Should cities implement congestion pricing?';

const AFF = 'preview-speaker-aff';
const NEG = 'preview-speaker-neg';
const MOD = 'preview-speaker-mod';

const speakers: DebateSpeakerRow[] = [
  { id: AFF, role: 'affirmative', display_name: 'Affirmative speaker' },
  { id: NEG, role: 'negative', display_name: 'Negative speaker' },
  { id: MOD, role: 'moderator', display_name: 'Moderator' },
].map((s) => ({
  ...s,
  role: s.role as DebateSpeakerRow['role'],
  debate_id: PREVIEW_DEBATE_ID,
  user_id: null,
  bonus_time_seconds: 60,
  prep_time_seconds: 240,
  livekit_identity: s.id,
}));

/** Segments 1 and 2 finished, segment 3 running with this many seconds left. */
const ACTIVE_SEQUENCE = 3;
const ACTIVE_REMAINING_SECONDS = 4 * 60 + 12;

function speakerFor(role: string): string | null {
  if (role === 'affirmative') return AFF;
  if (role === 'negative') return NEG;
  return null; // cross-examination: both speakers
}

/** A snapshot timed from `nowMs`, so the countdown is live when the preview opens. */
export function buildPreviewSnapshot(nowMs: number): {
  debate: DebateRow;
  segments: DebateSegmentRow[];
  speakers: DebateSpeakerRow[];
} {
  const active = LD_SEGMENTS[ACTIVE_SEQUENCE - 1];
  const activeStartMs = nowMs - (active.allocatedSeconds - ACTIVE_REMAINING_SECONDS) * 1000;

  // Walk backwards from the active segment to give earlier ones real start/end times.
  const startMs: number[] = [];
  let cursor = activeStartMs;
  for (let i = ACTIVE_SEQUENCE - 2; i >= 0; i--) {
    cursor -= LD_SEGMENTS[i].allocatedSeconds * 1000;
    startMs[i] = cursor;
  }
  startMs[ACTIVE_SEQUENCE - 1] = activeStartMs;

  const segments: DebateSegmentRow[] = LD_SEGMENTS.map((s, i) => {
    const seq = s.sequenceOrder;
    const status: DebateSegmentRow['status'] =
      seq < ACTIVE_SEQUENCE ? 'completed' : seq === ACTIVE_SEQUENCE ? 'active' : 'upcoming';
    const start = startMs[i];
    return {
      id: `preview-segment-${seq}`,
      debate_id: PREVIEW_DEBATE_ID,
      segment_type: s.segmentType,
      speaker_id: speakerFor(s.activeSpeakerRole),
      sequence_order: seq,
      allocated_seconds: s.allocatedSeconds,
      bonus_seconds_used: 0,
      actual_start: start !== undefined ? new Date(start).toISOString() : null,
      actual_end:
        status === 'completed' ? new Date(start + s.allocatedSeconds * 1000).toISOString() : null,
      status,
      end_time: status === 'active' ? new Date(nowMs + ACTIVE_REMAINING_SECONDS * 1000).toISOString() : null,
      prep_time_end_time: null,
      paused_remaining_seconds: null,
      prep_speaker_id: null,
      prep_started_at: null,
      prep_paused_at: null,
      prep_pool_seconds_used: 0,
      prep_bonus_seconds_used: 0,
    };
  });

  return {
    debate: {
      id: PREVIEW_DEBATE_ID,
      status: 'live',
      livekit_room_name: null,
      between_segments: 'prep',
      idle_warning_expires_at: null,
    },
    segments,
    speakers,
  };
}

/** Sample transcript rows, one or two per finished or running segment. */
export function buildPreviewTranscript(segments: DebateSegmentRow[]): RenderEntryRow[] {
  const lines: Array<[number, string, number, string]> = [
    // [segment sequence, speaker id, seconds into the segment, text]
    [1, MOD, 2, 'Sample transcript. The moderator opens the debate and introduces the resolution.'],
    [1, AFF, 20, 'Sample transcript. The affirmative states the resolution and previews three arguments for it.'],
    [1, AFF, 140, 'Sample transcript. The first argument is laid out, with the evidence behind it.'],
    [2, NEG, 10, 'Sample transcript. The negative asks the affirmative to clarify a claim from the opening.'],
    [2, AFF, 35, 'Sample transcript. The affirmative answers and points back to the evidence.'],
    [3, NEG, 15, 'Sample transcript. The negative opens its case and names its own framework.'],
    [3, NEG, 120, 'Sample transcript. The negative responds directly to the affirmative’s first argument.'],
  ];

  return lines.flatMap(([seq, speakerId, offset, text], i) => {
    const seg = segments.find((s) => s.sequence_order === seq);
    if (!seg?.actual_start) return [];
    const spokenMs = new Date(seg.actual_start).getTime() + offset * 1000;
    const debateStartMs = new Date(segments[0].actual_start!).getTime();
    const elapsed = Math.max(0, Math.round((spokenMs - debateStartMs) / 1000));
    return [
      {
        id: `preview-line-${i}`,
        speaker_id: speakerId,
        text,
        spoken_at: new Date(spokenMs).toISOString(),
        debate_time_mmss: `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`,
      },
    ];
  });
}
