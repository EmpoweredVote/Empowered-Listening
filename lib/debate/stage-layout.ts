/**
 * Which feeds the speaker cockpit's stage shows, in what order, and which one
 * gets the big tile.
 *
 * **The stage is about the person you are talking to.** The featured tile is
 * the debater who is *not* the viewer — speaking or listening, through
 * cross-examination, prep, the gaps between segments and a pause. What you
 * need to look at is their face, at the size the room can afford.
 *
 * This replaces a rule where holding the floor flattened the stage into equal
 * tiles, one of which was you (#216). While *listening* the stage already did
 * the right thing; holding the floor turned it off.
 *
 * 🔴 **For a debater, "the debater who is not me" does not change for the
 * whole debate**, so `floorRole` is not consulted for them at all. It only
 * ever breaks a *non-debating moderator's* tie, where both debaters qualify:
 * the floor-holder is featured, and with no floor running — a pause, a prep,
 * a gap — `floorRole` carries the **most recent** floor rather than going
 * null, so the stage holds still. See `lib/debate/floor-role.ts`; the value is
 * resolved by `DebateRoom` before it reaches here, which keeps this module
 * pure and keyed on one value.
 *
 * That steadiness is the point, not a detail. A stage that re-flowed when a
 * clock stopped would resize every tile at the moment the moderator is
 * reaching for a per-seat microphone control — which is offered *only* while
 * paused. A layout that re-flows because *the viewer* opened a panel is the
 * goal; one that re-flows because the floor moved is the failure.
 *
 * 🔴 During cross-examination the floor belongs to both debaters, so
 * `'both'` matches nobody's role and the tie falls to stage order, which is
 * the affirmative. For a debater that never arises — they are excluded from
 * the candidates by construction, so each sees the other. The one phase of a
 * debate that is actually a dialogue was once the phase where half the room
 * watched themselves.
 *
 * 🔴 **Nothing is featured when no debater but the viewer is left on the
 * stage** — a debater who has hidden their opponent gets equal tiles, not a
 * large mirror. Featuring the moderator instead was considered and dropped:
 * it makes the chair the main event as a consequence of hiding someone else
 * (*Chris, 2026-12-30*). With two tiles left an equal row costs nothing, and
 * the case only arises when a viewer deliberately hid their opponent.
 *
 * 🔴 A viewer's own tile can never be hidden. `TileControls` lives on it and
 * is the only microphone and camera control on the page. Hide it and someone
 * is muted, or on camera, with no way to change either. That is the whole
 * reason the rule is asymmetric: every other seat is only something to look
 * at, and dropping a feed you do not want costs nothing. `stageLayout`
 * enforces it itself rather than trusting its caller, because a hidden-feed
 * list that somehow carried the viewer's seat (stale state, a seat id that
 * changed) would otherwise strand them silently.
 *
 * 🔴 A seat nobody has claimed still appears. `debate_speakers` rows exist
 * before anyone claims them, with a null `user_id`; on 2026-12-02 an unclaimed
 * seat threw from a sibling code path and a debate ran recording nothing. This
 * module sees only seat id and role, never a user, so a missing person cannot
 * remove a tile from here. The component renders it as a tile that says it is
 * waiting.
 *
 * Pure: no React, no clock. Which *axis* the tiles divide is not decided here
 * either — that is a container query, see `lib/debate/stage-axis.ts`.
 */

export interface StageLayout {
  /** Seat ids, featured first when `featured` is set. */
  visible: string[];
  hidden: string[];
  /**
   * Null before kickoff, once the debate is over, and whenever no debater
   * other than the viewer is left on the stage. Never the viewer's own seat.
   */
  featured: string | null;
}

/** Fixed left-to-right order. A role not listed (a panelist) goes after, in the order given. */
const ROLE_ORDER = ['affirmative', 'moderator', 'negative'];

function roleRank(role: string): number {
  const i = ROLE_ORDER.indexOf(role);
  return i === -1 ? ROLE_ORDER.length : i;
}

function isDebater(role: string): boolean {
  return role === 'affirmative' || role === 'negative';
}

/** A viewer may drop any feed but their own — see the module header. */
export function canHideSeat(seatId: string, mySeatId: string | null): boolean {
  return seatId !== mySeatId;
}

export function stageLayout(input: {
  seats: Array<{ id: string; role: string }>;
  hidden: string[];
  mySeatId: string | null;
  /**
   * The floor now, or the most recent one — `floorRoleNow`, resolved by
   * `DebateRoom`. Read only to break a non-debating moderator's tie.
   */
  floorRole: 'affirmative' | 'negative' | 'both' | null;
  /** True only while `listening.debates.status` is `'live'`. */
  live: boolean;
}): StageLayout {
  const { seats, mySeatId, floorRole, live } = input;

  // Array.prototype.sort is stable, so equal ranks keep the order given.
  const ordered = [...seats].sort((a, b) => roleRank(a.role) - roleRank(b.role));

  const dropped = new Set(input.hidden.filter(id => canHideSeat(id, mySeatId)));
  const shown = ordered.filter(s => !dropped.has(s.id));
  const hidden = ordered.filter(s => dropped.has(s.id)).map(s => s.id);

  if (!live || shown.length === 0) {
    return { visible: shown.map(s => s.id), hidden, featured: null };
  }

  // 🔴 The whole rule, and the reason it cannot feature the viewer: they are
  // not a candidate. A debater has exactly one `other` — their opponent — so
  // the `find` misses and `others[0]` answers, which is why the floor does not
  // move a debater's stage. A non-debating moderator has both, and the floor
  // decides; `'both'` and `null` match no role, so both fall to stage order.
  // Nobody left to feature means equal tiles, not a mirror.
  const others = shown.filter(s => isDebater(s.role) && s.id !== mySeatId);
  const featuredSeat = others.find(s => s.role === floorRole) ?? others[0] ?? null;

  if (!featuredSeat) {
    return { visible: shown.map(s => s.id), hidden, featured: null };
  }

  return {
    visible: [featuredSeat.id, ...shown.filter(s => s.id !== featuredSeat.id).map(s => s.id)],
    hidden,
    featured: featuredSeat.id,
  };
}
