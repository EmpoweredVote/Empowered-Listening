/**
 * Which microphone and camera this person chose, remembered per machine.
 *
 * Pure and storage-injectable so it can be unit-tested, the same split as
 * `lib/debate/teardown-rules.ts`.
 *
 * 🔴 Per machine, deliberately. A `deviceId` is scoped by the browser to one
 * origin on one machine, so an id saved on a laptop selects nothing on a
 * desktop. Making the choice follow an account means storing the device label
 * too and matching on it — a table, a route and a best-effort match. Decided
 * against on 2026-12-01: the pain was within one machine. See
 * `docs/superpowers/specs/2026-12-01-device-picker-design.md`.
 */

export const DEVICE_PREFERENCE_KEY = 'ev_listening_devices';

export interface DevicePreference {
  audioDeviceId: string | null;
  videoDeviceId: string | null;
}

export interface DeviceOption {
  deviceId: string;
  label: string;
}

const NONE: DevicePreference = { audioDeviceId: null, videoDeviceId: null };

/**
 * `globalThis.localStorage` can itself throw on access when site data is
 * blocked, so even reaching for it happens inside the caller's try.
 */
function defaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function asId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** The saved choice, or nulls for "use the system default". Never throws. */
export function readDevicePreference(storage?: Storage): DevicePreference {
  try {
    const store = storage ?? defaultStorage();
    const raw = store?.getItem(DEVICE_PREFERENCE_KEY);
    if (!raw) return NONE;

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return NONE;

    const record = parsed as Record<string, unknown>;
    return {
      audioDeviceId: asId(record.audioDeviceId),
      videoDeviceId: asId(record.videoDeviceId),
    };
  } catch {
    return NONE;
  }
}

/** Save the choice. A storage that refuses is not an error worth surfacing. */
export function writeDevicePreference(pref: DevicePreference, storage?: Storage): void {
  try {
    const store = storage ?? defaultStorage();
    store?.setItem(DEVICE_PREFERENCE_KEY, JSON.stringify(pref));
  } catch {
    // Private mode or blocked site data. The choice applies for this session
    // and is simply not remembered.
  }
}

/**
 * The saved id if that device is still attached, otherwise null so the caller
 * falls back to the system default. A device can be unplugged mid-debate, and
 * an id from another machine means nothing here.
 */
export function resolveDeviceId(
  savedId: string | null,
  available: { deviceId: string }[],
): string | null {
  if (!savedId) return null;
  return available.some(d => d.deviceId === savedId) ? savedId : null;
}

/** The slice of a LiveKit `Room` this module needs, so it can be faked in tests. */
export interface DeviceSwitchable {
  switchActiveDevice: (
    kind: MediaDeviceKind,
    deviceId: string,
    exact?: boolean,
  ) => Promise<boolean>;
  /** The device the room is capturing from right now, when it knows. */
  getActiveDevice?: (kind: MediaDeviceKind) => string | undefined;
}

/**
 * Ask the room to capture from `deviceId`. Returns whether it took.
 *
 * 🔴 `exact: false` is load-bearing. `switchActiveDevice` records the id as a
 * capture default, and livekit-client only retries an unsatisfiable device
 * constraint as `ideal` when the id was given as a bare string — an `{ exact }`
 * constraint skips that retry. Pinning it means that once the chosen device is
 * unplugged, the next `setMicrophoneEnabled(true)` rejects outright and the
 * speaker has no microphone for the whole segment. The spec is explicit:
 * falling back to the system default is correct, an error is not.
 *
 * The return value matters too: this resolves `false` rather than throwing
 * when the device is busy or the constraint cannot be met on a live track.
 * Treating that as success saved a device the room was not using.
 */
export async function applyDeviceSelection(
  room: DeviceSwitchable | null | undefined,
  kind: 'audioinput' | 'videoinput',
  deviceId: string,
): Promise<boolean> {
  if (!room) return false;

  // Captured before the attempt, because the attempt overwrites it.
  const previous = room.getActiveDevice?.(kind);

  try {
    const took = await room.switchActiveDevice(kind, deviceId, false);
    if (!took) await rollBackDevice(room, kind, previous, deviceId);
    return took;
  } catch (err) {
    // A throw IS rolled back by livekit-client itself, so there is nothing to
    // undo here — only to report.
    console.error('[devices] switching device failed:', err);
    return false;
  }
}

/**
 * Put the room back on the device it was using before a refused switch.
 *
 * 🔴 livekit-client writes the requested id into its capture defaults
 * *before* attempting the switch, and restores it only if the attempt throws.
 * A switch that merely returns `false` — which is what happens when the
 * browser hands back a different device than the one asked for — leaves the
 * capture default pointing at a device that does not work. The live track
 * keeps running on the old one, so nothing looks wrong, until the next
 * republish acquires against the stale default. Reported live on 2026-12-02
 * as a microphone that changed between segments, long after the click.
 */
async function rollBackDevice(
  room: DeviceSwitchable,
  kind: 'audioinput' | 'videoinput',
  previous: string | undefined,
  refused: string,
): Promise<void> {
  // Nothing to go back to, or the room was already on the refused device and
  // asking again would just repeat the failure.
  if (!previous || previous === refused) return;

  try {
    await room.switchActiveDevice(kind, previous, false);
  } catch (err) {
    // The original refusal is what the caller needs to hear about; a failed
    // rollback must not replace it.
    console.error('[devices] restoring the previous device failed:', err);
  }
}

/**
 * What to tell someone whose device switch was refused.
 *
 * 🔴 A refused switch is not silent in the browser — the picture flashes,
 * because livekit-client restarts the track before it can tell whether it got
 * the device it asked for. So the person sees *something happen* and then
 * nothing change, which reads as a broken button rather than a refusal. On a
 * video call the overwhelmingly likely cause is that the other app already
 * holds the camera; most webcams cannot be opened twice.
 */
export function deviceSwitchFailureMessage(kind: 'audioinput' | 'videoinput'): string {
  const noun = kind === 'audioinput' ? 'microphone' : 'camera';
  return `Couldn't switch to that ${noun}. It may be in use by another app — close it there and try again.`;
}

/**
 * Enumerated devices of one kind, with a usable name.
 *
 * Browsers report an empty `label` until permission has been granted, and an
 * empty `deviceId` for the placeholder entry they emit before it — so an
 * unguarded list renders blank rows that select nothing.
 */
export function toDeviceOptions(
  devices: Pick<MediaDeviceInfo, 'deviceId' | 'kind' | 'label'>[],
  kind: 'audioinput' | 'videoinput',
): DeviceOption[] {
  const noun = kind === 'audioinput' ? 'Microphone' : 'Camera';
  return devices
    .filter(d => d.kind === kind && d.deviceId !== '')
    .map((d, index) => ({
      deviceId: d.deviceId,
      label: d.label.trim() !== '' ? d.label : `${noun} ${index + 1}`,
    }));
}
