// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CockpitStage, type StageSeat } from './CockpitStage';

// SpeakerTile is rendered for real. Only the LiveKit room it reads is stood in
// for: the viewer is 'id-a', everyone else is absent from the room.
vi.mock('@livekit/components-react', () => ({
  useRemoteParticipants: () => [],
  useLocalParticipant: () => ({
    localParticipant: {
      identity: 'id-a',
      isMicrophoneEnabled: true,
      isCameraEnabled: true,
      setMicrophoneEnabled: async () => {},
      setCameraEnabled: async () => {},
    },
  }),
  useTracks: () => [],
  useRoomContext: () => null,
  VideoTrack: () => null,
}));

const SEATS: StageSeat[] = [
  { id: 'a', role: 'affirmative', livekitIdentity: 'id-a', displayName: 'Aff Name' },
  { id: 'm', role: 'moderator', livekitIdentity: 'id-m', displayName: 'Mod Name' },
  { id: 'n', role: 'negative', livekitIdentity: 'id-n', displayName: 'Neg Name' },
];

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function render(
  seats: StageSeat[] = SEATS,
  over: {
    live?: boolean;
    floorRole?: 'affirmative' | 'negative' | 'both' | null;
    mySeatId?: string | null;
  } = {},
) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <CockpitStage
        seats={seats}
        mySeatId={over.mySeatId === undefined ? 'a' : over.mySeatId}
        floorRole={over.floorRole ?? 'affirmative'}
        live={over.live ?? true}
      />,
    ),
  );
  return container;
}

const tile = (el: HTMLElement, id: string) => el.querySelector(`[data-seat-id="${id}"]`);
const stageBox = (el: HTMLElement) => el.querySelector('[data-stage-box]') as HTMLElement;
const picker = (el: HTMLElement) => el.querySelector('[data-stage-picker]') as HTMLButtonElement;
/** A control in the open popover, found by the full sentence it carries. */
const option = (name: RegExp) =>
  Array.from(document.querySelectorAll('[data-stage-menu] button')).find(b =>
    name.test(b.getAttribute('aria-label') ?? ''),
  ) as HTMLButtonElement;
const chip = (el: HTMLElement, id: string) => el.querySelector(`[data-restore-seat="${id}"]`) as HTMLButtonElement | null;
const hideControl = (el: HTMLElement, id: string) =>
  tile(el, id)?.querySelector('[data-hide-seat]') as HTMLButtonElement | null;
