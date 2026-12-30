/**
 * The stage box, the container query, and the tiles it produces.
 *
 * Reproduces `CockpitShell`'s nesting around `CockpitStage` — the 4px frame, a
 * 169px header, a 49px footer, the three columns at their real widths, `p-2`,
 * and `container-type: size` on the stage — then measures the box, which way
 * the query fired, and every tile, in both panel states.
 *
 * These are the numbers in
 * `docs/superpowers/specs/2026-12-30-stage-layout-design.md`. Re-run it when
 * the chrome around the stage changes height, and move the numbers in that
 * document if they move here.
 *
 *   node scripts/measure/measure.mjs
 */
import { playwright, pageUrl } from './browser.mjs';

const { chromium } = await playwright();
const file = pageUrl(process.argv[2] ?? 'stage-cq.html');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 812 } });
await page.goto(file);

const r = (id) => page.evaluate((i) => {
  const el = document.getElementById(i);
  const b = el.getBoundingClientRect();
  return { w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 };
}, id);

const flow = () => page.evaluate(() =>
  getComputedStyle(document.getElementById('inner')).gridAutoFlow);

for (const mode of ['folded', 'open']) {
  await page.evaluate((m) => {
    document.getElementById('shell').className = 'shell ' + m;
  }, mode);
  await page.waitForTimeout(100);

  const cstage = await r('cstage');
  const ratio = Math.round((cstage.w / cstage.h) * 100) / 100;
  console.log('--- panels ' + mode + ' ---');
  console.log('  container box   ', cstage.w + ' x ' + cstage.h, ' ratio ' + ratio);
  console.log('  query says      ', (await flow()) === 'row' ? 'WIDE (small tiles in a column)'
                                                             : 'NARROW (small tiles in a row)');
  console.log('  featured tile   ', JSON.stringify(await r('featured')));
  console.log('  small tile      ', JSON.stringify(await r('small1')));

  // the invariant: nothing below the fold
  const fits = await page.evaluate(() => {
    const stage = document.getElementById('stage');
    const sb = stage.getBoundingClientRect();
    const tiles = [...document.querySelectorAll('.tile')].map(t => t.getBoundingClientRect());
    return {
      scrolls: stage.scrollHeight > stage.clientHeight + 1,
      overflows: tiles.some(t => t.bottom > sb.bottom + 0.5 || t.right > sb.right + 0.5),
    };
  });
  console.log('  stage scrolls   ', fits.scrolls, '  any tile past the fold:', fits.overflows);
}

await browser.close();
