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

function render(seats: StageSeat[] = SEATS, over: { live?: boolean; floorRole?: 'affirmative' | 'negative' | 'both' | null } = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <CockpitStage
        seats={seats}
        mySeatId="a"
        floorRole={over.floorRole ?? 'affirmative'}
        live={over.live ?? true}
      />,
    ),
  );
  return container;
}

const tile = (el: HTMLElement, id: string) => el.querySelector(`[data-seat-id="${id}"]`);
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
});
