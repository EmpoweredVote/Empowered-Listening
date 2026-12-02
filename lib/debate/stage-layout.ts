/**
 * Which feeds the speaker cockpit's stage shows, in what order, and which one
 * gets the big tile.
 *
 * The stage is wide while the viewer holds the floor and the tiles sit side by
 * side in a fixed order. While they are listening it is narrower, and whoever
 * holds the floor is featured: the viewer is watching the person they are about
 * to answer. A viewer can also drop any feed they do not want to watch.
 *
 * 🔴 A viewer's own tile can never be hidden. `TileControls` lives on it and is
 * the only microphone and camera control on the page. Hide it and someone is
 * muted, or on camera, with no way to change either. That is the whole reason
 * the rule is asymmetric: every other seat is only something to look at, and
 * dropping a feed you do not want costs nothing. `stageLayout` enforces it
 * itself rather than trusting its caller, because a hidden-feed list that
 * somehow carried the viewer's seat (stale state, a seat id that changed) would
 * otherwise strand them silently.
 *
 * 🔴 A seat nobody has claimed still appears. `debate_speakers` rows exist
 * before anyone claims them, with a null `user_id`; on 2026-12-02 an unclaimed
 * seat threw from a sibling code path and a debate ran recording nothing. This
 * module sees only seat id and role, never a user, so a missing person cannot
 * remove a tile from here. The component renders it as a tile that says it is
 * waiting.
 *
 * Pure: no React, no clock. The width is not decided here either — the shell
 * owns the grid columns and narrows the stage as feeds are hidden.
 */

export interface StageLayout {
  /** Seat ids, featured first when `featured` is set. */
  visible: string[];
  hidden: string[];
  /** Null when the stage is wide, or when nothing is on it. */
  featured: string | null;
}

/** Fixed left-to-right order. A role not listed (a panelist) goes after, in the order given. */
const ROLE_ORDER = ['affirmative', 'moderator', 'negative'];

function roleRank(role: string): number {
  const i = ROLE_ORDER.indexOf(role);
  return i === -1 ? ROLE_ORDER.length : i;
}

/** A viewer may drop any feed but their own — see the module header. */
export function canHideSeat(seatId: string, mySeatId: string | null): boolean {
  return seatId !== mySeatId;
}

export function stageLayout(input: {
  seats: Array<{ id: string; role: string }>;
  hidden: string[];
  mySeatId: string | null;
  floorRole: 'affirmative' | 'negative' | 'both' | null;
  /** True while the viewer holds the floor. */
  wide: boolean;
}): StageLayout {
  const { seats, mySeatId, floorRole, wide } = input;

  // Array.prototype.sort is stable, so equal ranks keep the order given.
  const ordered = [...seats].sort((a, b) => roleRank(a.role) - roleRank(b.role));

  const dropped = new Set(input.hidden.filter(id => canHideSeat(id, mySeatId)));
  const shown = ordered.filter(s => !dropped.has(s.id));
  const hidden = ordered.filter(s => dropped.has(s.id)).map(s => s.id);

  if (wide || floorRole === null || shown.length === 0) {
    return { visible: shown.map(s => s.id), hidden, featured: null };
  }

  // Who the floor belongs to. During CX both debaters speak and the moderator
  // never holds the floor, so the first debater in stage order stands for it.
  const holders = floorRole === 'both' ? ['affirmative', 'negative'] : [floorRole];
  const isDebater = (role: string) => role === 'affirmative' || role === 'negative';
  // Hiding the floor-holder promotes someone instead of leaving `featured`
  // pointing at a tile that is not there: a debater first, anyone otherwise.
  const featuredSeat =
    shown.find(s => holders.includes(s.role)) ?? shown.find(s => isDebater(s.role)) ?? shown[0];

  return {
    visible: [featuredSeat.id, ...shown.filter(s => s.id !== featuredSeat.id).map(s => s.id)],
    hidden,
    featured: featuredSeat.id,
  };
}
