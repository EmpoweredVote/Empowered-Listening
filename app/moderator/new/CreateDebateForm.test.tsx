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

describe('CreateDebateForm — the moderator takes a side', () => {
  /** Off unless asked for: three people is still the ordinary shape. */
  it('does not offer a side until the box is ticked', async () => {
    const el = await render();
    expect(el.querySelector('input[name="moderatorDebates"]')).not.toBeNull();
    expect(el.querySelectorAll('input[name="moderatorSide"]').length).toBe(0);
  });

  it('offers both sides once it is, and starts on the affirmative', async () => {
    const el = await render();
    act(() => el.querySelector<HTMLInputElement>('input[name="moderatorDebates"]')!.click());

    const sides = Array.from(el.querySelectorAll<HTMLInputElement>('input[name="moderatorSide"]'));
    expect(sides.map(i => i.value)).toEqual(['affirmative', 'negative']);
    expect(sides.find(i => i.checked)?.value).toBe('affirmative');
  });

  /**
   * 🔴 The name on their side is the account's, not a field — it is what the
   * audience sees on the tile and against every line of their transcript, and
   * a field could disagree with the account. So the input is replaced, and the
   * form must still be submittable with that side's name box gone.
   */
  it("replaces their side's name field with their account name", async () => {
    const el = await render();
    act(() => el.querySelector<HTMLInputElement>('input[name="moderatorDebates"]')!.click());

    expect(el.querySelector('[name="affirmativeName"]')).toBeNull();
    expect(el.querySelector('[data-moderator-seat="affirmative"]')!.textContent).toContain('Mod');
    // The opponent still needs naming.
    expect(el.querySelector('[name="negativeName"]')).not.toBeNull();
  });

  it('posts the side, and their own name on it', async () => {
    const el = await render();
    setValue(el.querySelector<HTMLTextAreaElement>('textarea')!, 'A topic worth debating');
    act(() => el.querySelector<HTMLInputElement>('input[name="moderatorDebates"]')!.click());
    act(() => el.querySelector<HTMLInputElement>('input[name="moderatorSide"][value="negative"]')!.click());
    setValue(el.querySelector<HTMLInputElement>('[name="affirmativeName"]')!, 'Ada');
    act(() => el.querySelector<HTMLInputElement>('input[value="instant"]')!.click());
    await act(async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    const post = authFetch.mock.calls.find(c => c[0] === '/api/debates');
    expect(post).toBeDefined();
    const body = JSON.parse((post![1] as { body: string }).body);
    expect(body.moderatorSide).toBe('negative');
    // 🔴 Both names are still sent: the API requires each to be 1-80
    // characters, so an empty string for the side with no field would be a 400
    // on a form that is correctly filled in.
    expect(body.negativeName).toBe('Mod');
    expect(body.affirmativeName).toBe('Ada');
  });

  it('says nothing about a side for an ordinary three-person debate', async () => {
    const el = await render();
    setValue(el.querySelector<HTMLTextAreaElement>('textarea')!, 'A topic worth debating');
    setValue(el.querySelector<HTMLInputElement>('[name="affirmativeName"]')!, 'Ada');
    setValue(el.querySelector<HTMLInputElement>('[name="negativeName"]')!, 'Nina');
    act(() => el.querySelector<HTMLInputElement>('input[value="instant"]')!.click());
    await act(async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    const post = authFetch.mock.calls.find(c => c[0] === '/api/debates');
    expect(JSON.parse((post![1] as { body: string }).body)).not.toHaveProperty('moderatorSide');
  });
});
