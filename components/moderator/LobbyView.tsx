'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { DebateStatus, ModeratorRoutes } from '@/lib/moderator/types';
import { displayStatus, STATUS_LABEL, type DisplayStatus } from '@/lib/moderator/status';
import { formatStart } from '@/lib/moderator/time';
import { useLocalZone, useNow } from '@/lib/moderator/use-clock';
import { BTN_PRIMARY, BTN_SECONDARY, MOD_CARD } from './ModeratorFrame';

// The moderator's lobby for one debate, presentational only: who is invited,
// who has arrived, each speaker's private link, and the way into the room.
// The real page (app/moderator/[debateId]/LobbyClient.tsx) and the local
// preview both render this.
//
// 🔴 The moderator's own link is never shown as a link to copy here, only as
// the "Enter Debate Room" button. Opening the moderator page with a speaker's
// link is the likeliest mix-up there is (app/join/moderator/[debateId]/page.tsx),
// and a speaker link sent to the wrong person gives that seat away for good.
//
// 🔴 **Exactly one link on this screen is safe to hand out freely: the observer
// link.** `/debates/[debateId]` is anonymous by design and carries no seat, so
// it is the only one with its own copy button and no warning attached. Every
// other URL here is a capability. Keep that asymmetry obvious — a future
// "share" control that learned to copy a speaker link would give a seat away
// with the same gesture.

export type { InviteState } from '@/lib/moderator/types';
import type { InviteState } from '@/lib/moderator/types';

export interface LobbySpeaker {
  side: 'affirmative' | 'negative';
  name: string;
  /** The seat's private link. */
  url: string;
  /** Someone has opened the link and taken the seat. */
  joined: boolean;
  invite: InviteState;
}

interface Props {
  topic: string;
  status: DebateStatus;
  /** When the debate is due to start (ISO). */
  scheduledStart: string;
  speakers: LobbySpeaker[];
  /** The moderator's own seat link: the debate room. */
  moderatorUrl: string | null;
  /**
   * The public observer page, `/debates/[debateId]` — the one URL here that is
   * not a capability, so the one with a share button. Null when the caller has
   * no absolute URL to offer; the button is then not rendered at all rather
   * than copying something relative that would not survive being pasted.
   */
  observerUrl?: string | null;
  routes: ModeratorRoutes;
  /** Where "View summary" goes for a finished debate. */
  summaryHref: string;
  /** Retry one speaker's invitation, possibly to a corrected address. */
  onRetryInvite?: (side: LobbySpeaker['side'], email: string) => void;
}

export const STATUS_PILL: Record<DisplayStatus, string> = {
  upcoming: 'bg-brand-muted text-brand dark:bg-brand/20 dark:text-brand-light',
  waiting: 'bg-brand-yellow/25 text-gray-900 dark:bg-brand-yellow/15 dark:text-brand-yellow',
  live: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300',
  completed: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  cancelled: 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400',
};

