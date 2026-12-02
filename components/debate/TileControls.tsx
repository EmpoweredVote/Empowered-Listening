'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDevicePreference, SYSTEM_DEFAULT } from '@/hooks/useDevicePreference';
import { placeOverlay, type OverlayPlacement } from '@/lib/debate/overlay-placement';
import type { SeatRole } from '@/lib/debate/user-role';
import type { DeviceOption } from '@/lib/debate/device-preference';

interface TileControlsProps {
  role: SeatRole;
  /** Whether the microphone is actually off right now — reality, for the colour. */
  isMuted: boolean;
  /** Whether this person chose to mute — intent, for the button's wording. */
  selfMuted: boolean;
  onToggleMute: () => void;
  cameraOn: boolean;
  onToggleCamera: () => void;
  /** True when this person is muted and the segment would otherwise give them the floor. */
  mutedOnOwnSegment: boolean;
  /** Why the microphone could not be started, when it could not. */
  errorMessage?: string | null;
}

/**
 * The controls on your own tile: a mute button, and a caret that opens the
 * camera toggle and the device pickers.
 *
 * 🔴 The mute button mutes. It is not a menu trigger, and that is the whole
 * design. The control it replaced was a status pill with the same shape
 * whether or not it was interactive, and a moderator ran an entire debate
 * beside it producing zero transcript rows. The first replacement made the
 * same mistake one level in: a button reading "Unmute" that opened a menu,
 * reported live on 2026-12-01 as "it doesn't allow me to mute". A control
 * named for an action performs that action on one press.
 */
