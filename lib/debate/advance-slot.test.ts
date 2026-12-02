import { describe, it, expect } from 'vitest';
import { advanceSlot, type AdvanceSlotInput } from './advance-slot';
import type { DebateSegmentRow } from '@/store/debateStore';
import { LD_SEGMENTS } from './segments';

const MOD = { id: 'seat-mod', user_id: 'u-mod', role: 'moderator' };
const AFF = { id: 'seat-aff', user_id: 'u-aff', role: 'affirmative' };
const NEG = { id: 'seat-neg', user_id: 'u-neg', role: 'negative' };
const speakers = [MOD, AFF, NEG];

function segs(statuses: Partial<Record<number, DebateSegmentRow['status']>> = {}): DebateSegmentRow[] {
  return LD_SEGMENTS.map((def, i) => ({
    id: `seg-${i + 1}`,
    debate_id: 'd',
    segment_type: def.segmentType,
    speaker_id: def.segmentType.startsWith('cross') ? null : i % 2 === 0 ? AFF.id : NEG.id,
    sequence_order: i + 1,
    allocated_seconds: 60,
    bonus_seconds_used: 0,
    actual_start: null,
    actual_end: null,
    status: statuses[i + 1] ?? 'upcoming',
    end_time: null,
    prep_time_end_time: null,
    paused_remaining_seconds: null,
  })) as DebateSegmentRow[];
}

function input(over: Partial<AdvanceSlotInput> = {}): AdvanceSlotInput {
  return {
    debateStatus: 'live',
    segments: segs(),
    speakers,
    userId: MOD.user_id,
    viewerRole: 'moderator',
    isModerator: true,
    ...over,
  };
}

const asAff = { userId: AFF.user_id, viewerRole: 'affirmative' as const, isModerator: false };
const asNeg = { userId: NEG.user_id, viewerRole: 'negative' as const, isModerator: false };

describe('advanceSlot', () => {
  it('offers the moderator the first segment before kickoff', () => {
    expect(advanceSlot(input()).action).toEqual({
      kind: 'start',
      segmentId: 'seg-1',
      label: 'Start AC',
      busyLabel: 'Starting…',
    });
  });
  it('offers no start to a debater', () => {
    expect(advanceSlot(input(asAff)).action).toBeNull();
  });
  it('offers no start when the seat is unresolved even if viewerRole falls back to moderator', () => {
    expect(advanceSlot(input({ userId: null, viewerRole: 'moderator', isModerator: false })).action).toBeNull();
    expect(advanceSlot(input({ userId: null, viewerRole: 'moderator', isModerator: false })).repeat).toBeNull();
  });
  it('offers the floor-holder their end', () => {
    const r = advanceSlot(input({ ...asAff, segments: segs({ 1: 'active' }) }));
    expect(r.action).toEqual({
      kind: 'end',
      segmentId: 'seg-1',
      label: "I'm finished",
      busyLabel: 'Finishing…',
    });
  });
  it('offers the moderator an end while a segment runs', () => {
    const r = advanceSlot(input({ segments: segs({ 1: 'active' }) }));
    expect(r.action).toEqual({
      kind: 'end',
      segmentId: 'seg-1',
      label: 'End segment',
      busyLabel: 'Ending…',
    });
  });
  /**
   * 🔴 The busy label is role-aware for the same reason the idle one is: the
   * moderator is ending somebody else's speech. A speaker who presses "I'm
   * finished" and then reads "Ending…" has been handed the moderator's voice.
   * One running segment, two seats, two voices — in both states.
   */
  it("keeps the busy label in the viewer's own voice", () => {
    const segments = segs({ 1: 'active' });
    expect(advanceSlot(input({ ...asAff, segments })).action?.busyLabel).toBe('Finishing…');
    expect(advanceSlot(input({ segments })).action?.busyLabel).toBe('Ending…');
    // And the negative, on the cross-examination either debater may end.
    const cx = segs({ 1: 'completed', 2: 'active' });
    expect(advanceSlot(input({ ...asNeg, segments: cx })).action?.busyLabel).toBe('Finishing…');
    expect(advanceSlot(input({ segments: cx })).action?.busyLabel).toBe('Ending…');
  });

  it('offers both debaters an end during cross-examination', () => {
    const segments = segs({ 1: 'completed', 2: 'active' });
    expect(advanceSlot(input({ ...asAff, segments })).action?.kind).toBe('end');
    expect(advanceSlot(input({ ...asNeg, segments })).action?.kind).toBe('end');
  });
  it('offers nothing to the seat that does not hold the floor', () => {
    // One account holds both debating seats; the floor belongs to neither.
    const both = [
      { id: 'a', user_id: 'same', role: 'affirmative' },
      { id: 'b', user_id: 'same', role: 'negative' },
    ];
    const common = { speakers: both, userId: 'same', viewerRole: 'affirmative' as const, isModerator: false };
    const held = segs({ 1: 'active' }).map((s) => ({ ...s, speaker_id: 'b' }));
    expect(advanceSlot(input({ ...common, segments: held })).action?.kind).toBe('end');
    const other = held.map((s) => ({ ...s, speaker_id: 'c' }));
    expect(advanceSlot(input({ ...common, segments: other })).action).toBeNull();
  });
  it('offers the next start once a segment completes', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'completed' }) })).action).toEqual({
      kind: 'start',
      segmentId: 'seg-2',
      label: 'Start CX',
      busyLabel: 'Starting…',
    });
    expect(advanceSlot(input({ segments: segs({ 1: 'completed', 2: 'completed' }) })).action).toEqual({
      kind: 'start',
      segmentId: 'seg-3',
      label: 'Start NC',
      busyLabel: 'Starting…',
    });
  });
  it('offers nothing on a cancelled debate that still has upcoming segments', () => {
    expect(advanceSlot(input({ debateStatus: 'cancelled' }))).toEqual({ action: null, repeat: null });
  });
  it('offers nothing on a completed debate', () => {
    const segments = segs(Object.fromEntries(LD_SEGMENTS.map((_, i) => [i + 1, 'completed'])));
    expect(advanceSlot(input({ debateStatus: 'completed', segments }))).toEqual({ action: null, repeat: null });
  });
  it('offers nothing while a segment is paused for prep', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'paused' }) })).action).toBeNull();
    expect(advanceSlot(input({ ...asAff, segments: segs({ 1: 'paused' }) })).action).toBeNull();
  });
  it('offers the moderator a repeat of the running take', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'active' }) })).repeat).toEqual({
      segmentId: 'seg-1',
      label: 'Repeat AC',
    });
  });
  it('still offers a repeat of the take that just ended', () => {
    const r = advanceSlot(input({ segments: segs({ 1: 'completed', 2: 'completed' }) }));
    expect(r.action?.label).toBe('Start NC');
    expect(r.repeat).toEqual({ segmentId: 'seg-2', label: 'Repeat CX' });
    expect(advanceSlot(input({ segments: segs({ 1: 'completed' }) })).repeat?.label).toBe('Repeat AC');
  });
  it('offers no repeat to a debater', () => {
    expect(advanceSlot(input({ ...asAff, segments: segs({ 1: 'active' }) })).repeat).toBeNull();
  });
  it('offers no repeat before any segment has started', () => {
    expect(advanceSlot(input()).repeat).toBeNull();
  });
  it('returns the empty state for no segments and a null status', () => {
    expect(advanceSlot(input({ segments: [], debateStatus: null }))).toEqual({ action: null, repeat: null });
  });
});
