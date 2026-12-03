import { describe, expect, it } from 'vitest';
import { phaseKey, resolveCockpitPanels } from './cockpit-focus';

const base = {
  viewerRole: 'affirmative' as const,
  segmentStatus: 'active' as const,
  activeSegmentId: 'seg-1',
  override: null,
};

describe('resolveCockpitPanels', () => {
  it('folds both panels away while the floor is yours', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'affirmative_constructive' }))
      .toEqual({ transcript: false, notes: false });
  });

  it('opens both while the other side speaks', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'negative_constructive' }))
      .toEqual({ transcript: true, notes: true });
  });

  /** Cross-examination is answering, not writing. */
  it('opens only the transcript during cross-examination', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'cross_examination_by_neg' }))
      .toEqual({ transcript: true, notes: false });
  });

  it('opens both while the moderator has the clock paused', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: 'affirmative_rebuttal_1', segmentStatus: 'paused' }))
      .toEqual({ transcript: true, notes: true });
  });

  /** A moderator never holds the floor, so nothing should ever recede. */
  it('keeps both open for the moderator on the segment they are running', () => {
    expect(resolveCockpitPanels({ ...base, viewerRole: 'moderator', segmentType: 'affirmative_constructive' }))
      .toEqual({ transcript: true, notes: true });
  });

  /** Review Focus 3. */
  it('opens both when no segment is running', () => {
    expect(resolveCockpitPanels({ ...base, segmentType: null, segmentStatus: null, activeSegmentId: null }))
      .toEqual({ transcript: true, notes: true });
  });

  it('honours an override made during this phase', () => {
    expect(resolveCockpitPanels({
      ...base,
      segmentType: 'affirmative_constructive',
      override: { phaseKey: phaseKey('seg-1', 'active'), transcript: true, notes: null },
    })).toEqual({ transcript: true, notes: false });
  });

  /** Review Focus 4. An override made three segments ago is not an opinion about this one. */
  it('ignores an override made during a different segment', () => {
    expect(resolveCockpitPanels({
      ...base,
      segmentType: 'affirmative_constructive',
      override: { phaseKey: phaseKey('seg-0', 'active'), transcript: true, notes: true },
    })).toEqual({ transcript: false, notes: false });
  });

  /**
   * A pause is a phase change even though the segment id has not moved.
   * Someone who collapsed their notes to concentrate gets them back.
   */
  it('drops an override from the speaking phase when the clock stops', () => {
    expect(resolveCockpitPanels({
      ...base,
      segmentType: 'affirmative_constructive',
      segmentStatus: 'paused',
      override: { phaseKey: phaseKey('seg-1', 'active'), transcript: false, notes: false },
    })).toEqual({ transcript: true, notes: true });
  });
});
