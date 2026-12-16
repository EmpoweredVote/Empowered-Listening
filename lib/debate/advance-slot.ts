/**
 * What the segment rail's advance control shows — one decision, made here.
 *
 * Pure: reads no clock (timers are server-authoritative) and never throws; the
 * empty state is a real result, `{ action: null, repeat: null }`.
 *
 * 🔴 `canEndSegment` is the authority on who may end an *active* segment; it
 * is called, not re-derived. The one case it does not cover is the
 * moderator's End on a segment the moderator has paused, which that module
 * deliberately refuses and hands to the route's role check — see the `paused`
 * branch below. Start, repeat and pause key on
 * `isModerator` (the seat is held), never on `viewerRole`, which falls back to
 * 'moderator' when a seat cannot be read. `viewerRole` only picks the end
 * label.
 *
 * 🔴 Repeat is decided here because its target differs from the primary
 * action's: once a segment completes the slot reads `Start NC` while Repeat
 * still points at the take that just ended.
 *
 * 🔴 **The prep controls sit inside the debate-status guard with everything
 * else.** `prepWindow` takes no debate status, so on its own it answers for a
 * cancelled or completed debate with leftover `upcoming` rows exactly as it
 * does for a live one — and `abandon-watch` cancelling mid-sitting makes that
 * a state the page genuinely renders.
 */
import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';
import { canEndSegment } from '@/lib/debate/end-segment-authz';
import { prepWindow } from '@/lib/debate/prep-window';
import { LD_SEGMENTS, type BetweenSegments } from '@/lib/debate/segments';

/**
 * `busyLabel` is what the control says while the press is in flight, and it is
 * decided here alongside `label` for the same reason: the moderator is ending
 * somebody else's speech. A speaker who presses "I'm finished" and then reads
 * "Ending…" has been handed the moderator's voice, so the role-aware label is
 * role-aware in both of its states or in neither.
 */
export interface SlotAction {
  /**
   * `ready` ends the prep the server started for this debater and begins the
   * segment in **one** call. It is the owner's and nobody else's — the end of
   * a prep, not a general "begin my turn".
   *
   * 🔴 **There is no `take_prep`.** Prep is not claimed: it begins when the
   * previous segment ends (`gapPlan`), so the only thing a debater does to
   * their own gap is finish it early. A button that started a clock the server
   * has already started would be a second way to spend one pool.
   */
  kind: 'start' | 'end' | 'ready';
  segmentId: string;
  takeKey: string;
  label: string;
  busyLabel: string;
}

export interface AdvanceSlotInput {
  debateStatus: 'scheduled' | 'live' | 'completed' | 'cancelled' | null;
  /** The debate's gap setting. Only `'prep'` offers any prep control at all. */
  betweenSegments: BetweenSegments;
  segments: DebateSegmentRow[];
  /**
   * Whole seat rows. `canEndSegment` reads three of their columns, and
   * `prepWindow` needs the seats to say whose gap the coming one is.
   */
  speakers: DebateSpeakerRow[];
  userId: string | null;
  viewerRole: 'affirmative' | 'negative' | 'moderator';
  /** Holds the moderator SEAT (strict match, no fallback). */
  isModerator: boolean;
  /**
   * The `debate_speakers.id` this viewer joined on, or null when the seat
   * cannot be read.
   *
   * Only the end control's wording depends on it, and only to answer "is this
   * my own speech I am stopping?" — see the label below. Authority is
   * `isModerator` and `canEndSegment`, neither of which consults this.
   */
  mySpeakerId: string | null;
}


export interface SlotDecision {
  action: SlotAction | null;
  /** Moderator only. The running take, else the one that just ended. */
  repeat: { segmentId: string; takeKey: string; label: string } | null;
  /**
   * 🔴 There is no `grantPrep`. It existed for one real case — a seat created
   * with `user_id NULL`, or a debater who had dropped, meaning nobody on any
   * screen could start that prep — and automatic prep starts it without
   * anybody, which *is* that repair.
   */
  /**
   * Moderator only, quiet. Stops the clock for an interruption; debits nobody.
   * Targets the running speech, or — between segments — the running prep (#163).
   */
  pause: {
    kind: 'pause' | 'resume';
    segmentId: string;
    takeKey: string;
    label: string;
    busyLabel: string;
  } | null;
}

function abbreviationFor(segment: DebateSegmentRow): string {
  return (
    LD_SEGMENTS.find((s) => s.segmentType === segment.segment_type)?.abbreviation ??
    segment.segment_type
  );
}

