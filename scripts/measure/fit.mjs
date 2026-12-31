/**
 * How to centre a 16:9 tile in its cell without destroying the width rule.
 *
 * 🔴 The tile works today *because* it is a block-level box with `width: auto`:
 * the auto width fills the cell, the ratio gives the height, and a definite
 * `max-height` transfers back through the ratio to shrink the width. Make the
 * cell a flex or grid *centring* context and the box becomes an item,
 * `width: auto` becomes shrink-to-fit, and the tile collapses — `SpeakerTile`
 * with `fill` is `h-full w-full` and contributes no intrinsic size, so the
 * answer is zero.
 *
 * Five candidates against a cell wider than 16:9 and one taller. Three of them
 * fail. The table this prints is in the design document's section 5.
 *
 *   node scripts/measure/fit.mjs
 */
import { playwright, pageUrl } from './browser.mjs';

const { chromium } = await playwright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 812 } });
await page.goto(pageUrl('tile-fit.html'));

const rows = await page.evaluate(() => {
  const SHAPES = [{ w: 600, h: 200 }, { w: 400, h: 400 }];
  const out = [];
  for (const t of document.querySelectorAll('.tile')) {
    const k = t.dataset.k;
    const cand = k[0], si = +k[1];
    const cell = t.parentElement.getBoundingClientRect();
    const b = t.getBoundingClientRect();
    const r = (n) => Math.round(n * 10) / 10;
    out.push({
      cand,
      shape: SHAPES[si].w + 'x' + SHAPES[si].h,
      tile: r(b.width) + 'x' + r(b.height),
      ratio: b.height ? r(b.width / b.height) : 0,
      // gap above vs below, and left vs right: equal means centred
      vCentred: Math.abs((b.top - cell.top) - (cell.bottom - b.bottom)) < 1,
      hCentred: Math.abs((b.left - cell.left) - (cell.right - b.right)) < 1,
    });
  }
  return out;
});

const NAME = {
  a: 'A today: cell block, tile margin:auto',
  b: 'B cell grid, tile align-self:center',
  c: 'C cell grid, place-items:center',
  d: 'D cell flex-col, justify-content:center',
  e: 'E cell grid, tile margin:auto',
};
let last = '';
for (const r of rows) {
  if (r.cand !== last) { console.log('\n' + NAME[r.cand]); last = r.cand; }
  const ok = r.ratio > 1.77 && r.ratio < 1.79;
  console.log('   cell ' + r.shape.padEnd(8) +
    ' -> tile ' + r.tile.padEnd(13) +
    ' ratio ' + String(r.ratio).padEnd(6) + (ok ? '16:9 ok ' : 'WRONG   ') +
    ' vcentred ' + String(r.vCentred).padEnd(6) +
    ' hcentred ' + r.hCentred);
}
await browser.close();
