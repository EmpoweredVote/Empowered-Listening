import { describe, it, expect } from 'vitest';
import { LD_SEGMENTS, cxQuestionerRole } from './segments';

describe('LD_SEGMENTS prep ownership', () => {
  it('prep belongs to whoever drives the coming segment', () => {
    expect(LD_SEGMENTS.map(s => s.prepOwnerRole)).toEqual([
      null, 'negative', 'negative', 'affirmative', 'affirmative', 'negative', 'affirmative',
    ]);
  });

  it('each side gets three prep windows', () => {
    const owners = LD_SEGMENTS.map(s => s.prepOwnerRole);
    expect(owners.filter(r => r === 'affirmative')).toHaveLength(3);
    expect(owners.filter(r => r === 'negative')).toHaveLength(3);
  });
});

describe('cxQuestionerRole', () => {
  it('names the side that asks the questions in each cross-examination', () => {
    expect(cxQuestionerRole('cross_examination_by_neg')).toBe('negative');
    expect(cxQuestionerRole('cross_examination_by_aff')).toBe('affirmative');
  });

  it('is null for every segment that is not a cross-examination', () => {
    for (const s of LD_SEGMENTS) {
      if (s.abbreviation === 'CX') continue;
      expect(cxQuestionerRole(s.segmentType)).toBeNull();
    }
  });

  /**
   * 🔴 The questioner is the side whose prep leads into the CX, and that is
   * not a coincidence — you prepare the questions you are about to ask. They
   * are kept as two fields rather than one because they answer different
   * questions and only agree on these two rows.
   */
  it('agrees with prepOwnerRole on the two cross-examinations', () => {
    for (const s of LD_SEGMENTS) {
      if (s.abbreviation !== 'CX') continue;
      expect(cxQuestionerRole(s.segmentType)).toBe(s.prepOwnerRole);
    }
  });
});
