'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SpeakerTile } from '@/components/debate/SpeakerTile';
import { canHideSeat, stageLayout } from '@/lib/debate/stage-layout';
import { placeOverlay, type OverlayPlacement } from '@/lib/debate/overlay-placement';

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


/**
 * Where the small tiles go relative to the featured one, or no featured tile
 * at all.
 *
 * 🔴 Named for DOM order, not for a direction, because the direction changes
 * with the axis: "after" is to the right in a wide stage and below in a narrow
 * one. That is also why the picker's controls carry diagrams rather than
 * words, with the full sentence in their accessible names.
 */
export type StageArrangement = 'after' | 'before' | 'equal';

/** The picker's three options, in the order they are offered. */
const ARRANGEMENTS: Array<{ kind: StageArrangement; name: string }> = [
  { kind: 'after', name: 'Small tiles after the large one (to the right, or below)' },
  { kind: 'before', name: 'Small tiles before the large one (to the left, or above)' },
  { kind: 'equal', name: 'All tiles the same size' },
];

/** 24x24 diagrams of the three arrangements. Decorative; each button is labelled. */
function ArrangementIcon({ kind }: { kind: StageArrangement }) {
  const bars =
    kind === 'equal'
      ? [
          [1, 1, 6.6, 22],
          [8.7, 1, 6.6, 22],
          [16.4, 1, 6.6, 22],
        ]
      : kind === 'after'
        ? [
            [1, 1, 14, 22],
            [16, 1, 7, 10.5],
            [16, 12.5, 7, 10.5],
          ]
        : [
            [1, 1, 7, 10.5],
            [1, 12.5, 7, 10.5],
            [9, 1, 14, 22],
          ];
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      {bars.map(([x, y, w, h], i) => (
        <rect
          key={i}
          x={x}
          y={y}
          width={w}
          height={h}
          rx="1.5"
          fill={kind !== 'equal' && ((kind === 'after' && i === 0) || (kind === 'before' && i === 2)) ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.5"
        />
      ))}
    </svg>
  );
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
  // Same lifetime and the same reason as the hidden-feed list: per debate, not
  // persisted, and NOT reset when the floor changes hands (#221). Preferring
  // your tiles on the left is not a per-segment opinion any more than not
  // wanting to watch the moderator is.
  const [arrangement, setArrangement] = useState<StageArrangement>('after');

  const [menuOpen, setMenuOpen] = useState(false);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const [placement, setPlacement] = useState<OverlayPlacement | null>(null);

  // 🔴 The popover is portalled to the body, so it has no layout relationship
  // to the button and the side it opens on is chosen rather than assumed. The
  // stage is the top-left zone of the cockpit, so there is usually less room
  // above the button than the popover needs. Same problem, same solution as
  // `TileControls` — see `lib/debate/overlay-placement.ts`.
  useEffect(() => {
    if (!menuOpen) return;

    function measure() {
      const rect = pickerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setPlacement(
        placeOverlay(
          { top: rect.top, bottom: rect.bottom, right: rect.right },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    }

    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        pickerRef.current?.focus();
      }
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      // The popover is portalled, so "inside" means the button or the popover;
      // a containment check on the button alone would close it on its own
      // first click.
      if (pickerRef.current?.contains(target)) return;
      if ((target as Element).closest?.('[data-stage-menu]')) return;
      setMenuOpen(false);
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menuOpen]);

  const layout = stageLayout({ seats, hidden: hiddenIds, mySeatId, floorRole, live });
  const seatById = new Map(seats.map(s => [s.id, s]));
  const label = (s: StageSeat) => s.displayName || ROLE_LABEL[s.role];

  const hide = (id: string) => setHiddenIds(ids => (ids.includes(id) ? ids : [...ids, id]));
  const restore = (id: string) => setHiddenIds(ids => ids.filter(x => x !== id));

  /** One tile plus its hide control. */
  const tile = (id: string) => {
    const seat = seatById.get(id)!;
    const featured = featuring && featuredId === id;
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
  // The viewer's choice overrides the rule: equal tiles mean equal tiles.
  const featuredId = arrangement === 'equal' ? null : layout.featured;
  const rest = layout.visible.filter(id => id !== featuredId);
  // An arrangement with no small tiles has no second track to size, so a lone
  // featured tile takes the equal container rather than a 2:1 split against
  // an empty track.
  const featuring = featuredId !== null && rest.length > 0;
  // Every seat in role order, hidden ones included, for the Feeds list.
  // 🔴 Asked of `stageLayout` rather than re-sorted here, so the order stays
  // defined in exactly one place: nothing hidden and nothing featured is the
  // question "what is the stage order?".
  const orderedSeats = stageLayout({
    seats,
    hidden: [],
    mySeatId,
    floorRole: null,
    live: false,
  }).visible.map(id => seatById.get(id)!);

  const rowsClass = !featuring
    ? 'stage-equal'
    : arrangement === 'before'
      ? 'stage-featured-before'
      : 'stage-featured-after';

  return (
    <div
      data-stage
      data-visible-count={layout.visible.length}
      data-featured-seat={featuring ? featuredId! : undefined}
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
        {/*
          Top-right, overlaying rather than costing a track: the threshold is
          read off this box, so anything that took a row from it would move the
          crossover. Not in the header — #219 has not landed and nothing here
          may depend on it.
        */}
        <button
          ref={pickerRef}
          type="button"
          data-stage-picker
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(o => !o)}
          className="absolute right-2 top-2 z-10 flex items-center gap-1.5 rounded bg-slate-800/90 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <ArrangementIcon kind={arrangement} />
          Layout
        </button>

        {menuOpen && typeof document !== 'undefined' && createPortal(
          <div
            data-stage-menu
            role="dialog"
            aria-label="Stage layout"
            className="fixed z-50 w-64 overflow-y-auto rounded-lg border border-slate-700 bg-slate-800 p-3 text-slate-200 shadow-xl"
            style={{
              ...(placement?.top !== undefined ? { top: `${placement.top}px` } : {}),
              ...(placement?.bottom !== undefined ? { bottom: `${placement.bottom}px` } : {}),
              right: `${placement?.right ?? 8}px`,
              maxHeight: `${placement?.maxHeight ?? 320}px`,
            }}
          >
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Arrangement</p>
            {/*
              Diagrams, not words. "Right" becomes "below" in a narrow stage,
              so the words would change meaning with the axis; the accessible
              names carry the whole sentence instead.
            */}
            <div role="group" aria-label="Arrangement" className="mt-2 flex gap-2">
              {ARRANGEMENTS.map(({ kind, name }) => (
                <button
                  key={kind}
                  type="button"
                  aria-label={name}
                  aria-pressed={arrangement === kind}
                  onClick={() => setArrangement(kind)}
                  // 🔴 A selected control keeps neutral text and signals with a
                  // ring and a tint. Colouring the text would be the signal
                  // doing two jobs and neither well.
                  className={`flex flex-1 items-center justify-center rounded border py-2 text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    arrangement === kind
                      ? 'border-blue-400 bg-slate-700 ring-1 ring-blue-400'
                      : 'border-slate-600 hover:bg-slate-700'
                  }`}
                >
                  <ArrangementIcon kind={kind} />
                </button>
              ))}
            </div>

            <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Feeds</p>
            {/*
              The hide control already existed and already worked; what failed
              in the sitting was finding a 16px eye in the corner of a video.
              The eye stays — it is the one-press path — and this is the
              discoverable one.
            */}
            <ul className="mt-2 space-y-1">
              {orderedSeats.map(seat => {
                const shown = !layout.hidden.includes(seat.id);
                const mine = !canHideSeat(seat.id, mySeatId);
                return (
                  <li key={seat.id}>
                    <button
                      type="button"
                      disabled={mine}
                      aria-pressed={shown}
                      aria-label={`${shown ? 'Hide' : 'Show'} ${label(seat)}`}
                      onClick={() => (shown ? hide(seat.id) : restore(seat.id))}
                      className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm text-slate-100 hover:bg-slate-700 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    >
                      <span className="truncate">{label(seat)}</span>
                      <span className="ml-2 shrink-0 text-xs text-slate-400">
                        {mine ? 'you' : shown ? 'shown' : 'hidden'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 px-2 text-xs text-slate-400">
              Your own tile stays on: it carries your microphone and camera controls.
            </p>
          </div>,
          document.body,
        )}

        {featuring ? (
          // Featured tile plus the rest. Which axis is split is the container
          // query's call; whichever it is, every track on it is a
          // `minmax(0, …)` fraction of the box and the other axis is a single
          // `minmax(0, 1fr)` track, so no arrangement can put a tile below the
          // fold. 2:1 keeps the small row at a usable head-and-shoulders size,
          // which is what cross-examination needs.
          <div data-stage-rows className={`grid min-h-0 gap-2 ${rowsClass}`}>
            {/* DOM order carries the arrangement; the template sizes the tracks to match. */}
            {arrangement === 'before' && (
              <div data-stage-rest className="grid min-h-0 gap-2 stage-featured-rest">
                {rest.map(tile)}
              </div>
            )}
            {tile(featuredId!)}
            {arrangement !== 'before' && (
              <div data-stage-rest className="grid min-h-0 gap-2 stage-featured-rest">
                {rest.map(tile)}
              </div>
            )}
          </div>
        ) : (
          // Equal tiles: before kickoff, after the debate ends, when no
          // debater but the viewer is left on the stage, or when the featured
          // seat is the only one still showing.
          <div data-stage-rows className={`grid min-h-0 gap-2 ${rowsClass}`}>
            {layout.visible.map(tile)}
          </div>
        )}
      </div>
    </div>
  );
}
