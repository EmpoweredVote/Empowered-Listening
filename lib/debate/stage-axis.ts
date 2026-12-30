/**
 * The threshold that decides which way the cockpit stage is cut.
 *
 * **Put the small tiles in a column when the stage box is wider than 16:9, and
 * in a row when it is not.**
 *
 * The arithmetic, because the number on its own is not checkable. The 2:1
 * split between the featured tile and the rest is fixed (it is what keeps the
 * small row at head-and-shoulders size for cross-examination), so the featured
 * *region* is `2W/3 x H` when the small tiles go in a column and `W x 2H/3`
 * when they go in a row. The small tiles divide only the remainder, so they
 * never affect how large the featured tile gets. Fitting a 16:9 box into each
 * region, with `r = 16/9`:
 *
 *     small tiles in a column:   featured width = min( 2W/3, H*r )
 *     small tiles in a row:      featured width = min( W,    2H*r/3 )
 *
 * Writing `a = W` and `b = H*r`, the column arrangement wins exactly when
 * `a > b` — that is, when the box is wider than 16:9. The same comparison with
 * `n` equal tiles (`min(W/n, H*r)` against `min(W, H*r/n)`) crosses over at the
 * same place, so **one threshold covers both arrangements and any number of
 * tiles**.
 *
 * 🔴 **The two arrangements read it in opposite directions**, and that is the
 * easiest thing here to get backwards. A featured arrangement's small tiles
 * divide the *complement* of the featured region, so their axis is the inverse
 * of the box's; equal tiles divide the *whole* box and follow it directly. An
 * earlier draft of the design document reused one pairing for both and had
 * equal mode exactly inverted.
 *
 * | box is | featured tile | small tiles | equal tiles |
 * |---|---|---|---|
 * | wider than 16:9 | left | in a column beside it (`grid-auto-flow: row`) | side by side (`column`) |
 * | not wider | on top | in a row beneath it (`grid-auto-flow: column`) | stacked (`row`) |
 *
 * The 8px gap is ignored. Carrying it moves the true crossover by about 0.6%
 * of a tile's width — at a 570px-tall box the two arrangements are within 4px
 * of each other there — which is below the resolution of the decision.
 *
 * 🔴 **Nothing in the app imports this.** The switch itself is a container
 * query in `app/globals.css`; no JavaScript measures the box, which is the
 * whole of approach C (*Chris, 2026-12-30*). This module exists so the number
 * and the argument have one written home, and so
 * `stage-axis-css.test.ts` can hold the stylesheet to it. That guard is the
 * only thing in the suite that can catch a half-edited stylesheet, because
 * jsdom evaluates no container query and the measurement scripts are run by
 * hand.
 *
 * Measured, not estimated — Chromium 1440x812, by `scripts/measure/stage-live.mjs`
 * against the shipped component at `/preview/stage`: both panels folded gives a
 * 1328x574 box (ratio 2.31, wide) and both open gives 616x574 (ratio 1.07,
 * narrow). One panel open is 956x574 (1.67) or 988x574 (1.72), both narrow, so
 * the crossover sits between one panel open and both folded. The static
 * reproduction these numbers were first taken from read 570 rather than 574 —
 * its hand-built chrome was 4px taller than the real thing — and the design
 * document says which table came from which.
 */

/** As written in the `@custom-variant stage-wide` declaration in `app/globals.css`. */
export const STAGE_WIDE_ASPECT_RATIO = '16/9';
