'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import { ACCOUNTS_API_BASE } from '@/lib/auth/accounts-api';
import { authFetch } from '@/lib/auth/client-session';
import { CreateDebateView, type CreateDebateValues } from '@/components/moderator/CreateDebateView';

type AccountState = 'loading' | 'unavailable' | 'ready';

const PANEL =
  'rounded-2xl border border-gray-200/60 bg-white p-6 shadow-sm dark:border-white/[0.06] dark:bg-gray-900';

/** Turns a failed POST /api/debates into something a moderator can act on. */
function messageFor(status: number, serverError?: string): string {
  // Taking a side needs a Connected account (#154). The same 403 status also
  // means "no moderator role", so the server's sentence tells them apart.
  if (status === 403 && serverError === 'A Connected account is needed to debate') {
    return 'Taking a side means debating, and debating needs a Connected account. Upgrade this account, or create the debate without taking a side.';
  }
  if (status === 400) {
    return 'Something in the form needs another look: the topic needs 3 to 200 characters, and each name 1 to 80.';
  }
  if (status === 401) return 'Your sign-in has expired. Reload the page to sign in again; what you typed will need re-entering.';
  if (status === 403) return "This account doesn't hold the moderator role, so it can't create debates.";
  return "We couldn't create the debate just now. Try again in a moment, and contact support@empowered.vote if it keeps happening.";
}

export function CreateDebateForm({ when = 'scheduled' }: { when?: 'scheduled' | 'instant' } = {}) {
  const router = useRouter();
  const [account, setAccount] = useState<AccountState>('loading');
  const [moderatorDisplayName, setModeratorDisplayName] = useState('Moderator');
  const { token, loading } = useSession();
  const signedIn = !!token;

  // The debate records who moderates it, by display name as well as id.
  useEffect(() => {
    if (loading) return;
    const me = signedIn
      ? authFetch(`${ACCOUNTS_API_BASE}/account/me`)
      : Promise.reject(new Error('no token'));
    me
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
      .then((acct: Record<string, unknown>) => {
        setModeratorDisplayName((acct.display_name as string | undefined) ?? 'Moderator');
        setAccount('ready');
      })
      .catch(() => setAccount('unavailable'));
  }, [loading, signedIn]);

  async function submit(values: CreateDebateValues): Promise<string | null> {
    try {
      const res = await authFetch('/api/debates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Emails are not collected while invites are off (see `invites` below).
        body: JSON.stringify({
          topic: values.topic,
          // 🔴 Both names are still sent, even for the side the moderator is
          // taking: the API requires each to be 1–80 characters, and the
          // server overwrites the one that is theirs with their account's
          // name. Sending an empty string here would be a 400 on a form that
          // is correctly filled in.
          affirmativeName: values.moderatorSide === 'affirmative' ? moderatorDisplayName : values.affirmativeName,
          negativeName: values.moderatorSide === 'negative' ? moderatorDisplayName : values.negativeName,
          betweenSegments: values.betweenSegments,
          // Absent for an instant debate: the server starts its clock now.
          ...(values.scheduledStart && { scheduledStart: values.scheduledStart }),
          ...(values.moderatorSide && { moderatorSide: values.moderatorSide }),
          moderatorDisplayName,
        }),

      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.error('[create-debate] failed', res.status, text);
        let serverError: string | undefined;
        try {
          const body = JSON.parse(text) as { error?: unknown };
          if (typeof body.error === 'string') serverError = body.error;
        } catch { /* not JSON */ }
        return messageFor(res.status, serverError);
      }
      const result = (await res.json()) as { debateId: string };
      // Scheduled: back to the dashboard, which confirms it and lists it under
      // Upcoming. Instant: straight into its lobby.
      router.push(
        values.when === 'scheduled' ? `/moderator?scheduled=${result.debateId}` : `/moderator/${result.debateId}`,
      );
      return null;
    } catch {
      return messageFor(0);
    }
  }

  if (account === 'loading') {
    return (
      <div className={`${PANEL} animate-pulse`} aria-busy>
        <p className="text-sm text-gray-500 dark:text-gray-400">Getting your details…</p>
      </div>
    );
  }
  if (account === 'unavailable') {
    return (
      <div role="alert" className={PANEL}>
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">We couldn&apos;t load your account</h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          A debate records who moderates it, so it can&apos;t be created without your account details.
          Reload to try again, and contact support@empowered.vote if it keeps happening.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 rounded-md bg-brand-btn px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-brand-hover"
        >
          Reload
        </button>
      </div>
    );
  }

  // `invites` stays off until email sending exists (docs/moderator-email-invites.md):
  // the live form must not ask for addresses it cannot send to.
  return (
    <CreateDebateView
      invites={false}
      initialWhen={when}
      moderatorName={moderatorDisplayName}
      onSubmit={submit}
    />
  );

}
