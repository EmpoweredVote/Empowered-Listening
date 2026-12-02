import { describe, expect, it } from 'vitest';
import { applyDeviceSelection } from './device-preference';

/**
 * 🔴 A refused device switch is not inert. Reported live on 2026-12-02: "my
 * microphone changed between sections" — some time AFTER a click that
 * appeared to do nothing at all.
 *
 * livekit-client sets `options.audioCaptureDefaults.deviceId` to the
 * requested device BEFORE attempting the switch, and restores it only when
 * the attempt THROWS. Ours did not throw: it returned false, because the
 * track came back on a different device than the one asked for. So the
 * capture default stayed pointing at the device that did not work, the live
 * track kept running on the old one, and nothing looked wrong — until the
 * next segment republished the microphone against the stale default and the
 * speaker's device silently changed mid-debate.
 *
 * A switch that failed has to put the room back where it found it.
 */

interface FakeRoom {
  calls: unknown[][];
  getActiveDevice: (kind: MediaDeviceKind) => string | undefined;
  switchActiveDevice: (kind: MediaDeviceKind, deviceId: string, exact?: boolean) => Promise<boolean>;
}

function fakeRoom(firstResult: boolean, active: string | undefined): FakeRoom {
  const calls: unknown[][] = [];
  return {
    calls,
    getActiveDevice: () => active,
    switchActiveDevice: async (...args: unknown[]) => {
      calls.push(args);
      // Only the first call is the real attempt; a rollback always takes.
      return calls.length === 1 ? firstResult : true;
    },
  } as FakeRoom;
}

describe('applyDeviceSelection — rollback after a refused switch', () => {
  it('puts the room back on its previous device when the switch is refused', async () => {
    const room = fakeRoom(false, 'mic-old');
    await applyDeviceSelection(room, 'audioinput', 'mic-new');
    expect(room.calls).toHaveLength(2);
    expect(room.calls[1]).toEqual(['audioinput', 'mic-old', false]);
  });

  it('still reports the refusal after rolling back', async () => {
    const room = fakeRoom(false, 'mic-old');
    await expect(applyDeviceSelection(room, 'audioinput', 'mic-new')).resolves.toBe(false);
  });

  it('does not roll back when the switch took', async () => {
    const room = fakeRoom(true, 'mic-old');
    await applyDeviceSelection(room, 'audioinput', 'mic-new');
    expect(room.calls).toHaveLength(1);
  });

  /** Nothing to go back to is not an error — the room keeps whatever it has. */
  it('does nothing when there was no previous device', async () => {
    const room = fakeRoom(false, undefined);
    await expect(applyDeviceSelection(room, 'audioinput', 'mic-new')).resolves.toBe(false);
    expect(room.calls).toHaveLength(1);
  });

  it('does not roll back onto the device that was just refused', async () => {
    const room = fakeRoom(false, 'mic-new');
    await applyDeviceSelection(room, 'audioinput', 'mic-new');
    expect(room.calls).toHaveLength(1);
  });

  /** A rollback that fails must not mask the original refusal. */
  it('survives a rollback that itself throws', async () => {
    const room = {
      getActiveDevice: () => 'mic-old',
      switchActiveDevice: async (_kind: MediaDeviceKind, id: string) => {
        if (id === 'mic-old') throw new Error('rollback failed');
        return false;
      },
    };
    await expect(applyDeviceSelection(room, 'audioinput', 'mic-new')).resolves.toBe(false);
  });
});
