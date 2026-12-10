'use client';

import { useEffect, useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import { authFetch } from '@/lib/auth/client-session';
import { DashboardView } from '@/components/moderator/DashboardView';
import { BTN_PRIMARY, MOD_CARD } from '@/components/moderator/ModeratorFrame';
import { MODERATOR_ROUTES, type ModeratorDebateSummary } from '@/lib/moderator/types';

type State = { status: 'loading' } | { status: 'ok'; debates: ModeratorDebateSummary[] } | { status: 'error'; code: number };

/** Loads the signed-in moderator's debates from GET /api/moderator/debates. */
export function DashboardClient({ justScheduledId }: { justScheduledId: string | null }) {
  const { token, loading } = useSession();
  const signedIn = !!token;
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    if (loading || !signedIn) return;
    let cancelled = false;
    authFetch('/api/moderator/debates')
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) return setState({ status: 'error', code: res.status });
        const body = (await res.json()) as { debates: ModeratorDebateSummary[] };
        if (!cancelled) setState({ status: 'ok', debates: body.debates });
      })
      .catch(() => !cancelled && setState({ status: 'error', code: 0 }));
    return () => {
      cancelled = true;
    };
  }, [loading, signedIn]);

  /** Reflect a change the server accepted, without reloading the list. */
  function update(id: string, patch: Partial<ModeratorDebateSummary>) {
    setState((s) =>
      s.status === 'ok' ? { ...s, debates: s.debates.map((d) => (d.id === id ? { ...d, ...patch } : d)) } : s,
    );
  }

  if (state.status === 'loading') {
    return (
      <div aria-busy className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-lg bg-gray-200 dark:bg-gray-800" />
        {[0, 1].map((i) => (
          <div key={i} className={`${MOD_CARD} h-28 animate-pulse`} />
        ))}
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className={`${MOD_CARD} p-6`}>
        <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-100">We couldn&apos;t load your debates</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          Reload to try again. Your debates are safe; this only affects the list.
          {state.code ? ` (Error ${state.code})` : ''}
        </p>
        <button type="button" onClick={() => window.location.reload()} className={`${BTN_PRIMARY} mt-4`}>
          Reload
        </button>
      </div>
    );
  }

  return (
    <DashboardView
      justScheduledId={justScheduledId}
      debates={state.debates}
      routes={MODERATOR_ROUTES}
      roomHref={(id, seat, asSpeaker) =>
        asSpeaker ? `/join/speaker/${id}?s=${seat}` : `/join/moderator/${id}?s=${seat}`
      }

      summaryHref={(id) => `/debates/${id}`}
      emailsSpeakers={false}
      onReschedule={async (id, scheduledStart) => {
        const res = await authFetch(`/api/debates/${id}/schedule`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scheduledStart }),
        }).catch(() => null);
        if (!res?.ok) {
          const body = (await res?.json().catch(() => null)) as { error?: string } | null;
          return body?.error ?? 'We couldn’t move this debate. Try again in a moment.';
        }
        const saved = (await res.json()) as { scheduledStart: string };
        update(id, { scheduledStart: saved.scheduledStart });
        return null;
      }}
      onCancel={async (id) => {
        // The same ending a moderator uses in the room: it also releases any
        // media, which a debate that never started does not hold.
        const res = await authFetch(`/api/debates/${id}/end`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ outcome: 'cancelled' }),
        }).catch(() => null);
        if (!res?.ok) return 'We couldn’t cancel this debate. Try again in a moment.';
        update(id, { status: 'cancelled' });
        return null;
      }}
    />
  );
}
