# Stage layout: feature the other person, and use the whole box

Issue [#216](https://github.com/EmpoweredVote/Empowered-Listening/issues/216).
Design settled with Chris on 2026-12-30, from the sitting of 2026-12-29.

## Intent

The cockpit's video area has three problems, all seen in one sitting.

1. **While you speak, the stage shows three equal tiles**, one of which is you.
   `wide = floorRole === viewerRole` (`DebateRoom.tsx:154`) and `stageLayout`
   returns `featured: null` for a wide stage. While *listening* the stage already
   does the right thing and Chris liked it: the person holding the floor is large.
   Holding the floor turns that off.

   > "when you are speaking, the other person should be larger and you should be
   > small (and the moderator should be small, too, if there is a separate one)."

2. **The box is not used.** Three tiles sit across the top third with roughly
   400px of black beneath them. Each tile is a 16:9 box capped by its cell's
   width, so a wide stage with few tiles wastes its height, and the tiles sit at
   the top rather than centred.

3. **The arrangement does not follow the box.** `CockpitShell` already resizes
   the stage column as the transcript and notes panels fold, but `CockpitStage`
   picks its arrangement from the seat count alone. Two tiles that should sit
   side by side in a wide stage should be stacked in a narrow one.

Underneath all three is one idea: **the stage should be about the person you are
talking to.** What you need to look at is their face, at the size the room can
afford, whether you are speaking or listening, and whichever panels you have open.

`lib/debate/stage-layout.ts` already argues this for cross-examination, where the
tie is broken away from the viewer because "what a debater needs to look at while
questioning or being questioned is the person on the other side of it". This
extends the same principle to a speech.

## Goals

- The debater who is **not** the viewer is the large tile, speaking or listening.
- The stage holds still across a pause, a prep and a gap between segments. The only things
  that move it are the viewer opening a panel, resizing the window, or using the picker.
- The stage fills the box it is given, on whichever axis has the room.
- The arrangement re-flows as the panels open and close, and as the window resizes.
- The viewer can choose the arrangement, and can turn other people's feeds off,
  and those choices survive the floor moving.

## Non-goals

- **Hiding your own tile.** Wanted, and deliberately out of scope: `TileControls`
  is the only microphone and camera control on the page, so hiding the tile strands
  someone muted with no way to unmute. It becomes possible once those controls have
  another home, which is its own piece of work and its own sitting. Follow-up issue
  to be opened; `stage-layout.ts` keeps enforcing the rule in the meantime.
- **Changing the 2:1 split** between the featured tile and the rest. It is already
  argued in `CockpitStage`'s docblock as what keeps the small row at head-and-shoulders
  size for cross-examination. It is a decision, not a default, and this work does not
  reopen it.
- **Cropping the picture to fill the box.** `object-contain` is deliberate; a camera
  that is not 16:9 letterboxes rather than losing its edges. The "fill the box and
  float your own tile on it" option was considered and rejected for this reason, and
  because it puts the only mute button on the page into a corner inset.
- **Anything in #219.** The moderator dropdown is the next issue and lands after this
  one. Nothing here may depend on it.
- **Who may end a segment**, which stays `listening.end_segment`'s call.

## Anti-goals

Any of these means the work failed, even if it technically works:

- **The stage rearranges itself while nobody touched it.** Five changes altered what
  the cockpit does mid-speech with no sitting between them, and #221 was a reversal:
  panels used to fold themselves when the floor moved to you, and Chris's collapsed
  mid-sitting at the one moment he had no attention to spare for working out why the
  screen had changed. A layout that re-flows when *the viewer* opens a panel is the
  goal; one that re-flows because the floor moved, or because a clock stopped, is this
  failure wearing a new hat. §1 turns this into a rule rather than an intention.
- **A tile below the fold.** Paid for once: a featured tile plus its row pushed both
  cross-examination participants off-screen, in the one phase where a debater most
  needs to see the other person.
- **A face too small to read, or a mute button too small to press.**
- **Featuring the viewer.** A debater watching themselves is the bug the CX tie-break
  exists to prevent.

## Constraints

- The height invariant, restated so it survives a second axis:
  **every track on the axis that is split is a `minmax(0, ...)` fraction of the box,
  and the other axis is a single `minmax(0, 1fr)` track.** So
  `featured + gap + rest = the box` by construction, whichever way the stage is cut,
  and no arrangement of seats can put a tile below the fold.
- A viewer's own tile can never be hidden. `stageLayout` enforces this itself rather
  than trusting its caller, because a stale hidden-feed list carrying the viewer's seat
  would otherwise strand them silently. Unchanged.
- A seat nobody has claimed still gets a tile. `debate_speakers` rows exist before
  anyone claims them, and a seat that silently vanished is how a debate ran recording
  nothing on 2026-12-02. Unchanged.
- **No test in this repo can see any of this.** jsdom has no layout engine. Whatever
  pins the rule has to pin it somewhere other than the paint.
- The cockpit is unconditionally dark (`bg-slate-950 text-slate-100`); it does not read
  the `dark` class. New chrome is measured for contrast through canvas, not regex.
- Desktop only. `middleware.ts` gates `/join/(speaker|moderator)/...` by user agent.

## The arithmetic that shapes the design

With the 2:1 split fixed, the featured *region* is `2/3 W x H` when the small tiles go
in a column and `W x 2/3 H` when they go in a row. The small tiles divide only the
remainder, so **they never affect how large the featured tile gets.** Fitting a 16:9 box
into each region and writing `r = 16/9`:

```
small tiles in a column:   featured width = min( 2W/3, H*r )
small tiles in a row:      featured width = min( W,    2H*r/3 )
```

Writing `a = W` and `b = H*r`, the column arrangement wins exactly when `a > b`. That is:

> **Put the small tiles in a column when the stage box is wider than 16:9, and in a row
> when it is not.**

The same comparison with `n` equal tiles (`min(W/n, H*r)` against `min(W, H*r/n)`)
crosses over at the same place. So **one threshold covers both arrangements and any
number of tiles** — two debaters, a separate moderator, a panelist later.

**But the two arrangements read that threshold in opposite directions, and this is the
easiest thing here to get backwards.** The featured arrangement's small tiles divide the
*complement* of the featured region, so their axis is the inverse of the box's; the
equal arrangement divides the *whole* box, so its axis follows the box directly.

| box is | featured tile | small tiles | equal tiles |
|---|---|---|---|
| wider than 16:9 | left | in a column beside it (`grid-auto-flow: row`) | side by side (`grid-auto-flow: column`) |
| not wider | on top | in a row beneath it (`grid-auto-flow: column`) | stacked (`grid-auto-flow: row`) |

An earlier draft of this document reused one pairing for both and had equal mode
exactly inverted. Measured below, so it cannot drift again.

### Measured, not estimated

Chromium 1440x812, against a static reproduction of the shell's nesting
(`border-4`, a 169px header, a 49px footer, the three columns at their real widths,
`p-2`, and `container-type: size` on the stage). Every figure below was read off
`getBoundingClientRect`, not computed by hand:

| panels | stage box | ratio | query fires | featured tile | small tile |
|---|---|---|---|---|---|
| both folded | 1328x574 | 2.31 | wide | 880x495 | 440x247.5 |
| both open | 616x574 | 1.07 | narrow | 616x346.5 | 304x171 |

Nothing scrolled and no tile crossed the fold in either. Today's arrangement in the
first of those gives 667x375.

🔴 **Those two rows are now the shipped component's own numbers**, taken by
`scripts/measure/stage-live.mjs` against `/preview/stage` once the work had landed, and
they are what the design is held to. The reproduction read **570** rather than 574,
because its hand-built header and footer came to 4px more chrome than the real ones; the
tile sizes are identical, both boxes being width-limited. The two tables below were taken
on the reproduction and still say 570, which is the box they were measured in.

The live pass also covers two panel states the reproduction never had — one panel open,
the other folded — at 956x574 (1.67) and 988x574 (1.72). Both are narrow, both give a
670.8x377.3 featured tile over 335.4x188.7 small ones, and the crossover therefore sits
between "one panel open" and "both folded", as the arithmetic says it should.

Equal tiles, same two boxes, both axes measured:

| box | 2 tiles side by side | 2 stacked | 3 side by side | 3 stacked |
|---|---|---|---|---|
| wide 1328x570 | **660x371** | 499x281 | **437x246** | 328x185 |
| narrow 616x570 | 304x171 | **499x281** | 200x112 | **328x185** |

The narrow row is why a pinned axis would be wrong: three tiles side by side in the
open-panel box is a 200x112 face, which is the failure this design exists to prevent.

The 8px gap is ignored in the rule. Carrying it moves the true crossover by about 0.6%
of the tile's width (at `H = 570` the two arrangements are within 4px of each other
there), which is below the resolution of the decision.

