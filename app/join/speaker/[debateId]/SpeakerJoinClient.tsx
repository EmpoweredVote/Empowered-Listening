'use client';

import { useEffect, useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import { authFetch, redirectToLogin } from '@/lib/auth/client-session';
import { DebateRoom } from '@/components/debate/DebateRoom';
import type { DebateSpeakerInfo } from '@/components/debate/speaker-info';

interface Props {
  debateId: string;
  speakerId: string;
  speakers: DebateSpeakerInfo[];
  topic: string | null;
}

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; token: string; serverUrl: string };

export function SpeakerJoinClient({ debateId, speakerId, speakers, topic }: Props) {
  const [state, setState] = useState<State>({ status: 'loading' });
  // Signed-in-ness, not the token itself: a timed renewal changes the token,
  // and must not fetch a new room token and reconnect the room.
  const { token, loading } = useSession();
  const signedIn = !!token;

  useEffect(() => {
    if (loading) return;
    if (!signedIn) {
      redirectToLogin();
      return;
    }
    authFetch(`/api/debates/${debateId}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speakerId }),
    })
      .then(r =>
        r.ok
          ? r.json()
          : r.text().then(t => {
              // Show the server's own sentence when there is one -- "A
              // Connected account is needed to debate" -- not the raw JSON.
              let message = `${r.status}: ${t}`;
              try {
                const body = JSON.parse(t) as { error?: unknown };
                if (typeof body.error === 'string') message = body.error;
              } catch { /* not JSON: keep the raw text */ }
              return Promise.reject(new Error(message));
            }),
      )
      .then((data: { token: string; serverUrl: string }) =>
        setState({ status: 'ready', token: data.token, serverUrl: data.serverUrl }),
      )
      .catch((e: Error) => setState({ status: 'error', message: e.message }));
  }, [debateId, speakerId, loading, signedIn]);

  if (state.status === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <p className="text-slate-500">Connecting to debate room...</p>
      </main>
    );
  }
  if (state.status === 'error') {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-red-700">Cannot join: {state.message}</p>
      </main>
    );
  }

  return (
    <DebateRoom
      debateId={debateId}
      token={state.token}
      serverUrl={state.serverUrl}
      speakers={speakers}
      speakerId={speakerId}
      topic={topic}
    />
  );
}
