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
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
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

function radios(el: HTMLElement) {
  return Array.from(el.querySelectorAll<HTMLInputElement>('input[type="radio"][name="betweenSegments"]'));
}

function setValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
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
    const r = radios(el);

    expect(r.map(x => x.value)).toEqual(['none', 'moderator', 'prep']);
    expect(r.find(x => x.checked)?.value).toBe('prep');
    const text = el.textContent ?? '';
    expect(text).toContain('No downtime — the next segment starts the moment the last one ends');
    expect(text).toContain("Moderator's call — the gap is as long as the moderator takes");
    expect(text).toContain('Prep time — the next speaker may claim prep from their own pool');
  });

  it('posts the chosen gap', async () => {
    const el = await render();
    const inputs = el.querySelectorAll<HTMLInputElement>('input:not([type="radio"])');
    setValue(inputs[0], 'A topic worth debating');
    setValue(inputs[1], 'Aff');
    setValue(inputs[2], 'Neg');

    act(() => radios(el).find(x => x.value === 'none')!.click());
    await act(async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    const post = authFetch.mock.calls.find(c => c[0] === '/api/debates');
    expect(post).toBeDefined();
    expect(JSON.parse((post![1] as { body: string }).body).betweenSegments).toBe('none');
  });
});