## Approaches

**A — one container query, no JavaScript.** `container-type: size` on the stage, a
`@custom-variant` in `globals.css` at `min-aspect-ratio: 16/9`, and the grid template
switches. `globals.css` already declares `landscape:` and `portrait:` this way, so there
is a house pattern. Re-flows on panel toggle, window resize and browser zoom identically,
with no state and nothing to keep in sync. Cost: the rule lives in a comment and nothing
pins it.

**B — measure, and decide in a pure module.** A `ResizeObserver` on the stage feeds
`stageArrangement({ width, height, ... })`, which returns grid templates. This is the
`overlay-placement.ts` pattern: `TileControls` measures with `getBoundingClientRect` and
hands the geometry to a tested pure function, for exactly this reason — jsdom cannot see
the paint, so the rule gets the test instead. Cost: new state and a render per resize
frame, to do arithmetic CSS does for free.

**C — A, plus a text guard. Chosen.** CSS switches at runtime; a pure module owns the
threshold as a named, documented constant; a test asserts `globals.css` carries that same
threshold. Same shape as `banking-sql.test.ts`, which guards a migration's text because no
mock can see the SQL.

C was chosen (*Chris, 2026-12-30*) because B's exactness buys nothing once the split is
fixed and the threshold is a single constant, and it pays for that with an observer and a
re-render on every resize frame. C keeps the pinned rule and removes the machinery.

