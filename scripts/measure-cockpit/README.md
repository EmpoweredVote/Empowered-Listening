# Measuring the cockpit's layout

🔴 **No test in this repo can see a layout defect.** jsdom has no layout engine, so every
`*.test.tsx` under `components/debate/cockpit/` is green on a page that does not fit on a
screen. On 2026-12-02 the cockpit shipped 13812px tall against an 808px viewport — the footer
holding "I'm finished" ended up 13808px down — with a full green test run behind it.

This directory is the only check that the page still fits. It renders the cockpit's DOM in
headless Edge at a fixed viewport, against the stylesheets the app actually serves, and reads
the geometry back out of the document.

```
node scripts/measure-cockpit/run.mjs --size 1512x900
node scripts/measure-cockpit/run.mjs --size 1024x768 --state errors
node scripts/measure-cockpit/run.mjs --all                        # 5 states × 2 sizes
node scripts/measure-cockpit/run.mjs --self-test                  # prove the rig still sees PR #155
node scripts/measure-cockpit/run.mjs --all --screenshot ./shots   # one PNG per state per size
```

It exits non-zero if any state scrolls the page, overflows the stage or pushes the footer off
screen.

## The stylesheets are the whole point

🔴 **The fixture links the compiled Tailwind sheet *and* `@livekit/components-styles`, in the
order Next serves them.** That ordering is the entire cause of PR #155:
`@livekit/components-styles` defines `.lk-room-container { height: 100% }`, Next serves it
*after* Tailwind, and one class each means source order decides — so `h-screen` lost.
`height: 100%` against a `<body>` with no height is `auto`, the room grew with the transcript,
every `h-full` beneath it collapsed, and the footer went thousands of pixels down the page.

**A fixture with only the Tailwind sheet reproduces nothing and would have cleared that page.**
`--self-test` renders the fixture with `h-screen` in place of the inline `height: 100dvh` that
`DebateRoom` now carries, and fails if the page does *not* blow up — a rig that cannot see the
original defect cannot clear the current page either.

### Refreshing them

`run.mjs` lifts both sheets out of `.next/static/chunks` on every run, in the order
`.next/server/app/join/speaker/[debateId]/page_client-reference-manifest.js` lists them, and
stages them beside a copy of the fixture in a temp directory. **There is no checked-in copy to
go stale** — to refresh, rebuild:

```
npm run build
node scripts/measure-cockpit/run.mjs --all
```

A run without a build fails with a message saying so. The runner also refuses to report numbers
if the second sheet does not define `.lk-room-container`, because then the ordering it is
supposed to be testing has changed.

`--keep` leaves the staged directory in place and prints its path, so you can open
`fixture.html` from there in a real browser and poke at it. Opening the copy in this repo
directly gets you an unstyled page, on purpose.

## Two guards, because the fixture is a copy

🔴 **A hand-copied fixture can measure a page that no longer exists.** Both of these run before
anything is staged or launched, and both refuse to print a number rather than print a wrong
one.

### 1. The source invariants

Delete `style={{ height: '100dvh' }}` from `DebateRoom.tsx` and — without this guard — every run
here stays green, self-test included, because the fixture carries its own copy of the fix. That
is the same shape as the defect the rig exists to catch.

So `run.mjs` reads the real sources and checks that the load-bearing declarations the fixture
assumes are still there.

🔴 **Each token is pinned by a count, and matched against the code with the comments stripped
out.** Presence alone guards nothing:

- `shrink-0` is on the footer *and* on a zone's header row, so deleting it from the footer —
  exactly the fixed chrome the list claims to protect — left a presence check happy.
- `aspect-video`, `max-h-full` and `@livekit/components-styles` are each named in the doc
  comment that explains them, so a presence check passed on the prose after the code had gone.

Counts are also the **least brittle** thing available: they do not care about line wrapping,
about Prettier, or about the order of classes inside a `className`, all three of which a longer
"distinctive fragment" would break on. (Verified: rewrapping the footer onto three lines and
reversing its class order leaves every count unchanged.) A guard that trips on formatting gets
deleted by the first person it annoys, and then we are back to measuring our own fixture.

A count wrong in **either** direction fails. Gaining a `shrink-0` is a real event here — the
page grew a piece of fixed chrome, which is exactly what the fixture has to follow.

