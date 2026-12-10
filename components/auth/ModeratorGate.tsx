'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useSession } from '@/components/auth/SessionProvider';
import { LoginButton } from '@/components/auth/LoginButton';
import { SignOutButton } from '@/components/auth/SignOutButton';
import { authFetch, redirectToLogin } from '@/lib/auth/client-session';
import { LandingHeader } from '@/components/landing/LandingHeader';
import { CONTAINER } from '@/components/landing/container';
import { userIdFromToken } from '@/lib/auth/user-id';

type GateState = 'checking' | 'allowed' | 'anonymous' | 'denied' | 'unreachable';
type Answer = Exclude<GateState, 'checking'>;

/**
 * The gate in front of every `/moderator/*` page.
 *
 * **This is a rendering decision, not a security boundary.**  Every moderator
 * API route runs the real gate for itself, and the pages behind this one
 * deliberately render no debate data server-side.  Without this, someone
 * without the role sees a page shell whose fetches then fail — which looks
 * like the app is broken rather than like a door that is closed.
 *
 * It cannot be `middleware.ts`.  This app holds its JWT in page memory
 * (lib/auth/client-session.ts) and sends it as a bearer header, and the
 * sign-in cookie belongs to the accounts API's domain, not this one, so
 * middleware — which sees only this app's cookies and headers — never learns
 * who is asking.  A real server-side gate would mean an app-domain session
 * cookie, which is an architectural change and brings CSRF into scope.
 *
 * The session is read through the provider: a moderator arriving straight from
 * accounts.empowered.vote has the token in the URL hash, or only in the
 * accounts cookie, and SessionProvider is what turns either into a token.
 * Until it has, `loading` is true and this shows "Checking your access", never
 * a spurious "sign in".
 */
function stateForStatus(status: number): Answer {
  if (status === 403) return 'denied';
  if (status === 401) return 'anonymous';
  // Anything else is the server having a bad day, not an answer about this
  // user.  Saying "you do not have the role" there would be a lie.
  return 'unreachable';
}

export function ModeratorGate({ children }: { children: React.ReactNode }) {
  const { token, loading } = useSession();

  // Who is asking, not which token string they hold. The token is renewed on a
  // timer (SessionProvider, audit F6-04), so the string changes every few
  // minutes for the same moderator; keying on it re-showed "Checking your
  // access" on every renewal and unmounted the page behind the gate, losing an
  // unsaved transcript edit. A token we cannot decode falls back to the string
  // itself, which is the old behaviour and still safe.
  const subject = token ? (userIdFromToken(token) ?? token) : null;

  // Tagged with the subject it was fetched for, so an answer about anyone else
  // is ignored and the displayed state is derived rather than reset in an
  // effect.  Same shape as the tier fetch in hooks/useUserRole.ts.
  const [answer, setAnswer] = useState<{ subject: string; state: Answer } | null>(null);

  useEffect(() => {
    if (loading || !subject) return;

    let cancelled = false;

    authFetch('/api/moderator/me')
      .then((res) => {
        if (!cancelled) setAnswer({ subject, state: res.ok ? 'allowed' : stateForStatus(res.status) });
      })
      .catch(() => {
        if (!cancelled) setAnswer({ subject, state: 'unreachable' });
      });

    return () => {
      cancelled = true;
    };
  }, [subject, loading]);

  const state: GateState = loading
    ? 'checking'
    : !subject
      ? 'anonymous'
      : answer?.subject === subject
        ? answer.state
        : 'checking';

  // Signed out: straight to the shared sign-in, which returns to this page.
  // The moderator already chose to run a debate, so there is nothing to ask.
  // The heading and button below stay as a fallback if the redirect is slow.
  useEffect(() => {
    if (state === 'anonymous') redirectToLogin();
  }, [state]);

  if (state === 'allowed') return <>{children}</>;

  return (
    <div className="flex min-h-screen flex-col bg-gray-50 dark:bg-gray-950">
      <LandingHeader />
      <main className={`${CONTAINER} flex-1 py-16`}>
        <div className="max-w-xl rounded-2xl border border-gray-200/60 bg-white p-8 shadow-sm dark:border-white/[0.06] dark:bg-gray-900">
          {state === 'checking' && (
            <p aria-busy className="animate-pulse text-gray-500 dark:text-gray-400">
              Checking your access...
            </p>
          )}

          {state === 'anonymous' && (
            <>
              <h1 className={HEADING}>Moderator sign-in required</h1>
              <p className={BODY}>Taking you to sign in. You&apos;ll come straight back here.</p>
              <div className="mt-6">
                <LoginButton />
              </div>
            </>
          )}

          {state === 'denied' && (
            <>
              <h1 className={HEADING}>You need the moderator role</h1>
              <p className={BODY}>
                You&apos;re signed in, but this account can&apos;t run debates. Moderator access is given by
                the Empowered team; contact support@empowered.vote if you expected to have it.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Link
                  href="/#live"
                  className="rounded-md bg-brand-btn px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-hover"
                >
                  Watch a debate
                </Link>
                <span className="text-sm text-gray-600 dark:text-gray-400">
                  Wrong account? <SignOutButton />
                </span>
              </div>
            </>
          )}

          {state === 'unreachable' && (
            <>
              <h1 className={HEADING}>Couldn&apos;t check your access</h1>
              <p className={BODY}>
                Something went wrong on our side, so we can&apos;t tell whether you have the moderator
                role. Reload to try again.
              </p>
              {/* On a local checkout this is the expected answer: the check needs the
                  database, and a local server is kept off the shared one. Inlined out
                  of production builds. */}
              {process.env.NODE_ENV === 'development' && (
                <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
                  Running locally? This check needs the database, which a local copy doesn&apos;t
                  have.{' '}
                  <a href="/preview/moderator" className="font-semibold text-brand underline dark:text-brand-light">
                    Open the moderator preview
                  </a>{' '}
                  instead.
                </p>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}

const HEADING = 'text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100';
const BODY = 'mt-2 text-base text-gray-600 dark:text-gray-400';
