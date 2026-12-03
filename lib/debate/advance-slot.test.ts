import { describe, it, expect } from 'vitest';
import { advanceSlot, type AdvanceSlotInput } from './advance-slot';
import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';
import { LD_SEGMENTS, type LDSpeakerRole } from './segments';

/**
 * Whole seat rows, not the three columns `canEndSegment` reads: the prep
 * controls name the owner and count their pool, so `prepWindow` is handed the
 * same `debate_speakers` rows the store holds.
 */
function seat(over: Pick<DebateSpeakerRow, 'id' | 'user_id' | 'role' | 'display_name'>): DebateSpeakerRow {
  return {
    debate_id: 'd',
    bonus_time_seconds: 60,
    prep_time_seconds: 240,
    livekit_identity: over.id,
    ...over,
  };
}

const MOD = seat({ id: 'seat-mod', user_id: 'u-mod', role: 'moderator', display_name: 'Mo' });
const AFF = seat({ id: 'seat-aff', user_id: 'u-aff', role: 'affirmative', display_name: 'Ada' });
const NEG = seat({ id: 'seat-neg', user_id: 'u-neg', role: 'negative', display_name: 'Nina' });
const speakers = [MOD, AFF, NEG];

/**
 * When a segment of this fixture last went `active`. A take key is built from
 * this column, so the fixture has to carry one — `actual_start` is the only
 * column that moves on every transition into `active` and at no other time.
 */
const startedAt = (seq: number) => `2026-12-02T10:0${seq}:00Z`;

/** The deadline a running segment counts down to. Pause nulls it; resume writes a new one. */
const endAt = (seq: number) => `2026-12-02T10:0${seq}:30Z`;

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
    end_time: (statuses[i + 1] ?? 'upcoming') === 'active' ? endAt(i + 1) : null,
    prep_time_end_time: null,
    paused_remaining_seconds: null,
    prep_speaker_id: null,
    prep_started_at: null,
    prep_pool_seconds_used: 0,
    prep_bonus_seconds_used: 0,
  })) as DebateSegmentRow[];
}

/** One row of a fixture, rewritten the way an RPC would rewrite it. */
function patch(
  segments: DebateSegmentRow[],
  segmentId: string,
  over: Partial<DebateSegmentRow>,
): DebateSegmentRow[] {
  return segments.map(s => (s.id === segmentId ? { ...s, ...over } : s));
}

function input(over: Partial<AdvanceSlotInput> = {}): AdvanceSlotInput {
  return {
    debateStatus: 'live',
    // The only setting under which any prep control exists. The two others
    // are pinned below, on this same fixture.
    betweenSegments: 'prep',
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

/** Every slot of the decision empty — a real result, not an absence of one. */
const NOTHING = { action: null, repeat: null, grantPrep: null, pause: null };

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
      seat({ id: 'a', user_id: 'same', role: 'affirmative', display_name: 'Ada' }),
      seat({ id: 'b', user_id: 'same', role: 'negative', display_name: 'Nina' }),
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
    expect(advanceSlot(input({ debateStatus: 'cancelled' }))).toEqual(NOTHING);
  });
  it('offers nothing on a completed debate', () => {
    const segments = segs(Object.fromEntries(LD_SEGMENTS.map((_, i) => [i + 1, 'completed'])));
    expect(advanceSlot(input({ debateStatus: 'completed', segments }))).toEqual(NOTHING);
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
    expect(advanceSlot(input({ segments: [], debateStatus: null }))).toEqual(NOTHING);
  });
});

/**
 * Prep on the rail. `s1` is done, so `s2` is next — and the canon gives the
 * prep before a cross-examination to the side asking the questions, which for
 * `cross_examination_by_neg` is the negative.
 *
 * 🔴 The prep key is built from the two accumulating counters and
 * `prep_started_at`. `AdvanceSlot` spends a press per key and never returns
 * it, and `prep_started_at` is *cleared* when a prep ends — so a key built
 * from it alone would come back to its idle value and leave a dead button.
 * The counters only ever grow, which is what keeps the key from recurring.
 */
