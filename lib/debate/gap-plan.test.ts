import { describe, it, expect } from 'vitest';
import { gapPlan } from './gap-plan';
import { LD_SEGMENTS, type BetweenSegments, type LDSegmentType } from './segments';
import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const AFF_SEAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEG_SEAT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MOD_SEAT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NEG_USER = '22222222-2222-4222-8222-222222222222';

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
  overrides: Partial<DebateSegmentRow> = {},
): DebateSegmentRow {
  return {
    id: `seg-${sequence}`,
    debate_id: DEBATE,
    segment_type: ORDER[sequence - 1],
    speaker_id: null,
    sequence_order: sequence,
    allocated_seconds: LD_SEGMENTS[sequence - 1].allocatedSeconds,
    bonus_seconds_used: 0,
    actual_start: null,
    actual_end: null,
    status,
    end_time: null,
    prep_time_end_time: null,
    paused_remaining_seconds: null,
    prep_speaker_id: null,
    prep_started_at: null,
    ...overrides,
  } as DebateSegmentRow;
}

/** Segments 1..n completed, the rest upcoming. */
function completedThrough(n: number): DebateSegmentRow[] {
  return ORDER.map((_, i) => segment(i + 1, i + 1 <= n ? 'completed' : 'upcoming'));
}

function speaker(
  id: string,
  role: DebateSpeakerRow['role'],
  pools: { prep?: number; bonus?: number; user_id?: string | null } = {},
): DebateSpeakerRow {
  return {
    id,
    debate_id: DEBATE,
    user_id: pools.user_id === undefined ? NEG_USER : pools.user_id,
    role,
    display_name: role,
    bonus_time_seconds: pools.bonus ?? 60,
    prep_time_seconds: pools.prep ?? 240,
    livekit_identity: `lk-${role}`,
  };
}

function seats(
  neg: Partial<Parameters<typeof speaker>[2]> = {},
): DebateSpeakerRow[] {
  return [
    speaker(AFF_SEAT, 'affirmative'),
    speaker(NEG_SEAT, 'negative', neg),
    speaker(MOD_SEAT, 'moderator'),
  ];
}

/**
 * The gap after segment 2 (CX), whose coming segment is 3 (NC) and whose prep
 * window therefore belongs to the negative. Chosen over the gap after segment 1
 * because it is the ordinary case: a gap with an owner on both sides of it.
 */
function afterCX(input: {
  betweenSegments?: BetweenSegments;
  debateStatus?: 'scheduled' | 'live' | 'completed' | 'cancelled' | null;
  segments?: DebateSegmentRow[];
  speakers?: DebateSpeakerRow[];
}) {
  return gapPlan({
    // `in`, not `??`: `null` and `undefined` are both settings this function
    // must answer for — an unreadable debate row gives one or the other — so
    // the default may only apply when the key is genuinely absent.
    betweenSegments: 'betweenSegments' in input ? (input.betweenSegments as BetweenSegments) : 'prep',
    // `===  undefined`, not `??`: `null` is a status this function must answer
    // for — it is what the caller passes when the debate row could not be read
    // — and `??` would quietly replace it with the default.
    debateStatus: input.debateStatus === undefined ? 'live' : input.debateStatus,
    segments: input.segments ?? completedThrough(2),
    speakers: input.speakers ?? seats(),
    endedSequenceOrder: 2,
  });
}

