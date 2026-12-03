'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import { ACCOUNTS_API_BASE } from '@/lib/auth/accounts-api';
import { authFetch } from '@/lib/auth/client-session';
import type { BetweenSegments } from '@/lib/debate/segments';

interface FormState {
  topic: string;
  affirmativeName: string;
  negativeName: string;
  betweenSegments: BetweenSegments;
}

const GAP_OPTIONS: { value: BetweenSegments; label: string }[] = [
  { value: 'none', label: 'No downtime — the next segment starts the moment the last one ends' },
  { value: 'moderator', label: "Moderator's call — the gap is as long as the moderator takes" },
  { value: 'prep', label: 'Prep time — the next speaker may claim prep from their own pool' },
];

type SubmitState = 'loading-account' | 'account-unavailable' | 'ready' | 'submitting' | 'error';

export function CreateDebateForm() {
  const router = useRouter();
  const [submitState, setSubmitState] = useState<SubmitState>('loading-account');
  const [moderatorDisplayName, setModeratorDisplayName] = useState('Moderator');
  const [state, setState] = useState<FormState>({ topic: '', affirmativeName: '', negativeName: '', betweenSegments: 'prep' });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { token, loading } = useSession();
  const signedIn = !!token;

  useEffect(() => {
    if (loading) return;
    // No token rejects into the same .catch, so state is only set in callbacks.
    const me = signedIn
      ? authFetch(`${ACCOUNTS_API_BASE}/account/me`)
      : Promise.reject(new Error('no token'));
    me
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`)))
      .then((acct: Record<string, unknown>) => {
        setModeratorDisplayName((acct.display_name as string | undefined) ?? 'Moderator');
        setSubmitState('ready');
      })
      .catch(() => setSubmitState('account-unavailable'));
  }, [loading, signedIn]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitState('submitting');
    setErrorMsg(null);
    const res = await authFetch('/api/debates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...state, moderatorDisplayName }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => 'Unknown error');
      setErrorMsg(body);
      setSubmitState('error');
      return;
    }
    const result = await res.json() as { debateId: string };
    router.push(`/moderator/${result.debateId}/share`);
  }

  if (submitState === 'loading-account') {
    return <p className="mt-6 text-slate-500">Getting your details...</p>;
  }
  // The moderator role was already checked by the gate in app/moderator/layout.tsx,
  // so a failure here is the account service, not a missing role.  This fetch
  // is only for the display name the new debate records.
  if (submitState === 'account-unavailable') {
    return (
      <p className="mt-6 rounded bg-amber-50 p-4 text-amber-900">
        We couldn&apos;t load your account details, so the debate can&apos;t record who is
        moderating it.  Reload to try again, and contact support@empowered.vote if it keeps
        happening.
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="mt-8 space-y-5">
      <label className="block">
        <span className="block text-sm font-medium text-slate-700">Debate topic</span>
        <input
          required minLength={3} maxLength={200}
          value={state.topic}
          onChange={e => setState(s => ({ ...s, topic: e.target.value }))}
          className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ev-muted-blue"
          placeholder="e.g. Indiana should raise the minimum wage to $15 by 2028"
        />
      </label>
      <label className="block">
        <span className="block text-sm font-medium text-slate-700">Affirmative speaker name</span>
        <input
          required minLength={1} maxLength={80}
          value={state.affirmativeName}
          onChange={e => setState(s => ({ ...s, affirmativeName: e.target.value }))}
          className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ev-muted-blue"
        />
      </label>
      <label className="block">
        <span className="block text-sm font-medium text-slate-700">Negative speaker name</span>
        <input
          required minLength={1} maxLength={80}
          value={state.negativeName}
          onChange={e => setState(s => ({ ...s, negativeName: e.target.value }))}
          className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ev-muted-blue"
        />
      </label>

      <fieldset className="space-y-2">
        <legend className="block text-sm font-medium text-slate-700">Between segments</legend>
        {GAP_OPTIONS.map(o => (
          <label key={o.value} className="flex items-start gap-2 text-sm text-slate-700">
            <input
              type="radio" name="betweenSegments" value={o.value}
              checked={state.betweenSegments === o.value}
              onChange={() => setState(s => ({ ...s, betweenSegments: o.value }))}
              className="mt-0.5"
            />
            <span>{o.label}</span>
          </label>
        ))}
      </fieldset>

      {(submitState === 'error') && errorMsg && (
        <p className="text-sm text-red-600">Error: {errorMsg}</p>
      )}

      <button
        type="submit"
        disabled={submitState === 'submitting'}
        className="rounded bg-ev-muted-blue px-5 py-2 text-sm text-white disabled:opacity-60"
      >
        {submitState === 'submitting' ? 'Creating...' : 'Create debate'}
      </button>
    </form>
  );
}
