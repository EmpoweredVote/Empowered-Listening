// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createContext, useContext, useState, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * The access token is renewed on a timer (SessionProvider, audit F6-04), so the
 * token string changes every few minutes for the same signed-in moderator. The
 * gate used to key its answer on that string: every renewal showed "Checking
 * your access..." again and unmounted the moderator page, which threw away an
 * unsaved transcript edit. It must re-check only when the USER changes.
 */

type Session = { token: string | null; displayName: string | null; loading: boolean };

const h = vi.hoisted(() => ({
  authFetch: vi.fn<(input: string) => Promise<Response>>(),
  // Filled in below, once React is importable.
  SessionContext: null as unknown as React.Context<Session>,
}));

vi.mock('@/lib/auth/client-session', () => ({ authFetch: h.authFetch, redirectToLogin: () => {} }));
vi.mock('@/components/landing/LandingHeader', () => ({ LandingHeader: () => null }));
vi.mock('@/components/auth/LoginButton', () => ({ LoginButton: () => null }));
vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => useContext(h.SessionContext),
}));

h.SessionContext = createContext<Session>({ token: null, displayName: null, loading: true });

/** An unsigned JWT: the gate decodes it for the user id, never verifies it. */
function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`;
}

let root: Root | null;
let container: HTMLDivElement;

/** The session the test controls; a renewal is a new value pushed through it. */
let current: Session;
const listeners = new Set<() => void>();
function setSession(s: Session) {
  current = s;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** How many times the moderator page has been mounted. */
let mounts: number;

function Harness({ children }: { children: React.ReactNode }) {
  const session = useSyncExternalStore(subscribe, () => current);
  return <h.SessionContext.Provider value={session}>{children}</h.SessionContext.Provider>;
}

/** Stands in for a moderator page holding a transcript edit nobody has saved yet. */
function UnsavedEditor() {
  const [draft, setDraft] = useState('');
  const [mountId] = useState(() => ++mounts);
  return (
    <textarea
      data-testid="draft"
      data-mount={mountId}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
    />
  );
}

const checking = () => container.textContent?.includes('Checking your access') ?? false;
const draftBox = () => container.querySelector<HTMLTextAreaElement>('[data-testid="draft"]');

/** Types into a React-controlled textarea the way a browser does. */
function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function mountGate(initial: Session) {
  const { ModeratorGate } = await import('./ModeratorGate');
  current = initial;
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <Harness>
        <ModeratorGate>
          <UnsavedEditor />
        </ModeratorGate>
      </Harness>,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  root = null;
  mounts = 0;
  h.authFetch.mockReset();
  h.authFetch.mockResolvedValue(new Response('{}', { status: 200 }));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
});

describe('ModeratorGate across a token renewal', () => {
  const firstToken = jwt({ sub: 'user_01WORKOS', external_id: 'uuid-moderator', exp: 1 });
  const renewedToken = jwt({ sub: 'user_01WORKOS', external_id: 'uuid-moderator', exp: 2 });

  it('keeps the page mounted, and the unsaved edit, when the same user gets a new token', async () => {
    await mountGate({ token: firstToken, displayName: 'Ada', loading: false });

    // Positive control: the gate did let the moderator through and the edit is held.
    expect(checking()).toBe(false);
    await act(async () => type(draftBox()!, 'unsaved correction'));
    expect(draftBox()!.value).toBe('unsaved correction');
    expect(mounts).toBe(1);

    // Record every render's "checking" state from here on, not just the final one:
    // a single flash of the loading line is what unmounts the page.
    const seenChecking: boolean[] = [];
    const observer = new MutationObserver(() => seenChecking.push(checking()));
    observer.observe(container, { childList: true, subtree: true, characterData: true });

    await act(async () => setSession({ token: renewedToken, displayName: 'Ada', loading: false }));
    observer.disconnect();

    expect(firstToken).not.toBe(renewedToken);
    expect(seenChecking).not.toContain(true);
    expect(checking()).toBe(false);
    expect(mounts).toBe(1);
    expect(draftBox()!.value).toBe('unsaved correction');
    // The answer is about the user, not the string: no second access check.
    expect(h.authFetch).toHaveBeenCalledTimes(1);
  });

  it('checks again when a different user signs in', async () => {
    await mountGate({ token: firstToken, displayName: 'Ada', loading: false });
    expect(h.authFetch).toHaveBeenCalledTimes(1);

    h.authFetch.mockResolvedValue(new Response('{}', { status: 403 }));
    const otherUser = jwt({ sub: 'user_02WORKOS', external_id: 'uuid-someone-else', exp: 3 });
    await act(async () => setSession({ token: otherUser, displayName: 'Bea', loading: false }));

    expect(h.authFetch).toHaveBeenCalledTimes(2);
    expect(draftBox()).toBeNull();
    expect(container.textContent).toContain('You need the moderator role');
    // A visitor on the wrong account can sign out from here and log in again.
    expect(container.textContent).toContain('Sign out');
  });

  it('closes the door on sign-out, and checks again on the next sign-in', async () => {
    await mountGate({ token: firstToken, displayName: 'Ada', loading: false });

    await act(async () => setSession({ token: null, displayName: null, loading: false }));
    expect(draftBox()).toBeNull();
    expect(container.textContent).toContain('Moderator sign-in required');

    await act(async () => setSession({ token: renewedToken, displayName: 'Ada', loading: false }));
    expect(h.authFetch).toHaveBeenCalledTimes(2);
    expect(draftBox()).not.toBeNull();
  });
});
