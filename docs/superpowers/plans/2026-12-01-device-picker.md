# Device Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let anyone in a debate room choose their microphone and camera, mute themselves, and have the device choice remembered on that machine.

**Architecture:** A pure preference module owns storage and device matching; a thin hook wires it to LiveKit's `switchActiveDevice`; a pure rule decides whether the mic should publish, so self-mute is an input to the existing schedule rather than a competing write. The UI is one menu on your own tile, role-aware.

**Tech Stack:** React 19, TypeScript, Zustand, `@livekit/components-react`, `livekit-client`, Vitest (jsdom via `// @vitest-environment jsdom`, `createRoot` + `act` — this repo has no `@testing-library/react` and must not gain one; a new dependency means regenerating the lockfile, which fails CI from Windows).

**Spec:** `docs/superpowers/specs/2026-12-01-device-picker-design.md`

## Global Constraints

- Pure logic goes in `lib/`, tested without a DOM — the pattern of `lib/debate/teardown-rules.ts`.
- Browser storage reads and writes are wrapped in `try/catch`; unreadable storage means "use the default", never an error.
- `localStorage` key: `ev_listening_devices`. Do not reuse or resurrect `ev_token`.
- Speaker and moderator UIs are desktop-only in v1.
- All four CI gates must pass: `npm run lint`, `npm test`, `npm run build`, and `npx tsc --noEmit` clean.

## Review Focus

- **A saved device that is gone** (unplugged, different machine): falls back to the system default and the room still connects. Test in Task 1.
- **`localStorage` throws** (private mode, blocked site data): the room works with no saved preference. Test in Task 1.
- **Labels are empty before permission is granted**: the list shows usable names, not blank rows. Test in Task 1.
- **A speaker mutes and forgets**: self-mute clears at the next segment transition, so nobody argues into a dead mic for a whole segment. Test in Task 3.
- **The moderator mutes, then a segment changes**: their mic is not on the schedule, so a transition must not un-mute or re-mute them. Test in Task 3.

---

### Task 1: Device preference storage and matching

**Files:**
- Create: `lib/debate/device-preference.ts`
- Test: `lib/debate/device-preference.test.ts`

**Interfaces:**
- Produces: `DEVICE_PREFERENCE_KEY`, `DevicePreference`, `DeviceOption`, `readDevicePreference(storage?)`, `writeDevicePreference(pref, storage?)`, `resolveDeviceId(savedId, available)`, `toDeviceOptions(devices, kind)`

- [ ] **Step 1: Write the failing tests**

```ts
describe('readDevicePreference', () => {
  it('returns nulls when nothing is stored');
  it('returns nulls when the stored value is not JSON');
  it('returns nulls when storage throws');   // getItem: () => { throw new Error('blocked') }
  it('round-trips a written preference');
});

describe('resolveDeviceId', () => {
  it('returns the saved id when that device is still present', () => {
    expect(resolveDeviceId('mic-a', [{ deviceId: 'mic-a' }, { deviceId: 'mic-b' }])).toBe('mic-a');
  });
  it('returns null when the saved device is gone', () => {
    expect(resolveDeviceId('mic-a', [{ deviceId: 'mic-b' }])).toBeNull();
  });
  it('returns null when nothing was saved');
});

describe('toDeviceOptions', () => {
  it('keeps only the requested kind');
  it('falls back to a numbered name when the label is empty', () => {
    const out = toDeviceOptions(
      [{ deviceId: 'a', kind: 'audioinput', label: '' }], 'audioinput',
    );
    expect(out).toEqual([{ deviceId: 'a', label: 'Microphone 1' }]);
  });
  it('numbers cameras as "Camera 1" and onward');
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run lib/debate/device-preference.test.ts`
Expected: FAIL — module not found, then assertion failures.

- [ ] **Step 3: Implement the module**

```ts
export const DEVICE_PREFERENCE_KEY = 'ev_listening_devices';
export interface DevicePreference { audioDeviceId: string | null; videoDeviceId: string | null; }
export interface DeviceOption { deviceId: string; label: string; }

export function readDevicePreference(storage?: Storage): DevicePreference;
export function writeDevicePreference(pref: DevicePreference, storage?: Storage): void;
export function resolveDeviceId(savedId: string | null, available: { deviceId: string }[]): string | null;
export function toDeviceOptions(devices: Pick<MediaDeviceInfo, 'deviceId' | 'kind' | 'label'>[], kind: 'audioinput' | 'videoinput'): DeviceOption[];
```

