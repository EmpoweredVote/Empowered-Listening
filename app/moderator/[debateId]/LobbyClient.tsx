'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import { authFetch } from '@/lib/auth/client-session';
import { LobbyView, type LobbySpeaker } from '@/components/moderator/LobbyView';
import { BTN_PRIMARY, MOD_CARD } from '@/components/moderator/ModeratorFrame';
import { MODERATOR_ROUTES, type DebateStatus } from '@/lib/moderator/types';

interface SeatRow {
  id: string;
  role: 'affirmative' | 'negative' | 'moderator';
  display_name: string;
  claimed: boolean;
  /** Held by the moderator asking. True for both seats when they also debate. */
  mine?: boolean;
}


interface Lobby {
  topic: string;
  status: DebateStatus;
  scheduledStart: string;
  speakers: SeatRow[];
}

type State = { status: 'loading' } | { status: 'ok'; lobby: Lobby } | { status: 'denied' } | { status: 'error' };

/** How often the lobby looks again for arrivals while it waits. */
const POLL_MS = 10_000;

/**
 * Loads the lobby from GET /api/debates/[id]/share-links (owner-only) and
 * re-reads it while the debate is waiting, so "Joined" appears without a reload.
 *
 * Invitations show as not set up: email sending does not exist yet
 * (docs/moderator-email-invites.md), and the lobby says so rather than
 * claiming an invite went out.
 */
export function LobbyClient({ debateId }: { debateId: string }) {
  const { token, loading } = useSession();
  const signedIn = !!token;
  const [state, setState] = useState<State>({ status: 'loading' });
  const waiting = state.status === 'ok' && state.lobby.status === 'scheduled';

  useEffect(() => {
    if (loading || !signedIn) return;
    let cancelled = false;

    async function load() {
      try {
        const res = await authFetch(`/api/debates/${debateId}/share-links`);
        if (cancelled) return;
        if (res.status === 401 || res.status === 403 || res.status === 404) return setState({ status: 'denied' });
        if (!res.ok) return setState((s) => (s.status === 'ok' ? s : { status: 'error' }));
        const lobby = (await res.json()) as Lobby;
        if (!cancelled) setState({ status: 'ok', lobby });
      } catch {
        // A failed re-read keeps what is on screen; only a failed first read is an error.
        if (!cancelled) setState((s) => (s.status === 'ok' ? s : { status: 'error' }));
      }
    }

    load();
    const timer = waiting ? setInterval(load, POLL_MS) : undefined;
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [debateId, loading, signedIn, waiting]);

  if (state.status === 'loading') {
    return (
      <div aria-busy className="space-y-6">
        <div className="h-10 w-2/3 animate-pulse rounded-lg bg-gray-200 dark:bg-gray-800" />
        <div className={`${MOD_CARD} h-24 animate-pulse`} />
        <div className="grid gap-6 md:grid-cols-2">
          <div className={`${MOD_CARD} h-48 animate-pulse`} />
          <div className={`${MOD_CARD} h-48 animate-pulse`} />
        </div>
      </div>
    );
  }
  if (state.status === 'denied') {
    return (
      <div role="alert" className={`${MOD_CARD} p-6`}>
        <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-100">This debate isn&apos;t one of yours</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          A lobby is only shown to the moderator who created the debate.
        </p>
        <Link href={MODERATOR_ROUTES.dashboard} className={`${BTN_PRIMARY} mt-4`}>
          Go to your dashboard
        </Link>
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className={`${MOD_CARD} p-6`}>
        <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-100">We couldn&apos;t load this lobby</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Reload the page to try again.</p>
        <button type="button" onClick={() => window.location.reload()} className={`${BTN_PRIMARY} mt-4`}>
          Reload
        </button>
      </div>
    );
  }

  const { lobby } = state;
  const origin = process.env.NEXT_PUBLIC_APP_ORIGIN ?? window.location.origin;
  const speakers: LobbySpeaker[] = lobby.speakers
    .filter((s): s is SeatRow & { role: 'affirmative' | 'negative' } => s.role !== 'moderator')
    .sort((a, b) => Number(a.role === 'negative') - Number(b.role === 'negative'))
    .map((s) => ({
      side: s.role,
      name: s.display_name,
      url: `${origin}/join/speaker/${debateId}?s=${s.id}`,
      joined: s.claimed,
      invite: { kind: 'not-set-up' },
    }));
  const moderator = lobby.speakers.find((s) => s.role === 'moderator');
  // 🔴 A chair who is also debating opens the debate on their SPEAKING seat,
  // never the moderator one. They hold two identities and occupy one, and the
  // transcription worker attributes every line by the publishing identity —
  // so entering as the chair would file their own constructive under the
  // chair, with the egress composite following the same identity. The rail
  // comes from the account's seats, so they lose nothing by it.
  const mySpeakingSeat = lobby.speakers.find((s) => s.role !== 'moderator' && s.mine);


  return (
    <LobbyView
      topic={lobby.topic}
      status={lobby.status}
      scheduledStart={lobby.scheduledStart}
      speakers={speakers}
      moderatorUrl={
        mySpeakingSeat
          ? `${origin}/join/speaker/${debateId}?s=${mySpeakingSeat.id}`
          : moderator
            ? `${origin}/join/moderator/${debateId}?s=${moderator.id}`
            : null
      }
      // The same page `summaryHref` points at, made absolute so it survives
      // being pasted somewhere else. Anonymous by design — no seat in it.
      observerUrl={`${origin}/debates/${debateId}`}
      routes={MODERATOR_ROUTES}
      summaryHref={`/debates/${debateId}`}
    />
  );
}