A fourth was dropped before it reached him: deriving the box from the panel state
`CockpitShell` already knows. The viewport varies independently, so panel state alone does
not determine the ratio.

## The design

### 1. Who is featured — `lib/debate/stage-layout.ts`

`wide` retires. It only ever meant *do not feature anyone*, and the premise it rested on —
that holding the floor should flatten the stage — is what #216 reverses. It goes from
`stageLayout`'s input, from `CockpitStage`'s props, and from `DebateRoom.tsx:154` with its
comment.

🔴 **`floorRole` stops being the on/off switch for featuring, and this is a second change
to `DebateRoom`, not only to `stage-layout.ts`.** It is computed today only for a segment
whose status is `active`, so it is null through every pause, every gap between segments and
all of prep. That is invisible while the floor-holder sees a flat stage anyway — which is
exactly what `wide` did — and stops being invisible the moment featuring is on during your
own speech. Pressing Pause would flip the stage from opponent-large to all-equal and resize
every tile; the moderator's per-seat microphone control is offered **only** while paused,
so the tiles would move at the moment someone is reaching for one. That is this document's
first anti-goal arriving through the new rule.

Underneath it is a simplification worth stating plainly: **for a debater, "the debater who
is not me" does not change for the whole debate.** `floorRole` only ever decides a
*non-debating moderator's* tie-break. So featuring is on for the whole of a live debate,
and the floor is consulted for the tie alone.

The rule becomes:

- Before kickoff, and for a cancelled or completed debate: nothing is featured; equal tiles.
- Otherwise, featured is **the debater who is not the viewer**:
  - viewer is a debater: the other debater. This holds through speeches, cross-examination,
    prep, the gaps between segments and a pause — the person you are answering does not
    stop being that person because the clock stopped.
  - viewer is a non-debating moderator (or a panelist): both debaters qualify, so the tie
    breaks to the one holding the floor. With no floor running — a pause, prep, a gap — it
    holds **the most recent** floor rather than flattening, for the same reason. During
    cross-examination (`'both'`) nobody holds it uniquely, so it falls to stage order, which
    is the affirmative. That last part is exactly today's behaviour and is preserved
    deliberately.
  - the other debater's feed is hidden: **nothing is featured; equal tiles.**