`storage` defaults to `globalThis.localStorage`, read lazily inside a `try` so a throwing accessor is caught too. Fallback labels are `Microphone N` / `Camera N`, numbered from 1 within the filtered kind.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run lib/debate/device-preference.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/debate/device-preference.ts lib/debate/device-preference.test.ts
git commit -m "feat(devices): remember a device choice per machine"
```

---

### Task 2: `useDevicePreference` hook

**Files:**
- Create: `hooks/useDevicePreference.ts`

**Interfaces:**
- Consumes: Task 1's whole surface.
- Produces: `useDevicePreference(): { microphones, cameras, selectedAudioId, selectedVideoId, selectMicrophone(id), selectCamera(id) }` — the two arrays are `DeviceOption[]`, the two ids `string | null`, the two selectors `(deviceId: string) => Promise<void>`.

No test of its own: the logic it would test lives in Task 1, and the rest is LiveKit calls and browser events. Its behaviour is covered by the follow-up sitting.

- [ ] **Step 1: Implement the hook**

Enumerate with `navigator.mediaDevices.enumerateDevices()` on mount, map through `toDeviceOptions`, and re-enumerate on the `devicechange` event and after a selection (labels are blank until permission is granted, so the post-permission pass is what fills them in). Reach the room with `useRoomContext()`.

Run each saved id through `resolveDeviceId` against the enumerated list before reporting it as selected, so a device that has been unplugged shows as "system default" rather than as a selected device that is not in the list. A selector calls `room.switchActiveDevice('audioinput' | 'videoinput', deviceId)` — which persists the choice on the room, so the repeated `setMicrophoneEnabled` cycles from `useMicAutoPublish` keep it — then `writeDevicePreference`. Guard every `navigator.mediaDevices` access: it is undefined on insecure origins.

- [ ] **Step 2: Verify it compiles and lints**

Run: `npx tsc --noEmit && npm run lint`
Expected: both clean.

- [ ] **Step 3: Commit**

```bash
git add hooks/useDevicePreference.ts
git commit -m "feat(devices): switch the live capture device from the room"
```

---

### Task 3: Self-mute as an input to the mic schedule

**Files:**
- Create: `lib/debate/mic-rules.ts`, `lib/debate/mic-rules.test.ts`
- Create: `store/micStore.ts`
- Modify: `hooks/useMicAutoPublish.ts`

**Interfaces:**
- Produces: `shouldPublishMic(input): boolean`; `useMicStore` with `selfMuted: boolean`, `setSelfMuted(v: boolean)`, `clearSelfMute()`.

- [ ] **Step 1: Write the failing tests**

```ts
describe('shouldPublishMic', () => {
  const base = { segmentStatus: 'active', activeSpeakerRole: 'affirmative', myRole: 'affirmative', selfMuted: false } as const;

  it('publishes when the schedule gives this speaker the floor', () => {
    expect(shouldPublishMic(base)).toBe(true);
  });
  it('does not publish when the speaker has muted themselves', () => {
    expect(shouldPublishMic({ ...base, selfMuted: true })).toBe(false);
  });
  it('does not publish when the floor belongs to the other speaker');
  it('publishes for both speakers during cross-examination', () => {
    expect(shouldPublishMic({ ...base, activeSpeakerRole: 'both' })).toBe(true);
  });
  it('does not publish when the segment is not active', () => {
    expect(shouldPublishMic({ ...base, segmentStatus: 'completed' })).toBe(false);
  });
  /** The moderator's mic is manual, never scheduled — see lib/livekit/tokens.ts. */
  it('never publishes on the schedule for a moderator', () => {
    expect(shouldPublishMic({ ...base, myRole: 'moderator' })).toBe(false);
  });
});

/**
 * The trap this guards: a speaker mutes for a sneeze, forgets, and argues
 * through their whole next segment into a dead mic. A new segment starts you
 * live.
 */
