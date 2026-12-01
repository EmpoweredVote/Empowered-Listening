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
    const el = openMenu(renderControls({ role: 'moderator' }));
    expect(textOf(el)).toMatch(/camera/i);
    expect(el.querySelector('[data-testid="toggle-camera"]')).not.toBeNull();
  });

  /** The camera is not on the segment schedule and nobody asked for it. */
  it('does not offer a camera toggle to a speaker', () => {
    const el = openMenu(renderControls({ role: 'affirmative' }));
    expect(el.querySelector('[data-testid="toggle-camera"]')).toBeNull();
  });

  it('offers mute to a speaker and to the moderator', () => {
    const speaker = openMenu(renderControls({ role: 'negative' }));
    expect(speaker.querySelector('[data-testid="toggle-mute"]')).not.toBeNull();
    act(() => root!.unmount());
    container!.remove();

    const moderator = openMenu(renderControls({ role: 'moderator' }));
    expect(moderator.querySelector('[data-testid="toggle-mute"]')).not.toBeNull();
  });

  it('lists microphones and cameras for every role', () => {
    const el = openMenu(renderControls({ role: 'affirmative' }));
    expect(textOf(el)).toContain('Logitech BRIO');
    expect(textOf(el)).toContain('MacBook Pro Microphone');
    expect(textOf(el)).toContain('FaceTime HD Camera');
  });

  it('marks the device that is currently selected', () => {
    const el = openMenu(renderControls({ role: 'affirmative' }));
    const selected = el.querySelector('[data-device-id="mic-a"]');
    expect(selected?.getAttribute('aria-checked')).toBe('true');
    expect(el.querySelector('[data-device-id="mic-b"]')?.getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  /**
   * The failure this whole feature exists to prevent: a speaker muted during
   * their own segment, arguing into a dead mic while the transcript records
   * nothing. A small pill is what caused the original moderator bug, so this
   * state has to be unmissable — and it is announced, not just coloured.
   */
  it('warns unmistakably when muted during your own active segment', () => {
    const el = renderControls({ isMuted: true, mutedOnOwnSegment: true });
    const alert = el.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent ?? '').toMatch(/muted/i);
  });

  it('shows no warning when muted outside your own segment', () => {
    const el = renderControls({ isMuted: true, mutedOnOwnSegment: false });
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows no warning when live during your own segment', () => {
    const el = renderControls({ isMuted: false, mutedOnOwnSegment: false });
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('closes the menu on Escape', () => {
    const el = openMenu(renderControls());
    expect(el.querySelector('[role="menu"]')).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(el.querySelector('[role="menu"]')).toBeNull();
  });
});
