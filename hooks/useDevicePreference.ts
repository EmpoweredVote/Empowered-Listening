'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRoomContext } from '@livekit/components-react';
import { RoomEvent } from 'livekit-client';
import {
  readDevicePreference,
  writeDevicePreference,
  resolveDeviceId,
  toDeviceOptions,
  applyDeviceSelection,
  deviceSwitchFailureMessage,
  type DeviceOption,
} from '@/lib/debate/device-preference';

/**
 * The sentinel for "let the system choose", offered as the first row of each
 * list. Without it there is no way back once a device has been picked, and a
 * person whose saved device has vanished cannot tell an empty selection from
 * a lost one.
 */
export const SYSTEM_DEFAULT = '__system_default__';

export interface DevicePreferenceState {
  microphones: DeviceOption[];
  cameras: DeviceOption[];
  /** The saved device, or null when nothing is saved or it is no longer attached. */
  selectedAudioId: string | null;
  selectedVideoId: string | null;
  selectMicrophone: (deviceId: string) => Promise<void>;
  selectCamera: (deviceId: string) => Promise<void>;
  /** Set when the last switch was refused, so the menu can say why. */
  switchError: string | null;
}

/** `navigator.mediaDevices` is undefined on insecure origins and in SSR. */
function mediaDevices(): MediaDevices | null {
  if (typeof navigator === 'undefined') return null;
  return navigator.mediaDevices ?? null;
}

/**
 * Device lists, the remembered choice, and the two selectors that change it.
 *
 * 🔴 Selection goes through `room.switchActiveDevice`, not through options on
 * a single publish. `useMicAutoPublish` calls `setMicrophoneEnabled` on every
 * segment transition, so a per-publish device would be forgotten the first
 * time the mic cycled. `switchActiveDevice` persists the choice on the room
 * and applies to everything published afterwards.
 */
export function useDevicePreference(): DevicePreferenceState {
  const room = useRoomContext();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [saved, setSaved] = useState(() => readDevicePreference());
  // The selector reads the latest saved value without taking it as a
  // dependency, so choosing a microphone does not rebuild the camera selector.
  const savedRef = useRef(saved);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const enumerate = useCallback(() => {
    const md = mediaDevices();
    if (!md) return;
    md.enumerateDevices()
      .then(setDevices)
      .catch(() => {
        // Enumeration can be refused outright; an empty list is the right
        // fallback, and the room keeps whatever device it already has.
      });
  }, []);

  useEffect(() => {
    enumerate();
    const md = mediaDevices();
    if (!md?.addEventListener) return;
    md.addEventListener('devicechange', enumerate);
    return () => md.removeEventListener('devicechange', enumerate);
  }, [enumerate]);

  // 🔴 Labels are empty strings until permission is granted, and permission
  // lands after this mounts. Chrome happens to fire `devicechange` at that
  // moment; Safari does not, and nothing in the spec requires it. Without
  // these room events the lists stay "Microphone 1 / Microphone 2" for the
  // whole debate, which is a picker nobody can use.
  useEffect(() => {
    if (!room) return;
    room.on(RoomEvent.LocalTrackPublished, enumerate);
    room.on(RoomEvent.ActiveDeviceChanged, enumerate);
    return () => {
      room.off(RoomEvent.LocalTrackPublished, enumerate);
      room.off(RoomEvent.ActiveDeviceChanged, enumerate);
    };
  }, [room, enumerate]);

  // Memoised so the arrays keep their identity between renders — a new array
  // every render is a trap for any memoised consumer.
  const microphones = useMemo(() => toDeviceOptions(devices, 'audioinput'), [devices]);
  const cameras = useMemo(() => toDeviceOptions(devices, 'videoinput'), [devices]);

  const select = useCallback(
    async (kind: 'audioinput' | 'videoinput', deviceId: string) => {
      setSwitchError(null);
      // `null` means "system default": clear the saved choice rather than
      // asking the room for a device by that name.
      const took = deviceId === SYSTEM_DEFAULT || (await applyDeviceSelection(room, kind, deviceId));
      // A refused switch must not be recorded as a selection — that would
      // move the radio to a device the room is not using and save it for
      // next time.
      //
      // 🔴 But it must not be silent either. livekit-client restarts the
      // track before it can tell whether it got the device asked for, so a
      // refusal still flashes the picture; without a message that reads as a
      // button that does nothing. Reported live on 2026-12-01.
      if (!took) {
        setSwitchError(deviceSwitchFailureMessage(kind));
        // The refusal itself can change what is attached — a device that went
        // away, or one another app just grabbed.
        enumerate();
        return;
      }

      const chosen = deviceId === SYSTEM_DEFAULT ? null : deviceId;
      const next =
        kind === 'audioinput'
          ? { ...savedRef.current, audioDeviceId: chosen }
          : { ...savedRef.current, videoDeviceId: chosen };
      savedRef.current = next;
      setSaved(next);
      writeDevicePreference(next);

      // Permission for a newly chosen device can reveal labels that were
      // blank before.
      enumerate();
    },
    [room, enumerate],
  );

  return {
    microphones,
    cameras,
    // Resolved against what is actually attached: a device saved on another
    // machine, or since unplugged, reads as "system default" rather than as a
    // selection that is not in the list.
    selectedAudioId: resolveDeviceId(saved.audioDeviceId, microphones),
    selectedVideoId: resolveDeviceId(saved.videoDeviceId, cameras),
    selectMicrophone: (deviceId: string) => select('audioinput', deviceId),
    selectCamera: (deviceId: string) => select('videoinput', deviceId),
    switchError,
  };
}