describe('nextSelfMuted', () => {
  it('keeps the mute within the segment it was set in', () => {
    expect(nextSelfMuted({ mutedInSegmentId: 'seg-1', selfMuted: true }, 'seg-1')).toBe(true);
  });
  it('clears the mute when the active segment changes', () => {
    expect(nextSelfMuted({ mutedInSegmentId: 'seg-1', selfMuted: true }, 'seg-2')).toBe(false);
  });
  it('clears the mute when the debate moves to no active segment', () => {
    expect(nextSelfMuted({ mutedInSegmentId: 'seg-1', selfMuted: true }, undefined)).toBe(false);
  });
  it('leaves an unmuted speaker unmuted', () => {
    expect(nextSelfMuted({ mutedInSegmentId: null, selfMuted: false }, 'seg-2')).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run lib/debate/mic-rules.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement both rules**

```ts
export function shouldPublishMic(input: {
  segmentStatus: string | undefined;
  activeSpeakerRole: 'affirmative' | 'negative' | 'both' | undefined;
  myRole: 'affirmative' | 'negative' | 'moderator';
  selfMuted: boolean;
}): boolean;

export function nextSelfMuted(
  state: { mutedInSegmentId: string | null; selfMuted: boolean },
  activeSegmentId: string | undefined,
): boolean;
```

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run lib/debate/mic-rules.test.ts`
Expected: PASS

- [ ] **Step 5: Create the store**

`store/micStore.ts` — a Zustand store holding `selfMuted`, `mutedInSegmentId` and `setSelfMuted(muted: boolean, activeSegmentId: string | undefined)`, which records the segment the mute was set in. Not persisted anywhere: it is within-segment working state, the same reasoning as the rebuttal checkboxes (decision 05-05).

- [ ] **Step 6: Rewrite `useMicAutoPublish` to use both**

Replace the inline `shouldHaveMic` expression (`hooks/useMicAutoPublish.ts:32-37`) with `shouldPublishMic`, reading `selfMuted` from the store. Keep the moderator early-return, the `participantPermissionsChanged` listener and the existing `.catch` logging exactly as they are.

Add one behaviour: pass the store state and the active segment id through `nextSelfMuted` before evaluating, and write the result back when it differs. A new segment starts you live — mute is for the next thirty seconds, not for the debate.

- [ ] **Step 7: Verify the suite still passes**

Run: `npm test`
Expected: all pass, no new unhandled errors.

- [ ] **Step 8: Commit**

```bash
git add lib/debate/mic-rules.ts lib/debate/mic-rules.test.ts store/micStore.ts hooks/useMicAutoPublish.ts
git commit -m "feat(debate): let a speaker mute themselves without fighting the schedule"
```

---

### Task 4: The tile control menu

**Files:**
- Create: `components/debate/TileControls.tsx`, `components/debate/TileControls.test.tsx`
- Modify: `components/debate/SpeakerTile.tsx`

**Interfaces:**
- Consumes: Task 2's hook, Task 3's store.
- Produces: `<TileControls role={'affirmative'|'negative'|'moderator'} isMuted={boolean} onToggleMute={() => void} cameraOn={boolean} onToggleCamera={() => void} mutedOnOwnSegment={boolean} />`

- [ ] **Step 1: Write the failing tests**

jsdom, `createRoot` + `act`, following `components/transcript/TranscriptEntry.test.tsx`.

```tsx
describe('TileControls', () => {
  it('offers a camera toggle to the moderator');
  it('does not offer a camera toggle to a speaker');   // camera is not on the schedule
  it('offers mute to both speakers and the moderator');
  it('lists microphones and cameras for every role');
  /**
   * The failure this whole feature exists to prevent: a speaker muted during
   * their own segment, arguing into a dead mic while the transcript records
   * nothing. A small pill is what caused the original bug; this state has to
   * be unmissable.
   */
  it('warns unmistakably when muted during your own active segment', () => {
    // mutedOnOwnSegment: true => an element with role="alert" naming the problem
  });
  it('shows no warning when muted outside your own segment');
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run components/debate/TileControls.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `TileControls`**

A button showing the current mic state with a caret, opening a menu containing: mute (all roles), camera toggle (moderator only), then the microphone and camera lists from `useDevicePreference` with the current selection marked. The warning for `mutedOnOwnSegment` is a `role="alert"` block, not a pill. Dismiss on outside press and on `Escape`; the menu is keyboard reachable.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run components/debate/TileControls.test.tsx`
Expected: PASS

- [ ] **Step 5: Wire it into `SpeakerTile`**

On the local participant's own tile, render `<TileControls>` in place of the current `Pill` pair. Every other tile keeps today's read-only pills untouched.

🔴 Drop the "same shape either way, so the row does not jump" rule for your own tile (`SpeakerTile.tsx:74-77`). That rule is exactly what made the moderator's mic button read as a status label and cost us a whole debate's moderator transcript. Your own tile is now visibly a control.

`mutedOnOwnSegment` is true when `selfMuted` and the schedule would otherwise give this role the floor — reuse `shouldPublishMic` with `selfMuted: false` to ask that question.

- [ ] **Step 6: Verify**

Run: `npm test && npm run lint && npx tsc --noEmit`
Expected: all clean.

- [ ] **Step 7: Commit**

```bash
git add components/debate/TileControls.tsx components/debate/TileControls.test.tsx components/debate/SpeakerTile.tsx
git commit -m "feat(debate): put real mic, camera and device controls on your own tile"
```

---

### Task 5: Use the saved devices from the first publish

**Files:**
- Modify: `components/debate/DebateRoom.tsx:61`

**Interfaces:**
- Consumes: Task 1's `readDevicePreference`.

- [ ] **Step 1: Pass the saved devices as capture defaults**

Read the preference once before connecting and pass it to `<LiveKitRoom>` as `options={{ audioCaptureDefaults: { deviceId }, videoCaptureDefaults: { deviceId } }}`, omitting either key when nothing is saved.

This is why it is a capture default and not a post-connect switch: `connect video` acquires the camera as the room connects, so switching afterwards shows the wrong camera for the first seconds and then visibly jumps.

- [ ] **Step 2: Verify**

Run: `npm run build && npx tsc --noEmit`
Expected: both clean.

- [ ] **Step 3: Commit**

```bash
git add components/debate/DebateRoom.tsx
git commit -m "feat(devices): connect with the device you chose last time"
```

---

## Manual verification

Not unit-testable, and folded into the follow-up sitting that already has to confirm #134 and B1–B3:

- Choose a non-default mic and camera; both change live, without rejoining.
- Reload, start a different debate: the same devices are selected.
- A speaker mutes mid-segment, then the moderator starts the next segment: the speaker is live again.
- The moderator unmutes and speaks: their words appear in the transcript under their name — the thing that produced **0 rows** on 2026-12-01.
- Unplug a selected USB device mid-debate: the room falls back rather than erroring.
