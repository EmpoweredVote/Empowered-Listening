'use client';

import { useEffect, useRef, useState } from 'react';
import { useDevicePreference } from '@/hooks/useDevicePreference';
import type { SeatRole } from '@/lib/debate/user-role';
import type { DeviceOption } from '@/lib/debate/device-preference';

interface TileControlsProps {
  role: SeatRole;
  isMuted: boolean;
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
  onToggleMute,
  cameraOn,
  onToggleCamera,
  mutedOnOwnSegment,
}: TileControlsProps) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { microphones, cameras, selectedAudioId, selectedVideoId, selectMicrophone, selectCamera } =
    useDevicePreference();

  // The camera is not on the segment schedule, so only the moderator — who
  // drives their own hardware throughout — gets a toggle for it.
  const canToggleCamera = role === 'moderator';

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (target && wrapperRef.current?.contains(target)) return;
      setOpen(false);
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  return (
    <div ref={wrapperRef} className="relative flex items-center gap-1">
      {mutedOnOwnSegment && (
        <div
          role="alert"
          className="absolute bottom-full right-0 mb-2 w-max max-w-[16rem] rounded-md bg-red-600 px-3 py-2 text-xs font-semibold text-white shadow-lg"
        >
          You are muted — nobody can hear you, and this is your segment.
        </div>
      )}

      <button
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

      {open && (
        <div
          role="menu"
          className="absolute bottom-full right-0 mb-2 w-64 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 text-left shadow-xl"
        >
          <MenuAction
            testId="toggle-mute"
            label={isMuted ? 'Unmute' : 'Mute yourself'}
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
        </div>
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
  return (
    <div className="border-t border-slate-800 py-1">
      <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
        {heading}
      </p>
      {options.length === 0 ? (
        <p className="px-3 py-1 text-xs text-slate-500">No device found</p>
      ) : (
        options.map(option => (
          <button
            key={option.deviceId}
            type="button"
            role="menuitemradio"
            aria-checked={option.deviceId === selectedId}
            data-device-id={option.deviceId}
            onClick={() => onSelect(option.deviceId)}
            className="block w-full truncate px-3 py-1.5 text-left text-sm text-slate-200 hover:bg-slate-800"
          >
            <span aria-hidden="true" className="mr-2 text-emerald-400">
              {option.deviceId === selectedId ? '●' : '○'}
            </span>
            {option.label}
          </button>
        ))
      )}
    </div>
  );
}
