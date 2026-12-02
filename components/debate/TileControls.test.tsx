// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TileControls } from './TileControls';

/**
 * TileControls reads device lists through useDevicePreference, which needs a
 * LiveKit room context. The lists themselves are built and tested in
 * lib/debate/device-preference.test.ts; here they are stubbed so these tests
 * are about which controls each role gets.
 */
let switchError: string | null = null;

vi.mock('@/hooks/useDevicePreference', () => ({
  SYSTEM_DEFAULT: '__system_default__',
  useDevicePreference: () => ({
    switchError,
    microphones: [
      { deviceId: 'mic-a', label: 'Logitech BRIO' },
      { deviceId: 'mic-b', label: 'MacBook Pro Microphone' },
    ],
    cameras: [{ deviceId: 'cam-a', label: 'FaceTime HD Camera' }],
    selectedAudioId: 'mic-a',
    selectedVideoId: null,
    selectMicrophone: vi.fn(),
    selectCamera: vi.fn(),
  }),
}));

let container: HTMLDivElement | null = null;
let root: Root | null = null;

type Props = Parameters<typeof TileControls>[0];

function renderControls(over: Partial<Props> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <TileControls
        role="affirmative"
        isMuted={false}
        selfMuted={false}
        onToggleMute={() => {}}
        cameraOn
        onToggleCamera={() => {}}
        mutedOnOwnSegment={false}
        {...over}
      />,
    );
  });
  return container;
}

