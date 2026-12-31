/**
 * The cockpit stage, measured on the shipped component and the shipped
 * stylesheet (#216).
 *
 * 🔴 Playwright is NOT a dependency of this repo and must not become one.
 * `npm test` is vitest only, nothing in this folder runs in CI, and this
 * script is run by hand. It resolves Playwright through `browser.mjs`, which
 * finds a global install.
 *
 *   npm run dev                              # in one shell
 *   node scripts/measure/stage-live.mjs      # in another
 *
 * `STAGE_PREVIEW_URL` overrides the address (default
 * http://localhost:3000/preview/stage).
 *
 * 🔴 The other scripts here measure `stage-cq.html`, a hand-written
 * reproduction of the shell's nesting. That is the design document's record
 * and stays as it is; it cannot say that the component and the stylesheet
 * landed. This one drives `app/preview/stage/page.dev.tsx`, which renders the
 * real `CockpitShell` with the real `CockpitStage` inside it.
 *
 * What it reads, for every {panel combination} x {seats} x {segment}: the
 * stage box and its ratio, which rule set the container query chose, the
 * featured seat, and every tile's rect. It raises on:
 *
 *   - a tile whose bottom is more than 0.5px below the box's bottom
 *     (the below-the-fold anti-goal);
 *   - a tile narrower than 200px (the 200x112 face this design exists to
 *     prevent);
 *   - a featured seat equal to the viewer's own, in any combination;
 *   - a container query that disagrees with the measured ratio;
 *   - the pause invariant: every tile rect identical across the clock toggle.
 *
 * ⚠ **The pause invariant is measured with the panel state re-applied on both
 * sides of the pause**, and that is not a fudge — it is #221. A pause
 * deliberately reopens both panels for anyone who folded one by hand
 * (`lib/debate/cockpit-focus.ts`), so in the three folded combinations the
 * stage *does* get wider when the clock stops, because the panels gave the
 * width back. That is the other design's rule, not this one's. What #216 says
 * must not move is the stage itself — the featured seat, the axis, the tile
 * sizes — for a given box. So each half sets the panels, then measures.
 *
 * Then contrast, on the Layout button and every control in the open popover:
 * `color`, `background-color` and `opacity` composited up the ancestor chain
 * onto a canvas and read back with `getImageData`. 🔴 Measured through canvas,
 * not regex, with opacity multiplied in — an `opacity` on a group containing
 * text is always a bug. Text must reach 4.5:1, an icon or a selected ring 3:1.
 */
import { playwright } from './browser.mjs';

const URL = process.env.STAGE_PREVIEW_URL ?? 'http://localhost:3000/preview/stage';

/** The window a 1440x900 screen gives a page, as in the design document. */
const VIEWPORT = { width: 1440, height: 812 };

const PANELS = [
  { key: 'both folded    ', transcript: false, notes: false },
  { key: 'both open      ', transcript: true, notes: true },
  { key: 'transcript only', transcript: true, notes: false },
  { key: 'notes only     ', transcript: false, notes: true },
];
const SEATS = ['3', '2'];
/** `gap` has no running clock, so the pause invariant is not asked of it. */
const SEGMENTS = [
  { key: 'speech', pausable: true },
  { key: 'cx', pausable: true },
  { key: 'gap', pausable: false },
];

const MIN_TILE_WIDTH = 200;
const FOLD_TOLERANCE = 0.5;
const WIDE = 16 / 9;

const failures = [];
function fail(where, message) {
  failures.push(`${where}: ${message}`);
  console.log(`   ✗ ${message}`);
}

const r1 = n => Math.round(n * 10) / 10;

async function setToggle(page, name, value) {
  const attr = `data-preview-${name}`;
  const current = await page.getAttribute(`[${attr}]`, attr);
  if (current !== value) await page.click(`[data-preview-set="${name}:${value}"]`);
  await page.waitForSelector(`[${attr}="${value}"]`);
  // 🔴 And then wait for the STORE to carry it. The toggle attribute is
  // written from React state in the commit the click causes; the debate store
  // is written from an effect one commit later, and the shell reads the store.
  // A gate on the attribute alone can resolve while the stage still shows the
  // previous combination, so the numbers printed would belong to it.
  await page.waitForSelector('[data-preview-ready="true"]', { state: 'attached' });
}

