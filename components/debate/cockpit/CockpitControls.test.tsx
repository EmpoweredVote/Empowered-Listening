// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const authFetch = vi.fn();
vi.mock('@/lib/auth/client-session', () => ({
  authFetch: (...args: unknown[]) => authFetch(...args),
}));

import { CockpitControls } from './CockpitControls';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function render(props: {
  segmentId: string | null;
  canEnd: boolean;
  viewerRole?: 'affirmative' | 'negative' | 'moderator';
}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <CockpitControls debateId="d1" viewerRole="affirmative" {...props} />,
    ),
  );
  return container;
}

function endButton(el: HTMLElement) {
  return el.querySelector<HTMLButtonElement>('button[data-control="end-segment"]');
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => authFetch.mockReset());

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('CockpitControls', () => {
  /** Absent, not disabled: on a completed debate nothing should look endable. */
  it('renders no End control at all when canEnd is false', () => {
    const el = render({ segmentId: 's1', canEnd: false });
    expect(endButton(el)).toBeNull();
    expect(el.textContent).not.toContain("I'm finished");
  });

  it('POSTs { action: "end" } to the segment route when the control is pressed', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ segmentId: 's1', canEnd: true });
    const btn = endButton(el)!;
    expect(btn.textContent).toContain("I'm finished");

    await act(async () => btn.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    const [path, init] = authFetch.mock.calls[0];
    expect(path).toBe('/api/debates/d1/segments/s1');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ action: 'end' });
  });

  it("surfaces the server's error text on a non-OK response", async () => {
    authFetch.mockResolvedValue({
      ok: false,
      statusText: 'Forbidden',
      json: async () => ({ error: 'Only the speaker may end this segment' }),
    });
    const el = render({ segmentId: 's1', canEnd: true });

    await act(async () => endButton(el)!.click());
    await flush();

    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Only the speaker may end this segment');
  });

  /**
   * `canEndSegment` is true for the moderator on any active segment, so the
   * moderator sees this control on somebody else's speech. It must not say
   * "I'm finished" about a speech they are not giving.
   */
  it('speaks in the viewer\'s own voice', () => {
    const mine = render({ segmentId: 's1', canEnd: true, viewerRole: 'negative' });
    expect(endButton(mine)!.textContent).toContain("I'm finished");

    act(() => root!.unmount());
    container!.remove();

    const theirs = render({ segmentId: 's1', canEnd: true, viewerRole: 'moderator' });
    expect(endButton(theirs)!.textContent).toContain('End segment');
    expect(theirs.textContent).not.toContain("I'm finished");
  });

  /**
   * The window between the 200 and the Realtime update that unmounts this
   * control. Re-arming the button there meant a second press hit a segment
   * that was already `completed` and came back 403 "Not authorized to end this
   * segment", next to a segment that had ended perfectly. The runbook asks the
   * tester to press it twice.
   */
  it('stays spent after a successful press, until the control goes away', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ segmentId: 's1', canEnd: true });

    await act(async () => endButton(el)!.click());
    await flush();

    const btn = endButton(el)!;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('Finishing…');

    // A second, slower press reaches nothing.
    await act(async () => btn.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  /**
   * 🔴 The regression the "stays spent" rule above walked into.
   *
   * This component never unmounts. `DebateRoom` passes it as the shell's
   * `controls` prop and the footer renders it unconditionally — only the
   * `<button>` inside is conditional — so React reconciles the same instance
   * at the same position for the whole page, carrying `busy` and `busyRef`
   * with it. "Let the unmount clear it" meant a speaker who ended AC with
   * "I'm finished" then carried a dead button reading "Finishing…" through
   * CX, 1AR, CX and 2AR, beside segments that were running.
   *
   * The press is spent for *its own segment*, which is all that was ever
   * wanted. A new segment is a new press.
   */
  it('comes back for the next segment, having been spent on the last', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ segmentId: 's1', canEnd: true });

    await act(async () => endButton(el)!.click());
    await flush();
    expect(endButton(el)!.disabled).toBe(true);

    // The segment ends and nothing is running yet: the control goes away, but
    // the component stays mounted in the footer.
    act(() =>
      root!.render(
        <CockpitControls debateId="d1" viewerRole="affirmative" segmentId={null} canEnd={false} />,
      ),
    );
    expect(endButton(el)).toBeNull();

    // The moderator starts the next one.
    act(() =>
      root!.render(
        <CockpitControls debateId="d1" viewerRole="affirmative" segmentId="s2" canEnd />,
      ),
    );
    const next = endButton(el)!;
    expect(next.disabled).toBe(false);
    expect(next.textContent).toContain("I'm finished");

    // And it actually presses — `busyRef` has to have been cleared too, or the
    // handler returns before it reaches the route and nothing looks wrong.
    await act(async () => next.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[1][0]).toBe('/api/debates/d1/segments/s2');
  });

  /** Same root cause: a failed press left its red text in the footer forever. */
  it('drops a failed press\'s message when the segment moves on', async () => {
    authFetch.mockResolvedValue({
      ok: false,
      statusText: 'Forbidden',
      json: async () => ({ error: 'Not authorized to end this segment' }),
    });
    const el = render({ segmentId: 's1', canEnd: true });

    await act(async () => endButton(el)!.click());
    await flush();
    expect(el.querySelector('[role="alert"]')).not.toBeNull();

    act(() =>
      root!.render(
        <CockpitControls debateId="d1" viewerRole="affirmative" segmentId="s2" canEnd />,
      ),
    );
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  /** A press that failed has to come back: the segment is still running. */
  it('re-arms itself when the press failed', async () => {
    authFetch.mockResolvedValue({
      ok: false,
      statusText: 'Service Unavailable',
      json: async () => ({}),
    });
    const el = render({ segmentId: 's1', canEnd: true });

    await act(async () => endButton(el)!.click());
    await flush();

    const btn = endButton(el)!;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain("I'm finished");

    await act(async () => btn.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('refuses a second press while the first is in flight', async () => {
    let resolve!: (v: unknown) => void;
    authFetch.mockReturnValue(new Promise(r => (resolve = r)));
    const el = render({ segmentId: 's1', canEnd: true });

    await act(async () => {
      endButton(el)!.click();
      endButton(el)!.click();
    });
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => resolve({ ok: true }));
  });
});
