'use client';

import { useState } from 'react';
import { SpeakerTile } from '@/components/debate/SpeakerTile';
import { canHideSeat, stageLayout } from '@/lib/debate/stage-layout';

/**
 * The cockpit's video area: one `SpeakerTile` per seat, plus a restore chip for
 * every feed the viewer has dropped.
 *
 * 🔴 A viewer's own tile has no hide control, ever. `TileControls` lives on it
 * and is the only microphone and camera control on the page; hiding it would
 * strand someone muted with no way to unmute. The rule, and the reason, are in
 * `lib/debate/stage-layout.ts` — this component only asks `canHideSeat`.
 *
 * Hidden-feed state is `useState` here: per debate (the cockpit mounts once per
 * debate), not persisted. Unlike the panel collapse it is NOT reset when the
 * floor changes hands — not wanting to watch the moderator is not a
 * per-segment opinion.
 *
 * 🔴 An unclaimed seat still gets a tile. `debate_speakers` rows exist before
 * anyone claims them, with a null `user_id`, and a seat that silently vanished
 * from the grid is how a debate ran recording nothing on 2026-12-02. It renders
 * as a "Waiting..." tile named for its role.
 *
 * The stage's width is not decided here, and nothing narrows it as feeds are
 * hidden: `CockpitShell` sizes the three columns from the panel state alone,
 * so dropping a feed gives the remaining tiles more of the same stage rather
 * than a narrower one. `data-visible-count` and `data-featured-seat` are
 * exposed for tests and for whatever reads them next, not for the shell —
 * nothing reads them today. Data attributes are named for what they mean in
 * the layout rules.
 *
 * 🔴 **Height is capped against the zone, never derived from the width.** Every
 * row here is a `minmax(0, …)` fraction of the box this component was given, and
 * each tile is a 16:9 box fitted *inside* its cell (`aspect-video` with
 * `max-h-full` and `max-w-full`, no width class — so the clamp is free to
 * shrink the width rather than break the ratio). The obvious arrangement — a
 * 16:9 tile at `w-full` with no cap — makes height a function of stage width,
 * and a wide stage then runs off the bottom: during a cross-examination, with
 * the notes folded, a featured tile plus its row of two came to half as much
 * again as the zone could hold, and the two non-featured tiles went below the
 * fold. That is the one moment a debater most needs to see the person
 * questioning them.
 *
 * **The rule, restated so it survives a second axis, and the thing to check:**
 * every track on the axis that is split is a `minmax(0, …)` fraction of the
 * box, and the other axis is a single `minmax(0, 1fr)` track. So
 * `featured + gap + rest = the box` by construction, whichever way the stage
 * is cut, and no arrangement of seats can put a tile below the fold.
 *
 * 🔴 **Which way it is cut is a container query, not this component.** The
 * stage box carries `container-type: size`; `app/globals.css` holds the two
 * rule sets and `lib/debate/stage-axis.ts` the threshold and the arithmetic
 * (#216). There is no JavaScript in it: no observer, no state, nothing to
 * keep in sync, and the same re-flow on a panel toggle, a window resize and a
 * browser zoom. One DOM, two rule sets — a re-flow re-styles rather than
 * re-mounts, so no video track is torn down when a panel opens.
 *
 * The worked numbers, for the reader who wants to see it land. They are
 * illustrative; the rule above is what binds. The chrome around the stage:
 *
 * | piece | height |
 * |---|---|
 * | the shell's `border-4`, top and bottom | 8 |
 * | `CockpitHeader` — `py-2` + border 17, title/clock row 36, `mt-2`+rail 60, `mt-2`+pools 56 | ~169 |
 * | the footer — `py-2` + border 17, `py-1.5 text-sm` button 32 | ~49 |
 * | this component's own `p-2` | 16 |
 *
 * So in a viewport `H` tall the stage zone is `H − 226` and the box these
 * tiles divide is `H − 242`. At `H = 812` (a 1440×900 screen with a typical
 * browser's chrome) that is a 586px zone and a 570px box: a featured row of
 * `(570 − 8) × 2/3 ≈ 375` over a second row of ~187. Both rows are fractions
 * of the box, so they total the box whatever `H` is.
 *
 * The header grows by ~14px while a pool is draining, and the footer shrinks
 * by 16 when there is no End control; the rows absorb both, which is the point
 * of expressing them as fractions.
 *
 * 🔴 No test in this repo can see any of this — jsdom has no layout engine —
 * so it is a rule to hold by reading.
 */

