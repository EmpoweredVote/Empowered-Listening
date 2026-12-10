'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { InviteState, ModeratorDebateSummary, ModeratorRoutes } from '@/lib/moderator/types';
import { displayStatus, type DisplayStatus } from '@/lib/moderator/status';
import {
  formatStart,
  formatStartShort,
  instantToZoned,
  timeZones,
  zoneLabel,
  zonedToInstant,
} from '@/lib/moderator/time';
import { useLocalZone, useNow } from '@/lib/moderator/use-clock';
import { BTN_PRIMARY, BTN_SECONDARY, MOD_CARD } from './ModeratorFrame';
import { StatusPill } from './LobbyView';

// The moderator dashboard, presentational only. The real page
// (app/moderator/page.tsx via DashboardClient) and the local preview both
// render this. Three things, top to bottom:
//   1. create: schedule (primary) or start an instant debate (secondary);
//   2. pick up where you left off: the live debate, else the next one;
//   3. My debates: Upcoming / Live / Past.

type Side = 'affirmative' | 'negative';
type Filter = 'upcoming' | 'live' | 'past';

interface Props {
  debates: ModeratorDebateSummary[];
  routes: ModeratorRoutes;
  /** The moderator room for a seat, for "Return to debate". Null in the preview. */
  /**
   * Where "Return to debate" goes. `asSpeaker` is true when the seat handed
   * over is a DEBATING seat the moderator also holds — a two-person debate —
   * because the two join routes are different pages and the identity they
   * mint decides who the transcript credits.
   */
  roomHref: (debateId: string, seatId: string, asSpeaker: boolean) => string | null;

  /** The public page of a finished debate, for "View summary". */
  summaryHref: (debateId: string) => string;
  /** Move a scheduled debate. Resolves to an error message, or null when done. */
  onReschedule: (debateId: string, scheduledStart: string) => Promise<string | null>;
  /** Cancel a debate that has not gone live. Resolves to an error message, or null. */
  onCancel: (debateId: string) => Promise<string | null>;
  /** Re-send one speaker's invitation, possibly to a corrected address. */
  onRetryInvite?: (debateId: string, side: Side, email: string) => void;
  /** Whether speakers are emailed about a change, so the copy can say so. */
  emailsSpeakers: boolean;
  /** A debate just scheduled from the setup form, to confirm and pick out. */
  justScheduledId?: string | null;
}

const FILTER_OF: Record<DisplayStatus, Filter> = {
  upcoming: 'upcoming',
  waiting: 'upcoming',
  live: 'live',
  completed: 'past',
  cancelled: 'past',
};

const FILTER_LABEL: Record<Filter, string> = { upcoming: 'Upcoming', live: 'Live', past: 'Past' };