async function setPanels(page, want) {
  for (const zone of ['transcript', 'notes']) {
    const collapsed = await page.getAttribute(`[data-zone="${zone}"]`, 'data-collapsed');
    if ((collapsed === 'false') !== want[zone]) await page.click(`[data-zone-toggle="${zone}"]`);
    await page.waitForSelector(`[data-zone="${zone}"][data-collapsed="${want[zone] ? 'false' : 'true'}"]`);
  }
}

async function measure(page) {
  return page.evaluate(() => {
    const r = n => Math.round(n * 10) / 10;
    const stage = document.querySelector('[data-stage]');
    const box = document.querySelector('[data-stage-box]');
    const rows = document.querySelector('[data-stage-rows]');
    const rest = document.querySelector('[data-stage-rest]');
    if (!stage || !box || !rows) return null;
    const b = box.getBoundingClientRect();

    return {
      box: {
        w: r(b.width),
        h: r(b.height),
        bottom: r(b.bottom),
        right: r(b.right),
        // Two places: the threshold is 1.78, and one place cannot tell 1.77
        // from 1.79.
        ratio: Math.round((b.width / b.height) * 100) / 100,
      },
      rowsClass: rows.className.split(' ').find(c => c.startsWith('stage-')) ?? null,
      // Which rule set won. The two read the threshold in opposite directions:
      // the small tiles divide the complement of the featured region, equal
      // tiles divide the whole box. See lib/debate/stage-axis.ts.
      restFlow: rest ? getComputedStyle(rest).gridAutoFlow : null,
      restClass: rest ? (rest.className.split(' ').find(c => c.startsWith('stage-')) ?? null) : null,
      rowsFlow: getComputedStyle(rows).gridAutoFlow,
      featuredSeat: stage.getAttribute('data-featured-seat'),
      visibleCount: stage.getAttribute('data-visible-count'),
      mySeat: document.querySelector('[data-preview-my-seat]')?.getAttribute('data-preview-my-seat') ?? null,
      tiles: [...document.querySelectorAll('[data-seat-id]')].map(cell => {
        // The cell is the grid track; the 16:9 box inside it is the tile.
        const pic = cell.firstElementChild.getBoundingClientRect();
        return {
          id: cell.getAttribute('data-seat-id'),
          featured: cell.getAttribute('data-featured') === 'true',
          x: r(pic.left),
          y: r(pic.top),
          w: r(pic.width),
          h: r(pic.height),
          bottom: r(pic.bottom),
          right: r(pic.right),
        };
      }),
    };
  });
}

/**
 * `wide` means the small tiles went into a column, or equal tiles side by side.
 *
 * 🔴 Read off the one container that divides tiles, and in opposite
 * directions for the two rule sets: a featured arrangement's small tiles divide
 * the complement of the featured region, so their axis is the inverse of the
 * box’s, while equal tiles divide the whole box and follow it directly. An
 * early draft of the design had exactly this pairing inverted.
 */
function queryWide(m) {
  if (m.restClass === 'stage-equal') return m.restFlow === 'column';
  if (m.restClass === 'stage-featured-rest') return m.restFlow === 'row';
  return m.rowsFlow === 'column';
}

function sameRects(a, b) {
  if (a.tiles.length !== b.tiles.length) return false;
  return a.tiles.every((t, i) => {
    const u = b.tiles[i];
    return t.id === u.id && t.featured === u.featured && t.x === u.x && t.y === u.y && t.w === u.w && t.h === u.h;
  });
}

const { chromium } = await playwright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: VIEWPORT });
page.on('pageerror', e => fail('page', `uncaught error: ${e.message}`));
await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForSelector('[data-stage-box]');

// The harness's own bar is not part of the product, so give the cockpit the
// full 812px a real browser window would: grow the window by the bar's height.
const barHeight = await page.evaluate(() => {
  const bar = document.querySelector('[data-preview-seats] > div');
  return bar ? Math.round(bar.getBoundingClientRect().height) : 0;
});
await page.setViewportSize({ width: VIEWPORT.width, height: VIEWPORT.height + barHeight });
console.log(`${URL}\nviewport ${VIEWPORT.width}x${VIEWPORT.height} for the cockpit (+${barHeight}px of harness bar)\n`);

