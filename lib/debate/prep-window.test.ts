import { describe, it, expect } from 'vitest';
import { prepWindow } from './prep-window';
import type { BetweenSegments, LDSegmentType } from './segments';
import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const AFF_SEAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEG_SEAT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MOD_SEAT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const AFF_USER = '11111111-1111-4111-8111-111111111111';

const ORDER: LDSegmentType[] = [
  'affirmative_constructive',
  'cross_examination_by_neg',
  'negative_constructive',
  'cross_examination_by_aff',
  'affirmative_rebuttal_1',
  'negative_rebuttal',
  'affirmative_rebuttal_2',
];

function segment(
  sequence: number,
  status: DebateSegmentRow['status'] = 'upcoming',
): DebateSegmentRow {
  return {
    id: `seg-${sequence}`,
    debate_id: DEBATE,
    segment_type: ORDER[sequence - 1],
    speaker_id: null,
    sequence_order: sequence,
    allocated_seconds: 180,
    bonus_seconds_used: 0,
    actual_start: null,
    actual_end: null,
    status,
    end_time: null,
    prep_time_end_time: null,
    paused_remaining_seconds: null,
    prep_speaker_id: null,
  } as DebateSegmentRow;
}

function allUpcoming(): DebateSegmentRow[] {
  return ORDER.map((_, i) => segment(i + 1));
}

/** Segments 1..n completed, the rest upcoming. */
function completedThrough(n: number): DebateSegmentRow[] {
  return ORDER.map((_, i) => segment(i + 1, i + 1 <= n ? 'completed' : 'upcoming'));
}

function speaker(
  id: string,
  role: DebateSpeakerRow['role'],
  user_id: string | null,
): DebateSpeakerRow {
  return {
    id,
    debate_id: DEBATE,
    user_id,
    role,
    display_name: role,
    bonus_time_seconds: 60,
    prep_time_seconds: 240,
    livekit_identity: `${role}-${id}`,
  };
}

const SPEAKERS: DebateSpeakerRow[] = [
  speaker(AFF_SEAT, 'affirmative', AFF_USER),
  speaker(NEG_SEAT, 'negative', null),
  speaker(MOD_SEAT, 'moderator', null),
];

function window(
  segments: DebateSegmentRow[],
  betweenSegments: BetweenSegments = 'prep',
  speakers: DebateSpeakerRow[] = SPEAKERS,
) {
  return prepWindow({ betweenSegments, segments, speakers });
}

describe('prepWindow', () => {
  it('no window before the affirmative constructive', () => {
    expect(window(allUpcoming())).toBeNull();
  });

  it('the window is the next upcoming segment when nothing is running', () => {
    // Segments 1 and 2 are done; segment 3 (negative constructive) is next,
    // so the negative debater owns the prep before it.
    expect(window(completedThrough(2))).toEqual({
      segmentId: 'seg-3',
      ownerRole: 'negative',
      ownerSpeakerId: NEG_SEAT,
      ownerUserId: null,
    });
  });

  it('no window while a segment is running', () => {
    const segments = completedThrough(2);
    segments[2] = segment(3, 'active');
    expect(window(segments)).toBeNull();
  });

  it('no window when the setting is moderator', () => {
    expect(window(completedThrough(2), 'moderator')).toBeNull();
  });

  it('no window when the setting is none', () => {
    expect(window(completedThrough(2), 'none')).toBeNull();
  });

  it('an unclaimed owning seat gives a window with a null user id', () => {
    const result = window(completedThrough(2));
    expect(result?.ownerSpeakerId).toBe(NEG_SEAT);
    expect(result?.ownerUserId).toBeNull();
  });

  it('a claimed owning seat carries the claimant user id', () => {
    const result = window(completedThrough(3));
    // Segment 4 is cross-examination by affirmative: affirmative owns it.
    expect(result).toEqual({
      segmentId: 'seg-4',
      ownerRole: 'affirmative',
      ownerSpeakerId: AFF_SEAT,
      ownerUserId: AFF_USER,
    });
  });

  it('no window when no speaker row exists for the owning role', () => {
    const withoutNegative = SPEAKERS.filter(s => s.role !== 'negative');
    expect(window(completedThrough(2), 'prep', withoutNegative)).toBeNull();
  });

  it('a cross-examination window belongs to the side asking the questions', () => {
    // Segment 2 is cross_examination_by_neg, so the negative side prepares.
    expect(window(completedThrough(1))?.ownerRole).toBe('negative');
    // Segment 4 is cross_examination_by_aff, so the affirmative side prepares.
    expect(window(completedThrough(3))?.ownerRole).toBe('affirmative');
  });
});
