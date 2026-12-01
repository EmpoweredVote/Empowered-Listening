# Device picker, and a moderator mic that looks like one — design

Issue [#135]. Short design: this is a small change, contained to the room UI
and one new hook.

## Intent

During the 2026-12-01 sitting the room gave Chris Andrews a camera he does not
normally use and no way to change it. The browser picks, and whatever it picks
is what the debate gets.

The same sitting turned up a second problem with the same cause. The moderator
spoke for twelve minutes and produced **zero transcript rows**, because their
microphone starts off and the only control for it is a small pill in the corner
of their tile that is a read-only status badge on every other tile. Chris
moderated the whole debate beside a button that looked like a label.

Both are "I cannot drive my own hardware." They are fixed together.

## Goals

- Choose microphone and camera from inside the room, without rejoining.
- The choice survives the next debate on the same machine.
- The moderator's mic and camera controls read as controls.
- **A speaker can mute themselves during their own segment** — someone is at
  the door, or about to sneeze. Added 2026-12-01 at Chris's direction, after
  the first draft ruled it out.

## Non-goals

- **Cross-machine sync.** Decided against on 2026-12-01: a `deviceId` is scoped
  to one origin on one machine, so an id saved on a laptop selects nothing on a
  desktop. Making it portable means storing the device *label* too and matching
  on it — a table, a route and a best-effort match. The pain was within one
  machine. Revisit if that changes.
- **A pre-join preview screen.** Chris chose in-room switching.
- Nothing further. Speaker self-mute was a non-goal in the first draft and is
  now a goal; see "Speaker self-mute" below for how it avoids fighting the
  schedule.

## Anti-goals

- 🔴 **No manual control that fights `useMicAutoPublish`.** A speaker's mic is
  driven by the segment schedule. A toggle that merely calls
  `setMicrophoneEnabled(false)` would be undone the next time the store
  changes, which is a button that silently stops working. Self-mute is
  therefore an *input to* the schedule, never a fight with it.
- 🔴 **A speaker must never be silently muted through their own segment.** The
  worst outcome here is someone muting for a sneeze, forgetting, and arguing
  for four minutes into a dead mic with the transcript recording nothing.
- 🔴 **The moderator's mic must stay default-off.** They sit in the room for the
  whole debate; defaulting it on would put their room noise into every
  speaker's segment and into the transcript under their name. The fix is that
  turning it on is obvious, not that it is already on.

## Constraints

- `useMicAutoPublish` calls `setMicrophoneEnabled(true/false)` on **every
  segment transition**, so a device choice has to survive repeated republishing.
  `room.switchActiveDevice(kind, deviceId)` persists the choice on the room and
  applies to later publishes; setting a device per-publish would not.
- `DebateRoom.tsx:61` is `<LiveKitRoom connect video>`, so the camera is
  acquired at connect. The saved device must be passed as a capture default
  before connecting, or the first seconds use the wrong camera and then switch.
- Device **labels are empty strings until permission is granted**, so the list
  has to be re-enumerated after the first `getUserMedia` or it shows blanks.
- A saved device can be gone (unplugged, different machine). Falling back to the
  system default is correct; an error is not.
- Browser storage can throw in private mode. Reads and writes are wrapped, and
  the room works with no saved preference at all.
- Moderator and speaker UIs are desktop-only in v1, so there is room for a menu.

## Approaches

1. **A "Devices" button in the room header** opening a settings panel.
   Conventional and easy to find, but it leaves the moderator's mic toggle
   exactly where it is, so the discoverability bug needs a second fix.
2. **Controls on your own tile** — the existing pill becomes a button with a
   caret, opening a menu with mute, camera and both device lists. **Chosen.**
   One change fixes both problems: the thing that looked like a label becomes a
   thing that obviously clicks, and the device lists arrive in the place a
   person already looks when their hardware is wrong.
3. A pre-join preview screen. Ruled out — Chris asked for in-room switching, and
   it would not help someone whose camera is wrong once the debate has started.

## The shape

On your **own** tile only, the status pill becomes a button with a caret. Other
participants' tiles are unchanged — still read-only status.

```
┌───────────┐
│    Mod    │
│ 🎤 Unmute ▾│     ← your tile: a button
└───────────┘

 ┌────────────────────────────┐
 │ 🎤  Unmute                 │   moderator only
 │ 📷  Turn camera off        │   moderator only
 │ ───────────────────────────│
 │ MICROPHONE                 │
 │   ◉ Logitech BRIO          │
 │   ○ MacBook Pro Microphone │
 │ CAMERA                     │
 │   ◉ Logitech BRIO          │
 │   ○ FaceTime HD Camera     │
 └────────────────────────────┘
```

- **Moderator** sees mute, camera toggle and both device lists.
- **Speaker** sees mute and both device lists. No camera toggle — the camera is
  not on the schedule and nobody asked for it.

## Speaker self-mute

A speaker's mic is the segment schedule's decision, so self-mute cannot be a
competing write to the same switch. It is a second input to the same decision:

```
shouldHaveMic = scheduleAllows(segment, role) && !selfMuted
```

`selfMuted` is client-only state. `useMicAutoPublish` already re-evaluates on
store changes and on `participantPermissionsChanged`; it now reads this flag
too, so muting takes effect through the existing path and nothing races.

Two rules keep it from becoming a trap:

- **It clears on every segment transition.** A new segment starts you live.
  Mute is for the next thirty seconds, not for the debate.
- **It is loud while it matters.** When a speaker is muted *during their own
  active segment*, their tile says so unmistakably — not a small pill. That is
  the only state where being muted costs them the floor.

It is deliberately not persisted anywhere: it is a within-segment working
state, the same reasoning as the rebuttal checkboxes (decision 05-05).

## How it works

- A `useDevicePreference` hook owns enumeration, the saved choice and the
  `devicechange` listener. It is the only thing that touches storage.
- Saved under one key in `localStorage`, holding an audio and a video
  `deviceId`. Reads and writes wrapped in `try/catch`; absent or unreadable
  means "use the default", never an error.
- On mount, the saved ids are passed to `LiveKitRoom` as
  `audioCaptureDefaults` / `videoCaptureDefaults` so the first publish already
  uses them.
- A change calls `room.switchActiveDevice(kind, deviceId)` and writes the new id
  to storage.
- Enumeration re-runs on `devicechange` and after permission is first granted.

## Left to the builder

- Menu styling within the existing dark palette, and the icons.
- Whether to hide a device list that has only one entry.
- Keyboard behaviour for the menu — it should be reachable and dismissible, and
  the repo already cares about this (the notes checklist has keyboard drag).

## Verification

Unit-testable: the preference store's read/write/fallback behaviour, and the
decision of which controls a role sees. The LiveKit device switch itself is
covered by the follow-up sitting, which already has to confirm #134 and B1–B3.