/**
 * What a press on this target is remembered against: the *take*, not the
 * segment. `AdvanceSlot` spends a press for exactly one of these and never
 * gives it back, so the value has to identify one run of one segment.
 *
 * 🔴 **Each control's key is built from its own target's `actual_start`, and
 * borrowing the other's is how it collapses.** The two targets differ in the
 * state that matters most — once a segment completes the slot reads `Start NC`
 * while Repeat still points at the take that just ended — and between segments
 * the slot's target has no take at all. A repeat key built from the slot's
 * take was therefore the same string every time the debate passed between
 * segments, a value the state machine returns to: a moderator who retook AC
 * once found Repeat dead and reading `Repeating…` when the retake also went
 * badly, with no way back in the page. This function is the only place that
 * knows which segment each control points at, so it is the only place that can
 * key them apart.
 *
 * `actual_start` is the one column that moves on every transition into
 * `active` and at no other time, which is what makes a key non-recurring:
 * `listening.repeat_segment` reuses the row and rewrites it. A segment with no
 * recorded start keys on `null` — an `upcoming` segment has not run, and a
 * `completed` one without a start is reachable in the data but can only leave
 * that state by a transition that writes the column.
 */
function takeKeyFor(segment: DebateSegmentRow): string {
  return `${segment.id}#${segment.actual_start}`;
}

/**
 * What a press on a prep control is remembered against.
 *
 * 🔴 **`prep_started_at` alone would recur.** It is *cleared* when a prep
 * ends, by whichever path ends it, so a gap that has already had one prep
 * taken and force-ended looks identical to one that has had none — and a key
 * the state machine returns to leaves a dead button with no way back in the
 * page, which is exactly how Repeat failed once on this rail.
 *
 * `prep_pool_seconds_used` and `prep_bonus_seconds_used` are accumulating
 * counters written by the server as a prep ends (`+=`, never assignment), so
 * they only ever grow. `prep_started_at` is still in the key because it is
 * what tells one prep on a row from the next: a gap can hold more than one,
 * because the moderator's Start ends a prep without starting the segment only
 * by starting it — but a `repeat_segment` can put the debate back into a gap
 * whose prep has already run and been charged.
 */
function prepKeyFor(segment: DebateSegmentRow): string {
  const spent = `${segment.prep_pool_seconds_used}:${segment.prep_bonus_seconds_used}`;
  return `${segment.id}#prep#${spent}#${segment.prep_started_at ?? 'idle'}`;
}

/**
 * What a press on Pause or Resume is remembered against: the state of the
 * clock it stops, which is what the press changes.
 *
 * The two alternate on one control, so a key fixed per segment would spend
 * Resume on the press that paused. `pause_segment` nulls `end_time` and
 * `resume_segment` writes a new one, so every press of either lands on a value
 * neither has been spent on.
 */
function pauseKeyFor(segment: DebateSegmentRow): string {
  return `${segment.id}#${segment.status}#${segment.end_time}`;
}

/**
 * What a press on the prep's Pause or Resume is remembered against.
 *
 * `pause_prep` writes `prep_paused_at`; `resume_prep` clears it and moves
 * `prep_started_at` forward, so every press of either lands on a value neither
 * has been spent on — the same property `pauseKeyFor` gets from `end_time`.
 * The `#prep#pause#` infix keeps it apart from both that key and `prepKeyFor`.
 */
function prepPauseKeyFor(segment: DebateSegmentRow): string {
  return `${segment.id}#prep#pause#${segment.prep_started_at}#${segment.prep_paused_at ?? 'running'}`;
}