describe('gapPlan', () => {
  it('starts prep when the coming window\'s owner has prep pool left', () => {
    expect(afterCX({ speakers: seats({ prep: 240, bonus: 60 }) })).toEqual({
      kind: 'prep',
      segmentId: 'seg-3',
      speakerId: NEG_SEAT,
    });
  });

  it('starts prep when the prep pool is empty but bonus remains', () => {
    expect(afterCX({ speakers: seats({ prep: 0, bonus: 18 }) })).toEqual({
      kind: 'prep',
      segmentId: 'seg-3',
      speakerId: NEG_SEAT,
    });
  });

  it('starts the next segment when both the owner\'s pools are empty', () => {
    expect(afterCX({ speakers: seats({ prep: 0, bonus: 0 }) })).toEqual({
      kind: 'start',
      segmentId: 'seg-3',
      durationSeconds: 7 * 60,
    });
  });

  it('floors each pool independently, so a negative one is never credit', () => {
    expect(afterCX({ speakers: seats({ prep: -30, bonus: 0 }) })).toEqual({
      kind: 'start',
      segmentId: 'seg-3',
      durationSeconds: 7 * 60,
    });
  });

  // §1.4 — a claimed seat and an occupied seat are different things
  it('starts prep when the owner seat exists but its user_id is null', () => {
    expect(afterCX({ speakers: seats({ user_id: null }) })).toEqual({
      kind: 'prep',
      segmentId: 'seg-3',
      speakerId: NEG_SEAT,
    });
  });

  it('starts the next segment under between_segments = "none"', () => {
    expect(afterCX({ betweenSegments: 'none' })).toEqual({
      kind: 'start',
      segmentId: 'seg-3',
      durationSeconds: 7 * 60,
    });
  });

  it('waits under between_segments = "moderator"', () => {
    expect(afterCX({ betweenSegments: 'moderator' })).toEqual({ kind: 'wait' });
  });

  // 🔴 The column is NOT NULL with a CHECK, but the caller reads it off a row
  // that may not be there, and the old `performSegmentEnd` tested
  // `=== 'none'` for exactly this reason: an unreadable setting must leave the
  // debate where it is, never advance it. Only the two settings that name an
  // outcome produce one.
  it.each([null, undefined, '', 'nonsense'])('waits when the setting is %s', (setting) => {
    expect(afterCX({ betweenSegments: setting as unknown as BetweenSegments })).toEqual({
      kind: 'wait',
    });
  });

  // Review Focus 1 — a missing seat must not strand the debate
  it('starts the next segment when the coming window has no owner seat', () => {
    const noNegative = [speaker(AFF_SEAT, 'affirmative'), speaker(MOD_SEAT, 'moderator')];
    expect(afterCX({ speakers: noNegative })).toEqual({
      kind: 'start',
      segmentId: 'seg-3',
      durationSeconds: 7 * 60,
    });
  });

  // Review Focus 2 — there is no segment 8
  it('waits when the segment that ended was the last one', () => {
    expect(
      gapPlan({
        betweenSegments: 'prep',
        debateStatus: 'live',
        segments: completedThrough(7),
        speakers: seats(),
        endedSequenceOrder: 7,
      }),
    ).toEqual({ kind: 'wait' });
  });

  it('waits when the debate status is "cancelled"', () => {
    expect(afterCX({ debateStatus: 'cancelled' })).toEqual({ kind: 'wait' });
  });

  it('waits when the debate status is "completed"', () => {
    expect(afterCX({ debateStatus: 'completed' })).toEqual({ kind: 'wait' });
  });

  it('waits when the debate status is "scheduled"', () => {
    expect(afterCX({ debateStatus: 'scheduled' })).toEqual({ kind: 'wait' });
  });

  it('waits when the debate status could not be read', () => {
    expect(afterCX({ debateStatus: null })).toEqual({ kind: 'wait' });
  });

  it('waits while another segment is active', () => {
    const segments = completedThrough(2);
    segments[3] = segment(4, 'active');
    expect(afterCX({ segments })).toEqual({ kind: 'wait' });
  });

  it('waits while another segment is paused', () => {
    const segments = completedThrough(2);
    segments[3] = segment(4, 'paused');
    expect(afterCX({ segments })).toEqual({ kind: 'wait' });
  });

  it('waits when a prep is already running on the next segment', () => {
    const segments = completedThrough(2);
    segments[2] = segment(3, 'upcoming', { prep_started_at: '2026-12-03T10:00:00Z' });
    expect(afterCX({ segments })).toEqual({ kind: 'wait' });
  });

  it('never targets a segment at or below endedSequenceOrder', () => {
    // Segment 2 is left upcoming even though it is the one that "ended", so a
    // plan that ignored endedSequenceOrder would aim straight back at it.
    const segments = ORDER.map((_, i) => segment(i + 1, i + 1 === 1 ? 'completed' : 'upcoming'));
    const plan = gapPlan({
      betweenSegments: 'none',
      debateStatus: 'live',
      segments,
      speakers: seats(),
      endedSequenceOrder: 2,
    });
    expect(plan).toEqual({ kind: 'start', segmentId: 'seg-3', durationSeconds: 7 * 60 });
  });

  it('is pure: it does not mutate the arrays it is given', () => {
    const segments = completedThrough(2);
    const order = segments.map((s) => s.id);
    afterCX({ segments });
    expect(segments.map((s) => s.id)).toEqual(order);
  });
});