Both of those are decisions, not defaults (*Chris, 2026-12-30*). On the last one: today the
fallback chain ends at the viewer's own seat, so a debater who hides their opponent is
handed a large mirror, and featuring yourself is the failure the CX tie-break was written to
prevent. Featuring the moderator instead was considered and dropped — it makes the chair the
main event as a consequence of hiding someone else. With two tiles left an equal row costs
nothing, and the case only arises when a viewer deliberately hid their opponent.

**What this needs that `stageLayout` does not have today.** "The most recent floor" is not
derivable from the current inputs, which carry only the active segment's `floorRole`.
Either `DebateRoom` resolves it before calling — it already holds every segment in
`storeSegments` and is the component that knows the debate's status — or `stageLayout`
takes the segment list. The first keeps the module pure and keyed on one value, matching how
`advanceSlot` is fed, and is the one to reach for first.

### 2. The axis — `globals.css` and `CockpitStage.tsx`

A wrapper inside `CockpitStage` carries `container-type: size`.

🔴 **It wraps only the tile region** — not the restore-chips row, and not the Layout
button if that ever costs a track rather than overlaying. The threshold has to be
measured on the box the tiles actually divide, or a chips row is enough to send the
query the wrong way near 16:9. The chips row is already an `auto` track in the same
grid today, so this is a real wrapper, not a formality.

Measured: `container-type: size` does **not** collapse the stage's height here. The
stage's height comes from the shell's flex row rather than from its content, and the
container held 570px in both panel states.

A `@custom-variant` in `globals.css` — call it `stage-wide` — applies at
`@container (min-aspect-ratio: 16/9)`. Two complete rule sets, each setting *both* axes
so neither can inherit a stale template from the other:

```
narrow (default)                     wide (stage-wide:)
outer  rows:    minmax(0,2fr)        outer  cols:    minmax(0,2fr)
                minmax(0,1fr)                        minmax(0,1fr)
       cols:    minmax(0,1fr)               rows:    minmax(0,1fr)
inner  auto-flow: column              inner  auto-flow: row
       auto-cols: minmax(0,1fr)              auto-rows: minmax(0,1fr)
```

The inner container uses `grid-auto-flow` with implicit tracks rather than
`repeat(n, ...)`. That removes the tile count from the CSS entirely, so the count never has
to reach a stylesheet, and it sidesteps whether `repeat(var(--n), ...)` parses.

The DOM does not change between the two: one outer grid holding the featured tile and one
inner container holding the rest. Only the templates flip, so a re-flow re-styles rather
than re-mounts, and no video track is torn down when a panel opens.

Equal-tile mode reads the same container query against one container, **in the opposite
direction**: `grid-auto-flow: row` (stacked) when narrow, `column` (side by side) when
wide. See the table in the arithmetic section — this is the pairing an earlier draft got
backwards, and the one the text guard below exists to pin.

### 3. The threshold's guard — a pure module plus a text test

A small module owns the constant and says why, in the terms of the arithmetic above. A test
reads `app/globals.css` and asserts the `@custom-variant` carries that same ratio.

🔴 **The guard pins both complete rule sets, not just the number.** The number was never
the thing most likely to be wrong — the axis pairing was, and an earlier draft of this
document proved it by inverting equal mode. A guard that checks only `16/9` would have
passed that draft. So it asserts, for each of the four containers (outer and inner, equal
and featured), which flow or template each of the two rule sets gives it. That is also the
only thing in the suite that can catch a half-edited stylesheet leaving one axis inheriting
a stale template, which §2 explicitly designs against.

Neither the module nor the guard can see the paint. Together they stop the rule drifting
silently, which is the failure mode a comment alone has.

### 4. The picker — `CockpitStage.tsx`

