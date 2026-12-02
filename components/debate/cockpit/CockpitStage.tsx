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

  return (
    <div
      data-stage
      data-visible-count={layout.visible.length}
      data-featured-seat={layout.featured ?? undefined}
      className="flex flex-col gap-2"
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

      <div className="flex flex-wrap gap-2">
        {layout.visible.map(id => {
          const seat = seatById.get(id)!;
          const featured = layout.featured === id;
          return (
            <div
              key={id}
              data-seat-id={id}
              data-featured={featured ? 'true' : undefined}
              className={`relative min-w-0 ${featured ? 'basis-full' : 'flex-1 basis-40'}`}
            >
              <SpeakerTile
                // An unclaimed seat has no identity; '' matches no participant,
                // so the tile reads "Waiting..." instead of throwing.
                expectedIdentity={seat.livekitIdentity ?? ''}
                displayName={label(seat)}
                role={seat.role}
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
        })}
      </div>
    </div>
  );
}
