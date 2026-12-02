// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/lib/auth/client-session', () => ({ authFetch: vi.fn() }));
vi.mock('@/hooks/useUserRole', () => ({
  useUserRole: () => ({
    token: 't',
    tier: 'connected',
    loading: false,
    userRole: 'moderator',
    userId: 'u',
    displayName: null,
  }),
}));

import { RunOfShowZone } from './RunOfShow';
import { useState } from 'react';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function Harness() {
  const [tab, setTab] = useState<'controls' | 'notes'>('controls');
  return <RunOfShowZone debateId="d1" tab={tab} onTabChange={setTab} />;
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ notes: [] }) })));
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

function tabButton(label: string) {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(b =>
    b.textContent?.includes(label),
  )!;
}

describe('RunOfShowZone', () => {
  it('keeps a half-typed note when switching to Run of show and back', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<Harness />));

    // Run of show is the default.
    expect(tabButton('Run of show').getAttribute('aria-selected')).toBe('true');

    await act(async () => tabButton('Notes').click());
    const open = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent?.includes('add a note'),
    )!;
    await act(async () => open.click());

    const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note input"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, 'half a thought');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => tabButton('Run of show').click());
    await act(async () => tabButton('Notes').click());

    const after = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note input"]')!;
    expect(after).toBe(input);
    expect(after.value).toBe('half a thought');
  });
});
