'use client';

import { useRemoteParticipants, useLocalParticipant } from '@livekit/components-react';
import type { DebateSpeakerInfo } from './ParticipantGrid';

interface WaitingRoomProps {
  speakers: DebateSpeakerInfo[];
}

/**
 * Who has arrived, per seat.
 *
 * 🔴 Shown to every seat, not just the moderator, and from inside the cockpit's
 * stage zone rather than above the whole page. A speaker needs to know the
 * other side has arrived as much as the moderator does. Styled for the dark
 * stage it now sits in — it used to be a white card on a light page.
 */

export function WaitingRoom({ speakers }: WaitingRoomProps) {
  const remotes = useRemoteParticipants();
  const { localParticipant } = useLocalParticipant();

  const connectedIdentities = new Set<string>([
    ...(localParticipant ? [localParticipant.identity] : []),
    ...remotes.map(p => p.identity),
  ]);

  return (
    <section
      data-waiting-room
      className="mx-auto w-full max-w-md rounded-lg border border-slate-700 bg-slate-900 p-4 text-slate-200"
    >
      <h2 className="text-sm font-semibold text-slate-100">Waiting for participants</h2>
      <ul className="mt-2 space-y-1 text-sm">
        {speakers.map(s => (
          <li key={s.id} className="flex justify-between">
            <span>
              {s.displayName}{' '}
              <span className="text-slate-500">({s.role})</span>
            </span>
            <span
              className={
                connectedIdentities.has(s.livekitIdentity)
                  ? 'text-emerald-400'
                  : 'text-slate-500'
              }
            >
              {connectedIdentities.has(s.livekitIdentity) ? 'Connected' : 'Waiting...'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
