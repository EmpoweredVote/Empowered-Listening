import Link from 'next/link';
import {
  LD_BONUS_TIME_SECONDS,
  LD_PREP_TIME_SECONDS,
  LD_SEGMENTS,
} from '@/lib/debate/segments';
import type { ModeratorRoutes } from '@/lib/moderator/types';
import { ModeratorFrame, MOD_CARD } from './ModeratorFrame';

// The frame of "Create a debate": title, the format at a glance, and a
// "How the debate works" panel that stays shut until asked for. The form comes
// in as children, so the real page and the local preview share everything but
// the network call.

const SIDE_DOT: Record<string, string> = {
  affirmative: 'bg-brand dark:bg-brand-light',
  negative: 'bg-brand-coral',
  both: 'bg-gradient-to-r from-brand from-50% to-brand-coral to-50%',
};

/** "Cross-Examination (Negative questions Affirmative)" reads long in a list. */
function shortName(name: string): string {
  return name.replace(/^Cross-Examination \((.+)\)$/, 'Cross-ex: $1');
}

export function CreateDebateScreen({
  children,
  routes,
  banner,
}: {
  children: React.ReactNode;
  routes: ModeratorRoutes;
  banner?: React.ReactNode;
}) {
  return (
    <ModeratorFrame routes={routes} banner={banner}>
      <div className="flex items-center gap-2">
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
        <h1 className="text-4xl font-bold tracking-tight text-gray-900 dark:text-gray-100">Create a debate</h1>
      </div>

      <details className="group mt-2">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-base font-semibold text-brand hover:text-brand-hover dark:text-brand-light [&::-webkit-details-marker]:hidden">
          How the debate works
          <svg aria-hidden viewBox="0 0 20 20" className="h-4 w-4 transition-transform group-open:rotate-180" fill="currentColor">
            <path fillRule="evenodd" d="M5.2 7.2a.75.75 0 011.06 0L10 10.94l3.74-3.74a.75.75 0 111.06 1.06l-4.27 4.27a.75.75 0 01-1.06 0L5.2 8.26a.75.75 0 010-1.06z" clipRule="evenodd" />
          </svg>
        </summary>
        <div className={`${MOD_CARD} mt-3 grid gap-6 p-6 md:grid-cols-[minmax(0,1fr)_auto]`}>
          <ol className="space-y-2.5">
            {LD_SEGMENTS.map((s) => (
              <li key={s.sequenceOrder} className="flex items-center gap-3 text-sm">
                <span aria-hidden className="w-4 text-right tabular-nums text-gray-400">{s.sequenceOrder}</span>
                <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${SIDE_DOT[s.activeSpeakerRole]}`} />
                <span className="min-w-0 flex-1 text-gray-700 dark:text-gray-300" title={s.displayName}>
                  {shortName(s.displayName)}
                </span>
                <span className="shrink-0 tabular-nums text-gray-500 dark:text-gray-400">{s.allocatedSeconds / 60} min</span>
              </li>
            ))}
          </ol>
          <div className="space-y-3 text-sm text-gray-600 md:w-64 md:border-l md:border-gray-200 md:pl-6 dark:text-gray-400 dark:md:border-gray-800">
            <p>
              The <span className="font-semibold text-brand dark:text-brand-light">affirmative</span> speaker argues
              for the statement, the <span className="font-semibold text-brand-coral-text dark:text-brand-coral">negative</span>{' '}
              speaker against it.
            </p>
            <p>
              Each speaker also has {LD_PREP_TIME_SECONDS / 60} minutes of prep time and {LD_BONUS_TIME_SECONDS} seconds
              of bonus time for running over.
            </p>
            <p>You run the clock: start each segment, give prep time, and end the debate.</p>
          </div>
        </div>
      </details>

      <div className="mt-5">{children}</div>
    </ModeratorFrame>
  );
}
