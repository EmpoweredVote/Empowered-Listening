import Link from 'next/link';
import type { PublicDebate } from '@/lib/debate/public-list';

// Styled with the Civic Spaces design system (brand-* tokens, gray surfaces,
// rounded-2xl cards). Times are shown in Eastern, as the design does; a fixed
// zone also keeps the server render and the browser render identical.
const TZ = 'America/New_York';

const fmtDay = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
const fmtDate = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const fmtTime = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

const PILL = 'rounded-full px-2 py-0.5 text-xs font-medium';
const BADGE = {
  live: { label: 'Live', className: `${PILL} bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300` },
  scheduled: {
    label: 'Upcoming',
    className: `${PILL} bg-brand-muted text-brand-btn dark:bg-gray-800 dark:text-brand-light`,
  },
  completed: { label: 'Replay', className: `${PILL} bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300` },
  cancelled: { label: 'Cancelled', className: `${PILL} bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300` },
} as const;

function CalendarIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

const BUTTON = 'mt-auto flex w-full items-center justify-center rounded-md px-4 py-2 text-sm font-semibold transition-colors';
const PRIMARY = `${BUTTON} bg-brand-btn text-white hover:bg-brand-hover`;
const OUTLINE = `${BUTTON} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800`;

function CardButton({ id, label, variant }: { id: string; label: string; variant: 'primary' | 'outline' }) {
  const className = variant === 'primary' ? PRIMARY : OUTLINE;
  // Every card now comes from a real row, so every button goes somewhere. The
  // dead `<button>` this replaced was the mock's doing: it styled itself
  // exactly like the live CTA and did nothing on press.
  return <Link href={`/debates/${id}`} className={className}>{label}</Link>;
}

export function DebateCard({ debate }: { debate: PublicDebate }) {
  const start = new Date(debate.scheduled_start);
  const badge = BADGE[debate.status];
  const isLive = debate.status === 'live';
  const isReplay = debate.status === 'completed';

  return (
    <article className="flex flex-col gap-3 rounded-2xl border border-gray-200/60 bg-white p-5 shadow-sm dark:border-white/[0.06] dark:bg-gray-900">
      <div className="flex items-center justify-between">
        <span className={badge.className}>{badge.label}</span>
        {isLive && (
          <span className="relative flex h-2 w-2" aria-hidden>
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-coral opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-brand-coral" />
          </span>
        )}
      </div>

      <h3 className="text-base font-semibold leading-snug text-gray-900 dark:text-gray-100">{debate.title}</h3>

      <dl className="space-y-1.5 text-sm text-gray-600 dark:text-gray-400">
        <div className="flex items-center gap-2">
          <dt className="sr-only">Date</dt>
          <CalendarIcon />
          <dd>{isReplay ? fmtDate.format(start) : fmtDay.format(start)}</dd>
        </div>
        {!isReplay && (
          <div className="flex items-center gap-2">
            <dt className="sr-only">Time</dt>
            <ClockIcon />
            <dd>{fmtTime.format(start)}</dd>
          </div>
        )}
      </dl>

      {isLive && debate.agenda && (
        <div className="border-t border-gray-200 pt-3 dark:border-gray-700">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-400">Agenda</p>
          <ul className="mt-2 space-y-1 text-sm text-gray-700 dark:text-gray-300">
            {debate.agenda.map((item) => (
              <li key={item} className="flex items-center gap-2">
                <span aria-hidden className="h-1 w-1 rounded-full bg-gray-400" />
                {item}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-auto pt-2">
        <CardButton
          id={debate.id}
          label={isLive ? 'Join Live Debate' : isReplay ? 'Watch Replay' : 'View Details'}
          variant={isLive ? 'primary' : 'outline'}
        />
      </div>
    </article>
  );
}