| file | token × count | what it pins |
|---|---|---|
| `DebateRoom.tsx` | `height: '100dvh'` ×1, `import '@livekit/components-styles'` ×1 | the PR #155 fix; the import that puts the LiveKit sheet in the order the fixture reproduces |
| `CockpitShell.tsx` | `h-full` ×1, `flex-col` ×3, `min-h-0` ×3, `flex-1` ×3, `shrink-0` ×2 | the full-height column, its shrinkable middle, and the footer + zone header as fixed chrome |
| `CockpitHeader.tsx` | `shrink-0` ×2, `min-w-0` ×1 | the header taking its own height from the stage; the rail narrowing before the slot does |
| `SegmentRail.tsx` | `h-4` ×1 | the reserved elapsed line under every box |
| `AdvanceSlot.tsx` | `min-w-[9rem]` ×1, `shrink-0` ×1 | the slot's reserved width, which every rail-box number assumes |
| `BonusPools.tsx` | `flex-1` ×1 | the two pools sharing the row evenly |
| `PrepControls.tsx` | `h-7` ×1 | the reserved prep row — why its failure line costs the header nothing |
| `EndDebateControl.tsx` | `truncate` ×1 | the status line clipping rather than adding a line to the footer |
| `CockpitStage.tsx` | `minmax(0,` ×5, `aspect-video` ×1, `max-h-full` ×1 | rows as fractions of the zone, tiles capped against their cells |

`node scripts/measure-cockpit/run.mjs --tokens` prints the counts as they are now, so updating
this list after a deliberate change is mechanical — once the fixture itself has been brought
across.

**What this does and does not cover.** It covers the declarations that decide **page height**
(the inline room height, the shell's full-height column, the header as fixed chrome, the
reserved rail and prep rows, the capped stage) and the two that decide whether a line can *grow*
a row rather than sit in reserved space (`truncate` on the end status, `min-w-[9rem]` on the
slot). Remove any of those and this guard fails before a number is printed. It is **not** a
substitute for re-copying the fixture: a change that only moves something sideways, restyles it,
or adds content inside an already-reserved box passes here and still needs the fixture updating
by hand.

### 2. The build is newer than the sources

🔴 **Tailwind compiles only the classes it saw at build time.** A component that gains a class
after the last build has no rule for it in the sheet, so the fixture renders that one thing
unstyled and the measurement is silently wrong.

`run.mjs` compares the compiled Tailwind chunk's mtime against the newest mtime among **all nine
files in the table above**, and refuses to run when the build is older — naming each stale file
and both timestamps. **To clear it: `npm run build`.** Note that `git checkout` of one of those
files is enough to trip it, which is correct: the sheet really was compiled from something else.

**Known limit:** mtime can pass when it should not — a `cp -p` restore keeps the old timestamp,
and an edit made while the build is running lands before the sheet is written. A content hash of
the nine sources, recorded at build time and compared here, would be the fully correct check.
Graded minor, and left for whoever needs it.

## What the fixture is

A hand-written copy of the cockpit's DOM, not the React tree. A real sitting would need seats,
tokens, the `listening_moderator` role, an egress to tear down afterwards, and a way to stage
each slot state on demand — and the states that stress the header most (prep running, Repeat
beside the slot, an error beside both) are the hardest of all to stage.

The classes are copied from these files. **When one of them changes its layout classes, copy
them across:**

| source | what it contributes |
|---|---|
| `components/debate/DebateRoom.tsx` | the `LiveKitRoom` element and its inline `height: 100dvh` |
| `components/debate/cockpit/CockpitShell.tsx` | the frame, the three-column grid, the footer |
| `components/debate/cockpit/CockpitHeader.tsx` | topic + clock, the rail row, the pools row |
| `components/debate/cockpit/SegmentRail.tsx` | the seven boxes |
| `components/debate/cockpit/AdvanceSlot.tsx` | the slot, Repeat, the failure line under them |
| `components/debate/cockpit/BonusPools.tsx` | both pools, and the draining treatment |
| `components/debate/cockpit/PrepControls.tsx` | the prep buttons and their failure line |
| `components/debate/cockpit/CockpitStage.tsx` | a featured tile over a row of two |
| `components/debate/cockpit/EndDebateControl.tsx` | the footer controls and the status line |

🔴 **Neutral labels only** — "Affirmative speaker", "Negative speaker", filler transcript lines.
CLAUDE.md's *Real data, current code*: never real-looking names, topics or quotes, not even as
placeholders. The only thing the layout cares about is that each string is long enough to make
its container truncate or wrap the way the real one does.

States (`--state`), all with 200 transcript lines and a mid-debate rail (three done, NC
running, three upcoming):

- `moderator` — the baseline: End segment + Repeat NC in the slot, both prep buttons, idle
  End debate.
- `prep` — prep running for the negative: the big clock is the prep clock, **End prep** in the
  pools row and **End segment** still in the rail slot.
- `errors` — the tallest the header gets: `AdvanceSlot`'s failure under the rail row,
  `PrepControls`' failure in the pools row, and one pool draining ("using bonus time").
- `ended` — `EndDebateControl` in its terminal success state, with the status line.
- `debater` — not the moderator: no Repeat, no prep buttons, no End debate.

## The numbers

Measured 2026-12-02 on `feat/cockpit-controls` at `904c02e`, Edge 158.0.4370.45 headless, 200 transcript
lines. Viewports are the real `innerWidth × innerHeight` — `--window-size` is the *window*, and
headless Edge still subtracts 24×92 of chrome, so `run.mjs` calibrates once and corrects.

### 1512 × 900