export interface StageSeat {
  /** The `debate_speakers` row id. */
  id: string;
  role: 'affirmative' | 'negative' | 'moderator' | 'panelist';
  /** `debate_speakers.livekit_identity`; null until the seat is claimed. */
  livekitIdentity: string | null;
  /** Empty until the seat is claimed. */
  displayName: string;
}

const ROLE_LABEL: Record<StageSeat['role'], string> = {
  affirmative: 'Affirmative',
  negative: 'Negative',
  moderator: 'Moderator',
  panelist: 'Panelist',
};

export interface CockpitStageProps {
  seats: StageSeat[];
  /** The viewer's own `debate_speakers` id, or null for someone with no seat. */
  mySeatId: string | null;
  /**
   * The floor now, or the most recent one (`floorRoleNow`, resolved by
   * `DebateRoom`). Read only to break a non-debating moderator's tie — a
   * debater's featured seat does not depend on it, which is what keeps the
   * stage still across a pause.
   */
  floorRole: 'affirmative' | 'negative' | 'both' | null;
  /** True only while `listening.debates.status` is `'live'`. */
  live: boolean;
  /**
   * The moderator's microphone control, for a paused segment (§4.4 of the
   * two-person debate design). Passed only when the viewer holds the
   * moderator seat; the tile decides the rest.
   */
  onModeratorMicToggle?: (seatId: string, canPublish: boolean) => Promise<string | null>;
}


/** A struck-through eye: stop showing me this feed. Decorative; the button is labelled. */
function EyeOffIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 3l18 18" />
      <path d="M10.6 10.6a2 2 0 002.8 2.8" />
      <path d="M9.4 5.2A9.6 9.6 0 0112 5c5 0 9 4.5 9 7a11.7 11.7 0 01-2.4 3.4" />
      <path d="M6.2 6.6C4 8.2 3 10.5 3 12c0 2.5 4 7 9 7a9.6 9.6 0 004.3-1" />
    </svg>
  );
}