A `Layout` button on the stage, top-right, opening a popover. Not in the header: #219 has
not landed and nothing here may depend on it.

The popover holds:

- **Arrangement**, a three-way segmented control with diagram icons rather than words,
  because the words change meaning with the axis ("right" becomes "below" in a narrow
  stage). Accessible names carry the full sentence.
  - *small tiles after the featured one* (right, or below) — the default
  - *small tiles before the featured one* (left, or above)
  - *equal tiles*
- **Feeds**, one toggle per seat. This surfaces the hide control that already exists and
  already works — `canHideSeat` shipped — because what failed in the sitting was finding a
  16px eye in the corner of a video, not the function behind it. The viewer's own seat is
  listed and disabled, with the reason given in words: its tile carries the microphone
  control.

The eye on each tile stays. It is the one-press path and the picker is the discoverable one.

The restore chips above the stage stay too, although they cost vertical space, which is the
scarce thing here. Without them a hidden feed is invisible until somebody opens the picker,
and a feed you forgot you hid is worse than a row of chips.

State is `useState` on `CockpitStage`, alongside `hiddenIds`: per debate, not persisted, not
reset when the floor changes. Same lifetime and the same reason — not wanting to watch the
moderator is not a per-segment opinion, and neither is preferring your tiles on the left.

### 5. Centring — `CockpitStage.tsx`

The tile wrapper is a plain block, so `m-auto` on the 16:9 box inside it centres
horizontally only and the tile rides the top of its cell.

🔴 **The obvious fix breaks the width rule, and this was measured rather than reasoned.**
The 16:9 box works today *because* it is a block-level box with `width: auto`: the auto
width fills the cell, the ratio gives the height, and a definite `max-height` transfers
back through the ratio to shrink the width. Make the cell a flex or grid *centring*
context and the box becomes a flex/grid item, `width: auto` turns into shrink-to-fit, and
the tile collapses to its content — which, since `SpeakerTile` with `fill` is `h-full
w-full` and contributes no intrinsic size, is **zero**.

Five candidates, measured in Chromium against a cell wider than 16:9 (600x200) and one
taller (400x400):

| cell | tile | 600x200 | 400x400 | verdict |
|---|---|---|---|---|
| block, `margin: auto` (today) | | 355x200 | 400x225, **not** v-centred | today's bug |
| grid, `align-self: center` | | 355x200 | 400x225, v-centred | **chosen** |
| grid, `place-items: center` | | 0x0 | 0x0 | collapses |
| flex column, `justify-content: center` | | 600x200 at **3:1** | 400x225 | flattens |
| grid, `margin: auto` | | 0x0 | 0x0 | collapses |

So: **the cell becomes a grid, and the tile gets `align-self: center` and nothing else.**
`justify-self` stays at its default `stretch`, which is what keeps `width: auto` filling
the cell and lets the transferred max-width shrink it. `margin: auto` must go — an auto
margin on a grid item disables stretch, which is exactly how two of the candidates reached
zero.

The flex-column result is worth keeping: a 600x200 cell produced a 3:1 tile. That is the
existing docblock's warning about forcing the width, reproduced, and it is the reason the
no-width-class rule stays untouched.

⚠ **One residual, accepted.** With `justify-self: stretch` the tile is left-aligned rather
than centred in the rare case where its cell is *wider* than 16:9. Given the container
query picks the axis, that only happens on a stage box wider than about 2.67:1 — beyond
both measured cases (2.33 and 1.08), reachable on an ultrawide. Centring it there would
cost the width rule, which matters everywhere. Noted rather than fixed.

## Things this must not quietly revise

Each of these is argued in its module's docblock. Read the docblock before touching the
module; three were reversals decided in a sitting, not tidy-ups.

| # | What it decided | Where |
|---|---|---|
| 214 | The seat a chair who debates did not join on is hidden from the stage | `DebateRoom.tsx`, `redundantChairSeatIds` |
| 215 | The clock and burn-down bar live in the running rail box | `SegmentRail.tsx` |
| 218 | A chair who debates gets the debater's surfaces | `DebateRoom.tsx` |
| 220 | An interim transcript line expires | `TranscriptPanel` |
| 221 | Panels keep the state the speaker left them in when the floor changes | `cockpit-focus.ts` |