export function TileControls({
  role,
  isMuted,
  selfMuted,
  onToggleMute,
  cameraOn,
  onToggleCamera,
  mutedOnOwnSegment,
  errorMessage = null,
}: TileControlsProps) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [placement, setPlacement] = useState<OverlayPlacement | null>(null);
  const {
    microphones,
    cameras,
    selectedAudioId,
    selectedVideoId,
    selectMicrophone,
    selectCamera,
    switchError,
  } = useDevicePreference();

  // 🔴 Everyone, not just the moderator. The camera is not on the segment
  // schedule, which was the old argument for giving only the moderator a
  // toggle — but that argument is about the debate, not about the room
  // someone is sitting in. A speaker whose child wanders in behind them needs
  // the camera off in one press, during their own segment, without asking the
  // moderator. Reported live on 2026-12-02.
  //
  // Nothing contends with this: `applySegmentMicPermissions` grants CAMERA in
  // `canPublishSources` for every state, and `useMicAutoPublish` touches only
  // the microphone. Turning your own camera off stays off.
  const canToggleCamera = true;

  // Measure the control whenever an overlay is showing, and again if the
  // window moves under it. A portalled overlay has no layout relationship to
  // the tile, so it has to be told where the tile is.
  useEffect(() => {
    if (!open && !mutedOnOwnSegment && !errorMessage) return;

    function measure() {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) return;
      setPlacement(
        placeOverlay(
          { top: rect.top, bottom: rect.bottom, right: rect.right },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    }

    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, mutedOnOwnSegment, errorMessage]);

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        menuButtonRef.current?.focus();
      }
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      // The menu is portalled, so "inside" means the controls or the menu —
      // a containment check on the wrapper alone would close it on its own
      // first click.
      if (wrapperRef.current?.contains(target)) return;
      if ((target as Element).closest?.('[data-tile-menu]')) return;
      setOpen(false);
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  // 🔴 Both overlays are portalled to the body, and the side they open on is
  // chosen rather than assumed. See lib/debate/overlay-placement.ts: these
  // tiles are the first row of the grid, so there is usually less room above
  // the control than the menu needs, and pinning the menu's bottom to the
  // control's top sent its first half off the top of the window.
  const overlayStyle = placement
    ? {
        ...(placement.top !== undefined ? { top: `${placement.top}px` } : {}),
        ...(placement.bottom !== undefined ? { bottom: `${placement.bottom}px` } : {}),
        right: `${placement.right}px`,
      }
    : undefined;

  const muteLabel = selfMuted ? 'Unmute' : 'Mute';

  return (
    <div ref={wrapperRef} className="flex items-center">
      {(mutedOnOwnSegment || errorMessage) &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="alert"
            style={overlayStyle}
            className="fixed z-[60] w-max max-w-[18rem] rounded-md bg-red-600 px-3 py-2 text-xs font-semibold text-white shadow-lg ring-1 ring-red-300"
          >
            {errorMessage ?? 'You are muted — nobody can hear you, and this is your segment.'}
          </div>,
          document.body,
        )}

      <button
        type="button"
        data-testid="toggle-mute"
        onClick={onToggleMute}
        aria-label={isMuted ? `${muteLabel} — your microphone is off` : `${muteLabel} — your microphone is on`}
        title={isMuted ? 'Your microphone is off — click to turn it on' : 'Your microphone is on — click to mute'}
        className={`flex items-center rounded-l-full px-2.5 py-1.5 text-white shadow-sm ring-1 transition ${
          mutedOnOwnSegment
            ? 'bg-red-600 ring-red-400 hover:bg-red-500'
            : isMuted
              ? 'bg-slate-700 ring-slate-500 hover:bg-slate-600'
              : 'bg-emerald-600 ring-emerald-400 hover:bg-emerald-500'
        }`}
      >
        <MicIcon live={!isMuted} />
        <span className="sr-only">{muteLabel}</span>
      </button>

      <button
        ref={menuButtonRef}
        type="button"
        data-testid="open-devices"
        onClick={() => setOpen(v => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Microphone and camera settings"
        className={`rounded-r-full border-l border-white/25 px-2 py-1 text-xs font-medium text-white shadow-sm ring-1 transition ${
          mutedOnOwnSegment
            ? 'bg-red-600 ring-red-400 hover:bg-red-500'
            : isMuted
              ? 'bg-slate-700 ring-slate-500 hover:bg-slate-600'
              : 'bg-emerald-600 ring-emerald-400 hover:bg-emerald-500'
        }`}
      >
        <span aria-hidden="true">▾</span>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          role="menu"
          data-tile-menu=""
          style={{ ...overlayStyle, maxHeight: `${placement?.maxHeight ?? 0}px` }}
          className="fixed z-[60] w-64 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 text-left shadow-xl"
        >
          {canToggleCamera && (
            <MenuAction
              testId="toggle-camera"
              label={cameraOn ? 'Turn camera off' : 'Turn camera on'}
              onClick={() => {
                onToggleCamera();
                setOpen(false);
              }}
            />
          )}

          {/* 🔴 A refused switch still flashes the picture, because the track
              is restarted before anyone can tell whether it got the device
              asked for. Without this the flash is the only feedback and the
              row simply does not move. */}
          {switchError && (
            <p
              role="status"
              data-testid="device-error"
              className="border-t border-slate-800 bg-amber-950/60 px-3 py-2 text-xs text-amber-200 first:border-t-0"
            >
              {switchError}
            </p>
          )}

          <DeviceList
            heading="Microphone"
            options={microphones}
            selectedId={selectedAudioId}
            onSelect={id => void selectMicrophone(id)}
          />
          <DeviceList
            heading="Camera"
            options={cameras}
            selectedId={selectedVideoId}
            onSelect={id => void selectCamera(id)}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}


/**
 * The microphone, as a state not an instruction.
 *
 * 🔴 The control used to read "Mute" on a green pill and "Unmute" on a grey
 * one: the word described the action, the colour described the state, and the
 * two vocabularies had to be reconciled by the person reading them mid-debate.
 * Reported on 2026-12-02 -- "I can figure out what it means, but it should be
 * an icon, green when it is on and grey when it is not." Now both say the
 * same thing.
 *
 * It stays a button, loudly: the ring, the hover, the cursor and the caret
 * beside it. An icon on a coloured pill is exactly the shape that cost a
 * moderator their whole transcript on 2026-12-01 by reading as a status
 * badge, so the affordances that make it look pressable are load-bearing, and
 * the action still reaches a screen reader through aria-label.
 */
function MicIcon({ live }: { live: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none"
         stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
      <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
      <path d="M12 18v4" />
      {/* The slash is the whole difference between the two states, so it is
          drawn thicker than the mic and never relies on colour alone. */}
      {!live && <path d="M3 3l18 18" strokeWidth={2.5} />}
    </svg>
  );
}

function MenuAction({
  testId,
  label,
  onClick,
}: {
  testId: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={onClick}
      className="block w-full px-3 py-2 text-left text-sm text-slate-100 hover:bg-slate-800"
    >
      {label}
    </button>
  );
}

function DeviceList({
  heading,
  options,
  selectedId,
  onSelect,
}: {
  heading: string;
  options: DeviceOption[];
  selectedId: string | null;
  onSelect: (deviceId: string) => void;
}) {
  // "System default" is always first and always available. Without it there
  // is no way back once a device has been picked, and someone whose saved
  // device has vanished cannot tell an empty selection from a lost one.
  const rows: DeviceOption[] = [
    { deviceId: SYSTEM_DEFAULT, label: 'System default' },
    ...options,
  ];

  return (
    <div className="border-t border-slate-800 py-1 first:border-t-0" data-device-list={heading}>
      <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
        {heading}
      </p>
      {options.length === 0 && (
        <p className="px-3 py-1 text-xs text-slate-500">No device found</p>
      )}
      {rows.map(option => {
        const checked =
          option.deviceId === SYSTEM_DEFAULT ? selectedId === null : option.deviceId === selectedId;
        return (
          <button
            key={option.deviceId}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            data-device-id={option.deviceId}
            onClick={() => onSelect(option.deviceId)}
            className="block w-full truncate px-3 py-1.5 text-left text-sm text-slate-200 hover:bg-slate-800"
          >
            <span aria-hidden="true" className="mr-2 text-emerald-400">
              {checked ? '●' : '○'}
            </span>
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
