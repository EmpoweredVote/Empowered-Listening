export type LDSpeakerRole = 'affirmative' | 'negative' | 'both';

export type LDSegmentType =
  | 'affirmative_constructive'
  | 'cross_examination_by_neg'
  | 'negative_constructive'
  | 'cross_examination_by_aff'
  | 'affirmative_rebuttal_1'
  | 'negative_rebuttal'
  | 'affirmative_rebuttal_2';

export interface LDSegment {
  sequenceOrder: number;
  segmentType: LDSegmentType;
  displayName: string;
  abbreviation: string;
  activeSpeakerRole: LDSpeakerRole;
  allocatedSeconds: number;
  /**
   * Whose prep the gap before this segment belongs to. Not derivable from
   * `activeSpeakerRole`: a cross-examination is `'both'`, but its prep belongs
   * to the side asking the questions. `null` where no prep exists.
   */
  prepOwnerRole: 'affirmative' | 'negative' | null;
}

export const LD_SEGMENTS: readonly LDSegment[] = [
  {
    sequenceOrder: 1,
    segmentType: 'affirmative_constructive',
    displayName: 'Affirmative Constructive',
    abbreviation: 'AC',
    activeSpeakerRole: 'affirmative',
    allocatedSeconds: 6 * 60,
    prepOwnerRole: null,
  },
  {
    sequenceOrder: 2,
    segmentType: 'cross_examination_by_neg',
    displayName: 'Cross-Examination (Negative questions Affirmative)',
    abbreviation: 'CX',
    activeSpeakerRole: 'both',
    allocatedSeconds: 3 * 60,
    prepOwnerRole: 'negative',
  },
  {
    sequenceOrder: 3,
    segmentType: 'negative_constructive',
    displayName: 'Negative Constructive',
    abbreviation: 'NC',
    activeSpeakerRole: 'negative',
    allocatedSeconds: 7 * 60,
    prepOwnerRole: 'negative',
  },
  {
    sequenceOrder: 4,
    segmentType: 'cross_examination_by_aff',
    displayName: 'Cross-Examination (Affirmative questions Negative)',
    abbreviation: 'CX',
    activeSpeakerRole: 'both',
    allocatedSeconds: 3 * 60,
    prepOwnerRole: 'affirmative',
  },
  {
    sequenceOrder: 5,
    segmentType: 'affirmative_rebuttal_1',
    displayName: 'First Affirmative Rebuttal',
    abbreviation: '1AR',
    activeSpeakerRole: 'affirmative',
    allocatedSeconds: 4 * 60,
    prepOwnerRole: 'affirmative',
  },
  {
    sequenceOrder: 6,
    segmentType: 'negative_rebuttal',
    displayName: 'Negative Rebuttal',
    abbreviation: 'NR',
    activeSpeakerRole: 'negative',
    allocatedSeconds: 6 * 60,
    prepOwnerRole: 'negative',
  },
  {
    sequenceOrder: 7,
    segmentType: 'affirmative_rebuttal_2',
    displayName: 'Second Affirmative Rebuttal',
    abbreviation: '2AR',
    activeSpeakerRole: 'affirmative',
    allocatedSeconds: 3 * 60,
    prepOwnerRole: 'affirmative',
  },
] as const;

export const LD_TOTAL_SPEAKING_SECONDS = LD_SEGMENTS.reduce(
  (sum, s) => sum + s.allocatedSeconds,
  0,
);

export const LD_PREP_TIME_SECONDS = 4 * 60;

export const LD_BONUS_TIME_SECONDS = 60;

/**
 * The side that asks the questions in a cross-examination; `null` for every
 * segment that is not one.
 *
 * 🔴 **This is who may end a CX early**, and it lives here because
 * `lib/debate/segments.ts` is canonical and nothing should re-derive the
 * schedule (CLAUDE.md). `listening.end_segment` carries the same two-row
 * mapping in SQL, which is the gate that binds; this is the rendering and
 * early-refusal copy of it. If the two disagree, the SQL wins.
 *
 * It reads off the segment type rather than off `speaker_id IS NULL`, which
 * is what the rule used to key on. A CX has no `speaker_id` because the floor
 * is shared — but the *questioning* is not shared, and the witness must not be
 * able to cut the questioner off mid-question (*Chris, 2026-12-14*).
 *
 * It takes a plain string, not `LDSegmentType`, because its callers read a
 * `text` column out of the database and a row from an older or newer schedule
 * must answer `null` rather than fail to compile.
 */
export function cxQuestionerRole(segmentType: string): 'affirmative' | 'negative' | null {
  switch (segmentType) {
    case 'cross_examination_by_neg':
      return 'negative';
    case 'cross_examination_by_aff':
      return 'affirmative';
    default:
      return null;
  }
}

export function getSegmentBySequence(sequenceOrder: number): LDSegment {
  const s = LD_SEGMENTS[sequenceOrder - 1];
  if (!s || s.sequenceOrder !== sequenceOrder) {
    throw new Error(`Invalid LD sequence_order: ${sequenceOrder}`);
  }
  return s;
}

/**
 * What happens in the gap between one segment and the next, chosen when the
 * debate is created. `none`: the next segment starts the moment the last ends.
 * `moderator`: the gap is as long as the moderator takes. `prep`: the next
 * speaker may claim prep from their own pool.
 */
export type BetweenSegments = 'none' | 'moderator' | 'prep';
