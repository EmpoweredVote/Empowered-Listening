// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const authFetch = vi.fn();
vi.mock('@/lib/auth/client-session', () => ({
  authFetch: (...args: unknown[]) => authFetch(...args),
}));

import { IdleCheckIn } from './IdleCheckIn';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const DEADLINE = '2026-12-04T12:02:00.000Z';

function render(view: { visible: boolean; secondsLeft: number; ending: boolean }, expiresAt: string | null = DEADLINE) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<IdleCheckIn debateId="d1" warningExpiresAt={expiresAt} view={view} />));
  return container;
}

const button = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('button');

async function press(btn: HTMLButtonElement | null) {
  await act(async () => {
    btn!.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  authFetch.mockReset();
  authFetch.mockResolvedValue({ ok: true, status: 204, text: async () => '', statusText: 'No Content' });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe('IdleCheckIn', () => {
  it('says what happens and when', () => {
    const el = render({ visible: true, secondsLeft: 107, ending: false });
    expect(el.textContent).toContain('No one has started a segment for 10 minutes. This debate will end in 1:47.');
    expect(button(el)!.textContent).toBe("We're still here");
  });

  it('pads the seconds', () => {
    const el = render({ visible: true, secondsLeft: 65, ending: false });
    expect(el.textContent).toContain('end in 1:05.');
  });

  it('says it is ending, with no countdown, once the deadline has passed', () => {
    const el = render({ visible: true, secondsLeft: 0, ending: true });
    expect(el.textContent).toContain('Ending now');
    expect(el.textContent).not.toMatch(/\d:\d\d/);
  });

  it('posts to still-here when pressed', async () => {
    const el = render({ visible: true, secondsLeft: 90, ending: false });
    await press(button(el));
    expect(authFetch).toHaveBeenCalledTimes(1);
    const [url, init] = authFetch.mock.calls[0];
    expect(url).toBe('/api/debates/d1/still-here');
    expect(init).toMatchObject({ method: 'POST' });
  });

  it('reports a refusal rather than pretending it worked', async () => {
    authFetch.mockResolvedValue({ ok: false, status: 403, text: async () => 'Not a participant', statusText: 'Forbidden' });
    const el = render({ visible: true, secondsLeft: 90, ending: false });
    await press(button(el));
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Not a participant');
    expect(el.textContent).not.toMatch(/thanks|stays open/i);
    // The button is still there to try again.
    expect(button(el)!.disabled).toBe(false);
  });

  it('reports a network failure too', async () => {
    authFetch.mockRejectedValue(new Error('offline'));
    const el = render({ visible: true, secondsLeft: 90, ending: false });
    await press(button(el));
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('offline');
  });

  it('acknowledges success', async () => {
    const el = render({ visible: true, secondsLeft: 90, ending: false });
    await press(button(el));
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.textContent).toMatch(/thanks/i);
  });

  it('renders nothing when no warning stands', () => {
    const el = render({ visible: false, secondsLeft: 0, ending: false }, null);
    expect(el.innerHTML).toBe('');
  });
});
