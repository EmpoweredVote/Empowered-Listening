'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { LandingHeader } from '@/components/landing/LandingHeader';
import { CONTAINER } from '@/components/landing/container';
import { useSession } from '@/components/auth/SessionProvider';
import { redirectToLogin } from '@/lib/auth/client-session';

// "How are you joining?" — the step between "Log in" and the sign-in form.
//
// A role is NOT chosen at sign-in, and nothing here grants one. Moderator is a
// role on the account (checked server-side by requireModeratorFromRequest),
// a speaker's seat comes from the private link the moderator sends, and
// watching needs no account. The choice only decides where a member lands
// after signing in. The sign-in form itself is the shared accounts page (or
// /dev-sign-in under `next dev`), which this app does not own.

type Role = 'moderator' | 'speaker' | 'viewer';

interface Choice {
  role: Role;
  eyebrow: string;
  title: string;
  body: string;
  /** Where a member goes once signed in. */
  destination: string;
  primary: string;
  /** A way in that needs no sign-in, if the role has one. */
  secondary?: { label: string; href: string };
  accent: string;
}

const CHOICES: Choice[] = [
  {
    role: 'moderator',
    eyebrow: 'Moderate',
    title: 'Run a debate',
    body: 'Create a debate, send each speaker their seat link, and run the clock. Your account needs the moderator role.',
    destination: '/moderator',
    primary: 'Log in as moderator',
    accent: 'text-brand dark:text-brand-light',
  },
  {
    role: 'speaker',
    eyebrow: 'Speak',
    title: 'Take your seat',
    body: 'Open the private link your moderator sent you. It asks you to log in and takes you straight to your seat. Speaking works on a computer, not a phone.',
    destination: '/',
    primary: 'Log in as speaker',
    accent: 'text-brand-coral-text dark:text-brand-coral',
  },
  {
    role: 'viewer',
    eyebrow: 'Watch',
    title: 'Follow along',
    body: 'Watch any debate live with the transcript. No account needed to watch. Log in to take notes and vote.',
    destination: '/',
    primary: 'Log in as viewer',
    secondary: { label: 'Watch without an account', href: '/#live' },
    accent: 'text-brand-yellow-hover dark:text-brand-yellow',
  },
];

const ICONS: Record<Role, React.ReactNode> = {
  moderator: (
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2m6-2a10 10 0 11-20 0 10 10 0 0120 0z" />
  ),
  speaker: (
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.5a6.5 6.5 0 006.5-6.5M12 18.5A6.5 6.5 0 015.5 12M12 18.5V22m-4 0h8M12 15a3 3 0 01-3-3V5a3 3 0 116 0v7a3 3 0 01-3 3z" />
  ),
  viewer: (
    <path strokeLinecap="round" strokeLinejoin="round" d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zm10 3a3 3 0 100-6 3 3 0 000 6z" />
  ),
};

export default function SignInPage() {
  const { token, loading } = useSession();
  const router = useRouter();
  const signedIn = !!token;

  // "Run a debate" on the homepage links to /sign-in#moderator. A hash set by
  // client-side navigation does not trigger CSS :target, so it is read here.
  const [picked, setPicked] = useState<Role | null>(null);
  useEffect(() => {
    const read = () => {
      const h = window.location.hash.slice(1);
      setPicked(CHOICES.some((c) => c.role === h) ? (h as Role) : null);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  function choose(c: Choice) {
    // Already signed in: go straight there. Otherwise sign in and come back to it.
    if (signedIn) router.push(c.destination);
    else redirectToLogin(new URL(c.destination, window.location.origin).toString());
  }

  return (
    <div className="flex min-h-screen flex-col bg-gray-50 dark:bg-gray-950">
      <LandingHeader />

      <main className={`${CONTAINER} flex-1 py-14`}>
        <h1 className="text-3xl font-bold tracking-tight text-gray-900 dark:text-gray-100">How are you joining?</h1>
        <p className="mt-2 max-w-2xl text-base text-gray-600 dark:text-gray-400">
          One Empowered account works for every role. Pick yours and we&apos;ll take you to the right place
          after you log in or create your account.
        </p>

        <div className="mt-8 grid gap-5 md:grid-cols-3">
          {CHOICES.map((c) => (
            <article
              key={c.role}
              id={c.role}
              className={`relative flex flex-col gap-3 rounded-2xl border bg-white p-6 shadow-sm transition-shadow dark:bg-gray-900 ${
                picked === c.role
                  ? 'border-brand ring-2 ring-brand/30 dark:border-brand-light dark:ring-brand-light/30'
                  : 'border-gray-200/60 dark:border-white/[0.06]'
              }`}
            >
              {picked === c.role && (
                <span className="absolute -top-3 left-6 rounded-full bg-brand px-2.5 py-0.5 text-xs font-semibold text-white dark:bg-brand-light dark:text-gray-950">
                  You picked this
                </span>
              )}
              <svg aria-hidden viewBox="0 0 24 24" className={`h-8 w-8 ${c.accent}`} fill="none" stroke="currentColor" strokeWidth={1.8}>
                {ICONS[c.role]}
              </svg>
              <div>
                <p className={`text-xs font-bold uppercase tracking-[0.14em] ${c.accent}`}>{c.eyebrow}</p>
                <h2 className="mt-1.5 text-xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">{c.title}</h2>
              </div>
              <p className="flex-1 text-sm leading-relaxed text-gray-600 dark:text-gray-400">{c.body}</p>

              {/* The no-account option sits above the log-in button, so the
                  log-in buttons line up across all three cards. */}
              <div className="mt-2 flex flex-col gap-2">
                {c.secondary && (
                  <Link
                    href={c.secondary.href}
                    className="w-full rounded-md border border-gray-300 bg-white px-4 py-2.5 text-center text-sm font-semibold text-gray-700 transition-colors hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
                  >
                    {c.secondary.label}
                  </Link>
                )}
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => choose(c)}
                  className="w-full rounded-md bg-brand-btn px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-hover disabled:opacity-50"
                >
                  {signedIn ? `Continue as ${c.role}` : c.primary}
                </button>
                {/* Local-only sample-data previews (app/preview/*.dev.tsx); inlined out of production builds. */}
                {process.env.NODE_ENV === 'development' && (
                  <Link
                    href={`/preview/${c.role}`}
                    className="text-center text-xs font-semibold text-gray-500 underline-offset-2 hover:underline dark:text-gray-400"
                  >
                    Preview without an account (local only)
                  </Link>
                )}
              </div>
            </article>
          ))}
        </div>

        <p className="mt-8 text-sm text-gray-500 dark:text-gray-400">
          New to Empowered? The next screen lets you create an account, and it works across every Empowered Vote app.
        </p>
      </main>
    </div>
  );
}