for (const panels of PANELS) {
  for (const seats of SEATS) {
    for (const segment of SEGMENTS) {
      const where = `${panels.key.trim()} / ${seats} seats / ${segment.key}`;
      await setToggle(page, 'status', 'live');
      await setToggle(page, 'seats', seats);
      await setToggle(page, 'segment', segment.key);
      await setToggle(page, 'clock', 'running');
      await setPanels(page, panels);

      const m = await measure(page);
      if (!m) {
        fail(where, 'no stage rendered');
        continue;
      }

      const wide = queryWide(m);
      const tiles = m.tiles.map(t => `${t.id.replace('preview-speaker-', '')}${t.featured ? '*' : ''} ${t.w}x${t.h}`).join('   ');
      console.log(
        `${panels.key}  ${seats} seats  ${segment.key.padEnd(6)}  ` +
          `box ${m.box.w}x${m.box.h} (${m.box.ratio}, ${wide ? 'wide  ' : 'narrow'})  ` +
          `${(m.rowsClass ?? m.restClass ?? '-').padEnd(22)} ${tiles}`,
      );

      // The query must agree with the box it measured. Skipped within 0.5% of
      // the threshold, where the 8px gap the rule ignores is the whole margin.
      const ratio = m.box.w / m.box.h;
      if (Math.abs(ratio - WIDE) / WIDE > 0.005 && wide !== ratio > WIDE) {
        fail(where, `the container query fired ${wide ? 'wide' : 'narrow'} on a ${r1(ratio)} box`);
      }

      for (const t of m.tiles) {
        // 🔴 Both edges. In the wide rule set the box is divided along its
        // columns, so an arrangement that overflowed would overflow to the
        // RIGHT, which a bottom-only check structurally cannot see — and that
        // is half the combinations measured here.
        if (t.bottom > m.box.bottom + FOLD_TOLERANCE) {
          fail(where, `tile ${t.id} ends ${r1(t.bottom - m.box.bottom)}px below the box`);
        }
        if (t.right > m.box.right + FOLD_TOLERANCE) {
          fail(where, `tile ${t.id} ends ${r1(t.right - m.box.right)}px past the right edge`);
        }
        if (t.w < MIN_TILE_WIDTH) {
          fail(where, `tile ${t.id} is ${t.w}px wide, under the ${MIN_TILE_WIDTH}px floor`);
        }
      }

      if (m.featuredSeat && m.featuredSeat === m.mySeat) {
        fail(where, `the viewer's own seat (${m.mySeat}) is featured`);
      }

      if (!segment.pausable) continue;

      // Check 7, and the one check about something *not* happening. The panels
      // are set again on the far side because a pause reopens a folded one by
      // design (#221) — see this file's header.
      await setToggle(page, 'clock', 'paused');
      await setPanels(page, panels);
      const paused = await measure(page);
      if (!paused || !sameRects(m, paused)) {
        fail(where, 'the stage moved when the clock was paused');
        console.log(`      running: ${JSON.stringify(m.tiles)}`);
        console.log(`      paused:  ${JSON.stringify(paused?.tiles)}`);
      }
      if (paused && paused.featuredSeat !== m.featuredSeat) {
        fail(where, `the featured seat changed on pause: ${m.featuredSeat} -> ${paused.featuredSeat}`);
      }
    }
  }
}

// --- contrast -------------------------------------------------------------

console.log('\nContrast, composited through canvas (text 4.5:1, icons and rings 3:1)\n');

await setToggle(page, 'status', 'live');
await setToggle(page, 'seats', '3');
await setToggle(page, 'segment', 'speech');
await setToggle(page, 'clock', 'running');
await setPanels(page, { transcript: true, notes: true });
await page.click('[data-stage-picker]');
await page.waitForSelector('[data-stage-menu]');