export function DashboardView(props: Props) {
  const { debates, routes, justScheduledId } = props;
  const now = useNow();
  const zone = useLocalZone();

  const all = debates.map((d) => ({ d, shown: displayStatus(d.status, d.scheduledStart, now) }));
  const byStart = (a: { d: ModeratorDebateSummary }, b: { d: ModeratorDebateSummary }) =>
    Date.parse(a.d.scheduledStart) - Date.parse(b.d.scheduledStart);
  const lists: Record<Filter, typeof all> = {
    // Nearest first. A debate whose time has come sorts ahead of later ones naturally.
    upcoming: all.filter((x) => FILTER_OF[x.shown] === 'upcoming').sort(byStart),
    live: all.filter((x) => x.shown === 'live'),
    past: all.filter((x) => FILTER_OF[x.shown] === 'past').sort((a, b) => byStart(b, a)),
  };
  // Live first; otherwise the next debate that has not happened yet.
  const featured = lists.live[0] ?? lists.upcoming[0] ?? null;

  const [filter, setFilter] = useState<Filter>(lists.live.length > 0 ? 'live' : 'upcoming');
  const justScheduled = justScheduledId ? debates.find((d) => d.id === justScheduledId) : undefined;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-4xl font-bold tracking-tight text-gray-900 dark:text-gray-100">Your dashboard</h1>
        <div className="flex flex-wrap gap-3">
          <Link href={routes.create('scheduled')} className={BTN_PRIMARY}>
            <CalendarIcon /> Schedule a debate
          </Link>
          <Link href={routes.create('instant')} className={`${BTN_SECONDARY} border-brand text-brand dark:border-brand-light dark:text-brand-light`}>
            <BoltIcon /> Start an instant debate
          </Link>
        </div>
      </div>

      {justScheduled && (
        <div
          role="status"
          className="mt-6 flex items-start gap-3 rounded-2xl border border-brand/30 bg-brand-muted px-5 py-4 text-sm text-gray-800 dark:border-brand-light/30 dark:bg-brand/15 dark:text-gray-200"
        >
          <svg aria-hidden viewBox="0 0 24 24" className="mt-0.5 h-5 w-5 shrink-0 text-brand dark:text-brand-light" fill="none" stroke="currentColor" strokeWidth={2.4}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
          <p>
            <span className="font-semibold text-gray-900 dark:text-gray-100">Debate scheduled</span> for{' '}
            {formatStart(justScheduled.scheduledStart, zone)}.{' '}
            {props.emailsSpeakers
              ? 'Invitations are on their way to both speakers.'
              : 'Email isn’t set up yet, so copy each speaker’s link from the lobby.'}
          </p>
        </div>
      )}

      {debates.length === 0 ? (
        <div className={`${MOD_CARD} mt-8 px-6 py-14 text-center`}>
          <p className="mx-auto max-w-md text-base text-gray-600 dark:text-gray-400">
            Your debates will appear here. Schedule your first debate or open an instant lobby.
          </p>
        </div>
      ) : (
        <>
          {featured && <Featured {...props} debate={featured.d} shown={featured.shown} zone={zone} />}

          <section className="mt-10">
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-gray-200 dark:border-gray-800">
              <h2 className="pb-2 text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">My debates</h2>
              <div role="tablist" aria-label="Filter debates" className="flex gap-5">
                {(['upcoming', 'live', 'past'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    role="tab"
                    aria-selected={filter === f}
                    onClick={() => setFilter(f)}
                    className={`-mb-px border-b-2 pb-2 text-sm font-semibold transition-colors ${
                      filter === f
                        ? 'border-brand text-brand dark:border-brand-light dark:text-brand-light'
                        : 'border-transparent text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'
                    }`}
                  >
                    {FILTER_LABEL[f]}
                    <span className="ml-1.5 rounded-full bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                      {lists[f].length}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {lists[filter].length === 0 ? (
              <p className="py-6 text-sm text-gray-500 dark:text-gray-400">
                {filter === 'upcoming' ? 'Nothing scheduled.' : filter === 'live' ? 'No debate is live right now.' : 'No past debates yet.'}
              </p>
            ) : (
              <ul className="divide-y divide-gray-200 dark:divide-gray-800">
                {lists[filter].map(({ d, shown }) => (
                  <CompactRow key={d.id} {...props} debate={d} shown={shown} zone={zone} highlight={d.id === justScheduledId} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/* ── Pick up where you left off ─────────────────────────────────────────── */

function Featured({
  debate: d,
  shown,
  zone,
  routes,
  roomHref,
  onRetryInvite,
}: Props & { debate: ModeratorDebateSummary; shown: DisplayStatus; zone: string }) {
  const live = shown === 'live';
  const failed = (['affirmative', 'negative'] as const).filter((s) => d.invites?.[s]?.kind === 'failed');
  // 🔴 `?? null` before the test, not `!== null` on the field: it is optional,
  // and an `undefined` compared against null is "not null" — which would send
  // every ordinary chair to a speaker join page with the moderator's seat id.
  const speaking = d.moderatorSpeakingSeatId ?? null;
  const seat = speaking ?? d.moderatorSeatId;
  const href = live && seat ? roomHref(d.id, seat, speaking !== null) : null;



  return (
    <section className={`${MOD_CARD} mt-6 border-l-4 p-6 ${live ? 'border-l-red-500' : 'border-l-brand dark:border-l-brand-light'}`}>
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-gray-500 dark:text-gray-400">
            {live ? 'Live now' : 'Up next'}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusPill status={shown} />
            {!live && (
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{formatStart(d.scheduledStart, zone)}</span>
            )}
          </div>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">{d.topic}</h2>
          <Speakers debate={d} className="mt-2" />
        </div>
        <div className="shrink-0">
          {live ? (
            href ? (
              <a href={href} className={`${BTN_PRIMARY} px-6 py-3 text-base`}>
                Return to debate
              </a>
            ) : (
              <Link href={routes.lobby(d.id)} className={`${BTN_PRIMARY} px-6 py-3 text-base`}>
                Return to debate
              </Link>
            )
          ) : (
            <Link href={routes.lobby(d.id)} className={`${BTN_PRIMARY} px-6 py-3 text-base`}>
              Open lobby
            </Link>
          )}
        </div>
      </div>

      {failed.map((side) => (
        <FailedInvite
          key={side}
          debate={d}
          side={side}
          invite={d.invites![side] as Extract<InviteState, { kind: 'failed' }>}
          onRetryInvite={onRetryInvite}
        />
      ))}
    </section>
  );
}

function FailedInvite({
  debate: d,
  side,
  invite,
  onRetryInvite,
}: {
  debate: ModeratorDebateSummary;
  side: Side;
  invite: Extract<InviteState, { kind: 'failed' }>;
  onRetryInvite?: Props['onRetryInvite'];
}) {
  const [email, setEmail] = useState(invite.email);
  const name = d[side]?.name ?? (side === 'affirmative' ? 'The affirmative speaker' : 'The negative speaker');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (email.trim()) onRetryInvite?.(d.id, side, email.trim());
      }}
      className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 dark:border-red-900/60 dark:bg-red-950/30"
    >
      <p className="text-sm text-red-800 dark:text-red-200">
        <span className="font-semibold">{name} needs attention.</span> Their invitation to {invite.email} didn&apos;t
        arrive. {invite.reason}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-label={`${name}'s email address`}
          className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/30 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100"
        />
        <button type="submit" className={BTN_PRIMARY}>
          Retry invite
        </button>
      </div>
    </form>
  );
}

/* ── My debates ──────────────────────────────────────────────────────────── */

type Panel = null | 'reschedule' | 'cancel';

function CompactRow({
  debate: d,
  shown,
  zone,
  highlight,
  routes,
  roomHref,
  summaryHref,
  onReschedule,
  onCancel,
  emailsSpeakers,
}: Props & { debate: ModeratorDebateSummary; shown: DisplayStatus; zone: string; highlight: boolean }) {
  const [panel, setPanel] = useState<Panel>(null);
  const scheduled = shown === 'upcoming';

  return (
    <li className={`py-4 ${highlight ? '-mx-3 rounded-xl bg-brand-muted/60 px-3 dark:bg-brand/10' : ''}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <StatusPill status={shown} />
            {shown !== 'cancelled' && shown !== 'live' && (
              <span className="text-gray-600 dark:text-gray-400">{formatStartShort(d.scheduledStart, zone)}</span>
            )}
          </div>
          <p
            className={`mt-1 truncate font-semibold ${
              shown === 'cancelled' ? 'text-gray-500 dark:text-gray-400' : 'text-gray-900 dark:text-gray-100'
            }`}
            title={d.topic}
          >
            {d.topic}
          </p>
          <Speakers debate={d} className="mt-0.5" compact />
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <RowAction debate={d} shown={shown} routes={routes} roomHref={roomHref} summaryHref={summaryHref} />
          {scheduled && <MoreMenu onPick={setPanel} />}
        </div>
      </div>

      {panel === 'reschedule' && (
        <ReschedulePanel debate={d} emailsSpeakers={emailsSpeakers} onClose={() => setPanel(null)} onReschedule={onReschedule} />
      )}
      {panel === 'cancel' && (
        <CancelPanel debate={d} emailsSpeakers={emailsSpeakers} onClose={() => setPanel(null)} onCancel={onCancel} />
      )}
    </li>
  );
}

function RowAction({
  debate: d,
  shown,
  routes,
  roomHref,
  summaryHref,
}: { debate: ModeratorDebateSummary; shown: DisplayStatus } & Pick<Props, 'routes' | 'roomHref' | 'summaryHref'>) {
  const small = 'px-4 py-2';
  if (shown === 'upcoming' || shown === 'waiting') {
    return (
      <Link href={routes.lobby(d.id)} className={`${BTN_PRIMARY} ${small}`}>
        Open lobby
      </Link>
    );
  }
  if (shown === 'live') {
    // The speaking seat first, for a chair who is also debating: see `roomHref`.
    const speaking = d.moderatorSpeakingSeatId ?? null;
    const seat = speaking ?? d.moderatorSeatId;
    const href = seat ? roomHref(d.id, seat, speaking !== null) : null;


    return href ? (
      <a href={href} className={`${BTN_PRIMARY} ${small}`}>
        Return to debate
      </a>
    ) : (
      <Link href={routes.lobby(d.id)} className={`${BTN_PRIMARY} ${small}`}>
        Return to debate
      </Link>
    );
  }
  if (shown === 'completed') {
    // "Watch replay" belongs beside this once replays are kept; no debate has
    // one today, so it is not offered.
    return (
      <a href={summaryHref(d.id)} className={`${BTN_SECONDARY} ${small}`}>
        View summary
      </a>
    );
  }
  return null; // Cancelled: nothing to join.
}

/** "More" (⋯): Reschedule and Cancel, kept out of the way of Open lobby. */
function MoreMenu({ onPick }: { onPick: (p: Panel) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const item =
    'block w-full px-4 py-2.5 text-left text-sm transition-colors hover:bg-gray-50 dark:hover:bg-gray-800';

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 w-9 items-center justify-center rounded-md text-gray-600 transition-colors hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
      >
        <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-10 z-30 w-44 rounded-xl border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-900">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPick('reschedule');
            }}
            className={`${item} text-gray-700 dark:text-gray-200`}
          >
            Reschedule
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPick('cancel');
            }}
            className={`${item} text-red-700 dark:text-red-300`}
          >
            Cancel debate
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Shared bits ─────────────────────────────────────────────────────────── */

function Speakers({ debate: d, className = '', compact = false }: { debate: ModeratorDebateSummary; className?: string; compact?: boolean }) {
  const joined = [d.affirmative, d.negative].filter((s) => s?.joined).length;
  return (
    <p className={`flex flex-wrap items-center gap-x-2 text-sm text-gray-600 dark:text-gray-400 ${className}`}>
      <SpeakerName tone="aff" name={d.affirmative?.name} />
      <span aria-hidden className="text-gray-400">vs</span>
      <SpeakerName tone="neg" name={d.negative?.name} />
      {!compact && d.status === 'scheduled' && <span>· {joined} of 2 joined</span>}
    </p>
  );
}

function SpeakerName({ tone, name }: { tone: 'aff' | 'neg'; name?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={`h-2 w-2 rounded-full ${tone === 'aff' ? 'bg-brand dark:bg-brand-light' : 'bg-brand-coral'}`} />
      <span className="font-medium text-gray-800 dark:text-gray-200">{name ?? 'No speaker'}</span>
    </span>
  );
}

function CalendarIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 3v3m8-3v3M4 9h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z" />
    </svg>
  );
}

function BoltIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M13 3L5 14h6l-1 7 8-11h-6l1-7z" />
    </svg>
  );
}

function ReschedulePanel({
  debate: d,
  emailsSpeakers,
  onClose,
  onReschedule,
}: {
  debate: ModeratorDebateSummary;
  emailsSpeakers: boolean;
  onClose: () => void;
  onReschedule: Props['onReschedule'];
}) {
  const localZone = useLocalZone();
  const [zone, setZone] = useState(localZone);
  const start = instantToZoned(new Date(d.scheduledStart), zone);
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const at = zonedToInstant(date, time, zone);
    if (!at) return setError('Choose a date and a start time.');
    if (at.getTime() <= Date.now()) return setError('That time has already passed. Choose a time in the future.');
    setBusy(true);
    setError(null);
    const message = await onReschedule(d.id, at.toISOString());
    setBusy(false);
    if (message) setError(message);
    else onClose();
  }

  return (
    <form onSubmit={save} className="mt-3 rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-gray-950/50">
      <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">Move this debate to a new time</p>
      <p className="mt-0.5 text-sm text-gray-600 dark:text-gray-400">
        Same debate, same speaker links.{' '}
        {emailsSpeakers
          ? 'Both speakers will be emailed the new time.'
          : 'Email isn’t set up yet, so let both speakers know the new time yourself.'}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_1.6fr]">
        <label className="block text-sm font-semibold text-gray-900 dark:text-gray-100">
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={FIELD} />
        </label>
        <label className="block text-sm font-semibold text-gray-900 dark:text-gray-100">
          Start time
          <input type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} className={FIELD} />
        </label>
        <label className="block text-sm font-semibold text-gray-900 dark:text-gray-100">
          Time zone
          <select value={zone} onChange={(e) => setZone(e.target.value)} className={FIELD}>
            {timeZones(zone).map((z) => (
              <option key={z} value={z}>
                {zoneLabel(z)}
                {z === localZone ? ' · your time zone' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className={BTN_PRIMARY}>
          {busy ? 'Saving…' : 'Save new time'}
        </button>
        <button type="button" onClick={onClose} className={BTN_SECONDARY}>
          Keep current time
        </button>
      </div>
    </form>
  );
}

function CancelPanel({
  debate: d,
  emailsSpeakers,
  onClose,
  onCancel,
}: {
  debate: ModeratorDebateSummary;
  emailsSpeakers: boolean;
  onClose: () => void;
  onCancel: Props['onCancel'];
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    setBusy(true);
    setError(null);
    const message = await onCancel(d.id);
    setBusy(false);
    if (message) setError(message);
    else onClose();
  }

  return (
    <div role="alertdialog" aria-label="Cancel this debate?" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-4 dark:border-red-900/60 dark:bg-red-950/30">
      <p className="text-sm font-semibold text-red-900 dark:text-red-100">Cancel this debate?</p>
      <p className="mt-0.5 text-sm text-red-800 dark:text-red-200">
        The speakers&apos; links will stop working and it can&apos;t be undone.{' '}
        {emailsSpeakers ? 'Both speakers will be emailed that it’s cancelled.' : 'Email isn’t set up yet, so let both speakers know yourself.'}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm font-semibold text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={cancel}
          disabled={busy}
          className="inline-flex items-center justify-center rounded-md bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
        >
          {busy ? 'Cancelling…' : 'Cancel debate'}
        </button>
        <button type="button" onClick={onClose} className={BTN_SECONDARY}>
          Keep it
        </button>
      </div>
    </div>
  );
}

const FIELD =
  'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-normal text-gray-900 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/30 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