#214 and #221 are the two this work touches the same files as. #214 decides how many tiles
the stage sees at all, and this design depends on it: a two-person sitting is two tiles
*because* of it. #221 is the precedent the picker's state follows.

## Verification

Nothing here can be proved by the suite. What the suite can hold:

- `stage-layout.test.ts` — the featured rule, including the moderator's tie-break, CX, the
  hidden-opponent case and the unclaimed seat.
- the threshold's text guard against `globals.css`, pinning both rule sets for all four
  containers as described above.
- `CockpitStage.test.tsx` — that the DOM is **one** shape, carries the size container
  around the tile region only, and that the data attributes still say what is featured.
  (An earlier draft asked this test to compare "both arrangements". Under approach C there
  is only one DOM — the arrangements differ by which CSS rule set wins, and jsdom evaluates
  no container query. That line was a leftover from approach B.)

What has to be checked by looking, against the live baseline:

1. Three tiles, both panels folded, during a speech the viewer is giving — the other
   debater large, the viewer and the moderator small, nothing below the fold.
2. The same, both panels open — the small tiles have moved to a row.
3. Opening one panel mid-speech re-flows and nothing else moves.
4. Two tiles (a chair who debates), both box shapes.
5. Cross-examination, both panels folded — the case that put tiles below the fold before.
6. Each picker option, and a hidden feed restored.
7. **Press Pause mid-speech. Nothing on the stage may move** — not the featured seat, not
   the axis, not a tile's size. Then Resume, same. This is the §1 decision, and it is the
   one check that is about something *not* happening.
   🔴 **For a given panel state.** A pause deliberately reopens a panel the speaker folded by
   hand (#221, `cockpit-focus.ts`), which widens the stage box, so in a folded state the tiles
   really do resize when the clock stops — that is the other design's rule arriving, not this
   one breaking. Set the panels, pause, set them again, then compare.
   `scripts/measure/stage-live.mjs` does exactly that, which is why it can assert that every tile
   rect is identical across the toggle.
8. The gap between segments and a prep, from the moderator's seat — the last floor is still
   featured rather than the stage flattening.
9. Contrast on the new chrome, measured through canvas.

🔴 **Two different bars, and the plan must not conflate them.** This repo has no e2e
script and no Playwright dependency — `npm test` is vitest only. Playwright 1.62 is
installed globally with chromium, which is how the measurements in this document were
taken, and it is never pointed at the operator's live browser.

- **Geometry and contrast are measurable now, headlessly**, with no debate and no LiveKit:
  checks 1 to 8 are box sizes, tile sizes, fold behaviour, the query firing and what stays
  put across a status change, and the reproduction used for this document already covers
  that shape. Check 9 is measured through canvas.
- **"A face too small to read" and "a mute button too small to press" are not.** A
  harness renders `SpeakerTile` with no participant, so it shows a "Waiting..." tile: no
  face, no real camera aspect ratio, and `TileControls` only appears on a local
  participant's own tile. Those two anti-goals are a judgement at a sitting, from the
  measured tile sizes, and the plan should say so rather than claim them green.

So the builder's pass ends with the geometry proven and the two human judgements
outstanding, not with the work declared verified.

## Left to the builder

- Whether the harness that produces the render is a dev-only route (`*.dev.tsx`, which
  `pageExtensions` already keeps out of a production build, as `/dev-sign-in` does) or
  something else. `SpeakerTile` needs a LiveKit context, so a real debate is not the only
  way to get a true render — but any stand-in seats follow the repo's rule: one module under
  `mocks/`, with the header naming what it stands in for, listed in the PR.
- The exact icons in the segmented control, and the wording of the accessible names.
- Where the popover anchors and which way it opens. `overlay-placement.ts` already solves
  this problem for `TileControls` and is the first thing to look at.
Settled since the first draft, by measurement, and no longer the builder's to decide: that
`container-type: size` holds its height here, the centring mechanism in §5, and the
numbers in the arithmetic section.