const click = (b: HTMLElement) => act(() => b.dispatchEvent(new MouseEvent('click', { bubbles: true })));

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('CockpitStage', () => {
  // Role order is the whole order only while nothing is featured, so this is
  // read before kickoff. Once a debate is live the featured seat comes first.
  it('renders one SpeakerTile per seat, in role order, with no chips while nothing is hidden', () => {
    const el = render(SEATS, { live: false, floorRole: null });
    expect(Array.from(el.querySelectorAll('[data-seat-id]')).map(t => t.getAttribute('data-seat-id'))).toEqual(['a', 'm', 'n']);
    // SpeakerTile's own markup, not a stand-in: the name label and the "Waiting..." placeholder.
    expect(el.textContent).toContain('Mod Name');
    expect(el.textContent).toContain('Waiting...');
    expect(el.querySelectorAll('[data-restore-seat]')).toHaveLength(0);
  });

  it('moves a seat to a chip when its hide control is clicked, and back when the chip is', () => {
    const el = render();
    click(hideControl(el, 'm')!);
    expect(tile(el, 'm')).toBeNull();
    expect(chip(el, 'm')?.textContent).toContain('Mod Name');
    expect(tile(el, 'n')).not.toBeNull();

    click(chip(el, 'm')!);
    expect(tile(el, 'm')).not.toBeNull();
    expect(chip(el, 'm')).toBeNull();
  });

  it("renders no hide control on the viewer's own tile, but one on every other", () => {
    const el = render();
    expect(tile(el, 'a')).not.toBeNull();
    expect(hideControl(el, 'a')).toBeNull();
    expect(hideControl(el, 'm')).not.toBeNull();
    expect(hideControl(el, 'n')).not.toBeNull();
  });

  /** Review Focus 1: a seat row exists before anyone claims it. */
  it('still renders a tile for a seat nobody has claimed', () => {
    const el = render([SEATS[0], SEATS[1], { id: 'n', role: 'negative', livekitIdentity: null, displayName: '' }]);
    expect(tile(el, 'n')).not.toBeNull();
    expect(tile(el, 'n')?.textContent).toContain('Negative');
  });

  it('keeps a hidden feed hidden when the floor changes hands', () => {
    const el = render(SEATS, { live: true });
    click(hideControl(el, 'm')!);
    act(() =>
      root!.render(<CockpitStage seats={SEATS} mySeatId="a" floorRole="negative" live />),
    );
    expect(tile(el, 'm')).toBeNull();
    expect(chip(el, 'm')).not.toBeNull();
  });

  it('exposes the visible count and the featured seat for the shell', () => {
    const el = render(SEATS, { live: true, floorRole: 'negative' });
    const stage = el.querySelector('[data-stage]')!;
    expect(stage.getAttribute('data-visible-count')).toBe('3');
    expect(stage.getAttribute('data-featured-seat')).toBe('n');
    expect(tile(el, 'n')?.getAttribute('data-featured')).toBe('true');
    click(hideControl(el, 'm')!);
    expect(stage.getAttribute('data-visible-count')).toBe('2');
  });

  it('features the other debater, not the viewer, while the viewer speaks', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    expect(el.querySelector('[data-stage]')!.getAttribute('data-featured-seat')).toBe('n');
  });

  it('features nobody before the debate is live', () => {
    const el = render(SEATS, { live: false, floorRole: null });
    expect(el.querySelector('[data-stage]')!.getAttribute('data-featured-seat')).toBeNull();
  });

  /**
   * 🔴 A container query cannot style its own container, and the threshold has
   * to be read off the box the tiles actually divide. The chips row is an
   * `auto` track in the same grid, so a row of chips would be enough to send
   * the query the wrong way near 16:9 if it sat inside.
   */
  it('carries the size container around the tiles and not around the chips', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    click(hideControl(el, 'm')!);
    expect(stageBox(el).className).toContain('[container-type:size]');
    expect(stageBox(el).querySelector('[data-restore-seat]')).toBeNull();
    expect(stageBox(el).querySelector('[data-stage-rows]')).not.toBeNull();
    expect(el.querySelector('[data-restore-seat]')).not.toBeNull();
  });

  /**
   * One DOM, two rule sets. The arrangements differ by which CSS wins, so a
   * re-flow re-styles rather than re-mounts and no video track is torn down
   * when a panel opens.
   */
  it('is one shape: a featured tile and one container for the rest', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    const rows = el.querySelector('[data-stage-rows]')!;
    expect(rows.className).toContain('stage-featured-after');
    expect(rows.children).toHaveLength(2);
    expect(el.querySelector('[data-stage-rest]')!.className).toContain('stage-featured-rest');
  });

  it('uses the equal container when nothing is featured', () => {
    const el = render(SEATS, { live: false, floorRole: null });
    expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
    expect(el.querySelector('[data-stage-rest]')).toBeNull();
  });

  /** Review Focus 3: one tile left, so there is no rest row to render. */
  it('renders no rest container when the featured tile is the only one showing', () => {
    const el = render([SEATS[0], SEATS[2]], {
      live: true,
      floorRole: 'affirmative',
      mySeatId: null,
    });
    click(hideControl(el, 'a')!);
    expect(el.querySelector('[data-stage-rest]')).toBeNull();
    expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
  });

  /**
   * 🔴 `m-auto` had to go: an auto margin on a grid item disables stretch, and
   * `width: auto` is what lets the transferred max-height shrink the box
   * rather than flatten it. Measured — `place-items: center` and a centring
   * flex column both collapsed the tile or forced it to 3:1
   * (`scripts/measure/tile-fit.html`).
   */
  it('opens a popover from a Layout button on the stage', () => {
    const el = render();
    expect(document.querySelector('[data-stage-menu]')).toBeNull();
    click(picker(el));
    expect(document.querySelector('[data-stage-menu]')).not.toBeNull();
  });

  it('puts the small tiles before the featured one when asked', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    click(picker(el));
    click(option(/before/i));
    const rows = el.querySelector('[data-stage-rows]')!;
    expect(rows.className).toContain('stage-featured-before');
    // The rest comes first in the DOM as well as in the grid.
    expect(rows.firstElementChild!.hasAttribute('data-stage-rest')).toBe(true);
  });

  it('flattens the stage when equal tiles are chosen, and reports nothing featured', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    click(picker(el));
    click(option(/same size/i));
    expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
    expect(el.querySelector('[data-stage]')!.getAttribute('data-featured-seat')).toBeNull();
  });

  it('hides and restores a feed from the picker', () => {
    const el = render();
    click(picker(el));
    click(option(/Mod Name/));
    expect(tile(el, 'm')).toBeNull();
    click(option(/Mod Name/));
    expect(tile(el, 'm')).not.toBeNull();
  });

  /** Review Focus 5. The viewer's own tile carries the only mic control there is. */
  it("keeps the arrangement across a hide and a restore, and cannot switch off the viewer's own feed", () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    click(picker(el));
    click(option(/before/i));
    click(option(/Mod Name/));
    click(option(/Mod Name/));
    expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-featured-before');
    expect(option(/Aff Name/).disabled).toBe(true);
    click(option(/Aff Name/));
    expect(tile(el, 'a')).not.toBeNull();
  });

  /** #221's precedent: a viewer's choice is not a per-segment opinion. */
  it('keeps the arrangement when the floor changes hands', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    click(picker(el));
    click(option(/same size/i));
    act(() =>
      root!.render(<CockpitStage seats={SEATS} mySeatId="a" floorRole="negative" live />),
    );
    expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-equal');
  });

  it('centres each tile in its cell without an auto margin', () => {
    const el = render();
    const cell = tile(el, 'a') as HTMLElement;
    const box = cell.firstElementChild as HTMLElement;
    expect(cell.className).toContain('grid');
    expect(box.className).toContain('self-center');
    expect(box.className).not.toContain('m-auto');
  });
});
