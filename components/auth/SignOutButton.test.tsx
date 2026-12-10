// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * Listening had no way to sign out (security audit follow-up to F6-04). The
 * session lives in the accounts API's httpOnly cookie, which no script here can
 * delete, so forgetting the in-memory token alone would sign the visitor
 * straight back in on the next load. Signing out must ask the accounts API to
 * clear that cookie (`POST /auth/logout`, credentials included), and then
 * forget the token so the page shows the signed-out state at once.
 *
 * These tests mount the real site header (where Log in and Sign out live, in
 * the account menu) inside the real SessionProvider, with only `fetch` stubbed.
 */

const TOKEN = 'AT-signed-in-visitor';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Call = { url: string; init?: RequestInit };
let calls: Call[];
let signedIn: boolean;
let logoutReply: () => Promise<Response>;

let root: Root | null;
let container: HTMLDivElement;

beforeEach(() => {
  vi.resetModules();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, '', '/');
  calls = [];
  signedIn = true;
  logoutReply = async () => json(200, { message: 'Logged out' });
  root = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/auth/session')) {
        return signedIn ? json(200, { access_token: TOKEN }) : json(401, {});
      }
      if (url.endsWith('/account/me')) return json(200, { id: 'user-1', display_name: 'Ada' });
      if (url.endsWith('/auth/logout')) {
        // The real API clears the cookie here, so the next session check is signed out.
        const res = await logoutReply();
        if (res.ok) signedIn = false;
        return res;
      }
      return json(404, {});
    }),
  );
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mountHome() {
  const [{ SessionProvider }, { LandingHeader }] = await Promise.all([
    import('./SessionProvider'),
    import('@/components/landing/LandingHeader'),
  ]);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <SessionProvider>
        <LandingHeader />
      </SessionProvider>,
    );
  });
  // Let the start-up session check and the name lookup settle.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  // Log in and Sign out sit in the account menu: open it.
  await click(container.querySelector<HTMLButtonElement>('button[aria-expanded]')!);
}

const signOutButton = () =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign out');
// A link, not a button: it opens the "How are you joining?" page (app/sign-in).
const loginButton = () =>
  Array.from(container.querySelectorAll('a, button')).find((b) => b.textContent?.includes('Log in'));

async function click(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('signing out of Listening', () => {
  it('shows a Sign out control to a signed-in visitor, and none to a signed-out one', async () => {
    await mountHome();
    // Positive control: the page did sign the visitor in from the cookie.
    expect(container.textContent).toContain('Account Settings');
    expect(signOutButton()).toBeDefined();

    await act(async () => root!.unmount());
    root = null;
    vi.resetModules();
    signedIn = false;
    await mountHome();
    expect(loginButton()).toBeDefined();
    expect(signOutButton()).toBeUndefined();
  });

  it('asks the accounts API to clear the session cookie, then shows the signed-out page', async () => {
    await mountHome();
    await click(signOutButton()!);

    const logout = calls.find((c) => c.url.endsWith('/auth/logout'));
    expect(logout).toBeDefined();
    expect(logout!.init?.method).toBe('POST');
    // Without this the browser would not send (or accept the clearing of) the
    // httpOnly cookie, and a reload would sign the visitor straight back in.
    expect(logout!.init?.credentials).toBe('include');
    expect(new Headers(logout!.init?.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);

    expect(container.textContent).not.toContain('Account Settings');
    expect(loginButton()).toBeDefined();
    expect(signOutButton()).toBeUndefined();
  });

  it('still forgets the token on this page when the accounts API cannot be reached', async () => {
    await mountHome();
    logoutReply = async () => {
      throw new TypeError('Failed to fetch');
    };
    await click(signOutButton()!);

    expect(calls.some((c) => c.url.endsWith('/auth/logout'))).toBe(true);
    expect(loginButton()).toBeDefined();
  });

  it('ignores a second click while the first sign-out is still in flight', async () => {
    await mountHome();
    let release!: () => void;
    logoutReply = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(json(200, {}));
      });

    const button = signOutButton()!;
    await click(button);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Signing out');
    await click(button);
    expect(calls.filter((c) => c.url.endsWith('/auth/logout'))).toHaveLength(1);

    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(loginButton()).toBeDefined();
  });
});