export function StatusPill({ status }: { status: DisplayStatus }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_PILL[status]}`}>
      {status === 'live' && <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-600 dark:bg-red-400" />}
      {STATUS_LABEL[status]}
    </span>
  );
}

export function LobbyView({ topic, status, scheduledStart, speakers, moderatorUrl, observerUrl, routes, summaryHref, onRetryInvite }: Props) {
  const now = useNow();
  const zone = useLocalZone();
  const shown = displayStatus(status, scheduledStart, now);
  const waiting = speakers.filter((s) => !s.joined);
  const finished = status === 'completed' || status === 'cancelled';

  return (
    <div className="space-y-8">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-gray-500 dark:text-gray-400">Lobby</p>
          <StatusPill status={shown} />
        </div>
        <div className="mt-2 flex items-start gap-2">
          {/* Back to the dashboard, in front of the topic. */}
          <Link
            href={routes.dashboard}
            aria-label="Back to the dashboard"
            title="Back to the dashboard"
            className="-ml-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-gray-700 transition-colors hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth={2.2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 18l-6-6 6-6" />
            </svg>
          </Link>
          <h1 className="max-w-4xl text-3xl font-bold tracking-tight text-gray-900 dark:text-gray-100">{topic}</h1>
        </div>
        {shown === 'upcoming' && now !== null && (
          <p className="mt-2 text-base text-gray-700 dark:text-gray-300">
            Scheduled for <span className="font-semibold">{formatStart(scheduledStart, zone)}</span>
          </p>
        )}
      </div>

      {/* The way into the room, first: it is what the moderator came here for. */}
      <section className={`${MOD_CARD} flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between`}>
        <div>
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            {status === 'live'
              ? 'This debate is live'
              : finished
                ? status === 'completed'
                  ? 'This debate has finished'
                  : 'This debate was cancelled'
                : waiting.length === 0
                  ? 'Both speakers are here'
                  : `Waiting for ${waiting.map((s) => s.name).join(' and ')}`}
          </h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {status === 'live'
              ? 'Go back to the room to keep moderating.'
              : finished
                ? 'The transcript is kept with the debate.'
                : shown === 'upcoming'
                  ? 'You can open the room early. Nothing goes live until you press Start inside, whatever the scheduled time.'
                  : 'Opening the room starts nothing. The clock runs only when you press Start inside.'}
          </p>
        </div>
        {/* Share first, then the way in: the observer link is the thing a
            moderator wants *before* they walk into the room, and once they are
            inside this screen is behind them. */}
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          {observerUrl && status !== 'cancelled' && (
            <CopyLink
              url={observerUrl}
              kind="observer"
              ariaLabel="Copy the link for observers"
              label="Copy observer link"
              copiedLabel="Observer link copied"
            />
          )}
          {finished ? (
            <a href={summaryHref} className={BTN_SECONDARY}>
              View summary
            </a>
          ) : moderatorUrl ? (
            <a href={moderatorUrl} className={`${BTN_PRIMARY} px-7 py-3 text-base`}>
              {status === 'live' ? 'Return to debate' : 'Enter Debate Room'}
            </a>
          ) : (
            <span
              title="The debate room is the next screen to design"
              className={`${BTN_PRIMARY} cursor-not-allowed px-7 py-3 text-base opacity-50`}
            >
              {status === 'live' ? 'Return to debate' : 'Enter Debate Room'}
            </span>
          )}
        </div>
      </section>

      <section>
        <h2 className="text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">Speakers</h2>
        <div className="mt-4 grid gap-6 md:grid-cols-2">
          {speakers.map((s) => (
            <SpeakerCard key={s.side} speaker={s} finished={finished} onRetryInvite={onRetryInvite} />
          ))}
        </div>
        {!finished && (
          <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
            Each link takes its seat for good the first time it&apos;s opened, so only send it to that speaker.
          </p>
        )}
      </section>
    </div>
  );
}

function SpeakerCard({
  speaker: s,
  finished,
  onRetryInvite,
}: {
  speaker: LobbySpeaker;
  finished: boolean;
  onRetryInvite?: Props['onRetryInvite'];
}) {
  const aff = s.side === 'affirmative';
  return (
    <article
      className={`${MOD_CARD} border-t-[6px] p-6 ${aff ? 'border-t-brand dark:border-t-brand-light' : 'border-t-brand-coral'}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p
            className={`text-xs font-bold uppercase tracking-[0.14em] ${
              aff ? 'text-brand dark:text-brand-light' : 'text-brand-coral-text dark:text-brand-coral'
            }`}
          >
            {aff ? 'For the statement · Affirmative' : 'Against the statement · Negative'}
          </p>
          <h3 className="mt-1 truncate text-xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">{s.name}</h3>
        </div>
        <PresenceChip speaker={s} />
      </div>

      {!s.joined && !finished && (
        <div className="mt-5 space-y-4">
          {/* Keyed on the invite, so a new failure starts its field from the new address. */}
          <InviteLine
            key={`${s.invite.kind}:${'email' in s.invite ? s.invite.email : ''}`}
            speaker={s}
            onRetryInvite={onRetryInvite}
          />
          <CopyLink url={s.url} name={s.name} />
        </div>
      )}
      {s.joined && (
        <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
          {s.name} has opened their link and taken the {aff ? 'affirmative' : 'negative'} seat.
        </p>
      )}
    </article>
  );
}

