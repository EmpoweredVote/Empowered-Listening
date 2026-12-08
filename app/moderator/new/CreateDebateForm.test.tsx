// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const authFetch = vi.fn();
vi.mock('@/lib/auth/client-session', () => ({
  authFetch: (...args: unknown[]) => authFetch(...args),
}));
vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({ token: 'tok', loading: false }),
}));
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}));

import { CreateDebateForm } from './CreateDebateForm';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<CreateDebateForm />));
  await flush();
  return container;
}

function setValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  authFetch.mockReset().mockImplementation(async (url: string) =>
    url === '/api/debates'
      ? new Response(JSON.stringify({ debateId: 'd1' }), { status: 201 })
      : new Response(JSON.stringify({ display_name: 'Mod' }), { status: 200 }),
  );
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe('CreateDebateForm', () => {
  it('offers all three gaps and preselects prep time', async () => {
    const el = await render();
    const r = Array.from(el.querySelectorAll<HTMLInputElement>('input[type="radio"][name="betweenSegments"]'));
    expect(r.map(i => i.value)).toEqual(['prep', 'moderator', 'none']);
    expect(r.find(i => i.checked)?.value).toBe('prep');
  });

  it('posts the chosen gap and opens the lobby', async () => {
    const el = await render();
    const topic = el.querySelector<HTMLTextAreaElement>('textarea')!;
    setValue(topic, 'A topic worth debating');
    setValue(el.querySelector<HTMLInputElement>('[name="affirmativeName"]')!, 'Aff');
    setValue(el.querySelector<HTMLInputElement>('[name="negativeName"]')!, 'Neg');

    act(() => el.querySelector<HTMLInputElement>('input[value="none"]')!.click());
    act(() => el.querySelector<HTMLInputElement>('input[value="instant"]')!.click());
    await act(async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    const post = authFetch.mock.calls.find(c => c[0] === '/api/debates');
    expect(post).toBeDefined();
    const body = JSON.parse((post![1] as { body: string }).body);
    expect(body.betweenSegments).toBe('none');
    expect(body).not.toHaveProperty('affirmativeEmail');
    expect(push).toHaveBeenCalledWith('/moderator/d1');
  });
});
