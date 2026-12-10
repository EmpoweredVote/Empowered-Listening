'use client';

import { useState } from 'react';
import { MicIcon } from './MicIcon';

interface ModeratorMicToggleProps {
  /** The name on the tile, so the accessible label names the person. */
  displayName: string;
  /** What LiveKit currently allows this seat — the state, read from the room. */
  canPublish: boolean;
  /** Resolves to a message to show, or null when the change went through. */
  onToggle: (next: boolean) => Promise<string | null>;
}

/**
 * The moderator's microphone control on somebody else's tile, offered only
 * while a segment is paused (`lib/debate/moderator-mic.ts` decides).
 *
 * 🔴 It is a button and has to look like one — ring, hover, cursor. The
 * read-only `MicBadge` it stands in place of is deliberately the same icon on
 * the same kind of pill, and `MicIcon`'s own note records what it costs to
 * blur that line: a status pill shaped like a control ran an entire debate
 * producing zero transcript rows, because the moderator believed they had
 * pressed something.
 *
 * 🔴 **"until resume" is on the control, not in a tooltip.** A manual grant
 * does not survive the next transition: resume recomputes every microphone
 * from the segment schedule and overwrites whatever was set here. That is
 * right — the schedule is the authority once a clock is running — but a
 * moderator who turns someone on, resumes, and watches it undo itself needs
 * to have been told first, and a tooltip is not telling.
 *
 * One press performs the action. It is not a menu.
 */
export function ModeratorMicToggle({ displayName, canPublish, onToggle }: ModeratorMicToggleProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = !canPublish;
  const verb = next ? 'Unmute' : 'Mute';

  return (
    <div className="flex flex-col items-end gap-1">
      {error && (
        <span
          role="alert"
          className="max-w-[14rem] rounded bg-red-950/90 px-2 py-1 text-right text-xs text-red-200"
        >
          {error}
        </span>
      )}
      <button
        type="button"
        data-moderator-mic
        disabled={busy}
        aria-label={`${verb} ${displayName} until you resume`}
        onClick={async () => {
          setBusy(true);
          setError(null);
          // The new state is not written here. LiveKit tells every client what
          // the permission became, and this tile reads it from the room like
          // any other — so a refusal leaves the button showing the truth
          // rather than an optimistic lie.
          const message = await onToggle(next);
          setError(message);
          setBusy(false);
        }}
        className="flex items-center gap-1.5 rounded bg-black/60 px-2 py-1 text-xs text-white transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60"
      >
        <MicIcon live={canPublish} className="h-4 w-4" />
        <span className="font-medium">{busy ? `${verb.slice(0, -1)}ing…` : verb}</span>
        <span className="text-white/70">· until resume</span>
      </button>
    </div>
  );
}