export function advanceSlot(input: AdvanceSlotInput): SlotDecision {
  const { debateStatus, betweenSegments, segments, speakers, userId, viewerRole, isModerator, mySpeakerId } =
    input;


  const ordered = [...segments].sort((a, b) => a.sequence_order - b.sequence_order);
  const running = ordered.find((s) => s.status === 'active' || s.status === 'paused') ?? null;

  let action: SlotAction | null = null;
  let pause: SlotDecision['pause'] = null;
  if (debateStatus === 'scheduled' || debateStatus === 'live') {
    // 🔴 The window is still what says whose gap this is — `prepWindow` is the
    // rendering copy of the rule `listening.start_prep` enforces — but it no
    // longer tells "unclaimed" from "running", because there is no unclaimed
    // state any more. `prep_started_at` is the only thing that decides whether
    // this debater has a prep to end.
    const window = prepWindow({ betweenSegments, segments, speakers });
    const prepSegment = window ? ordered.find((s) => s.id === window.segmentId) ?? null : null;
    const prepRunning = prepSegment?.prep_started_at != null;

    if (running) {
      // 🔴 Two rules, because there are two authorities — and the second is
      // not this file re-deriving the first.
      //
      // For an `active` segment `canEndSegment` decides, for every seat, and
      // is called rather than restated. It refuses a `paused` segment for
      // everybody, and says why: that status test is its own, with no
      // counterpart in the SQL, and it exists so a *speaker* cannot end a
      // segment whose clock has been stopped — their speaking time is not
      // running. The same comment hands the other half over explicitly,
      // "while a moderator still can, through the role check the route keeps
      // alongside this", and the segment route says it from its side: the
      // `listening_moderator` read is there for "something a moderator can do
      // that the seat test does not, such as ending a segment that has been
      // paused".
      //
      // So the `paused` branch below is that role check given a surface, not
      // a second seat test. It had one until this slot replaced the moderator
      // panel, which rendered End under `getActiveSegment()` — a segment that
      // is `active` *or* `paused`. Losing it leaves a stopped debate with no
      // way on but Repeat, and a repeat costs the take.
      //
      // 🔴 `paused` no longer means prep. Prep runs on an `upcoming` row and
      // leaves it upcoming; `paused` now means the moderator pressed Pause,
      // and Resume is the ordinary way out of it — this End is the other one.
      const endable =
        running.status === 'active'
          ? canEndSegment({ segment: running, speakers, userId })
          : running.status === 'paused' && isModerator;
      if (endable) {
        // 🔴 The wording follows WHOSE segment this is, not who is looking at
        // it. It used to key on `viewerRole`, which is right for the only two
        // people who could reach this control before: a chair reading "End
        // segment" and a speaker reading "I'm finished".
        //
        // A chair who is also debating is both. Ending their own speech,
        // "I'm finished" is the true thing; ending their opponent's paused
        // one — which `isModerator` lets them do — the same words claim they
        // have finished speaking when it is the other person being stopped.
        //
        // Unchanged for everybody else: an ordinary chair never holds the
        // running seat, so they keep 'End segment', and a speaker can only
        // ever end their own. A cross-examination has `speaker_id IS NULL`
        // and belongs to nobody, so it reads 'End segment' for whoever may
        // end it.
        const endingOwnSegment = running.speaker_id !== null && running.speaker_id === mySpeakerId;
        action = {
          kind: 'end',
          segmentId: running.id,
          takeKey: takeKeyFor(running),
          label: endingOwnSegment ? "I'm finished" : 'End segment',
          busyLabel: endingOwnSegment ? 'Finishing…' : 'Ending…',
        };
      }


      // Pause here acts on the running speech. The prep between segments has
      // its own Pause, in the branch below (#163).
      if (isModerator) {
        pause =
          running.status === 'active'
            ? {
                kind: 'pause',
                segmentId: running.id,
                takeKey: pauseKeyFor(running),
                label: 'Pause',
                busyLabel: 'Pausing…',
              }
            : {
                kind: 'resume',
                segmentId: running.id,
                takeKey: pauseKeyFor(running),
                label: 'Resume',
                busyLabel: 'Resuming…',
              };
      }
    } else if (isModerator) {
      const next = ordered.find((s) => s.status === 'upcoming');
      if (next) {
        // Starting is the moderator's job in every seat that can see it, so
        // this one does not vary — and it stays available throughout a prep.
        // The gavel does not move: pressing it while prep runs ends the prep
        // and starts the segment, in the one call `start_segment` already is.
        action = {
          kind: 'start',
          segmentId: next.id,
          takeKey: takeKeyFor(next),
          label: `Start ${abbreviationFor(next)}`,
          busyLabel: 'Starting…',
        };
      }

      // 🔴 The gap's clock can be stopped too (#163). Under `prep` every gap
      // from AC onward has a prep running, and without this an interruption
      // between segments billed to whoever owned that window — the thing §6
      // of the between-segment-prep design split Pause from prep to prevent.
      //
      // Keyed on any `upcoming` row with a prep on it, not on `prepWindow`:
      // a prep the server is running is one the moderator must be able to
      // stop, whatever the window rule now says about whose it would be.
      // `listening.pause_prep` is the gate; this only decides what is drawn.
      const prepping = ordered.find((s) => s.status === 'upcoming' && s.prep_started_at != null);
      if (prepping) {
        const paused = prepping.prep_paused_at != null;
        pause = {
          kind: paused ? 'resume' : 'pause',
          segmentId: prepping.id,
          takeKey: prepPauseKeyFor(prepping),
          label: paused ? 'Resume prep' : 'Pause prep',
          busyLabel: paused ? 'Resuming…' : 'Pausing…',
        };
      }
    } else if (window && prepSegment && userId !== null && window.ownerUserId === userId) {
      // 🔴 The owner, and only the owner. An unclaimed seat carries
      // `user_id = NULL` and an anonymous viewer carries `userId = null`; the
      // explicit non-null test is what keeps a plain `===` from handing that
      // visitor somebody else's prep.
      if (prepRunning) {
        action = {
          kind: 'ready',
          segmentId: prepSegment.id,
          takeKey: prepKeyFor(prepSegment),
          label: "I'm ready",
          // It starts the segment, so it says what Start says.
          busyLabel: 'Starting…',
        };
      }
      // No prep running: nothing for this debater to do but wait for the one
      // the server starts when the previous segment ends, or for the gavel.
    }
  }

  let repeat: SlotDecision['repeat'] = null;
  if (isModerator && debateStatus === 'live') {
    const target = running ?? [...ordered].reverse().find((s) => s.status === 'completed') ?? null;
    if (target) {
      repeat = {
        segmentId: target.id,
        takeKey: takeKeyFor(target),
        label: `Repeat ${abbreviationFor(target)}`,
      };
    }
  }

  return { action, repeat, pause };
}
