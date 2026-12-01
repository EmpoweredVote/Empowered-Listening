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
vi.mock('@/hooks/useDevicePreference', () => ({
  SYSTEM_DEFAULT: '__system_default__',
  useDevicePreference: () => ({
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

/** Open the menu by clicking the trigger. */
function openMenu(el: HTMLElement) {
  const trigger = el.querySelector('button');
  act(() => {
    trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  return el;
}

function textOf(el: HTMLElement): string {
  return el.textContent ?? '';
}

beforeEach(() => {
  container = null;
  root = null;
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('TileControls', () => {
  it('offers a camera toggle to the moderator', () => {
    openMenu(renderControls({ role: 'moderator' }));
    expect(textOf(document.body)).toMatch(/camera/i);
    expect(document.body.querySelector('[data-testid="toggle-camera"]')).not.toBeNull();
  });

  /** The camera is not on the segment schedule and nobody asked for it. */
  it('does not offer a camera toggle to a speaker', () => {
    openMenu(renderControls({ role: 'affirmative' }));
    expect(document.body.querySelector('[data-testid="toggle-camera"]')).toBeNull();
  });

  it('offers mute to a speaker and to the moderator', () => {
    openMenu(renderControls({ role: 'negative' }));
    expect(document.body.querySelector('[data-testid="toggle-mute"]')).not.toBeNull();
    act(() => root!.unmount());
    container!.remove();

    openMenu(renderControls({ role: 'moderator' }));
    expect(document.body.querySelector('[data-testid="toggle-mute"]')).not.toBeNull();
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
   * The clipped part is the top, which is where "Unmute" sits. Replacing a
   * control that read as a label with one whose first item renders outside
   * the clip rect would not fix anything, so the menu goes in a portal.
   */
  it('renders the menu outside the tile, so an overflow-hidden tile cannot clip it', () => {
    const el = openMenu(renderControls({ role: 'moderator' }));
    expect(el.querySelector('[role="menu"]')).toBeNull();
    const menu = document.body.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(el.contains(menu)).toBe(false);
    expect(menu?.textContent ?? '').toMatch(/unmute|mute yourself/i);
  });

  it('renders the silent-segment warning outside the tile too', () => {
    const el = renderControls({ isMuted: true, mutedOnOwnSegment: true });
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(el.contains(alert)).toBe(false);
  });

  /**
   * Review finding I5. Without this there is no way back to the system
   * default once a device has been chosen, and a person whose saved device
   * has vanished sees an unchecked list with no explanation.
   */
  it('offers a system default row in each list', () => {
    const el = openMenu(renderControls());
    const defaults = document.body.querySelectorAll('[data-device-id="__system_default__"]');
    expect(defaults).toHaveLength(2);
  });

  it('checks the system default row when no device is selected', () => {
    const el = openMenu(renderControls());
    // The stub reports selectedVideoId: null.
    const cameraList = document.body.querySelector('[data-device-list="Camera"]');
    const row = cameraList?.querySelector('[data-device-id="__system_default__"]');
    expect(row?.getAttribute('aria-checked')).toBe('true');
    expect(el).toBeTruthy();
  });

  /**
   * The trigger reports reality (is the mic live?) while the menu item
   * reports intent (did you mute yourself?). Conflating them offered
   * "Unmute" to a speaker during their opponent's segment — a menu item that
   * cannot do anything, because the schedule owns the mic then.
   */
  it('offers "Mute yourself" when the mic is off for reasons other than self-mute', () => {
    openMenu(renderControls({ role: 'affirmative', isMuted: true, selfMuted: false }));
    expect(document.body.querySelector('[data-testid="toggle-mute"]')?.textContent).toMatch(
      /mute yourself/i,
    );
  });

  it('offers "Unmute" once you have muted yourself', () => {
    openMenu(renderControls({ role: 'affirmative', isMuted: true, selfMuted: true }));
    expect(document.body.querySelector('[data-testid="toggle-mute"]')?.textContent).toMatch(
      /^unmute/i,
    );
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
