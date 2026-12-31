/**
 * Which axis equal tiles want, in each of the two real stage boxes.
 *
 * 🔴 This exists because an early draft of the design document had equal mode
 * inverted — it reused the featured arrangement's pairing, and the featured
 * arrangement's small tiles divide the *complement* of the featured region, so
 * their axis is the inverse of the box's. Equal tiles divide the whole box and
 * follow it directly. Side by side in the narrow box gives a 200x112 face.
 *
 *   node scripts/measure/equalrun.mjs
 */
import { playwright, pageUrl } from './browser.mjs';

const { chromium } = await playwright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
await page.goto(pageUrl('equal.html'));

const rows = await page.evaluate(() =>
  [...document.querySelectorAll('.box')].map(box => {
    const [bi, flow, n] = box.dataset.k.split('|');
    const t = box.querySelector('.tile').getBoundingClientRect();
    return { bi: +bi, flow, n: +n,
             w: Math.round(t.width * 10) / 10, h: Math.round(t.height * 10) / 10 };
  }));

const BOX = ['WIDE   1328x570 (panels folded)', 'NARROW  616x570 (both panels open)'];
const FLOW = { flowcol: 'auto-flow column = side by side', flowrow: 'auto-flow row    = stacked     ' };

for (const bi of [0, 1]) {
  console.log('\n' + BOX[bi]);
  for (const n of [2, 3]) {
    const cands = rows.filter(r => r.bi === bi && r.n === n);
    const best = cands.reduce((a, b) => (a.w * a.h >= b.w * b.h ? a : b));
    for (const c of cands) {
      console.log('   ' + n + ' tiles  ' + FLOW[c.flow] +
        '  -> ' + (c.w + 'x' + c.h).padEnd(13) +
        (c === best ? '  <-- bigger' : ''));
    }
  }
}
await browser.close();
