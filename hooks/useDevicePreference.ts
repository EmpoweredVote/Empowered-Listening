'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRoomContext } from '@livekit/components-react';
import {
  readDevicePreference,
  writeDevicePreference,
  resolveDeviceId,
  toDeviceOptions,
  type DeviceOption,
} from '@/lib/debate/device-preference';

export interface DevicePreferenceState {
  microphones: DeviceOption[];
  cameras: DeviceOption[];
  /** The saved device, or null when nothing is saved or it is no longer attached. */
  selectedAudioId: string | null;
  selectedVideoId: string | null;
  selectMicrophone: (deviceId: string) => Promise<void>;
  selectCamera: (deviceId: string) => Promise<void>;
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
    // Labels are blank until permission is granted, and permission arrives
    // after the room connects — `devicechange` also fires then, which is what
    // fills the names in without a reload.
    md.addEventListener('devicechange', enumerate);
    return () => md.removeEventListener('devicechange', enumerate);
  }, [enumerate]);

  const microphones = toDeviceOptions(devices, 'audioinput');
  const cameras = toDeviceOptions(devices, 'videoinput');

  const select = useCallback(
    async (kind: 'audioinput' | 'videoinput', deviceId: string) => {
      try {
        await room?.switchActiveDevice(kind, deviceId);
      } catch (err) {
        console.error('[devices] switching device failed:', err);
        return;
      }
      setSaved(prev => {
        const next =
          kind === 'audioinput'
            ? { ...prev, audioDeviceId: deviceId }
            : { ...prev, videoDeviceId: deviceId };
        writeDevicePreference(next);
        return next;
      });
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
  };
}
