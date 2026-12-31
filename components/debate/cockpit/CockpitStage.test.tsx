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

  // The container that divides tiles carries the rule set, so with nothing
  // featured it is the one holding all of them and the row element passes the
  // box straight through. Keeping that container in every arrangement is what
  // stops a tile being re-parented, and so re-mounted, when the viewer picks
  // one -- see 'keeps every tile mounted' below.
  it('uses the equal container when nothing is featured', () => {
    const el = render(SEATS, { live: false, floorRole: null });
    const rest = el.querySelector('[data-stage-rest]')!;
    expect(rest.className).toContain('stage-equal');
    expect(rest.children).toHaveLength(3);
    expect(el.querySelector('[data-stage-rows]')!.className).not.toContain('stage-equal');
    expect(el.querySelector('[data-stage-rows]')!.children).toHaveLength(1);
  });

  /** Review Focus 3: one tile left, so there is nothing to divide it from. */
  it('renders the lone remaining tile equal, not against an empty track', () => {
    const el = render([SEATS[0], SEATS[2]], {
      live: true,
      floorRole: 'affirmative',
      mySeatId: null,
    });
    click(hideControl(el, 'a')!);
    const rest = el.querySelector('[data-stage-rest]')!;
    expect(rest.className).toContain('stage-equal');
    expect(rest.children).toHaveLength(1);
    expect(el.querySelector('[data-stage-rows]')!.children).toHaveLength(1);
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
    expect(el.querySelector('[data-stage-rest]')!.className).toContain('stage-equal');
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
    expect(el.querySelector('[data-stage-rest]')!.className).toContain('stage-equal');
  });

  /**
   * 🔴 A re-flow re-styles; it must not re-mount. A remounted tile detaches
   * its `<video>` and attaches to a new one — a black flash mid-debate — and
   * resets `TileControls`' own state, which is the only microphone and camera
   * control on the page.
   *
   * The two featured orderings are the same two children in a different
   * order, so React matches them by key and nothing is torn down. ⚠ The one
   * exception is the tile that *enters or leaves* the featured slot, which
   * changes parent and so must re-mount: equal mode holds every tile in one
   * container and a featured arrangement holds the small ones in another.
   * That tile is never the viewer's own — `stageLayout` cannot feature the
   * viewer — so the control that has state to lose is never the one affected.
   */
  it('keeps every tile mounted when the small tiles move to the other side', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    const before = Array.from(el.querySelectorAll('[data-seat-id]')).map(
      n => [n.getAttribute('data-seat-id')!, n] as const,
    );
    expect(before).toHaveLength(3);

    click(picker(el));
    click(option(/before/i));
    for (const [id, node] of before) {
      expect(el.querySelector(`[data-seat-id="${id}"]`)).toBe(node);
    }

    click(option(/after/i));
    for (const [id, node] of before) {
      expect(el.querySelector(`[data-seat-id="${id}"]`)).toBe(node);
    }
  });

  /** The half of the rule above that holds across every arrangement change. */
  it("never re-mounts the viewer's own tile when the arrangement changes", () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    const mine = tile(el, 'a');
    click(picker(el));
    for (const name of [/before/i, /same size/i, /after/i]) {
      click(option(name));
      expect(tile(el, 'a')).toBe(mine);
    }
  });

  /**
   * 🔴 The popover is portalled to the end of `document.body`, so Tab from
   * the Layout button goes to the next control in the cockpit, not into the
   * dialog. Without this a keyboard user reaches the arrangement controls
   * only after tabbing through every tile, both panels and the footer — the
   * discoverable replacement for the 16px eye would be harder to operate
   * than the thing it replaces.
   */
  it('moves focus into the layout popover, onto the arrangement in force', () => {
    const el = render(SEATS, { live: true });
    click(picker(el));
    const focused = document.activeElement as HTMLElement;
    expect(focused.closest('[data-stage-menu]')).not.toBeNull();
    expect(focused.getAttribute('role')).toBe('radio');
    expect(focused.getAttribute('aria-checked')).toBe('true');
  });

  /**
   * One choice of three, not three independent switches. As `aria-pressed`
   * toggles they announced as "pressed / not pressed / not pressed" with
   * nothing saying they were alternatives.
   */
  it('offers the arrangements as one radio group, and moves with the arrow keys', () => {
    const el = render(SEATS, { live: true, floorRole: 'affirmative' });
    click(picker(el));
    const group = document.querySelector('[data-stage-menu] [role="radiogroup"]');
    expect(group).not.toBeNull();
    const radios = Array.from(group!.querySelectorAll('[role="radio"]')) as HTMLButtonElement[];
    expect(radios).toHaveLength(3);
    // Roving tabindex: only the one in force is in the tab order.
    expect(radios.map(r => r.tabIndex)).toEqual([0, -1, -1]);
    expect(radios.map(r => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);

    act(() => radios[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(radios.map(r => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(document.activeElement).toBe(radios[1]);
    expect(el.querySelector('[data-stage-rows]')!.className).toContain('stage-featured-before');

    // And it wraps, so the group is a loop rather than a dead end.
    act(() => radios[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(radios.map(r => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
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