describe('advanceSlot prep', () => {
  /** Between segments, nobody has claimed the window yet. */
  const between = segs({ 1: 'completed' });
  /** The same gap, with the negative's prep running on the upcoming row. */
  const prepping = patch(between, 'seg-2', {
    prep_started_at: '2026-12-02T10:30:00Z',
    prep_speaker_id: NEG.id,
  });
  const IDLE_KEY = 'seg-2#prep#0:0#idle';

  it('offers the window owner Take prep between segments', () => {
    expect(advanceSlot(input({ ...asNeg, segments: between })).action).toEqual({
      kind: 'take_prep',
      segmentId: 'seg-2',
      takeKey: IDLE_KEY,
      // 🔴 The prep pool alone: 240, not 240 + 60. The two pools are never
      // summed for display — the clock counts the pool down to zero, pivots,
      // and counts the bonus down in red — so the button names what the press
      // will start spending and how much of *that* pool is left.
      label: 'Take prep 4:00',
      busyLabel: 'Starting prep…',
      spending: 'pool',
    });
  });

  /** What is left of the pool being spent, never the two added together. */
  it('shows the owner what is left of the pool the press will spend', () => {
    const spent = speakers.map(s =>
      s.id === NEG.id ? { ...s, prep_time_seconds: 95, bonus_time_seconds: 60 } : s,
    );
    const r = advanceSlot(input({ ...asNeg, segments: between, speakers: spent }));
    expect(r.action?.label).toBe('Take prep 1:35');
    expect(r.action?.spending).toBe('pool');
  });

  /**
   * 🔴 **A debater with nothing left is offered nothing, and so is the
   * moderator on their behalf.**
   *
   * `listening.start_prep` refuses an owner whose prep pool *and* bonus pool
   * are both empty, with a message matching none of the prep route's 409
   * patterns — so the press comes back 500 and the raw server text lands in
   * the red line under the rail, in a live debate. §9: when both pools are
   * empty the debate goes back to waiting for the moderator's Start.
   */
  it('offers no prep once both of the owning seat pools are spent', () => {
    const empty = speakers.map(s =>
      s.id === NEG.id ? { ...s, prep_time_seconds: 0, bonus_time_seconds: 0 } : s,
    );
    expect(
      advanceSlot(input({ ...asNeg, segments: between, speakers: empty })).action,
    ).toBeNull();
    expect(advanceSlot(input({ segments: between, speakers: empty })).grantPrep).toBeNull();
    // The moderator's own way forward is untouched.
    expect(advanceSlot(input({ segments: between, speakers: empty })).action?.kind).toBe('start');
  });

  /**
   * The other direction, and the one the old pool-only test got wrong: an
   * empty prep pool is not an empty budget. Prep rolls straight through into
   * the 60-second bonus pool — with the red treatment, so the cost is never
   * silent — and `start_prep` allows it, so the control stays and says how
   * much of it is left.
   */
  it('still offers prep on bonus time alone, and says how much', () => {
    const onBonus = speakers.map(s =>
      s.id === NEG.id ? { ...s, prep_time_seconds: 0, bonus_time_seconds: 18 } : s,
    );
    const r = advanceSlot(input({ ...asNeg, segments: between, speakers: onBonus }));
    expect(r.action).toMatchObject({
      kind: 'take_prep',
      label: 'Take prep 0:18',
      // 🔴 The pivot, before the press rather than after it: an empty pool
      // means the very first second is bonus, so the button carries the cost
      // instead of the clock breaking the news once it is too late.
      spending: 'bonus',
    });
    expect(advanceSlot(input({ segments: between, speakers: onBonus })).grantPrep?.label).toBe(
      'Give prep to Nina',
    );
  });

  /**
   * 🔴 The budget test gates *claiming* a prep, never *ending* one. A prep
   * that outran both pools — the force-end timer is in-memory, gated and
   * single-instance, so a prep can outlive a deploy — must still be endable
   * from the page, or the debate is stranded with no way on but Repeat.
   */
  it("keeps I'm ready on a prep that has outrun both pools", () => {
    const empty = speakers.map(s =>
      s.id === NEG.id ? { ...s, prep_time_seconds: 0, bonus_time_seconds: 0 } : s,
    );
    expect(
      advanceSlot(input({ ...asNeg, segments: prepping, speakers: empty })).action?.kind,
    ).toBe('ready');
  });

  /** A negative pool is an empty pool, never credit — the rule `prepCharge` keeps. */
  it('treats a negative pool as empty rather than as credit against the other', () => {
    const skewed = speakers.map(s =>
      s.id === NEG.id ? { ...s, prep_time_seconds: -30, bonus_time_seconds: 0 } : s,
    );
    expect(advanceSlot(input({ ...asNeg, segments: between, speakers: skewed })).action).toBeNull();
    const onBonus = speakers.map(s =>
      s.id === NEG.id ? { ...s, prep_time_seconds: -30, bonus_time_seconds: 20 } : s,
    );
    const skewedOnBonus = advanceSlot(input({ ...asNeg, segments: between, speakers: onBonus }));
    expect(skewedOnBonus.action?.label).toBe('Take prep 0:20');
    expect(skewedOnBonus.action?.spending).toBe('bonus');
  });

  /**
   * 🔴 One press, and it is a `start_segment`. `listening.start_segment` was
   * widened to authorise the owner of a prep running for that segment and it
   * charges the prep itself; ending the prep first would clear
   * `prep_speaker_id`, and the second call would then refuse the very person
   * who pressed the button.
   */
  it("offers the owner I'm ready while their prep runs", () => {
    expect(advanceSlot(input({ ...asNeg, segments: prepping })).action).toEqual({
      kind: 'ready',
      segmentId: 'seg-2',
      takeKey: 'seg-2#prep#0:0#2026-12-02T10:30:00Z',
      label: "I'm ready",
      busyLabel: 'Starting…',
    });
  });

  it('offers a debater who is not the owner nothing', () => {
    expect(advanceSlot(input({ ...asAff, segments: between })).action).toBeNull();
    expect(advanceSlot(input({ ...asAff, segments: between })).grantPrep).toBeNull();
    expect(advanceSlot(input({ ...asAff, segments: prepping })).action).toBeNull();
  });

  /**
   * The gavel does not move. The moderator's Start is available throughout,
   * and pressing it while prep runs ends the prep and starts the segment —
   * one call, the same one.
   */
  it('keeps the moderator Start while a prep runs', () => {
    const r = advanceSlot(input({ segments: prepping }));
    expect(r.action).toEqual({
      kind: 'start',
      segmentId: 'seg-2',
      takeKey: 'seg-2#null',
      label: 'Start CX',
      busyLabel: 'Starting…',
    });
    // Nothing to grant: the owner has taken theirs.
    expect(r.grantPrep).toBeNull();
  });

  it('offers the moderator Give prep when the owner has not taken theirs', () => {
    expect(advanceSlot(input({ segments: between })).grantPrep).toEqual({
      segmentId: 'seg-2',
      takeKey: IDLE_KEY,
      label: 'Give prep to Nina',
    });
  });

  /**
   * Review Focus 3: a debate set to `moderator` or `none` has no prep on any
   * path, which starts with no control on any screen.
   */
  it('offers no prep control when the setting is moderator or none', () => {
    for (const betweenSegments of ['moderator', 'none'] as const) {
      const asMod = advanceSlot(input({ betweenSegments, segments: between }));
      expect(asMod.grantPrep).toBeNull();
      expect(asMod.action?.kind).toBe('start');
      expect(advanceSlot(input({ ...asNeg, betweenSegments, segments: between })).action).toBeNull();
      expect(advanceSlot(input({ ...asNeg, betweenSegments, segments: prepping })).action).toBeNull();
    }
  });

  /**
   * Review Focus 2. Seats are created with `user_id NULL` and claimed later,
   * so the coming window can belong to nobody. An anonymous viewer must not
   * inherit it — null never matches null — and the moderator's grant is then
   * the only thing that can start that prep, which is why it exists.
   */
  it('offers the unclaimed owning seat nothing, and the moderator Give prep anyway', () => {
    const unclaimed = speakers.map(s => (s.id === NEG.id ? { ...s, user_id: null } : s));
    const anonymous = { userId: null, viewerRole: 'negative' as const, isModerator: false };
    expect(
      advanceSlot(input({ ...anonymous, segments: between, speakers: unclaimed })).action,
    ).toBeNull();
    expect(
      advanceSlot(input({ ...asAff, segments: between, speakers: unclaimed })).action,
    ).toBeNull();
    expect(advanceSlot(input({ segments: between, speakers: unclaimed })).grantPrep).toEqual({
      segmentId: 'seg-2',
      takeKey: IDLE_KEY,
      label: 'Give prep to Nina',
    });
  });

  /**
   * 🔴 **The take key must not recur**, and this is the cycle that would make
   * it: a prep is force-ended by the server, which clears `prep_started_at`
   * and returns the gap to the state it began in. Keyed on that column alone
   * the key would read `…#idle` again — a value the state machine has already
   * spent — and *Take prep* would be dead with no way back in the page. The
   * counters are what make the third key new.
   */
  it('gives Take prep a new key after a prep is force-ended', () => {
    const before = advanceSlot(input({ ...asNeg, segments: between })).action;
    const during = advanceSlot(input({ ...asNeg, segments: prepping })).action;
    // The force-end charges what it cost and clears the start.
    const forceEnded = patch(between, 'seg-2', { prep_pool_seconds_used: 45 });
    const after = advanceSlot(input({ ...asNeg, segments: forceEnded })).action;

    expect(before?.kind).toBe('take_prep');
    expect(during?.kind).toBe('ready');
    expect(after?.kind).toBe('take_prep');
    expect(during?.takeKey).not.toBe(before?.takeKey);
    expect(after?.takeKey).not.toBe(before?.takeKey);

    // The spill counter moves it too, for a prep that ran past the pool.
    const spilled = patch(between, 'seg-2', {
      prep_pool_seconds_used: 45,
      prep_bonus_seconds_used: 12,
    });
    expect(advanceSlot(input({ ...asNeg, segments: spilled })).action?.takeKey).not.toBe(
      after?.takeKey,
    );
  });

  it('offers no prep while a segment is running', () => {
    const running = segs({ 1: 'completed', 2: 'active' });
    expect(advanceSlot(input({ ...asNeg, segments: running })).action?.kind).toBe('end');
    expect(advanceSlot(input({ segments: running })).grantPrep).toBeNull();
  });

  it('offers no prep before the affirmative constructive, which nobody owns', () => {
    expect(advanceSlot(input({ ...asNeg, segments: segs() })).action).toBeNull();
    expect(advanceSlot(input({ ...asAff, segments: segs() })).action).toBeNull();
    expect(advanceSlot(input({ segments: segs() })).grantPrep).toBeNull();
  });

  /**
   * 🔴 `prepWindow` takes no debate status, so on its own it answers for a
   * cancelled debate with leftover `upcoming` rows exactly as it does for a
   * live one. The prep controls sit inside the slot's existing status guard
   * for that reason — and `abandon-watch` cancelling a debate mid-sitting
   * makes this a state the page genuinely renders.
   */
  it('offers no prep on a cancelled debate that still has upcoming segments', () => {
    const dead = { debateStatus: 'cancelled' as const, segments: between };
    expect(advanceSlot(input({ ...asNeg, ...dead })).action).toBeNull();
    expect(advanceSlot(input(dead)).grantPrep).toBeNull();
  });
});

