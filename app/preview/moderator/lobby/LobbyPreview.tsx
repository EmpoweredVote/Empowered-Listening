'use client';

// ⚠ Used only by the local-only lobby preview. Simulates what the real lobby
// will see once email invites exist: an invitation sends, a bad address
// bounces and can be corrected, speakers arrive. Nothing leaves this computer.

import { useEffect, useState } from 'react';
import { LobbyView, type InviteState, type LobbySpeaker } from '@/components/moderator/LobbyView';
import { PREVIEW_MODERATOR_ROUTES, type DebateStatus } from '@/lib/moderator/types';

type Side = LobbySpeaker['side'];

/** An address containing "fail" or "bounce" bounces, so the retry can be tried. */
function deliver(email: string): InviteState {
  return /fail|bounce/i.test(email)
    ? { kind: 'failed', email, reason: 'Their mail server says this address doesn’t exist.' }
    : { kind: 'sent', email };
}

export function LobbyPreview(props: {
  topic: string;
  affName: string;
  negName: string;
  affEmail: string;
  negEmail: string;
  scheduledStart: string;
}) {
  const [status, setStatus] = useState<DebateStatus>('scheduled');
  const [joined, setJoined] = useState<Record<Side, boolean>>({ affirmative: false, negative: false });
  const [invites, setInvites] = useState<Record<Side, InviteState>>({
    affirmative: { kind: 'sending', email: props.affEmail },
    negative: { kind: 'sending', email: props.negEmail },
  });

  // Every invite marked "sending" settles a moment later, as the provider answers.
  useEffect(() => {
    const pending = (Object.keys(invites) as Side[]).filter((s) => invites[s].kind === 'sending');
    if (pending.length === 0) return;
    const t = setTimeout(() => {
      setInvites((cur) => {
        const next = { ...cur };
        for (const s of pending) {
          const inv = cur[s];
          if (inv.kind === 'sending') next[s] = deliver(inv.email);
        }
        return next;
      });
    }, 1200);
    return () => clearTimeout(t);
  }, [invites]);

  const host = typeof window === 'undefined' ? '' : window.location.origin;
  const speakers: LobbySpeaker[] = [
    {
      side: 'affirmative',
      name: props.affName,
      url: `${host}/join/speaker/preview?s=sample-affirmative-seat`,
      joined: joined.affirmative,
      invite: invites.affirmative,
    },
    {
      side: 'negative',
      name: props.negName,
      url: `${host}/join/speaker/preview?s=sample-negative-seat`,
      joined: joined.negative,
      invite: invites.negative,
    },
  ];

  const sim = 'rounded-full border border-gray-300 bg-white px-3 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200';

  return (
    <div className="space-y-8">
      <LobbyView
        topic={props.topic}
        status={status}
        scheduledStart={props.scheduledStart}
        speakers={speakers}
        moderatorUrl={null}
        observerUrl="https://listening.empowered.vote/debates/preview"
        routes={PREVIEW_MODERATOR_ROUTES}
        summaryHref="/preview/viewer"
        onRetryInvite={(side, email) => setInvites((cur) => ({ ...cur, [side]: { kind: 'sending', email } }))}
      />

      <aside className="rounded-2xl border-2 border-dashed border-brand-yellow p-4">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-gray-700 dark:text-brand-yellow">
          Preview only: simulate what happens next
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {(['affirmative', 'negative'] as const).map((s) => (
            <button key={s} type="button" className={sim} disabled={joined[s]} onClick={() => setJoined((j) => ({ ...j, [s]: true }))}>
              {s === 'affirmative' ? props.affName : props.negName} joins
            </button>
          ))}
          <button
            type="button"
            className={sim}
            onClick={() =>
              setInvites((cur) => ({
                ...cur,
                negative: { kind: 'failed', email: props.negEmail, reason: 'Their mail server says this address doesn’t exist.' },
              }))
            }
          >
            {props.negName}&apos;s invite fails
          </button>
          <button type="button" className={sim} onClick={() => setStatus('live')}>
            Debate goes live
          </button>
          <button type="button" className={sim} onClick={() => setStatus('completed')}>
            Debate finishes
          </button>
          <button
            type="button"
            className={sim}
            onClick={() => {
              setStatus('scheduled');
              setJoined({ affirmative: false, negative: false });
              setInvites({
                affirmative: { kind: 'sending', email: props.affEmail },
                negative: { kind: 'sending', email: props.negEmail },
              });
            }}
          >
            Start over
          </button>
        </div>
        <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
          Tip: an email address containing &ldquo;fail&rdquo; bounces, so you can try the retry.
        </p>
      </aside>
    </div>
  );
}
