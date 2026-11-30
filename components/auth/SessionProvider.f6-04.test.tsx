// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * Security audit F6-04: Empowered Listening kept the visitor's access token in
 * localStorage (`ev_token`), where any script on the page could copy it. It now
 * keeps it in memory (lib/auth/client-session.ts) and restores it from the
 * accounts API's httpOnly cookie (`/auth/session`).
 *
 * The tests plant a recognisable token in every place the old code could get
 * one (storage, the address, the session reply) and then read every
 * value in both storage areas. The first assertion of the first test is the
 * positive control: the scan does see a planted value.
 */

const SECRET = 'AT-SECRET-must-never-be-stored';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function storedValues(): string[] {
  const out: string[] = [];
  for (const store of [localStorage, sessionStorage]) {
    for (let i = 0; i < store.length; i++) out.push(store.getItem(store.key(i)!) ?? '');
    out.push(store.getItem('ev_token') ?? '');
  }
  return out;
}
const holdsSecret = () => storedValues().some((v) => v.includes(SECRET));

type Route = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
let routes: Route[];

type Seen = { token: string | null; displayName: string | null; loading: boolean };
let renders: Seen[];
let root: Root | null;
let container: HTMLDivElement;

const authHeader = (init?: RequestInit) => new Headers(init?.headers).get('Authorization');

beforeEach(() => {
  vi.resetModules();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  renders = [];
  root = null;
  container = document.createElement('div');
  routes = [
    (url) => (url.endsWith('/auth/session') ? json(200, { access_token: SECRET, refresh_token: 'RT' }) : undefined),
    (url) => (url.endsWith('/account/me') ? json(200, { id: 'user-1', display_name: 'Ada' }) : undefined),
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      for (const r of routes) {
        const res = await r(url, init);
        if (res) return res;
      }
      return json(404, {});
    }),
  );
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Mounts the real provider with a probe that records every render. */
async function mount() {
  const { SessionProvider, useSession } = await import('./SessionProvider');
  function Probe() {
    const s = useSession();
    renders.push({ token: s.token, displayName: s.displayName, loading: s.loading });
    return null;
  }
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );
  });
  return { last: () => renders[renders.length - 1] };
}

