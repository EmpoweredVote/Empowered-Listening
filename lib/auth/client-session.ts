import {
  createAccessTokenHolder,
  purgeStoredTokens,
  signOutSession,
  takeHashToken,
  type CookieSession,
} from '@empoweredvote/ev-ui/session';
import { ACCOUNTS_API_BASE, AUTH_HUB_URL } from '@/lib/auth/accounts-api';

/**
 * ⚠ THE ACCESS TOKEN IS KEPT IN MEMORY ONLY (security audit F6-04).
 *
 * It used to live in localStorage as `ev_token`, where any script on the page
 * could copy it. The accounts API keeps the session in an httpOnly cookie that
 * no script can read, and `/auth/session` trades it for a fresh token. So this
 * page asks the cookie on load, before the token expires, and on a 401, and
 * stores nothing.
 *
 * Read the token through `useSession()` (components/auth/SessionProvider.tsx)
 * or `getAccessToken()`, and call APIs with `authFetch`. Never read or write
 * browser storage for it.
 */
export const LEGACY_TOKEN_KEYS = ['ev_token'];

export const session = createAccessTokenHolder({ apiBase: ACCOUNTS_API_BASE });

export type AuthStatus = CookieSession['status'];

let ready: Promise<AuthStatus> | null = null;

/**
 * Start-up, once per page: delete what older builds stored, strip any
 * `#access_token=` from the address without using it, and ask the cookie.
 * Every caller shares the one check.
 */
export function initSession(): Promise<AuthStatus> {
  ready ??= (async () => {
    purgeStoredTokens(LEGACY_TOKEN_KEYS);
    // Audit F6-05: never accept a token from the address. A fragment carries no proof of who
    // put it there, so a link holding someone else's token would sign the visitor into that
    // account. Strip it (so it does not stay in the address bar, history or analytics) and
    // sign in from the cookie only.
    takeHashToken();
    return (await session.refresh()).status;
  })();
  return ready;
}

/** For tests: forget the start-up check and the token. */
export function resetSessionForTests(): void {
  ready = null;
  session.clear();
}

export function getAccessToken(): string | null {
  return session.get();
}

function withBearer(init: RequestInit, token: string | null): RequestInit {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return { ...init, headers };
}

/**
 * `fetch` with the visitor's access token, for this app's own `/api` routes
 * and for the accounts API.
 *
 * Waits for the start-up check, so a first request never goes out without a
 * token the cookie could have supplied. A 401 asks the cookie for a new token
 * and retries once. If the cookie says the session is gone, the token is
 * cleared (the visitor is signed out) and the 401 is returned. If the session
 * check itself fails (server or network), the token is KEPT and the 401 is
 * returned: a server error never signs anyone out.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await initSession();
  const token = session.get();
  const res = await fetch(input, withBearer(init, token));
  if (res.status !== 401 || !token) return res;

  const refreshed = await session.refresh();
  if (refreshed.status !== 'authenticated') return res;
  return fetch(input, withBearer(init, refreshed.accessToken));
}

/** The sign-in page: the real one in production, the local copy under `next dev`. */
export function loginUrl(returnUrl: string): string {
  return process.env.NODE_ENV === 'development'
    ? `/dev-sign-in?redirect=${encodeURIComponent(returnUrl)}`
    : `${AUTH_HUB_URL}/login?redirect=${encodeURIComponent(returnUrl)}`;
}

export function redirectToLogin(returnUrl: string = window.location.href): void {
  window.location.href = loginUrl(returnUrl);
}

/** End the session: the accounts API clears its cookie, then the page forgets the token. */
export async function signOut(): Promise<void> {
  await signOutSession({ apiBase: ACCOUNTS_API_BASE, accessToken: session.get() });
  session.clear();
}
