// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MicIcon } from './MicIcon';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function render(live: boolean) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<MicIcon live={live} />));
  return container;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('MicIcon', () => {
  /**
   * The slash is the whole difference between the two states. Shared by the
   * control on your own tile and the badge on everyone else's, so one fact
   * reads the same way across the grid.
   */
  it('draws a slash when the microphone is off', () => {
    const off = render(false).querySelectorAll('path').length;
    act(() => root!.unmount());
    container!.remove();
    const on = render(true).querySelectorAll('path').length;
    expect(off).toBe(on + 1);
  });

  it('reports its state to anything that needs to read it', () => {
    expect(render(true).querySelector('[data-mic-live="true"]')).not.toBeNull();
    act(() => root!.unmount());
    container!.remove();
    expect(render(false).querySelector('[data-mic-live="false"]')).not.toBeNull();
  });

  /** It never carries meaning alone — every caller supplies an accessible name. */
  it('is hidden from assistive technology', () => {
    expect(render(true).querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
});