async function settle(check: () => boolean) {
  for (let i = 0; i < 300 && !check(); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  expect(check()).toBe(true);
}

// Resolved when called, not when the file loads, so each test passes or fails
// on its own when this file is run against the code before the fix.
const SESSION_MODULE = '@/lib/auth/client-session';
const loadSession = (): Promise<typeof import('@/lib/auth/client-session')> =>
  import(/* @vite-ignore */ SESSION_MODULE);

describe('Empowered Listening keeps the access token out of browser storage (audit F6-04)', () => {
  it('restores the session from the cookie, deletes the old stored token and stores nothing', async () => {
    localStorage.setItem('ev_token', SECRET);
    sessionStorage.setItem('ev_token', SECRET);
    expect(holdsSecret()).toBe(true); // positive control: the scan sees a planted value

    const { last } = await mount();
    await settle(() => last().loading === false);

    expect(last()).toEqual({ token: SECRET, displayName: 'Ada', loading: false });
    expect(holdsSecret()).toBe(false);
    expect(localStorage.getItem('ev_token')).toBeNull();
    expect(sessionStorage.getItem('ev_token')).toBeNull();
  });

  it('shows no signed-out state before the first check finishes', async () => {
    const { last } = await mount();
    expect(renders[0].loading).toBe(true);
    await settle(() => last().loading === false);
    // Every render before the signed-in one was still loading: no signed-out flash.
    const firstSettled = renders.findIndex((r) => !r.loading);
    expect(renders[firstSettled].token).toBe(SECRET);
    expect(renders.slice(0, firstSettled).every((r) => r.loading)).toBe(true);
  });

  it('refuses a token in the address (audit F6-05)', async () => {
    // A link holding someone else's token must not sign the visitor into that
    // account. The cookie check answers 401: the visitor is not signed in.
    window.history.replaceState(null, '', `/#access_token=${SECRET}`);
    routes.unshift((url) => (url.endsWith('/auth/session') ? new Response(null, { status: 401 }) : undefined));
    const { last } = await mount();
    await settle(() => last().loading === false);
    expect(last().token).toBeNull();
    expect(last().displayName).toBeNull();
    const auth = await loadSession();
    expect(auth.getAccessToken()).toBeNull();
    expect(window.location.hash).toBe('');
    const sentSecret = vi.mocked(fetch).mock.calls.some(([, init]) => authHeader(init) === `Bearer ${SECRET}`);
    expect(sentSecret).toBe(false);
    expect(holdsSecret()).toBe(false);
  });

  it('asks the cookie with credentials, at one shared check', async () => {
    const auth = await loadSession();
    await Promise.all([auth.initSession(), auth.initSession(), auth.initSession()]);
    const calls = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith('/auth/session'));
    expect(calls).toHaveLength(1);
    expect(calls[0][1]?.credentials).toBe('include');
  });

  it('is signed out when the cookie gives no session (401)', async () => {
    routes.unshift((url) => (url.endsWith('/auth/session') ? new Response(null, { status: 401 }) : undefined));
    const { last } = await mount();
    await settle(() => last().loading === false);
    expect(last().token).toBeNull();
  });

  it('a 401 from an API gets a new token from the cookie and retries once, storing nothing', async () => {
    const auth = await loadSession();
    await auth.initSession();
    auth.session.set('stale');
    routes.unshift((url, init) => {
      if (!url.endsWith('/api/thing')) return undefined;
      return authHeader(init) === `Bearer ${SECRET}` ? json(200, { ok: true }) : json(401, {});
    });
    const res = await auth.authFetch('/api/thing', { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(auth.getAccessToken()).toBe(SECRET);
    const thingCalls = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith('/api/thing'));
    expect(thingCalls.map(([, init]) => authHeader(init))).toEqual(['Bearer stale', `Bearer ${SECRET}`]);
    expect(holdsSecret()).toBe(false);
  });

  it('a server error from the session check does NOT sign the visitor out', async () => {
    const { last } = await mount();
    await settle(() => last().token === SECRET);
    const auth = await loadSession();

    routes.unshift((url) => (url.endsWith('/auth/session') ? json(503, {}) : undefined));
    routes.unshift((url) => (url.endsWith('/api/thing') ? json(401, {}) : undefined));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const res = await auth.authFetch('/api/thing');
    expect(res.status).toBe(401);
    expect(auth.getAccessToken()).toBe(SECRET);
    await act(async () => {});
    expect(last().token).toBe(SECRET);
  });

  it('a renewal the server cannot answer keeps the visitor signed in (provider timer path)', async () => {
    // An already-expired token, so returning to the tab renews it.
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const EXPIRED = `${b64({ alg: 'none' })}.${b64({ sub: 'u', exp: Math.floor(Date.now() / 1000) - 3600 })}.x`;
    routes.unshift((url) => (url.endsWith('/auth/session') ? json(200, { access_token: EXPIRED }) : undefined));
    const { last } = await mount();
    await settle(() => last().token === EXPIRED);

    routes.unshift((url) => (url.endsWith('/auth/session') ? json(502, {}) : undefined));
    const before = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith('/auth/session')).length;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    // The renewal was attempted and got only server errors (ev-ui retries once after 1s).
    await settle(
      () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith('/auth/session')).length > before,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1500));
    });
    expect(last().token).toBe(EXPIRED);
  });

  it('a network failure from the session check does NOT sign the visitor out', async () => {
    const { last } = await mount();
    await settle(() => last().token === SECRET);
    const auth = await loadSession();

    routes.unshift((url) => {
      if (url.endsWith('/auth/session')) throw new TypeError('Failed to fetch');
      return undefined;
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const result = await auth.session.refresh();
    expect(result.status).toBe('unavailable');
    await act(async () => {});
    expect(auth.getAccessToken()).toBe(SECRET);
    expect(last().token).toBe(SECRET);
  });

  it('sign-out clears the cookie at the accounts API, then the page forgets the token', async () => {
    const auth = await loadSession();
    await auth.initSession();
    expect(auth.getAccessToken()).toBe(SECRET);
    await auth.signOut();
    const call = vi.mocked(fetch).mock.calls.find(([u]) => String(u).endsWith('/auth/logout'));
    expect(call?.[1]?.method).toBe('POST');
    expect(call?.[1]?.credentials).toBe('include');
    expect(auth.getAccessToken()).toBeNull();
    expect(holdsSecret()).toBe(false);
  });
});
