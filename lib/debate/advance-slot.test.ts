import { describe, it, expect } from 'vitest';
import { advanceSlot, type AdvanceSlotInput } from './advance-slot';
import type { DebateSegmentRow } from '@/store/debateStore';
import { LD_SEGMENTS, type LDSpeakerRole } from './segments';

const MOD = { id: 'seat-mod', user_id: 'u-mod', role: 'moderator' };
const AFF = { id: 'seat-aff', user_id: 'u-aff', role: 'affirmative' };
const NEG = { id: 'seat-neg', user_id: 'u-neg', role: 'negative' };
const speakers = [MOD, AFF, NEG];

/**
 * When a segment of this fixture last went `active`. A take key is built from
 * this column, so the fixture has to carry one — `actual_start` is the only
 * column that moves on every transition into `active` and at no other time.
 */
const startedAt = (seq: number) => `2026-12-02T10:0${seq}:00Z`;

/**
 * Who holds the floor, straight off the canon. `both` is cross-examination,
 * which `listening` stores as `speaker_id IS NULL` — the same column
 * `charge_segment_overrun` reads to decide a CX drains nobody's pool.
 */
const SEAT_OF: Record<LDSpeakerRole, string | null> = {
  affirmative: AFF.id,
  negative: NEG.id,
  both: null,
};