function PresenceChip({ speaker: s }: { speaker: LobbySpeaker }) {
  if (s.joined) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Joined
      </span>
    );
  }
  const map: Record<InviteState['kind'], [string, string]> = {
    'not-set-up': ['Not joined yet', 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300'],
    sending: ['Sending invite…', 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300'],
    sent: ['Invite sent', 'bg-brand-muted text-brand dark:bg-brand/20 dark:text-brand-light'],
    failed: ['Invite failed', 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'],
  };
  const [label, tone] = map[s.invite.kind];
  return <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${tone}`}>{label}</span>;
}

function InviteLine({ speaker: s, onRetryInvite }: { speaker: LobbySpeaker; onRetryInvite?: Props['onRetryInvite'] }) {
  const inv = s.invite;
  const [email, setEmail] = useState(inv.kind === 'failed' ? inv.email : '');

  if (inv.kind === 'not-set-up') {
    return (
      <p className="text-sm text-gray-600 dark:text-gray-400">
        Email invites aren&apos;t set up yet. Copy {s.name}&apos;s private link and send it to them yourself.
      </p>
    );
  }
  if (inv.kind === 'sending' || inv.kind === 'sent') {
    return (
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {inv.kind === 'sent' ? 'Invitation emailed to ' : 'Emailing an invitation to '}
        <span className="font-semibold text-gray-900 dark:text-gray-100">{inv.email}</span>
        {inv.kind === 'sent' && '. Waiting for them to open it.'}
      </p>
    );
  }
  return (
    <form
      className="rounded-xl border border-red-200 bg-red-50 p-4 dark:border-red-900/60 dark:bg-red-950/30"
      onSubmit={(e) => {
        e.preventDefault();
        if (email.trim()) onRetryInvite?.(s.side, email.trim());
      }}
    >
      <p className="text-sm text-red-800 dark:text-red-200">
        We couldn&apos;t deliver the invitation to <span className="font-semibold">{inv.email}</span>. {inv.reason}
      </p>
      <label className="mt-3 block text-sm font-semibold text-gray-900 dark:text-gray-100">
        Email address
        <div className="mt-1.5 flex gap-2">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-normal text-gray-900 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/30 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100"
          />
          <button type="submit" className={BTN_PRIMARY}>
            Retry invite
          </button>
        </div>
      </label>
    </form>
  );
}

/** "Copy private link"; the confirmation stays, so a moderator can see what they have sent. */
function CopyLink({
  url,
  name,
  kind = 'speaker',
  ariaLabel,
  label = 'Copy private link',
  copiedLabel = 'Link copied',
}: {
  url: string;
  /** Only the speaker variant has one; it names the seat in the aria-label. */
  name?: string;
  /** `data-copy`, so a test can tell a seat link from the public one. */
  kind?: 'speaker' | 'observer';
  ariaLabel?: string;
  label?: string;
  copiedLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={copy}
        data-copy={kind}
        aria-label={ariaLabel ?? `Copy ${name}'s private link`}
        className={`${BTN_SECONDARY} ${copied ? 'border-brand text-brand dark:border-brand-light dark:text-brand-light' : ''}`}
      >
        <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
          {copied ? (
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          ) : (
            <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          )}
        </svg>
        {copied ? copiedLabel : label}
      </button>
      {failed && (
        <div className="mt-2">
          <p role="alert" className="text-xs text-red-700 dark:text-red-300">
            Your browser blocked copying. Select the link and copy it by hand:
          </p>
          <input
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 font-mono text-xs text-gray-700 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-300"
          />
        </div>
      )}
    </div>
  );
}