const contrast = await page.evaluate(() => {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // A second canvas, used only to turn a computed colour into sRGB bytes.
  const scratch = document.createElement('canvas');
  scratch.width = 1;
  scratch.height = 1;
  const sctx = scratch.getContext('2d', { willReadFrequently: true });

  /**
   * 🔴 The browser does the conversion, never a regular expression over the
   * string. Tailwind v4 computes colours as `oklch(...)`, so reading three
   * numbers out of the text gives `rgb(0.96, 0.003, 264)` — confident
   * garbage that reports every control at about 1.2:1.
   */
  function parse(value) {
    sctx.clearRect(0, 0, 1, 1);
    sctx.globalAlpha = 1;
    // An invalid value leaves fillStyle untouched, so start from transparent:
    // `transparent`, `none` and anything unparseable then read as no paint.
    sctx.fillStyle = 'rgba(0,0,0,0)';
    sctx.fillStyle = String(value);
    sctx.fillRect(0, 0, 1, 1);
    const d = sctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  }

  /**
   * Paint the element's backdrop and its own colour onto the canvas, then read
   * the two pixels back. Opacity is multiplied in as it accumulates down the
   * ancestor chain: an opacity on a group applies to that group's background
   * and to everything inside it.
   */
  function pixels(el, prop) {
    const chain = [];
    for (let n = el; n; n = n.parentElement) chain.push(n);
    chain.reverse();

    // The page's canvas beneath everything. White is the browser's default and
    // the worst case for light text.
    ctx.clearRect(0, 0, 2, 1);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgb(255,255,255)';
    ctx.fillRect(0, 0, 2, 1);

    let groupAlpha = 1;
    for (const n of chain) {
      const cs = getComputedStyle(n);
      groupAlpha *= Number.isNaN(parseFloat(cs.opacity)) ? 1 : parseFloat(cs.opacity);
      const bg = parse(cs.backgroundColor);
      if (bg[3] * groupAlpha > 0) {
        ctx.globalAlpha = bg[3] * groupAlpha;
        ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
        ctx.fillRect(0, 0, 2, 1);
      }
    }

    // The foreground goes on the right-hand pixel only, so the left keeps the
    // backdrop it was painted on.
    const fg = parse(getComputedStyle(el)[prop]);
    ctx.globalAlpha = fg[3] * groupAlpha;
    ctx.fillStyle = `rgb(${fg[0]},${fg[1]},${fg[2]})`;
    ctx.fillRect(1, 0, 1, 1);
    ctx.globalAlpha = 1;

    const data = ctx.getImageData(0, 0, 2, 1).data;
    return { bg: [data[0], data[1], data[2]], fg: [data[4], data[5], data[6]] };
  }

  function luminance([r, g, b]) {
    const f = c => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }

  function ratio(el, prop) {
    const { bg, fg } = pixels(el, prop);
    const a = luminance(fg);
    const b = luminance(bg);
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    return {
      ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
      fg: `rgb(${fg.join(',')})`,
      bg: `rgb(${bg.join(',')})`,
    };
  }

  const out = [];
  const add = (label, el, prop, bar) => {
    if (!el) {
      out.push({ label, missing: true });
      return;
    }
    out.push({ label, bar, ...ratio(el, prop) });
  };

  const picker = document.querySelector('[data-stage-picker]');
  add('Layout button, text and icon', picker, 'color', 4.5);

  const menu = document.querySelector('[data-stage-menu]');
  menu?.querySelectorAll('p').forEach((p, i) => add(`popover paragraph ${i + 1}`, p, 'color', 4.5));

  const arrangements = [...(menu?.querySelectorAll('[role="group"] button') ?? [])];
  arrangements.forEach((b, i) => {
    const on = b.getAttribute('aria-pressed') === 'true';
    add(`arrangement ${i + 1} icon${on ? ' (selected)' : ''}`, b, 'color', 3);
    if (on) add(`arrangement ${i + 1} selected ring`, b, 'borderTopColor', 3);
  });

  const feeds = [...(menu?.querySelectorAll('li button') ?? [])];
  feeds.forEach(b => {
    const name = b.querySelector('span')?.textContent?.trim() ?? '?';
    const disabled = b.disabled ? ' (your own, disabled)' : '';
    add(`feed "${name}"${disabled}`, b, 'color', 4.5);
    add(`feed "${name}" state word`, b.querySelector('span + span'), 'color', 4.5);
  });

  return out;
});

for (const c of contrast) {
  if (c.missing) {
    fail('contrast', `${c.label}: not found`);
    continue;
  }
  const ok = c.ratio >= c.bar;
  console.log(`   ${ok ? ' ' : '✗'} ${String(c.ratio).padStart(6)}:1  (needs ${c.bar})  ${c.label}   ${c.fg} on ${c.bg}`);
  if (!ok) failures.push(`contrast: ${c.label} is ${c.ratio}:1, under ${c.bar}`);
}

// ⚠ The Layout button overlays a video tile, so its true backdrop in a sitting
// can be a moving picture. The chain above ends at the stage's own `bg-black`,
// which is the worst case this harness can paint; a camera behind it is not
// measurable here and is not a judgement this script can make.

await browser.close();

console.log('');
if (failures.length) {
  console.log(`FAILED — ${failures.length} problem${failures.length === 1 ? '' : 's'}:`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log('All combinations measured, no failure raised.');
}
