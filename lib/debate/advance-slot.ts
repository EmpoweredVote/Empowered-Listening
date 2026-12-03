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
 * branch below. Start, repeat, pause and the moderator's grant key on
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
import { prepStanding, type PrepPool } from '@/lib/debate/prep-charge';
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
   * `take_prep` claims the window before your own turn; `ready` ends that prep
   * and starts the segment in **one** call. Both are the owner's, and nobody
   * else's — `ready` is the end of a prep, not a general "begin my turn".
   */
  kind: 'start' | 'end' | 'take_prep' | 'ready';
  segmentId: string;
  takeKey: string;
  label: string;
  busyLabel: string;
  /**
   * `take_prep` only. Which of the owner's two pools the press would start
   * spending, so the control can be toned for the cost **before** it is paid
   * rather than leaving the clock to break the news afterwards.
   *
   * 🔴 It comes from `prepStanding`, the one copy of the pivot rule, and so
   * does the number in `label` — the button and the clock it hands over to
   * cannot disagree because neither derives the rule for itself.
   */
  spending?: PrepPool;
}

export interface AdvanceSlotInput {
  debateStatus: 'scheduled' | 'live' | 'completed' | 'cancelled' | null;
  /** The debate's gap setting. Only `'prep'` offers any prep control at all. */
  betweenSegments: BetweenSegments;
  segments: DebateSegmentRow[];
  /**
   * Whole seat rows. `canEndSegment` reads three of their columns; the prep
   * controls need the owner's name and what is left of their pool.
   */
  speakers: DebateSpeakerRow[];
  userId: string | null;
  viewerRole: 'affirmative' | 'negative' | 'moderator';
  /** Holds the moderator SEAT (strict match, no fallback). */
  isModerator: boolean;
}

export interface SlotDecision {
  action: SlotAction | null;
  /** Moderator only. The running take, else the one that just ended. */
  repeat: { segmentId: string; takeKey: string; label: string } | null;
  /**
   * Moderator only, quiet, beside Repeat: start the coming window's prep on
   * its owner's behalf.
   *
   * It exists for a real case rather than for symmetry. Speaker seats are
   * created with `user_id NULL` (`lib/debate/create.ts`) and claimed later, so
   * an unclaimed or disconnected seat means nobody else on any screen can
   * start that prep.
   */
  grantPrep: { segmentId: string; takeKey: string; label: string } | null;
  /** Moderator only, quiet. Stops the clock for an interruption; debits nobody. */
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
 * what tells "window open, no prep yet" from "window open, prep running" —
 * the two states the one control alternates between.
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

/** A pool as a debater reads it: `4:00`. Floored at zero. */
function formatBudget(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

/**
 * What a prep press can actually spend: the 4-minute prep pool first, then the
 * 60-second bonus pool once that empties.
 *
 * 🔴 **This is the *gate*, and it is the one `listening.start_prep` makes.**
 * Pool alone is the wrong test in both directions. The RPC refuses only when
 * *both* are empty — "That speaker has no prep time and no bonus time left", a
 * message matching none of the prep route's 409 patterns, so the press comes
 * back 500 and the raw server text lands in the red line under the rail, in a
 * live debate. And a debater whose pool is spent but whose bonus is not may
 * legitimately take prep: the clock pivots into bonus with the red treatment,
 * so the cost is loud rather than silent. A guard stricter or looser than the
 * server's own refusal reintroduces a bug we already fixed.
 *
 * 🔴 **The sum is a gate and never a label.** What the button *says* comes
 * from `prepStanding`, which reports one pool at a time; the one thing this
 * total must not do is appear on a surface. The old failure the gate still
 * prevents is a button reading `Take prep 0:00` on a press that would have
 * worked, and the pivot prevents it too — an empty pool is already showing
 * bonus.
 *
 * Each pool is floored on its own, never summed first: a negative pool is an
 * empty pool, never credit against the other. That is `prepCharge`'s rule, and
 * the two have to agree about what "empty" means.
 */
function prepBudgetOf(seat: DebateSpeakerRow | null): number {
  return Math.max(0, seat?.prep_time_seconds ?? 0) + Math.max(0, seat?.bonus_time_seconds ?? 0);
}

export function advanceSlot(input: AdvanceSlotInput): SlotDecision {
  const { debateStatus, betweenSegments, segments, speakers, userId, viewerRole, isModerator } =
    input;

  const ordered = [...segments].sort((a, b) => a.sequence_order - b.sequence_order);
  const running = ordered.find((s) => s.status === 'active' || s.status === 'paused') ?? null;

  let action: SlotAction | null = null;
  let grantPrep: SlotDecision['grantPrep'] = null;
  let pause: SlotDecision['pause'] = null;
  if (debateStatus === 'scheduled' || debateStatus === 'live') {
    // 🔴 The window stays open for the whole of a running prep — that is what
    // tells "nobody has claimed it" from "the owner is thinking". Which of
    // the two it is comes from `prep_started_at`, on the row the window names.
    const window = prepWindow({ betweenSegments, segments, speakers });
    const prepSegment = window ? ordered.find((s) => s.id === window.segmentId) ?? null : null;
    const prepRunning = prepSegment?.prep_started_at != null;
    const prepSeat = window ? speakers.find((s) => s.id === window.ownerSpeakerId) ?? null : null;
    // 🔴 Gates *claiming* a prep, never *ending* one. A prep that outran both
    // pools — the force-end timer is in memory, gated and single-instance, so
    // a prep can outlive a deploy — must still be endable from the page, or
    // the debate is stranded with no way on but Repeat, which costs the take.
    const prepBudget = prepBudgetOf(prepSeat);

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
        action = {
          kind: 'end',
          segmentId: running.id,
          takeKey: takeKeyFor(running),
          label: viewerRole === 'moderator' ? 'End segment' : "I'm finished",
          busyLabel: viewerRole === 'moderator' ? 'Ending…' : 'Finishing…',
        };
      }

      // Pause acts on a running clock and nothing else, which is why a
      // debater who wants no prep has to wait for the moderator's Start: the
      // moderator has no way to hold someone who begins their own turn.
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
      // The same budget test as the owner's own control: a grant reaches the
      // same RPC and earns the same refusal, so it must not be offered either.
      if (window && prepSegment && !prepRunning && prepBudget > 0) {
        grantPrep = {
          segmentId: prepSegment.id,
          takeKey: prepKeyFor(prepSegment),
          label: `Give prep to ${prepSeat?.display_name || window.ownerRole}`,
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
      } else if (prepBudget > 0) {
        // 🔴 **One pool, not the two added together.** `prepStanding` with no
        // elapsed time answers the button's question — what a press would
        // start spending — and the cockpit's prep clock asks the same
        // function with the elapsed time, so the label is literally the
        // clock's first reading. A debater with 18 bonus seconds and no pool
        // is offered `Take prep 0:18` in the bonus tone, not `0:00` and not
        // `Take prep 1:18`.
        const standing = prepStanding(
          0,
          prepSeat?.prep_time_seconds ?? 0,
          prepSeat?.bonus_time_seconds ?? 0,
        );
        action = {
          kind: 'take_prep',
          segmentId: prepSegment.id,
          takeKey: prepKeyFor(prepSegment),
          label: `Take prep ${formatBudget(standing.remaining)}`,
          busyLabel: 'Starting prep…',
          spending: standing.spending,
        };
      }
      // Nothing left in either pool: the debate goes back to waiting for the
      // moderator's Start, which §9 is explicit about.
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

  return { action, repeat, grantPrep, pause };
}
