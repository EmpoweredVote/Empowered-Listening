// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const authFetch = vi.fn();
vi.mock('@/lib/auth/client-session', () => ({
  authFetch: (...args: unknown[]) => authFetch(...args),
}));

import { PrepControls, type PrepControlsProps } from './PrepControls';
import type { BonusPool } from '@/lib/debate/bonus-pools';
import type { DebateSpeakerRow } from '@/store/debateStore';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const AFF: DebateSpeakerRow = {
  id: 'spk-aff',
  debate_id: 'deb-1',
  user_id: 'user-aff',
  role: 'affirmative',
  display_name: 'Ada',
  bonus_time_seconds: 60,
  prep_time_seconds: 240,
  livekit_identity: 'aff',
};

const NEG: DebateSpeakerRow = {
  ...AFF,
  id: 'spk-neg',
  user_id: 'user-neg',
  role: 'negative',
  display_name: 'Grace',
  livekit_identity: 'neg',
};

const POOLS: BonusPool[] = [
  {
    speakerId: AFF.id,
    role: 'affirmative',
    displayName: AFF.display_name,
    poolSeconds: 60,
    remainingSeconds: 60,
    draining: false,
  },
  {
    speakerId: NEG.id,
    role: 'negative',
    displayName: NEG.display_name,
    poolSeconds: 60,
    remainingSeconds: 60,
    draining: false,
  },
];

/**
 * 🔴 **The affirmative holds the floor and the negative is the one prepping.**
 *
 * That is the normal case, not a contrived one: `start_prep_time` writes the
 * caller's chosen `p_speaker_id`, and the moderator offers a prep button per
 * debater whatever segment is running, so the prep owner and the segment's
 * `speaker_id` are usually different seats. A fixture where the two are equal
 * cannot detect the confusion `prep_speaker_id` exists to end.
 */
function props(over: Partial<PrepControlsProps> = {}): PrepControlsProps {
  return {
    debateId: 'deb-1',
    pools: POOLS,
    speakers: [AFF, NEG],
    prepRunning: false,
    prepSpeakerId: null,
    segmentActive: true,
    isModerator: true,
    ...over,
  };
}

function render(over: Partial<PrepControlsProps> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<PrepControls {...props(over)} />));
  return container;
}

function buttons(el: HTMLElement) {
  return Array.from(el.querySelectorAll<HTMLButtonElement>('button[data-prep-button]'));
}

