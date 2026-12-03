// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const authFetch = vi.fn();
vi.mock('@/lib/auth/client-session', () => ({
  authFetch: (...args: unknown[]) => authFetch(...args),
}));

import { EndDebateControl } from './EndDebateControl';
import { useDebateStore } from '@/store/debateStore';

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const confirm = vi.fn();

function render(isModerator: boolean) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<EndDebateControl debateId="d1" isModerator={isModerator} />));
  return container;
}

const finishBtn = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('button[data-end="completed"]');
const cancelBtn = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('button[data-end="cancelled"]');

async function press(btn: HTMLButtonElement | null) {
  await act(async () => {
    btn!.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  authFetch.mockReset();
  confirm.mockReset().mockReturnValue(true);
  vi.stubGlobal('confirm', confirm);
  authFetch.mockResolvedValue({ ok: true, text: async () => '', statusText: '' });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  useDebateStore.getState().reset();
  vi.unstubAllGlobals();
});

describe('EndDebateControl', () => {
  it('pins each label to its outcome', () => {
    const el = render(true);
    expect(finishBtn(el)!.textContent).toBe('Finish debate');
    expect(cancelBtn(el)!.textContent).toBe('Cancel debate');
  });

  it.each(['completed', 'cancelled'] as const)(
    'reads a debate already %s in the store as ended and refuses presses',
    async status => {
      useDebateStore.setState({
        debate: { id: 'd1', status, livekit_room_name: 'room-1', between_segments: 'prep' },
      });
      const el = render(true);
      expect(finishBtn(el)!.disabled).toBe(true);
      expect(cancelBtn(el)!.disabled).toBe(true);
      expect(el.querySelector('[role="status"]')?.textContent).toMatch(
        status === 'completed' ? /^Debate ended\./ : /^Debate cancelled\./,
      );
      await press(finishBtn(el));
      await press(cancelBtn(el));
      expect(confirm).not.toHaveBeenCalled();
      expect(authFetch).not.toHaveBeenCalled();
    },
  );

  it('renders nothing for a non-moderator', () => {
    const el = render(false);
    expect(el.innerHTML).toBe('');
  });

  it('finishes the debate on confirm', async () => {
    const el = render(true);
    await press(finishBtn(el));
    expect(confirm).toHaveBeenCalledWith(
      'This will finish the debate and release the LiveKit egress, the Mux stream and the transcription worker. Continue?',
    );
    expect(authFetch).toHaveBeenCalledTimes(1);
    const [url, init] = authFetch.mock.calls[0];
    expect(url).toBe('/api/debates/d1/end');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ outcome: 'completed' });
  });

  it('cancels the debate on confirm', async () => {
    const el = render(true);
    await press(cancelBtn(el));
    expect(confirm).toHaveBeenCalledWith(
      'This will cancel the debate and release the LiveKit egress, the Mux stream and the transcription worker. Continue?',
    );
    const [url, init] = authFetch.mock.calls[0];
    expect(url).toBe('/api/debates/d1/end');
    expect(JSON.parse(init.body)).toEqual({ outcome: 'cancelled' });
  });

  it('does nothing when the confirm is declined', async () => {
    confirm.mockReturnValue(false);
    const el = render(true);
    await press(finishBtn(el));
    await press(cancelBtn(el));
    expect(authFetch).not.toHaveBeenCalled();
    expect(el.querySelector('[role="status"]')).toBeNull();
    expect(finishBtn(el)!.disabled).toBe(false);
  });

  it('reports the outcome in a status line and stays terminal', async () => {
    const el = render(true);
    await press(finishBtn(el));
    expect(el.querySelector('[role="status"]')?.textContent).toMatch(/^Debate ended\./);
    expect(finishBtn(el)!.disabled).toBe(true);
    expect(cancelBtn(el)!.disabled).toBe(true);
    await press(cancelBtn(el));
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('reports a failure as unfinished business and re-enables the buttons', async () => {
    authFetch.mockResolvedValue({ ok: false, text: async () => 'boom', statusText: 'Bad' });
    const el = render(true);
    await press(cancelBtn(el));
    expect(el.querySelector('[role="status"]')?.textContent).toContain('still running. boom');
    expect(cancelBtn(el)!.disabled).toBe(false);
  });

  it('ignores a second press while the first request is in flight', async () => {
    let resolve!: (v: unknown) => void;
    authFetch.mockReturnValue(new Promise(r => { resolve = r; }));
    const el = render(true);
    await press(finishBtn(el));
    await press(cancelBtn(el));
    expect(authFetch).toHaveBeenCalledTimes(1);
    await act(async () => resolve({ ok: true, text: async () => '', statusText: '' }));
  });
});