| state | doc height | page scrolls | footer bottom | stage overflows | header | footer | rail box | slot |
|---|---|---|---|---|---|---|---|---|
| moderator | 900 | **no** | 896 | **no** (644/644) | 205 | 43 | 174.5 | 190.4 |
| prep | 900 | **no** | 896 | **no** (644/644) | 205 | 43 | 174.5 | 190.4 |
| errors | 900 | **no** | 896 | **no** (629/629) | 220 | 43 | 173.9 | 194.5 |
| ended | 900 | **no** | 896 | **no** (644/644) | 205 | 43 | 174.5 | 190.4 |
| debater | 900 | **no** | 896 | **no** (654/654) | 205 | 33 | 181.1 | 144 |

### 1024 × 768

| state | doc height | page scrolls | footer bottom | stage overflows | header | footer | rail box | slot |
|---|---|---|---|---|---|---|---|---|
| moderator | 768 | **no** | 764 | **no** (512/512) | 205 | 43 | 104.8 | 190.4 |
| prep | 768 | **no** | 764 | **no** (512/512) | 205 | 43 | 104.8 | 190.4 |
| errors | 768 | **no** | 764 | **no** (497/497) | 220 | 43 | 104.2 | 194.5 |
| ended | 768 | **no** | 764 | **no** (512/512) | 205 | 43 | 104.8 | 190.4 |
| debater | 768 | **no** | 764 | **no** (522/522) | 205 | 33 | 111.4 | 144 |

Document height equals the viewport in every state at both sizes; the footer's bottom edge is
4px above it, which is the shell's `border-4`. **The page does not scroll and the stage does
not overflow anywhere measured.** The design's fourth anti-goal holds.

The self-test, for contrast: with `h-screen` instead of the inline height the same fixture
measures **18676px** against a 900px viewport, with the footer 18672px down.

### What the header costs

The header is 205px in every state but `errors`, which is 220px — `AdvanceSlot`'s failure line
sits in a `flex-col` under the slot and is the only thing in the header that is *not* in
reserved height, so it adds 15px. `PrepControls`' failure and the draining pool's "using bonus
time" line both land inside height that was already reserved and cost nothing. The stage
absorbs the 15px (644 → 629 at 1512, 512 → 497 at 1024).

### The five questions task 7 was asked

1. **Rail boxes at 1024.** 104.8px each (104.2 with the wider error-state slot; 111.4 for a
   debater, whose slot has no Repeat). The abbreviation is not clipped at any size — `px-3`
   leaves ~80px for a string whose longest member, `1AR`, needs ~33px at `text-sm` with
   `tracking-wide`. Checked further down as well: at 872px, the width below which `CockpitShell`
   says a horizontal scrollbar appears, boxes are 82.5px and still not clipping. Readability is
   not the constraint here; the elapsed-time line beneath (`6:14`) is the widest thing in the
   box and also fits.
2. **`EndDebateControl`'s status line.** "Debate ended. Video stream, recording and
   transcription released." renders at its full 351px, `clientWidth` = `scrollWidth`, **not
   truncated at either size.** The footer has 710px of slack at 1512 and 222px at 1024 (content
   width minus the End controls, the gap, and the 215px shortcut hint). The earlier report of
   truncation does not reproduce in the success state; what *will* truncate is the `failed`
   state, whose message is a server-supplied reason of unbounded length — and that is the
   deliberate `truncate`, so the footer cannot grow.
3. **Both error states at once.** Measured as the `errors` state above, with a draining pool
   on top. Header 220px, 15px over baseline, absorbed by the stage. No scroll at either size.
4. **A debater's footer.** 33px — `py-2` (16) + `border-t` (1) + a 16px line of shortcut hint —
   against 43px for the moderator's. So the strip costs 33px and saves 10px over a footer that
   has something in it. Note the matching cost at the other end: `PrepControls` reserves `h-7`
   (28px) that is entirely empty for a debater, who gets no prep buttons. ~61px of a debater's
   screen is chrome holding one line of grey hint text.
5. **Prep: End prep and End segment together.** Both render, neither is clipped. They *do*
   read as distinct, and not because of the wording: **End segment** is a filled emerald
   button 32px tall in the rail row (top 70, right edge 920.3 at 1024); **End prep** is a small
   outlined button 22px tall in the pools row (top 175, right edge 1004). 105px apart
   vertically, 84px offset horizontally, and different weight.

   The weaker distinction is the one nobody asked about: **End prep sits directly beneath
   `Repeat NC`**, sharing a right edge to the pixel (1004 at 1024, 1492 at 1512), in the same
   small outlined treatment, 105px apart. During prep the moderator's two outlined buttons are
   the retake and the thing that gives the speaker their clock back, in one column. See
   `prep-1024x768.png` from `--screenshot`. A design question, not a layout defect — reported,
   not fixed.

## Scope

🔴 **If this script reports a scroll or an overflow, report it — do not fix it here.** The
measurement is the task; routing the defect is the reader's.