export function CockpitStage({
  seats,
  mySeatId,
  floorRole,
  live,
  onModeratorMicToggle,
}: CockpitStageProps) {

  const [hiddenIds, setHiddenIds] = useState<string[]>([]);

  const layout = stageLayout({ seats, hidden: hiddenIds, mySeatId, floorRole, live });
  const seatById = new Map(seats.map(s => [s.id, s]));
  const label = (s: StageSeat) => s.displayName || ROLE_LABEL[s.role];

  const hide = (id: string) => setHiddenIds(ids => (ids.includes(id) ? ids : [...ids, id]));
  const restore = (id: string) => setHiddenIds(ids => ids.filter(x => x !== id));

  /** One tile plus its hide control. */
  const tile = (id: string) => {
    const seat = seatById.get(id)!;
    const featured = layout.featured === id;
    return (
      // 🔴 A grid, so the box below can centre on both axes. NOT
      // `place-items: center` and NOT a centring flex column: measured in
      // Chromium (`scripts/measure/tile-fit.html`), the first collapses the
      // tile to 0x0 and the second flattens a 600x200 cell to a 3:1 tile.
      // `justify-self` stays at its default `stretch`, which is what keeps
      // `width: auto` filling the cell.
      <div key={id} data-seat-id={id} data-featured={featured ? 'true' : undefined} className="grid min-h-0 min-w-0">
        {/*
          🔴 The tile is a 16:9 box fitted inside the cell, and every piece of
          chrome hangs off *this* element rather than off the cell. It used to
          be the cell itself with the video letterboxed inside it by
          `object-contain`, which meant the name and `TileControls` were pinned
          to the bottom of a box the picture did not fill: at 1366×768 with both
          panels folded the cells are about 413 wide by 526 tall, the picture is
          413×232, and the label and the only mic and camera control on the page
          sat ~290px below it in empty slate. Fitting the box to the picture
          puts them back on it.

          No width class, on purpose: with `width: auto` the aspect ratio and
          the two `max-*` constraints are resolved together, so a cell *wider*
          than 16:9 shrinks the box's width instead of flattening it. Either
          way every dimension is ≤ the cell, so the height cap above is
          untouched.

          🔴 `align-self: center` and NOTHING ELSE. `m-auto` used to sit here
          and centred horizontally only — the tile rode the top of its cell.
          The obvious fix breaks the width rule: make the cell a *centring*
          flex or grid context and this box becomes an item whose `width: auto`
          turns into shrink-to-fit, and since `SpeakerTile` with `fill` is
          `h-full w-full` and contributes no intrinsic size, that is **zero**.
          Measured, five candidates, in `scripts/measure/tile-fit.html`:
          `place-items: center` → 0x0, `grid` + `margin: auto` → 0x0, a
          centring flex column → a 3:1 tile in a 600x200 cell. An auto margin
          on a grid item disables stretch, which is how two of them reached
          zero, so `justify-self` must stay at its default.

          ⚠ One residual, accepted: with `justify-self: stretch` the box is
          left-aligned rather than centred where its cell is *wider* than 16:9.
          The container query makes that a stage wider than about 2.67:1 —
          beyond both measured boxes (2.33 and 1.08), reachable on an
          ultrawide. Centring it there would cost the width rule, which
          matters everywhere.
        */}
        <div className="relative aspect-video max-h-full max-w-full self-center overflow-hidden rounded-lg">
          <SpeakerTile
            // An unclaimed seat has no identity; '' matches no participant,
            // so the tile reads "Waiting..." instead of throwing.
            expectedIdentity={seat.livekitIdentity ?? ''}
            displayName={label(seat)}
            role={seat.role}
            // 🔴 Height comes from this box, never from the tile's own width.
            fill
            // Bound to the seat, so the handler cannot be aimed at the wrong
            // one by a later edit. Left undefined for everyone but the
            // moderator, which is how every other tile stays read-only.
            onModeratorMicToggle={
              onModeratorMicToggle ? (canPublish) => onModeratorMicToggle(id, canPublish) : undefined
            }
          />

          {canHideSeat(id, mySeatId) && (
            // Top-left, which is the one corner of a tile nothing else
            // claims: `SpeakerTile` puts the name at bottom-left and
            // `TileControls` — the page's only mic and camera control —
            // at bottom-right. An eye, so it reads as "stop watching"
            // rather than as something that removes the person.
            <button
              type="button"
              data-hide-seat
              title={`Hide ${label(seat)}`}
              aria-label={`Hide ${label(seat)}`}
              onClick={() => hide(id)}
              className="absolute left-2 top-2 rounded bg-black/60 p-1 text-white hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <EyeOffIcon />
            </button>
          )}
        </div>
      </div>
    );
  };

  /** Evenly divided columns, never `repeat(0, …)` — that is invalid CSS. */
  const rest = layout.visible.filter(id => id !== layout.featured);
  // An arrangement with no small tiles has no second track to size, so a lone
  // featured tile takes the equal container rather than a 2:1 split against
  // an empty track.
  const featuring = layout.featured !== null && rest.length > 0;

  return (
    <div
      data-stage
      data-visible-count={layout.visible.length}
      data-featured-seat={layout.featured ?? undefined}
      className="grid h-full min-h-0 gap-2"
      // The chips row takes what it needs; the tiles take the rest and no more.
      style={{
        gridTemplateRows: layout.hidden.length > 0 ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)',
      }}
    >
      {layout.hidden.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {layout.hidden.map(id => {
            const seat = seatById.get(id)!;
            return (
              <button
                key={id}
                type="button"
                data-restore-seat={id}
                onClick={() => restore(id)}
                className="rounded-full bg-slate-800 px-3 py-1 text-xs text-slate-200 hover:bg-slate-700"
              >
                Show {label(seat)}
              </button>
            );
          })}
        </div>
      )}

      {/*
        🔴 The size container, and it wraps ONLY the tile region. A container
        query cannot style its own container, so the class that flips sits on
        the child below; and the threshold has to be measured on the box the
        tiles actually divide, or the chips row above — an `auto` track in the
        same grid — would be enough to send the query the wrong way near 16:9.

        Measured: `container-type: size` does not collapse the height here.
        The stage's height comes from the shell's flex row rather than from its
        content, and this box held 570px in both panel states.
      */}
      <div data-stage-box className="relative grid min-h-0 grid-rows-[minmax(0,1fr)] [container-type:size]">
        {featuring ? (
          // Featured tile plus the rest. Which axis is split is the container
          // query's call; whichever it is, every track on it is a
          // `minmax(0, …)` fraction of the box and the other axis is a single
          // `minmax(0, 1fr)` track, so no arrangement can put a tile below the
          // fold. 2:1 keeps the small row at a usable head-and-shoulders size,
          // which is what cross-examination needs.
          <div data-stage-rows className="grid min-h-0 gap-2 stage-featured-after">
            {tile(layout.featured!)}
            <div data-stage-rest className="grid min-h-0 gap-2 stage-featured-rest">
              {rest.map(tile)}
            </div>
          </div>
        ) : (
          // Equal tiles: before kickoff, after the debate ends, when no
          // debater but the viewer is left on the stage, or when the featured
          // seat is the only one still showing.
          <div data-stage-rows className="grid min-h-0 gap-2 stage-equal">
            {layout.visible.map(tile)}
          </div>
        )}
      </div>
    </div>
  );
}
