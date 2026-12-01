import { describe, it, expect } from 'vitest';
import {
  readDevicePreference,
  writeDevicePreference,
  resolveDeviceId,
  toDeviceOptions,
  DEVICE_PREFERENCE_KEY,
} from './device-preference';

/** A minimal in-memory Storage, enough for these tests. */
function memoryStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(seed));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

/** Private mode: the accessor itself throws. */
const throwingStorage = {
  getItem() {
    throw new Error('storage blocked');
  },
  setItem() {
    throw new Error('storage blocked');
  },
} as unknown as Storage;

const NONE = { audioDeviceId: null, videoDeviceId: null };

describe('readDevicePreference', () => {
  it('returns nulls when nothing is stored', () => {
    expect(readDevicePreference(memoryStorage())).toEqual(NONE);
  });

  it('returns nulls when the stored value is not JSON', () => {
    expect(
      readDevicePreference(memoryStorage({ [DEVICE_PREFERENCE_KEY]: 'not json{' })),
    ).toEqual(NONE);
  });

  it('returns nulls when the stored value is JSON of the wrong shape', () => {
    expect(
      readDevicePreference(memoryStorage({ [DEVICE_PREFERENCE_KEY]: '"a string"' })),
    ).toEqual(NONE);
  });

  /**
   * Private mode, or blocked site data. The room has to work with no saved
   * preference rather than fail to render.
   */
  it('returns nulls when storage throws', () => {
    expect(readDevicePreference(throwingStorage)).toEqual(NONE);
  });

  it('round-trips a written preference', () => {
    const storage = memoryStorage();
    writeDevicePreference({ audioDeviceId: 'mic-a', videoDeviceId: 'cam-b' }, storage);
    expect(readDevicePreference(storage)).toEqual({
      audioDeviceId: 'mic-a',
      videoDeviceId: 'cam-b',
    });
  });

  it('does not throw when writing to blocked storage', () => {
    expect(() =>
      writeDevicePreference({ audioDeviceId: 'mic-a', videoDeviceId: null }, throwingStorage),
    ).not.toThrow();
  });
});

describe('resolveDeviceId', () => {
  it('returns the saved id when that device is still present', () => {
    expect(resolveDeviceId('mic-a', [{ deviceId: 'mic-a' }, { deviceId: 'mic-b' }])).toBe('mic-a');
  });

  /**
   * Unplugged, or a different machine. Falling back to the system default is
   * correct; reporting a device that is not in the list is not.
   */
  it('returns null when the saved device is gone', () => {
    expect(resolveDeviceId('mic-a', [{ deviceId: 'mic-b' }])).toBeNull();
  });

  it('returns null when nothing was saved', () => {
    expect(resolveDeviceId(null, [{ deviceId: 'mic-b' }])).toBeNull();
  });
});

describe('toDeviceOptions', () => {
  const devices = [
    { deviceId: 'mic-a', kind: 'audioinput' as const, label: 'Logitech BRIO' },
    { deviceId: 'cam-a', kind: 'videoinput' as const, label: 'FaceTime HD Camera' },
    { deviceId: 'spk-a', kind: 'audiooutput' as const, label: 'Speakers' },
  ];

  it('keeps only the requested kind', () => {
    expect(toDeviceOptions(devices, 'audioinput')).toEqual([
      { deviceId: 'mic-a', label: 'Logitech BRIO' },
    ]);
  });

  /**
   * Labels are empty strings until the user grants permission, so an
   * unguarded list renders a column of blank rows.
   */
  it('falls back to a numbered name when the label is empty', () => {
    expect(
      toDeviceOptions([{ deviceId: 'a', kind: 'audioinput', label: '' }], 'audioinput'),
    ).toEqual([{ deviceId: 'a', label: 'Microphone 1' }]);
  });

  it('numbers cameras as "Camera 1" and onward', () => {
    expect(
      toDeviceOptions(
        [
          { deviceId: 'a', kind: 'videoinput', label: '' },
          { deviceId: 'b', kind: 'videoinput', label: '' },
        ],
        'videoinput',
      ),
    ).toEqual([
      { deviceId: 'a', label: 'Camera 1' },
      { deviceId: 'b', label: 'Camera 2' },
    ]);
  });

  it('drops a device with no id, which browsers emit before permission', () => {
    expect(
      toDeviceOptions([{ deviceId: '', kind: 'audioinput', label: '' }], 'audioinput'),
    ).toEqual([]);
  });
});
