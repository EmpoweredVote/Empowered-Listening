'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ACCOUNTS_API_BASE } from '@/lib/auth/accounts-api';
import { authFetch, initSession, session } from '@/lib/auth/client-session';
import { isTokenExpired, refreshDelayMs, tokenExpiryMs } from '@/lib/auth/token-expiry';

type SessionState = {
  token: string | null;
  displayName: string | null;
  /**
   * True until the first session check finishes. Show no signed-out UI ("Log
   * in") while it is true, so a signed-in visitor never sees it flash.
   */
  loading: boolean;
};

const SessionContext = createContext<SessionState>({ token: null, displayName: null, loading: true });

export function useSession() {
  return useContext(SessionContext);
}

/** After a renewal the server could not answer, try again this soon. */
const RETRY_UNAVAILABLE_MS = 30_000;

async function fetchDisplayName(): Promise<string | null> {
  try {
    const res = await authFetch(`${ACCOUNTS_API_BASE}/account/me`, { credentials: 'include' });
    if (!res.ok) return null;
    const account = (await res.json()) as { display_name?: string | null };
    return account.display_name ?? null;
  } catch {
    return null; // network error: the name is cosmetic, the session is unchanged
  }
}

/**
 * Holds a live session token for the length of a debate.
 *
 * The token lives in memory (lib/auth/client-session.ts, security audit F6-04),
 * never in browser storage. On load it comes from the sign-in hand-off in the
 * address or from the accounts API's httpOnly cookie, and the stored
 * `ev_token` older builds left behind is deleted.
 *
 * WorkOS AuthKit access tokens last minutes and a Lincoln-Douglas debate runs
 * 32 speaking minutes plus prep, so the token is renewed from the cookie on a
 * timer before it expires, and again when a backgrounded tab comes back. A
 * renewal the server cannot answer (5xx, offline) keeps the token: only a 401
 * from the session check signs the visitor out.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ token: null, displayName: null, loading: true });

  useEffect(() => {
    let cancelled = false;
    let started = false;
    let knownName: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The start-up check could not reach the server; ask again when we can.
    let startUnavailable = false;

    async function renew() {
      const result = await session.refresh();
      if (cancelled) return;
      if (result.status === 'unavailable') {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void renew(), RETRY_UNAVAILABLE_MS);
      }
      // `authenticated` and `signed_out` arrive through the subscription below.
    }

    /** Arm the next renewal. Called after every token change. */
    function schedule(token: string | null) {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (!token) return;

      const expiryMs = tokenExpiryMs(token);
      // A token we cannot read gets no timer; the server still decides whether
      // it is good, and a 401 renews through authFetch.
      if (expiryMs === null) return;

      timer = setTimeout(() => void renew(), refreshDelayMs(expiryMs, Date.now()));
    }

    function show(token: string | null, displayName: string | null) {
      knownName = displayName;
      setState({ token, displayName, loading: false });
    }

    // Every change after start-up: a renewal, a late first sign-in, or a
    // sign-out because the cookie said the session is gone.
    const unsubscribe = session.subscribe((token) => {
      if (cancelled || !started) return;
      schedule(token);
      show(token, token ? knownName : null);
      if (token && !knownName) {
        void fetchDisplayName().then((displayName) => {
          if (!cancelled && displayName && session.get() === token) show(token, displayName);
        });
      }
    });

    /**
     * A tab that was asleep gets its timer fired late, or not at all. Re-check
     * on the way back — a moderator returning to a backgrounded debate tab is
     * exactly the case that must not be holding a dead token. Also asks again
     * when the start-up check could not reach the server.
     */
    function onReturn() {
      if (document.visibilityState !== 'visible') return;
      const token = session.get();
      if (token ? isTokenExpired(token) : startUnavailable) {
        startUnavailable = false;
        void renew();
      }
    }

    async function init() {
      const status = await initSession();
      startUnavailable = status === 'unavailable';

      // A hand-off token can arrive already expired; ask the cookie instead.
      if (isTokenExpired(session.get())) await session.refresh();

      const displayName = session.get() ? await fetchDisplayName() : null;

      if (cancelled) return;
      started = true;
      show(session.get(), displayName);
      schedule(session.get());
    }

    void init();
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('online', onReturn);

    return () => {
      cancelled = true;
      unsubscribe();
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, []);

  return <SessionContext.Provider value={state}>{children}</SessionContext.Provider>;
}
