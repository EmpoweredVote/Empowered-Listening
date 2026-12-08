import { LandingHeader } from '@/components/landing/LandingHeader';
import { CONTAINER } from '@/components/landing/container';
import type { ModeratorRoutes } from '@/lib/moderator/types';

// Every moderator screen sits in this frame: the site header, whose account
// menu carries "Moderator dashboard" above Sign out, then the page.

export function ModeratorFrame({
  children,
  routes,
  banner,
}: {
  children: React.ReactNode;
  routes: ModeratorRoutes;
  banner?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-gray-50 dark:bg-gray-950">
      {banner}
      <LandingHeader dashboardHref={routes.dashboard} />
      <main className={`${CONTAINER} flex-1 py-6 lg:py-8`}>{children}</main>
    </div>
  );
}

/** The card surface every moderator screen uses. */
export const MOD_CARD =
  'rounded-2xl border border-gray-200/60 bg-white shadow-sm dark:border-white/[0.06] dark:bg-gray-900';

export const BTN_PRIMARY =
  'inline-flex items-center justify-center gap-2 rounded-md bg-brand-btn px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-hover disabled:opacity-60';

export const BTN_SECONDARY =
  'inline-flex items-center justify-center gap-2 rounded-md border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-800 transition-colors hover:bg-gray-50 disabled:opacity-60 dark:border-gray-600 dark:bg-transparent dark:text-gray-100 dark:hover:bg-gray-800';