function buttonFor(el: HTMLElement, speakerId: string) {
  return el.querySelector<HTMLButtonElement>(`button[data-prep-button="${speakerId}"]`);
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

describe('PrepControls', () => {
  it('shows a start button per debater for the moderator', () => {
    const el = render();
    const btns = buttons(el);
    expect(btns).toHaveLength(2);
    expect(btns.map(b => b.getAttribute('data-prep-action'))).toEqual(['start', 'start']);
    // The pool each press would spend, beside the pool it belongs to.
    expect(btns[0].textContent).toContain('4:00');
    expect(btns[0].getAttribute('aria-label')).toBe('Start prep for Ada');
    expect(btns[1].getAttribute('aria-label')).toBe('Start prep for Grace');
    expect(btns.every(b => !b.disabled)).toBe(true);
  });

  /**
   * Observation is open; participation is gated. A debater and an observer
   * must see that prep is running and whose it is, and must never be handed
   * the control that starts or ends it.
   */
  it('shows the running prep to a non-moderator without a button', () => {
    const el = render({
      isModerator: false,
      segmentActive: false,
      prepRunning: true,
      prepSpeakerId: NEG.id,
    });
    expect(buttons(el)).toHaveLength(0);
    const state = el.querySelector('[data-prep-state]');
    expect(state).not.toBeNull();
    expect(state!.textContent).toContain('Grace');
    // The seat it is attached to is the one prepping, not the one speaking.
    expect(state!.closest('[data-prep-seat]')?.getAttribute('data-prep-seat')).toBe('negative');
  });

  it('offers end only on the speaker the segment says is prepping', () => {
    const el = render({ segmentActive: false, prepRunning: true, prepSpeakerId: NEG.id });
    const neg = buttonFor(el, NEG.id)!;
    const aff = buttonFor(el, AFF.id)!;
    expect(neg.getAttribute('data-prep-action')).toBe('end');
    expect(neg.disabled).toBe(false);
    expect(neg.getAttribute('aria-label')).toBe('End prep for Grace');
    // The other seat is not a second way to end it, and a second prep cannot
    // be started on top of the one running.
    expect(aff.getAttribute('data-prep-action')).toBe('start');
    expect(aff.disabled).toBe(true);
  });

  /**
   * 🔴 **The reader rule.** Prep is running when the segment is `paused` with
   * a `prep_time_end_time`; `prep_speaker_id` names *which seat*, never
   * *that* prep is running. The column is not self-clearing —
   * `listening.start_segment`, `repeat_segment` and `end_segment` all take a
   * segment out of prep and leave the owner behind — so a running segment can
   * carry a stale owner, and keying on `prep_speaker_id !== null` would put an
   * "End prep" button and a phantom prep notice on a segment running normally.
   */
  it('reads a stale prep owner on a running segment as no prep at all', () => {
    const el = render({ segmentActive: true, prepRunning: false, prepSpeakerId: NEG.id });
    expect(buttons(el).map(b => b.getAttribute('data-prep-action'))).toEqual(['start', 'start']);
    expect(buttons(el).every(b => !b.disabled)).toBe(true);
    expect(el.querySelector('[data-prep-state]')).toBeNull();
  });

  /**
   * A prep that was already running when the migration landed has no recorded
   * owner. It is still prep: say so without naming a seat, keep both starts
   * shut, and still let the moderator end it — `end_prep_time` coalesces to
   * the caller's id, which is exactly what it did before the column existed.
   */
  it('shows a prep with no recorded owner without naming a seat', () => {
    const el = render({ segmentActive: false, prepRunning: true, prepSpeakerId: null });
    const state = el.querySelector('[data-prep-state]');
    expect(state).not.toBeNull();
    expect(state!.textContent).not.toContain('Ada');
    expect(state!.textContent).not.toContain('Grace');
    expect(buttons(el).map(b => b.getAttribute('data-prep-action'))).toEqual(['end', 'end']);
    // Pressable is the whole point: nothing ends prep server-side, so an end
    // that renders but cannot be pressed strands the debate in prep.
    expect(buttons(el).every(b => !b.disabled)).toBe(true);
  });

  /**
   * 🔴 Owner-less is "no button here can claim it", not "the column is null".
   * `start_prep_time` writes whatever `p_speaker_id` the moderator sends, so a
   * running prep can name a seat that is not a debater — the moderator's own,
   * say. Matched on `null` alone, that prep fell into neither branch: no
   * notice, both buttons start-and-disabled, and the header's prep clock
   * counting down with no control anywhere that could stop it.
   */
  it('treats a prep owned by neither debater as an owner-less prep', () => {
    const el = render({
      segmentActive: false,
      prepRunning: true,
      prepSpeakerId: 'spk-moderator',
    });
    expect(el.querySelector('[data-prep-state="unattributed"]')).not.toBeNull();
    expect(el.querySelector('[data-prep-state="owned"]')).toBeNull();
    expect(buttons(el).map(b => b.getAttribute('data-prep-action'))).toEqual(['end', 'end']);
    expect(buttons(el).every(b => !b.disabled)).toBe(true);
  });

  /**
   * 🔴 Reserved, not collapsed. Prep is only startable while a segment is
   * `active`, so a rule that removed the buttons instead of disabling them
   * would add and remove them at every segment boundary and reflow the header
   * under the rail — the thing `SegmentRail` reserves blank height to prevent.
   */
  it('reserves its height when no segment is active', () => {
    const el = render({ segmentActive: false });
    const row = el.querySelector<HTMLElement>('[data-prep-controls]')!;
    expect(row).not.toBeNull();
    expect(row.className).toContain('h-7');
    const btns = buttons(el);
    expect(btns).toHaveLength(2);
    expect(btns.every(b => b.disabled)).toBe(true);
  });

  it('posts the start to the prep route for the seat it sits beside', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render();

    await act(async () => buttonFor(el, NEG.id)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    const [path, init] = authFetch.mock.calls[0];
    expect(path).toBe('/api/debates/deb-1/prep');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ action: 'start', speakerId: NEG.id });
  });

  it('posts the end for the seat the segment says is prepping', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ segmentActive: false, prepRunning: true, prepSpeakerId: NEG.id });

    await act(async () => buttonFor(el, NEG.id)!.click());
    await flush();

    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({
      action: 'end',
      speakerId: NEG.id,
    });
  });

  /**
   * One guard across both buttons, set synchronously — the same one the prep
   * buttons in the moderator panel this replaces carried. `disabled` alone leaves the
   * window open until React re-renders, and two starts that both land is two
   * prep sessions charged against one segment.
   */
  it('refuses a second press while one is in flight', async () => {
    let settle!: (v: unknown) => void;
    authFetch.mockReturnValue(new Promise(r => (settle = r)));
    const el = render();

    await act(async () => {
      buttonFor(el, AFF.id)!.click();
      buttonFor(el, AFF.id)!.click();
    });
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => settle({ ok: true }));
  });

  it('refuses the other debater while a press is in flight', async () => {
    let settle!: (v: unknown) => void;
    authFetch.mockReturnValue(new Promise(r => (settle = r)));
    const el = render();

    await act(async () => buttonFor(el, AFF.id)!.click());
    expect(buttonFor(el, NEG.id)!.disabled).toBe(true);
    await act(async () => buttonFor(el, NEG.id)!.click());
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => settle({ ok: true }));
  });

  /**
   * The failure goes in the line the row already reserves, not into an
   * `alert()` and not into a new line under the pools: a message that grew
   * the header would move the rail and the clock in the middle of a segment.
   */
  it('reports a failed press in the reserved line and re-arms', async () => {
    authFetch.mockResolvedValueOnce({
      ok: false,
      statusText: 'Conflict',
      json: async () => ({ error: 'No active segment' }),
    });
    const el = render();

    await act(async () => buttonFor(el, AFF.id)!.click());
    await flush();

    expect(el.querySelector('[role="alert"]')?.textContent).toContain('No active segment');
    const again = buttonFor(el, AFF.id)!;
    expect(again.disabled).toBe(false);

    authFetch.mockResolvedValue({ ok: true });
    await act(async () => again.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  /**
   * A press is given back once the server reports the transition, which is
   * what makes "End prep" pressable straight after "Start prep" landed. The
   * server is the only thing that moves this component's state; nothing here
   * holds an optimistic copy of whose prep is running.
   */
  it('comes back once the press has landed', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render();

    await act(async () => buttonFor(el, NEG.id)!.click());
    await flush();

    // Realtime reports the pause; the same control is now the end.
    act(() =>
      root!.render(
        <PrepControls
          {...props({ segmentActive: false, prepRunning: true, prepSpeakerId: NEG.id })}
        />,
      ),
    );
    const end = buttonFor(el, NEG.id)!;
    expect(end.getAttribute('data-prep-action')).toBe('end');
    expect(end.disabled).toBe(false);
  });
});