function segs(statuses: Partial<Record<number, DebateSegmentRow['status']>> = {}): DebateSegmentRow[] {
  return LD_SEGMENTS.map((def, i) => ({
    id: `seg-${i + 1}`,
    debate_id: 'd',
    segment_type: def.segmentType,
    // 🔴 Seats come from `LD_SEGMENTS`, never from the index. Assigning by
    // `i % 2` handed `negative_constructive` to the affirmative seat — a
    // schedule that does not exist — and a fixture that disagrees with the
    // canon cannot pin anything about who holds the floor.
    speaker_id: SEAT_OF[def.activeSpeakerRole],
    sequence_order: i + 1,
    allocated_seconds: 60,
    bonus_seconds_used: 0,
    actual_start: (statuses[i + 1] ?? 'upcoming') === 'upcoming' ? null : startedAt(i + 1),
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
      // Nothing has started it, so it has no take yet. Pinned rather than
      // left to chance: the key has to be *some* stable value per segment,
      // and the only way out of this state writes `actual_start`.
      takeKey: 'seg-1#null',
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
  /**
   * Both seats, each on the segment the schedule gives them. The negative
   * half could not be written while `segs()` put `negative_constructive` on
   * the affirmative seat, so the negative's floor-holding was only ever
   * pinned on the cross-examination — a segment with no `speaker_id` at all,
   * where the rule being exercised is a different one.
   */
  it('offers the floor-holder their end', () => {
    const r = advanceSlot(input({ ...asAff, segments: segs({ 1: 'active' }) }));
    expect(r.action).toEqual({
      kind: 'end',
      segmentId: 'seg-1',
      takeKey: `seg-1#${startedAt(1)}`,
      label: "I'm finished",
      busyLabel: 'Finishing…',
    });

    const nc = segs({ 1: 'completed', 2: 'completed', 3: 'active' });
    expect(advanceSlot(input({ ...asNeg, segments: nc })).action).toEqual({
      kind: 'end',
      segmentId: 'seg-3',
      takeKey: `seg-3#${startedAt(3)}`,
      label: "I'm finished",
      busyLabel: 'Finishing…',
    });
    // And the affirmative, who does not hold the floor on it, is offered nothing.
    expect(advanceSlot(input({ ...asAff, segments: nc })).action).toBeNull();
  });
  it('offers the moderator an end while a segment runs', () => {
    const r = advanceSlot(input({ segments: segs({ 1: 'active' }) }));
    expect(r.action).toEqual({
      kind: 'end',
      segmentId: 'seg-1',
      takeKey: `seg-1#${startedAt(1)}`,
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
    // And the negative, on the segment the schedule gives them. This used to
    // be pinned on the cross-examination because `segs()` put
    // `negative_constructive` on the affirmative seat — which made the
    // assertion turn on `speaker_id IS NULL` rather than on the viewer's own
    // seat, the thing it exists to check.
    const nc = segs({ 1: 'completed', 2: 'completed', 3: 'active' });
    expect(advanceSlot(input({ ...asNeg, segments: nc })).action?.busyLabel).toBe('Finishing…');
    expect(advanceSlot(input({ segments: nc })).action?.busyLabel).toBe('Ending…');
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
      takeKey: 'seg-2#null',
      label: 'Start CX',
      busyLabel: 'Starting…',
    });
    expect(advanceSlot(input({ segments: segs({ 1: 'completed', 2: 'completed' }) })).action).toEqual({
      kind: 'start',
      segmentId: 'seg-3',
      takeKey: 'seg-3#null',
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
  /**
   * 🔴 **The debate-status gate covers the `end` branch, not only `start`.**
   *
   * Both status tests above pass no running segment, so a gate moved inside
   * the `else if (isModerator)` start branch satisfies both of them while
   * still offering `End segment` on a dead debate. This is the state that
   * catches it, and it is a real one rather than a contrivance: `endDebate`
   * flips the debate row and closes its segments in two separate statements,
   * which reach the client as two Realtime updates, so "cancelled with a
   * still-active segment" is a transient the page genuinely renders.
   *
   * (The repeat side is already pinned by the completed-debate test, which
   * keys on `debateStatus === 'live'`.)
   */
  it('offers nothing on a cancelled debate whose segment is still active', () => {
    expect(advanceSlot(input({ debateStatus: 'cancelled', segments: segs({ 1: 'active' }) })).action).toBeNull();
  });
  /**
   * 🔴 **The moderator's End survives prep; a speaker's does not**, and the
   * two halves come from different authorities.
   *
   * `canEndSegment` refuses a `paused` segment for everybody. That is
   * deliberate and documented there: the test has no counterpart in the SQL,
   * it is the *speaker-side rendering rule*, and a speaker cannot end a
   * segment whose clock prep has stopped because their speaking time is not
   * running. The same comment says where the other half lives — "while a
   * moderator still can, through the role check the route keeps alongside
   * this" — and the route says it from its own side: the `listening_moderator`
   * read exists for "something a moderator can do that the seat test does
   * not, such as ending a segment that prep has paused".
   *
   * So this is not a second derivation of the seat test. `canEndSegment` stays
   * the sole decider for every `active` segment and for every other seat; the
   * `paused` case is the route's role check given a surface.
   *
   * It had one before. The panel this replaces rendered End and Repeat under
   * `getActiveSegment()`, which returns a segment that is `active` *or*
   * `paused`, so the moderator had a one-press End throughout prep. Without
   * it a debate that prep has stranded has no way forward but Repeat — which
   * costs the take, in front of an audience.
   */
  it('keeps the moderator End on a segment paused for prep', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'paused' }) })).action).toEqual({
      kind: 'end',
      segmentId: 'seg-1',
      takeKey: `seg-1#${startedAt(1)}`,
      label: 'End segment',
      busyLabel: 'Ending…',
    });
  });
  it('offers nothing to anyone else while a segment is paused for prep', () => {
    const paused = segs({ 1: 'paused' });
    // The affirmative holds seg-1's floor and may end it while it runs. Prep
    // has stopped their clock, so this one is not theirs to end.
    expect(advanceSlot(input({ ...asAff, segments: paused })).action).toBeNull();
    expect(advanceSlot(input({ ...asNeg, segments: paused })).action).toBeNull();
    // And a seat that could not be read is not a moderator, whatever
    // `viewerRole` fell back to.
    expect(
      advanceSlot(input({ segments: paused, userId: null, viewerRole: 'moderator', isModerator: false }))
        .action,
    ).toBeNull();
  });
  it('offers the moderator a repeat of the running take', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'active' }) })).repeat).toEqual({
      segmentId: 'seg-1',
      takeKey: `seg-1#${startedAt(1)}`,
      label: 'Repeat AC',
    });
  });
  it('still offers a repeat of the take that just ended', () => {
    const r = advanceSlot(input({ segments: segs({ 1: 'completed', 2: 'completed' }) }));
    expect(r.action?.label).toBe('Start NC');
    expect(r.repeat).toEqual({
      segmentId: 'seg-2',
      takeKey: `seg-2#${startedAt(2)}`,
      label: 'Repeat CX',
    });
    expect(advanceSlot(input({ segments: segs({ 1: 'completed' }) })).repeat?.label).toBe('Repeat AC');
  });

  /**
   * 🔴 **Each control's key comes from its own target's `actual_start`, and
   * borrowing the other's is how it collapses.**
   *
   * In this state the two disagree about their object: the slot has moved on
   * to `Start NC` while Repeat still points at the take that just ended. A
   * repeat key built from the slot's take — which is null here, because
   * nothing is running — is the same string every time the debate is between
   * segments, so it is a value the state machine returns to, and a press is
   * never given back once spent. `AdvanceSlot` would then refuse a second
   * retake of a segment the moderator has already retaken once.
   */
  it('keys each target on its own take, not on the other\'s', () => {
    const r = advanceSlot(input({ segments: segs({ 1: 'completed', 2: 'completed' }) }));
    expect(r.action?.takeKey).toBe('seg-3#null');
    expect(r.repeat?.takeKey).toBe(`seg-2#${startedAt(2)}`);
    expect(r.repeat?.takeKey).not.toBe(r.action?.takeKey);
  });

  /**
   * A take key moves on every transition into `active`, so the same segment
   * repeated twice is two keys. This is the cycle `AdvanceSlot` walks through
   * when a moderator retakes a segment that then also goes badly.
   */
  it('gives a repeated segment a new take key each time it runs', () => {
    const first = advanceSlot(input({ segments: segs({ 1: 'completed' }) })).repeat;
    // `repeat_segment` reuses the row and rewrites `actual_start`.
    const retaken = segs({ 1: 'active' }).map((s) =>
      s.id === 'seg-1' ? { ...s, actual_start: '2026-12-02T10:09:00Z' } : s,
    );
    const second = advanceSlot(input({ segments: retaken })).repeat;
    // And the retake ends, which leaves `actual_start` where the retake put it.
    const ended = retaken.map((s) => (s.id === 'seg-1' ? { ...s, status: 'completed' as const } : s));
    const third = advanceSlot(input({ segments: ended })).repeat;

    expect(first?.segmentId).toBe('seg-1');
    expect(second?.segmentId).toBe('seg-1');
    expect(third?.segmentId).toBe('seg-1');
    expect(second?.takeKey).not.toBe(first?.takeKey);
    // 🔴 The key the first press was spent on never comes back.
    expect(third?.takeKey).not.toBe(first?.takeKey);
    expect(third?.takeKey).toBe(second?.takeKey);
  });

  /**
   * An `upcoming` segment is never a repeat target, but a *completed* one
   * with no `actual_start` is reachable in the data. It keys like any other
   * missing start, and the only way out of that state writes `actual_start`,
   * so the key still cannot recur.
   */
  it('keys a completed segment that never recorded a start', () => {
    const segments = segs({ 1: 'completed' }).map((s) =>
      s.id === 'seg-1' ? { ...s, actual_start: null } : s,
    );
    expect(advanceSlot(input({ segments })).repeat).toEqual({
      segmentId: 'seg-1',
      takeKey: 'seg-1#null',
      label: 'Repeat AC',
    });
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
