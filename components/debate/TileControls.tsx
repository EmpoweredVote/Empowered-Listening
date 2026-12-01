'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDevicePreference, SYSTEM_DEFAULT } from '@/hooks/useDevicePreference';
import type { SeatRole } from '@/lib/debate/user-role';
import type { DeviceOption } from '@/lib/debate/device-preference';

interface TileControlsProps {
  role: SeatRole;
  /** Whether the microphone is actually off right now — reality, for the trigger. */
  isMuted: boolean;
  /** Whether this person chose to mute — intent, for the menu item's wording. */
  selfMuted: boolean;
  onToggleMute: () => void;
  cameraOn: boolean;
  onToggleCamera: () => void;
  /** True when this person is muted and the segment would otherwise give them the floor. */
  mutedOnOwnSegment: boolean;
}

/**
 * The controls on your own tile: mute, camera (moderator only) and the device
 * pickers.
 *
 * 🔴 This is a button that looks like a button, deliberately. The control it
 * replaces was a status pill with the same shape whether or not it was
 * interactive — the row did not jump, which was the point — and the result
 * was that the moderator ran a whole debate beside a mic toggle that read as
 * a label, producing zero transcript rows. Legibility beats a stable row.
 */
export function TileControls({
  role,
  isMuted,
  selfMuted,
  onToggleMute,
  cameraOn,
  onToggleCamera,
  mutedOnOwnSegment,
}: TileControlsProps) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ bottom: number; right: number } | null>(null);
  const { microphones, cameras, selectedAudioId, selectedVideoId, selectMicrophone, selectCamera } =
    useDevicePreference();

  // The camera is not on the segment schedule, so only the moderator — who
  // drives their own hardware throughout — gets a toggle for it.
  const canToggleCamera = role === 'moderator';

  // Measure the trigger whenever an overlay is showing, and again if the
  // window moves under it. A portalled overlay has no layout relationship to
  // the tile, so it has to be told where the tile is.
  useEffect(() => {
    if (!open && !mutedOnOwnSegment) return;

    function measure() {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) setAnchor({ bottom: rect.top, right: rect.right });
    }

    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, mutedOnOwnSegment]);

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      // The menu is portalled, so "inside" means the trigger or the menu —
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

  // 🔴 Both overlays are portalled to the body and positioned with viewport
  // coordinates. The tile they sit in is `aspect-video overflow-hidden` and
  // only about 198px tall at the real grid width, so a menu rendered inside
  // it was clipped — and the clipped part was the top, where "Unmute" lives.
  // Replacing a control that read as a label with one whose first item is
  // invisible would have fixed nothing.
  const overlayPosition = anchor
    ? { bottom: `${Math.max(8, window.innerHeight - anchor.bottom + 8)}px`, right: `${Math.max(8, window.innerWidth - anchor.right)}px` }
    : undefined;

  return (
    <div ref={wrapperRef} className="relative flex items-center gap-1">
      {mutedOnOwnSegment &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="alert"
            style={overlayPosition}
            className="fixed z-[60] w-max max-w-[18rem] rounded-md bg-red-600 px-3 py-2 text-xs font-semibold text-white shadow-lg ring-1 ring-red-300"
          >
            You are muted — nobody can hear you, and this is your segment.
          </div>,
          document.body,
        )}

      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={isMuted ? 'Muted — open audio and video controls' : 'Open audio and video controls'}
        className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-white shadow-sm ring-1 transition ${
          mutedOnOwnSegment
            ? 'bg-red-600 ring-red-400 hover:bg-red-500'
            : isMuted
              ? 'bg-slate-700 ring-slate-500 hover:bg-slate-600'
              : 'bg-emerald-600 ring-emerald-400 hover:bg-emerald-500'
        }`}
      >
        {isMuted ? 'Unmute' : 'Mic on'}
        <span aria-hidden="true">▾</span>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          role="menu"
          data-tile-menu=""
          style={overlayPosition}
          className="fixed z-[60] max-h-[70vh] w-64 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 text-left shadow-xl"
        >
          <MenuAction
            testId="toggle-mute"
            label={selfMuted ? 'Unmute' : 'Mute yourself'}
            onClick={() => {
              onToggleMute();
              setOpen(false);
            }}
          />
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
    <div className="border-t border-slate-800 py-1" data-device-list={heading}>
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
