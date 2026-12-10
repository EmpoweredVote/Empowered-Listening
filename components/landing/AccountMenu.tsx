'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import { SignOutButton } from '@/components/auth/SignOutButton';
import { authFetch } from '@/lib/auth/client-session';

const ITEM =
  'flex w-full items-center gap-3 px-4 py-3 text-sm text-gray-700 transition-colors hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-gray-800';

/**
 * The round account button and its menu, as in Civic Spaces.
 *
 * "Moderator dashboard" sits above Sign out for moderators. Moderator pages pass
 * `dashboardHref`, because their gate has already said yes. Anywhere else
 * the menu asks GET /api/moderator/me the first time it opens while signed
 * in, so a member without the role never sees a link to a door that is shut.
 */
export function AccountMenu({ dashboardHref }: { dashboardHref?: string }) {
  const { token, loading } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const signedIn = !!token;
  const [isModerator, setIsModerator] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open || !signedIn || dashboardHref || isModerator !== null) return;
    let cancelled = false;
    authFetch('/api/moderator/me')
      .then((r) => !cancelled && setIsModerator(r.ok))
      .catch(() => !cancelled && setIsModerator(false));
    return () => {
      cancelled = true;
    };
  }, [open, signedIn, dashboardHref, isModerator]);

  const debatesHref = dashboardHref ?? (isModerator ? '/moderator' : null);
  const myDebates = debatesHref && (
    <Link href={debatesHref} onClick={() => setOpen(false)} className={ITEM}>
      <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5m-9 6l2.6-2.6A2 2 0 018 17h11a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v14z" />
      </svg>
      <span>Moderator dashboard</span>
    </Link>
  );

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={signedIn ? 'Profile menu' : 'Account'}
        aria-expanded={open}
        className="flex h-9 w-9 items-center justify-center rounded-full border-2 border-brand text-brand transition-colors hover:bg-brand-muted dark:border-brand-light dark:text-brand-light dark:hover:bg-gray-800"
      >
        <svg aria-hidden viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
        </svg>
      </button>

      {/* Nothing until the first session check settles, so "Log in" never flashes for a member. */}
      {open && !loading && (
        <div className="absolute right-0 top-12 z-50 w-56 rounded-xl border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-900">
          {signedIn ? (
            <>
              <a
                href="https://accounts.empowered.vote/profile"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpen(false)}
                className={ITEM}
              >
                <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
                <span>Account Settings</span>
              </a>
              {myDebates}
              <SignOutButton variant="menu" className={ITEM} />
            </>
          ) : (
            // "How are you joining?" first (app/sign-in), which then signs in and returns to the right place.
            <>
            {myDebates}
            <Link href="/sign-in" onClick={() => setOpen(false)} className={ITEM}>
              <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M10 17l5-5-5-5M15 12H3" />
              </svg>
              <span>Log in</span>
            </Link>
            </>
          )}

          {/* Local-only role previews with sample data (app/preview/*.dev.tsx). The
              NODE_ENV check is inlined at build time, so production ships none of this. */}
          {process.env.NODE_ENV === 'development' && (
            <div className="mt-1 border-t border-gray-200 pt-1 dark:border-gray-700">
              <p className="px-4 pt-2 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                Preview as
              </p>
              {(['moderator', 'speaker', 'viewer'] as const).map((role) => (
                <Link key={role} href={`/preview/${role}`} onClick={() => setOpen(false)} className={ITEM}>
                  <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-yellow" />
                  <span className="capitalize">{role}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
