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
 * The stage's width is not decided here. The shell owns the grid columns and
 * narrows the stage as feeds are hidden; this fills whatever box it is given
 * and exposes `data-visible-count` and `data-featured-seat` for the shell to
 * read. Data attributes are named for what they mean in the layout rules.
 *
 * 🔴 **Height is capped against the zone, never derived from the width.** Every
 * row here is a `minmax(0, …)` fraction of the box this component was given, and
 * `SpeakerTile` is passed `fill` so it takes its height from the cell. The
 * obvious arrangement — a 16:9 tile at `w-full` — makes height a function of
 * stage width, and a wide stage then runs off the bottom: at 1440×900 with the
 * notes folded (which is exactly the cross-examination rule) a featured tile
 * plus its row of two came to ~828px inside a ~642px zone, putting the two
 * non-featured tiles ~186px below the fold. Cross-examination is the one moment
 * a debater most needs to see the person questioning them. No test in this repo
 * can see this — jsdom has no layout — so it is a rule to hold by reading.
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
  floorRole: 'affirmative' | 'negative' | 'both' | null;
  /** True while the viewer holds the floor. */
  wide: boolean;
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

export function CockpitStage({ seats, mySeatId, floorRole, wide }: CockpitStageProps) {
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);

  const layout = stageLayout({ seats, hidden: hiddenIds, mySeatId, floorRole, wide });
  const seatById = new Map(seats.map(s => [s.id, s]));
  const label = (s: StageSeat) => s.displayName || ROLE_LABEL[s.role];

  const hide = (id: string) => setHiddenIds(ids => (ids.includes(id) ? ids : [...ids, id]));
  const restore = (id: string) => setHiddenIds(ids => ids.filter(x => x !== id));

  /** One tile plus its hide control. */
  const tile = (id: string) => {
    const seat = seatById.get(id)!;
    const featured = layout.featured === id;
    return (
      <div
        key={id}
        data-seat-id={id}
        data-featured={featured ? 'true' : undefined}
        className="relative min-h-0 min-w-0"
      >
        <SpeakerTile
          // An unclaimed seat has no identity; '' matches no participant,
          // so the tile reads "Waiting..." instead of throwing.
          expectedIdentity={seat.livekitIdentity ?? ''}
          displayName={label(seat)}
          role={seat.role}
          // 🔴 Height comes from the grid cell, never from the tile's width.
          fill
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
    );
  };

  /** Evenly divided columns, never `repeat(0, …)` — that is invalid CSS. */
  const columns = (n: number) => `repeat(${Math.max(n, 1)}, minmax(0, 1fr))`;

  const rest = layout.visible.filter(id => id !== layout.featured);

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

      {layout.featured && rest.length > 0 ? (
        // Featured over the rest. Both rows are `minmax(0, …)` fractions of
        // the zone, so the whole stage is exactly as tall as the space it was
        // given — there is no arrangement of seats that puts a tile below the
        // fold. 2:1 keeps the small row at a usable head-and-shoulders size,
        // which is what cross-examination needs.
        <div
          data-stage-rows
          className="grid min-h-0 gap-2"
          style={{ gridTemplateRows: 'minmax(0, 2fr) minmax(0, 1fr)' }}
        >
          {tile(layout.featured)}
          <div className="grid min-h-0 gap-2" style={{ gridTemplateColumns: columns(rest.length) }}>
            {rest.map(tile)}
          </div>
        </div>
      ) : (
        // One row: the wide stage while the viewer holds the floor, or a
        // featured seat that is the only one left showing.
        <div
          data-stage-rows
          className="grid min-h-0 gap-2"
          style={{ gridTemplateColumns: columns(layout.visible.length) }}
        >
          {layout.visible.map(tile)}
        </div>
      )}
    </div>
  );
}
