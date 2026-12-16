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
    prep_paused_at: null,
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
    mySpeakerId: MOD.id,
    ...over,
  };
}

// The seat each of these joined on travels with them: the end control's
// wording asks whose segment is being stopped, so a fixture that said
// "affirmative" without saying "on the affirmative seat" could not pin it.
const asAff = { userId: AFF.user_id, viewerRole: 'affirmative' as const, isModerator: false, mySpeakerId: AFF.id };
const asNeg = { userId: NEG.user_id, viewerRole: 'negative' as const, isModerator: false, mySpeakerId: NEG.id };


/** Every slot of the decision empty — a real result, not an absence of one. */
const NOTHING = { action: null, repeat: null, pause: null };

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

  /**
   * 🔴 This used to assert that *both* debaters were offered the end. The
   * cross-examination belongs to the side asking the questions
   * (*Chris, 2026-12-14*), and the witness's control must be **absent**, not
   * present and refusing — so the assertion is on `action` being null, which
   * is what stops `AdvanceSlot` rendering a button at all.
   */
  it('offers the end of the first cross-examination to Negative alone', () => {
    const segments = segs({ 1: 'completed', 2: 'active' });
    expect(advanceSlot(input({ ...asNeg, segments })).action?.kind).toBe('end');
    expect(advanceSlot(input({ ...asAff, segments })).action).toBeNull();
  });

  it('offers the end of the second cross-examination to Affirmative alone', () => {
    const segments = segs({ 1: 'completed', 2: 'completed', 3: 'completed', 4: 'active' });
    expect(advanceSlot(input({ ...asAff, segments })).action?.kind).toBe('end');
    expect(advanceSlot(input({ ...asNeg, segments })).action).toBeNull();
  });

  it('still offers the moderator the end of either cross-examination', () => {
    const cx1 = segs({ 1: 'completed', 2: 'active' });
    const cx2 = segs({ 1: 'completed', 2: 'completed', 3: 'completed', 4: 'active' });
    expect(advanceSlot(input({ segments: cx1 })).action?.kind).toBe('end');
    expect(advanceSlot(input({ segments: cx2 })).action?.kind).toBe('end');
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
  /** Between segments. Under automatic prep, the server starts this one. */
  const between = segs({ 1: 'completed' });
  /** The same gap, with the negative's prep running on the upcoming row. */
  const prepping = patch(between, 'seg-2', {
    prep_started_at: '2026-12-02T10:30:00Z',
    prep_speaker_id: NEG.id,
  });

  /**
   * 🔴 **Prep is no longer claimed, so there is nothing to offer.** Chris,
   * 2026-12-03: the prep just begins when the last segment ends. `Take prep`
   * existed only because a debater had to ask for the gap, and a button that
   * starts a clock the server has already started is a second way to spend the
   * same pool.
   */
  it('offers the window owner nothing before their prep starts', () => {
    expect(advanceSlot(input({ ...asNeg, segments: between })).action).toBeNull();
  });

  it('offers the window owner nothing however full their pools are', () => {
    for (const pools of [
      { prep_time_seconds: 240, bonus_time_seconds: 60 },
      { prep_time_seconds: 95, bonus_time_seconds: 60 },
      { prep_time_seconds: 0, bonus_time_seconds: 18 },
      { prep_time_seconds: 0, bonus_time_seconds: 0 },
    ]) {
      const seats = speakers.map((s) => (s.id === NEG.id ? { ...s, ...pools } : s));
      expect(
        advanceSlot(input({ ...asNeg, segments: between, speakers: seats })).action,
      ).toBeNull();
    }
  });

  /**
   * 🔴 **And nothing for the moderator to grant.** `Give prep to <name>`
   * existed for one case: a seat created with `user_id NULL`, or a debater who
   * had dropped, meaning nobody on any screen could start that prep. Automatic
   * prep starts it without anybody, which *is* that repair.
   */
  it('offers the moderator no grant, claimed seat or not', () => {
    const unclaimed = speakers.map((s) => (s.id === NEG.id ? { ...s, user_id: null } : s));
    // `not.toHaveProperty`, not a null check: the key is gone from the type,
    // so a decision that still carried it would type-check nowhere but would
    // still reach a renderer reading it off a loosely typed prop.
    expect(advanceSlot(input({ segments: between }))).not.toHaveProperty('grantPrep');
    expect(
      advanceSlot(input({ segments: between, speakers: unclaimed })),
    ).not.toHaveProperty('grantPrep');
    expect(advanceSlot(input({ segments: prepping }))).not.toHaveProperty('grantPrep');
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

  /**
   * 🔴 The budget test is gone with the claim, and this is why it never
   * guarded the end: a prep that outran both pools — the force-end timer is
   * in-memory, gated and single-instance, so a prep can outlive a deploy —
   * must still be endable from the page, or the debate is stranded with no way
   * on but Repeat.
   */
  it("keeps I'm ready on a prep that has outrun both pools", () => {
    const empty = speakers.map((s) =>
      s.id === NEG.id ? { ...s, prep_time_seconds: 0, bonus_time_seconds: 0 } : s,
    );
    expect(advanceSlot(input({ ...asNeg, segments: prepping, speakers: empty })).action?.kind).toBe(
      'ready',
    );
  });

  it('offers a debater who is not the owner nothing', () => {
    expect(advanceSlot(input({ ...asAff, segments: between })).action).toBeNull();
    expect(advanceSlot(input({ ...asAff, segments: prepping })).action).toBeNull();
  });

  /**
   * Seats are created with `user_id NULL` and claimed later, so the coming
   * window can belong to nobody. An anonymous viewer must not inherit it —
   * null never matches null.
   */
  it("does not hand an anonymous viewer somebody else's I'm ready", () => {
    const unclaimed = speakers.map((s) => (s.id === NEG.id ? { ...s, user_id: null } : s));
    const anonymous = { userId: null, viewerRole: 'negative' as const, isModerator: false };
    expect(
      advanceSlot(input({ ...anonymous, segments: prepping, speakers: unclaimed })).action,
    ).toBeNull();
  });

  /**
   * The gavel does not move. The moderator's Start is available throughout,
   * and pressing it while prep runs ends the prep and starts the segment —
   * one call, the same one.
   *
   * 🔴 This matters more under automatic prep than it did under claimed prep.
   * Every gap from AC onward now has a clock running, so a Start that could
   * not cut prep would be a Start that never worked at all between segments.
   */
  it('keeps the moderator Start while a prep runs', () => {
    expect(advanceSlot(input({ segments: prepping })).action).toEqual({
      kind: 'start',
      segmentId: 'seg-2',
      takeKey: 'seg-2#null',
      label: 'Start CX',
      busyLabel: 'Starting…',
    });
  });

  it('keeps the moderator Start before a prep has started', () => {
    expect(advanceSlot(input({ segments: between })).action?.kind).toBe('start');
  });

  /** A debate set to `moderator` or `none` has no prep on any path. */
  it('offers no prep control when the setting is moderator or none', () => {
    for (const betweenSegments of ['moderator', 'none'] as const) {
      const asMod = advanceSlot(input({ betweenSegments, segments: between }));
      expect(asMod.action?.kind).toBe('start');
      expect(advanceSlot(input({ ...asNeg, betweenSegments, segments: between })).action).toBeNull();
      expect(
        advanceSlot(input({ ...asNeg, betweenSegments, segments: prepping })).action,
      ).toBeNull();
    }
  });

  it('offers no prep while a segment is running', () => {
    const running = segs({ 1: 'completed', 2: 'active' });
    expect(advanceSlot(input({ ...asNeg, segments: running })).action?.kind).toBe('end');
  });

  it('offers no prep before the affirmative constructive, which nobody owns', () => {
    expect(advanceSlot(input({ ...asNeg, segments: segs() })).action).toBeNull();
    expect(advanceSlot(input({ ...asAff, segments: segs() })).action).toBeNull();
  });

  /**
   * 🔴 `prepWindow` takes no debate status, so on its own it answers for a
   * cancelled debate with leftover `upcoming` rows exactly as it does for a
   * live one. The prep controls sit inside the slot's existing status guard
   * for that reason — and `abandon-watch` cancelling a debate mid-sitting
   * makes this a state the page genuinely renders.
   */
  it('offers no prep on a cancelled debate that still has upcoming segments', () => {
    const dead = { debateStatus: 'cancelled' as const, segments: prepping };
    expect(advanceSlot(input({ ...asNeg, ...dead })).action).toBeNull();
  });

  /**
   * 🔴 **The take key must not recur**, and this is the cycle that would make
   * it: a prep ends, which clears `prep_started_at` and returns the gap to the
   * state it began in. Keyed on that column alone the key would read `…#idle`
   * again — a value the state machine has already spent — and `I'm ready`
   * would be dead with no way back in the page if a second prep ever ran on
   * the same row. The counters are what make the later key new.
   */
  it("gives I'm ready a new key for each prep on the same segment", () => {
    const first = advanceSlot(input({ ...asNeg, segments: prepping })).action;
    // The prep ends: charged, cleared, and started again later on the same row.
    const second = advanceSlot(
      input({
        ...asNeg,
        segments: patch(between, 'seg-2', {
          prep_pool_seconds_used: 45,
          prep_started_at: '2026-12-02T10:40:00Z',
          prep_speaker_id: NEG.id,
        }),
      }),
    ).action;

    expect(first?.kind).toBe('ready');
    expect(second?.kind).toBe('ready');
    expect(second?.takeKey).not.toBe(first?.takeKey);

    // The spill counter moves it too, for a prep that ran past the pool.
    const spilled = advanceSlot(
      input({
        ...asNeg,
        segments: patch(between, 'seg-2', {
          prep_pool_seconds_used: 45,
          prep_bonus_seconds_used: 12,
          prep_started_at: '2026-12-02T10:40:00Z',
          prep_speaker_id: NEG.id,
        }),
      }),
    ).action;
    expect(spilled?.takeKey).not.toBe(second?.takeKey);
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

/**
 * #163. The moderator's Pause for the prep running between segments — so an
 * interruption in the gap is charged to nobody, as it is mid-speech.
 */
describe('advanceSlot prep pause', () => {
  const between = segs({ 1: 'completed' });
  const prepping = patch(between, 'seg-2', {
    prep_started_at: '2026-12-02T10:30:00Z',
    prep_speaker_id: NEG.id,
  });
  const pausedPrep = patch(prepping, 'seg-2', { prep_paused_at: '2026-12-02T10:30:40Z' });

  it('offers the moderator Pause prep while a prep runs between segments', () => {
    expect(advanceSlot(input({ segments: prepping })).pause).toEqual({
      kind: 'pause',
      segmentId: 'seg-2',
      takeKey: 'seg-2#prep#pause#2026-12-02T10:30:00Z#running',
      label: 'Pause prep',
      busyLabel: 'Pausing…',
    });
  });

  it('offers the moderator Resume prep while that prep is paused', () => {
    expect(advanceSlot(input({ segments: pausedPrep })).pause).toEqual({
      kind: 'resume',
      segmentId: 'seg-2',
      takeKey: 'seg-2#prep#pause#2026-12-02T10:30:00Z#2026-12-02T10:30:40Z',
      label: 'Resume prep',
      busyLabel: 'Resuming…',
    });
  });

  /** The gavel does not move: Start stays beside the pause, paused or not. */
  it('keeps Start available beside it', () => {
    for (const segments of [prepping, pausedPrep]) {
      expect(advanceSlot(input({ segments })).action).toMatchObject({ kind: 'start', segmentId: 'seg-2' });
    }
  });

  /**
   * `resume_prep` clears the stamp and moves `prep_started_at` forward, so
   * the key after a resume is neither the paused key nor the first running
   * key — a spent press can never be the next press.
   */
  it('moves the key on every press', () => {
    const first = advanceSlot(input({ segments: prepping })).pause!.takeKey;
    const stopped = advanceSlot(input({ segments: pausedPrep })).pause!.takeKey;
    const resumed = advanceSlot(
      input({ segments: patch(prepping, 'seg-2', { prep_started_at: '2026-12-02T10:31:10Z' }) }),
    ).pause!.takeKey;
    expect(new Set([first, stopped, resumed]).size).toBe(3);
  });

  it('offers a debater no prep pause, the owner included', () => {
    for (const who of [asNeg, asAff]) {
      expect(advanceSlot(input({ ...who, segments: prepping })).pause).toBeNull();
      expect(advanceSlot(input({ ...who, segments: pausedPrep })).pause).toBeNull();
    }
  });

  it("still offers the owner I'm ready while the moderator has their prep paused", () => {
    expect(advanceSlot(input({ ...asNeg, segments: pausedPrep })).action).toMatchObject({
      kind: 'ready',
      segmentId: 'seg-2',
    });
  });

  it('offers no prep pause in a gap with no prep, or on a debate that is over', () => {
    expect(advanceSlot(input({ segments: between })).pause).toBeNull();
    expect(advanceSlot(input({ segments: prepping, debateStatus: 'cancelled' })).pause).toBeNull();
    expect(advanceSlot(input({ segments: prepping, debateStatus: 'completed' })).pause).toBeNull();
  });

  /** Segment pause is unchanged: a running speech still gets the plain Pause. */
  it('leaves the speech Pause exactly as it was', () => {
    expect(advanceSlot(input({ segments: segs({ 1: 'active' }) })).pause).toMatchObject({
      kind: 'pause',
      segmentId: 'seg-1',
      label: 'Pause',
    });
  });
});

/**
 * The end control's wording, which follows WHOSE segment is being stopped and
 * not who is looking at it. It used to key on `viewerRole`, which was right
 * for the only two people who could reach the control: a chair who never held
 * a running seat, and a speaker who could only ever end their own.
 *
 * A chair who also debates is both of those people at once.
 */
describe('advanceSlot: the end label', () => {
  /** The chair holds the moderator seat AND the affirmative one: two people. */
  const chairDebates = [seat({ id: AFF.id, user_id: MOD.user_id, role: 'affirmative', display_name: 'Mo' }), NEG, MOD];
  const asChairOnAff = {
    userId: MOD.user_id,
    viewerRole: 'affirmative' as const,
    isModerator: true,
    mySpeakerId: AFF.id,
    speakers: chairDebates,
  };

  it("says I'm finished when the chair is ending their own speech", () => {
    const r = advanceSlot(input({ ...asChairOnAff, segments: segs({ 1: 'active' }) }));
    expect(r.action?.label).toBe("I'm finished");
    expect(r.action?.busyLabel).toBe('Finishing…');
  });

  /**
   * 🔴 The defect this fixes. Ending the opponent's paused segment — which
   * `isModerator` lets them do — used to read "I'm finished" as well, which
   * claims they have finished speaking when it is the other person being
   * stopped.
   */
  it('says End segment when the same chair stops their opponent', () => {
    const paused = patch(segs({ 2: 'paused' }), 'seg-2', { end_time: null });
    const r = advanceSlot(input({ ...asChairOnAff, segments: paused }));
    expect(r.action?.label).toBe('End segment');
    expect(r.action?.busyLabel).toBe('Ending…');
  });

  it('leaves an ordinary chair reading End segment', () => {
    const r = advanceSlot(input({ segments: segs({ 1: 'active' }) }));
    expect(r.action?.label).toBe('End segment');
  });

  it("leaves an ordinary speaker reading I'm finished", () => {
    const r = advanceSlot(input({ ...asAff, segments: segs({ 1: 'active' }) }));
    expect(r.action?.label).toBe("I'm finished");
  });

  /**
   * A cross-examination carries `speaker_id IS NULL` and belongs to nobody,
   * so nobody is finishing: it reads End segment for whoever may end it.
   */
  it('says End segment for a cross-examination, which is nobody’s speech', () => {
    const cx = LD_SEGMENTS.findIndex(s => s.activeSpeakerRole === 'both');
    const r = advanceSlot(
      input({ ...asChairOnAff, segments: segs({ [cx + 1]: 'active' }) }),
    );
    expect(r.action?.label).toBe('End segment');
  });
});