/**
 * Pause: the moderator's answer to a barking dog, quiet beside Repeat. It
 * charges nobody, which is the whole reason it is a separate act from prep.
 */
describe('advanceSlot pause', () => {
  it('offers the moderator Pause while a segment runs', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'active' }) })).pause).toEqual({
      kind: 'pause',
      segmentId: 'seg-1',
      takeKey: `seg-1#active#${endAt(1)}`,
      label: 'Pause',
      busyLabel: 'Pausing…',
    });
  });

  it('offers the moderator Resume while a segment is paused', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'paused' }) })).pause).toEqual({
      kind: 'resume',
      segmentId: 'seg-1',
      takeKey: 'seg-1#paused#null',
      label: 'Resume',
      busyLabel: 'Resuming…',
    });
  });

  /**
   * 🔴 The two alternate on one control, so the key has to move with every
   * press. `pause_segment` nulls `end_time` and `resume_segment` writes a new
   * one, which is what tells the second Pause of a sitting from the first.
   */
  it('moves the pause key on every change to the clock it stops', () => {
    const first = advanceSlot(input({ segments: segs({ 1: 'active' }) })).pause;
    const stopped = advanceSlot(input({ segments: segs({ 1: 'paused' }) })).pause;
    const resumed = advanceSlot(
      input({
        segments: patch(segs({ 1: 'active' }), 'seg-1', { end_time: '2026-12-02T10:09:00Z' }),
      }),
    ).pause;

    expect(stopped?.takeKey).not.toBe(first?.takeKey);
    expect(resumed?.takeKey).not.toBe(first?.takeKey);
    expect(resumed?.takeKey).not.toBe(stopped?.takeKey);
  });

  it('offers a debater no pause, whatever viewerRole fell back to', () => {
    expect(advanceSlot(input({ ...asAff, segments: segs({ 1: 'active' }) })).pause).toBeNull();
    expect(
      advanceSlot(
        input({
          segments: segs({ 1: 'active' }),
          userId: null,
          viewerRole: 'moderator',
          isModerator: false,
        }),
      ).pause,
    ).toBeNull();
  });

  it('offers no pause when nothing is running', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'completed' }) })).pause).toBeNull();
    expect(advanceSlot(input()).pause).toBeNull();
  });
});