function click(el: Element | null | undefined) {
  act(() => {
    el?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

/** The mute button is the primary control; the caret beside it opens devices. */
function muteButton(el: HTMLElement) {
  return el.querySelector('[data-testid="toggle-mute"]');
}

function openMenu(el: HTMLElement) {
  click(el.querySelector('[data-testid="open-devices"]'));
  return el;
}

function textOf(el: HTMLElement): string {
  return el.textContent ?? '';
}

beforeEach(() => {
  container = null;
  root = null;
  switchError = null;
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('TileControls', () => {
  /**
   * 🔴 The whole point of replacing the status pill. A control labelled
   * "Unmute" that opens a menu instead of unmuting is the same failure as a
   * control that reads as a label: the moderator pressed it, got a list of
   * cameras, and still had no microphone.
   */
  it('mutes on a single click, without opening anything', () => {
    const onToggleMute = vi.fn();
    const el = renderControls({ role: 'moderator', onToggleMute });
    click(muteButton(el));
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it('opens the device menu from the caret, and does not touch the mic doing it', () => {
    const onToggleMute = vi.fn();
    const el = renderControls({ role: 'moderator', onToggleMute });
    openMenu(el);
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    expect(onToggleMute).not.toHaveBeenCalled();
  });

  it('offers a camera toggle to the moderator', () => {
    openMenu(renderControls({ role: 'moderator' }));
    expect(textOf(document.body)).toMatch(/camera/i);
    expect(document.body.querySelector('[data-testid="toggle-camera"]')).not.toBeNull();
  });

  /**
   * 🔴 This used to assert the opposite, on the reasoning that the camera is
   * not on the segment schedule so only the moderator needs a toggle. That
   * reasoning was about the debate. It is not about the room someone is
   * sitting in: a speaker whose child wanders in behind them needs the camera
   * off in one press, and it is not the moderator's to turn off for them.
   * Reported live on 2026-12-02.
   */
  it('offers a camera toggle to a speaker too', () => {
    openMenu(renderControls({ role: 'affirmative' }));
    expect(document.body.querySelector('[data-testid="toggle-camera"]')).not.toBeNull();
  });

  it('offers a camera toggle to the negative as well', () => {
    openMenu(renderControls({ role: 'negative' }));
    expect(document.body.querySelector('[data-testid="toggle-camera"]')).not.toBeNull();
  });

  it('gives every role a mute button', () => {
    expect(muteButton(renderControls({ role: 'negative' }))).not.toBeNull();
    act(() => root!.unmount());
    container!.remove();
    expect(muteButton(renderControls({ role: 'moderator' }))).not.toBeNull();
  });

  it('lists microphones and cameras for every role', () => {
    openMenu(renderControls({ role: 'affirmative' }));
    expect(textOf(document.body)).toContain('Logitech BRIO');
    expect(textOf(document.body)).toContain('MacBook Pro Microphone');
    expect(textOf(document.body)).toContain('FaceTime HD Camera');
  });

  it('marks the device that is currently selected', () => {
    openMenu(renderControls({ role: 'affirmative' }));
    const selected = document.body.querySelector('[data-device-id="mic-a"]');
    expect(selected?.getAttribute('aria-checked')).toBe('true');
    expect(
      document.body.querySelector('[data-device-id="mic-b"]')?.getAttribute('aria-checked'),
    ).toBe('false');
  });

  /**
   * The failure this whole feature exists to prevent: a speaker muted during
   * their own segment, arguing into a dead mic while the transcript records
   * nothing. A small pill is what caused the original moderator bug, so this
   * state has to be unmissable — and it is announced, not just coloured.
   */
  it('warns unmistakably when muted during your own active segment', () => {
    renderControls({ isMuted: true, mutedOnOwnSegment: true });
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent ?? '').toMatch(/muted|hear you/i);
  });

  it('shows no warning when muted outside your own segment', () => {
    renderControls({ isMuted: true, mutedOnOwnSegment: false });
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows no warning when live during your own segment', () => {
    renderControls({ isMuted: false, mutedOnOwnSegment: false });
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });

  /**
   * Review finding C1. The menu is rendered inside the tile, which is
   * `aspect-video overflow-hidden` — about 198px tall at the real grid width,
   * against a menu of roughly 218px that grows upward from the bottom edge.
   * The clipped part is the top, which is where the device lists start.
   */
  it('renders the menu outside the tile, so an overflow-hidden tile cannot clip it', () => {
    const el = openMenu(renderControls({ role: 'moderator' }));
    expect(el.querySelector('[role="menu"]')).toBeNull();
    const menu = document.body.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(el.contains(menu)).toBe(false);
    expect(menu?.textContent ?? '').toMatch(/microphone/i);
  });

  it('renders the silent-segment warning outside the tile too', () => {
    const el = renderControls({ isMuted: true, mutedOnOwnSegment: true });
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(el.contains(alert)).toBe(false);
  });

  /**
   * 🔴 Reported live on 2026-12-01: the moderator's menu showed the camera
   * list and nothing else — no mute, no camera toggle, no microphones. The
   * menu was pinned bottom-to-trigger-top and grew off the top of the window,
   * and `max-h-[70vh]` never engaged because the content was shorter than
   * that. The placement is chosen in lib/debate/overlay-placement.ts; what
   * this pins is that the menu is told a height at all, so it scrolls inside
   * the window instead of leaving it.
   */
  it('gives the menu an explicit maximum height', () => {
    openMenu(renderControls({ role: 'moderator' }));
    const menu = document.body.querySelector('[role="menu"]') as HTMLElement | null;
    expect(menu?.style.maxHeight ?? '').toMatch(/^\d+px$/);
  });

  /**
   * The label reports intent (did you mute yourself?) while the colour
   * reports reality. Conflating them offered "Unmute" to a speaker during
   * their opponent's segment — a button that cannot do anything, because the
   * schedule owns the mic then.
   */
  it('offers "Mute" when the mic is off for reasons other than self-mute', () => {
    const el = renderControls({ role: 'affirmative', isMuted: true, selfMuted: false });
    expect(muteButton(el)?.textContent).toMatch(/^mute/i);
  });

  it('offers "Unmute" once you have muted yourself', () => {
    const el = renderControls({ role: 'affirmative', isMuted: true, selfMuted: true });
    expect(muteButton(el)?.textContent).toMatch(/^unmute/i);
  });

  /**
   * 🔴 Reported live on 2026-12-01: a speaker picked another camera, the
   * picture flashed, and nothing changed. The refusal was correct — the
   * browser handed back a different camera than the one asked for, almost
   * certainly because the video-call app already held it — and we correctly
   * did not save it. We just never said so, so it read as a dead button.
   */
  it('shows why a refused switch did not take', () => {
    switchError = "Couldn't switch to that camera. It may be in use by another app.";
    openMenu(renderControls({ role: 'moderator' }));
    const status = document.body.querySelector('[data-testid="device-error"]');
    expect(status?.textContent ?? '').toMatch(/in use by another app/i);
  });

  it('says nothing when the last switch was fine', () => {
    openMenu(renderControls({ role: 'moderator' }));
    expect(document.body.querySelector('[data-testid="device-error"]')).toBeNull();
  });

  /**
   * 🔴 Reported 2026-12-02: the control read "Mute" on green and "Unmute" on
   * grey — the word described the action, the colour described the state, and
   * the reader had to reconcile the two mid-debate. The icon now says what the
   * colour says.
   */
  it('draws the microphone differently when it is off', () => {
    const live = renderControls({ isMuted: false });
    const liveStrokes = live.querySelectorAll('svg path').length;
    act(() => root!.unmount());
    container!.remove();

    const muted = renderControls({ isMuted: true });
    const mutedStrokes = muted.querySelectorAll('svg path').length;
    expect(mutedStrokes).toBeGreaterThan(liveStrokes);
  });

  /** Colour alone is not a signal, so the state is in the name too. */
  it('says whether the microphone is on or off in its accessible name', () => {
    const el = renderControls({ isMuted: true, selfMuted: true });
    expect(muteButton(el)?.getAttribute('aria-label') ?? '').toMatch(/microphone is off/i);
    act(() => root!.unmount());
    container!.remove();

    const live = renderControls({ isMuted: false });
    expect(muteButton(live)?.getAttribute('aria-label') ?? '').toMatch(/microphone is on/i);
  });

  it('closes the menu on Escape', () => {
    openMenu(renderControls());
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });
});
