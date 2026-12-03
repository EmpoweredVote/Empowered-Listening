#!/usr/bin/env node
/**
 * Measure the speaker cockpit's layout in a real browser.
 *
 * 🔴 No test in this repo can see a layout defect — jsdom has no layout
 * engine. The header is gaining content in a page that is exactly one viewport
 * tall, so this script is the only check that the page still fits on one
 * screen. It renders `fixture.html` in headless Edge at a fixed viewport and
 * reads the geometry back out of the DOM.
 *
 * 🔴 It stages BOTH compiled stylesheets, in the order Next serves them on
 * `/join/speaker/[debateId]`: Tailwind first, `@livekit/components-styles`
 * second. That ordering is the whole of PR #155 —
 * `.lk-room-container { height: 100% }` is defined in the LiveKit sheet and
 * beats `h-screen`. A fixture carrying only Tailwind reproduces nothing and
 * would have cleared a page 13812px tall.
 *
 * The sheets come out of `.next/static/chunks`, so run `npm run build` first;
 * there is no checked-in copy to drift from the code it is supposed to be
 * measuring.
 *
 * Usage:
 *   node scripts/measure-cockpit/run.mjs --size 1512x900
 *   node scripts/measure-cockpit/run.mjs --size 1024x768 --state errors
 *   node scripts/measure-cockpit/run.mjs --all            # every state, both sizes
 *   node scripts/measure-cockpit/run.mjs --self-test      # prove the rig sees PR #155
 *   node scripts/measure-cockpit/run.mjs --keep           # leave the staged dir, print its path
 */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  copyFileSync,
  readFileSync,
  statSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

/** Where Edge lives on the machine this was written for. Override with EDGE_PATH. */
const EDGE =
  process.env.EDGE_PATH ||
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

/** The states the fixture can render. See `fixture.html`. */
const STATES = ['moderator', 'prep', 'errors', 'ended', 'debater'];
const SIZES = ['1512x900', '1024x768'];

// --- arguments -------------------------------------------------------------

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : fallback;
}
const flag = name => process.argv.includes(`--${name}`);

const all = flag('all');
const selfTest = flag('self-test');
const keep = flag('keep');
const sizes = all ? SIZES : [arg('size', '1512x900')];
const states = all ? STATES : [arg('state', 'moderator')];
const lines = arg('lines', '200');
/** `--screenshot <dir>` writes one PNG per state per size. */
const shotDir = arg('screenshot') ? resolve(arg('screenshot')) : null;
if (shotDir) mkdirSync(shotDir, { recursive: true });

// --- the sources the fixture stands for ------------------------------------

/**
 * 🔴 **The fixture is a hand-copy, so the rig can measure a page that no longer
 * exists.** Delete `style={{ height: '100dvh' }}` from `DebateRoom.tsx` and
 * every run here stays green, self-test included — the fixture carries its own
 * copy of the fix. That is the same shape as the defect this rig exists to
 * catch: a green result about a page nobody ships.
 *
 * So before measuring anything, read the real sources and check that the
 * load-bearing declarations the fixture assumes are still there. Each of these
 * is a *token*, not a line: a guard that breaks when someone reformats a
 * className is worse than no guard, because the next person deletes it.
 *
 * This is not a substitute for re-copying the fixture when a layout class
 * changes — it catches the removals that would make the fixture a lie about
 * page height, not every cosmetic drift.
 */
const SOURCE_INVARIANTS = [
  {
    file: 'components/debate/DebateRoom.tsx',
    tokens: [/height:\s*['"]100dvh['"]/, /@livekit\/components-styles/],
    why:
      'The room element\'s inline height is the PR #155 fix — the one declaration no stylesheet can reach. ' +
      'The fixture hard-codes it, so without it here the rig would clear a page that grows with the transcript.',
  },
  {
    file: 'components/debate/cockpit/CockpitShell.tsx',
    tokens: [/\bh-full\b/, /\bmin-h-0\b/, /\bflex-col\b/, /\bflex-1\b/, /\bshrink-0\b/],
    why:
      'The shell is a full-height column: `h-full min-h-0 flex-col`, a `flex-1` middle that may shrink, ' +
      'and `shrink-0` chrome above and below it. Lose any of them and the page stops being exactly one viewport tall.',
  },
  {
    file: 'components/debate/cockpit/SegmentRail.tsx',
    tokens: [/\bh-4\b/],
    why: 'Every rail box reserves the height of its elapsed line, filled or not, so a completing segment does not grow the header.',
  },
  {
    file: 'components/debate/cockpit/AdvanceSlot.tsx',
    tokens: [/min-w-\[9rem\]/, /\bshrink-0\b/],
    why: 'The slot reserves its own width beside the rail. The measured rail-box widths assume it.',
  },
  {
    file: 'components/debate/cockpit/PrepControls.tsx',
    tokens: [/\bh-7\b/],
    why: 'The prep row is a fixed height, so its buttons and its failure line cost the header nothing.',
  },
  {
    file: 'components/debate/cockpit/EndDebateControl.tsx',
    tokens: [/\btruncate\b/],
    why: 'The status line is truncated, not wrapped, so a long server reason cannot grow the footer.',
  },
  {
    file: 'components/debate/cockpit/CockpitStage.tsx',
    tokens: [/minmax\(0,/, /aspect-video/, /max-h-full/],
    why: 'Every stage row is a fraction of the zone and every tile is capped against it, which is why the stage never overflows.',
  },
];

/** Every file the fixture is a copy of — also the staleness check's input. */
const FIXTURE_SOURCES = SOURCE_INVARIANTS.map(i => i.file);

function checkSourceInvariants() {
  const broken = [];
  for (const { file, tokens, why } of SOURCE_INVARIANTS) {
    const path = join(REPO, file);
    if (!existsSync(path)) {
      broken.push(`${file} — gone. The fixture is a copy of it.`);
      continue;
    }
    const text = readFileSync(path, 'utf8');
    const missing = tokens.filter(t => !t.test(text)).map(t => String(t));
    if (missing.length) broken.push(`${file} — no longer contains ${missing.join(', ')}\n    ${why}`);
  }
  if (broken.length) {
    throw new Error(
      'The fixture no longer matches the app:\n\n  ' +
        broken.join('\n\n  ') +
        '\n\nEvery number this rig prints is about `fixture.html`, not about the page. ' +
        'Either the change is wrong, or the fixture and this list have to follow it — in the same commit.',
    );
  }
}

/**
 * 🔴 **Tailwind compiles only the classes it saw at build time.** A component
 * that gains a class after the last build renders unstyled in the fixture
 * against the old sheet, and the measurement is silently wrong in whichever
 * direction the missing rule happened to point. So the build has to be newer
 * than every source the fixture stands for.
 */
function checkBuildIsFresh(tailwindSheet) {
  const built = statSync(tailwindSheet).mtimeMs;
  const stale = FIXTURE_SOURCES.map(f => ({ f, m: statSync(join(REPO, f)).mtimeMs }))
    .filter(x => x.m > built)
    .sort((a, b) => b.m - a.m);
  if (stale.length) {
    throw new Error(
      `The compiled Tailwind sheet is older than ${stale.length} of the files the fixture copies:\n\n  ` +
        stale.map(x => `${x.f}  (${new Date(x.m).toISOString()})`).join('\n  ') +
        `\n\n  built: ${new Date(built).toISOString()}\n\n` +
        'Tailwind compiles only the classes it saw, so a class added since that build has no rule in the sheet ' +
        'and the fixture would be measured unstyled in that one respect.\nRun `npm run build` and try again.',
    );
  }
}

// --- the two stylesheets, in serving order ---------------------------------

/**
 * Next lists a route's CSS chunks in the order it injects them, in the route's
 * `page_client-reference-manifest.js`. Reading that rather than guessing from
 * filenames is what keeps the fixture honest about source order — which is the
 * only thing that decides whether `h-screen` or `.lk-room-container` wins.
 */
function compiledStylesheets() {
  const manifest = join(
    REPO,
    '.next/server/app/join/speaker/[debateId]/page_client-reference-manifest.js',
  );
  if (!existsSync(manifest)) {
    throw new Error(
      `No build found at ${manifest}.\nRun \`npm run build\` first — the fixture measures the stylesheets the app actually serves.`,
    );
  }
  const text = readFileSync(manifest, 'utf8');
  const ordered = [];
  for (const m of text.matchAll(/static\/chunks\/[a-z0-9]+\.css/g)) {
    if (!ordered.includes(m[0])) ordered.push(m[0]);
  }
  if (ordered.length !== 2) {
    throw new Error(
      `Expected exactly two CSS chunks on /join/speaker/[debateId], found ${ordered.length}: ${ordered.join(', ')}.\n` +
        'If a third sheet is now served, the fixture has to link it too, in the same order.',
    );
  }
  const paths = ordered.map(p => join(REPO, '.next', p));
  // Sanity: the LiveKit sheet is the one that defines the rule at the heart of
  // PR #155. If it is not second, the fixture would prove nothing.
  const second = readFileSync(paths[1], 'utf8');
  if (!second.includes('.lk-room-container')) {
    throw new Error(
      'The second stylesheet does not define `.lk-room-container`. ' +
        'Serving order has changed; re-read `components/debate/DebateRoom.tsx` before trusting any number from this rig.',
    );
  }
  return { tailwind: paths[0], livekit: paths[1], names: ordered };
}

// --- staging ---------------------------------------------------------------

// 🔴 Both guards run before anything is staged or launched: a number printed
// against a fixture that has drifted from the app is worse than no number.
checkSourceInvariants();

const sheets = compiledStylesheets();
checkBuildIsFresh(sheets.tailwind);

const stage = mkdtempSync(join(tmpdir(), 'measure-cockpit-'));
copyFileSync(sheets.tailwind, join(stage, 'tailwind.css'));
copyFileSync(sheets.livekit, join(stage, 'livekit.css'));
copyFileSync(join(HERE, 'fixture.html'), join(stage, 'fixture.html'));

const profile = join(stage, 'profile');
mkdirSync(profile, { recursive: true });

// --- one run ---------------------------------------------------------------

/**
 * 🔴 `--window-size` is the *window*, not the viewport. Headless Edge still
 * subtracts its own chrome (here 24px of width and 92px of height), so asking
 * for 1512x900 and believing it gets you a page measured at 1488x808 — and
 * 1024x768 is exactly the size the design doc names, so being 92px out is the
 * difference between a page that fits and one that does not. The delta is
 * measured once from the first launch and added to every window size after it.
 */
let chromeDelta = { w: 0, h: 0 };

function launch({ size, state, broken = false }) {
  const [w, h] = size.split('x').map(Number);
  const query = new URLSearchParams({ state, lines });
  if (broken) query.set('broken', '1');
  const url = `${pathToFileURL(join(stage, 'fixture.html')).href}?${query}`;

  const dom = execFileSync(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars=false',
      `--user-data-dir=${profile}`,
      `--window-size=${w + chromeDelta.w},${h + chromeDelta.h}`,
      '--virtual-time-budget=2000',
      // A number says the page fits; a picture says whether it reads. For the
      // judgements geometry cannot make — is the abbreviation legible in a
      // 105px box, do "End prep" and "End segment" read as two things.
      ...(shotDir ? [`--screenshot=${join(shotDir, `${state}-${size}${broken ? '-broken' : ''}.png`)}`] : []),
      '--dump-dom',
      url,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
  );

  const m = dom.match(/<pre id="RESULT"[^>]*>([\s\S]*?)<\/pre>/);
  if (!m) throw new Error(`No measurement written for ${state} @ ${size}. Did the page error?`);
  const json = m[1]
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  return JSON.parse(json);
}

/** One launch, then a second if the viewport came back the wrong size. */
function run(opts) {
  const [want, wantH] = opts.size.split('x').map(Number);
  let r = launch(opts);
  if (r.viewport.width !== want || r.viewport.height !== wantH) {
    chromeDelta = {
      w: chromeDelta.w + (want - r.viewport.width),
      h: chromeDelta.h + (wantH - r.viewport.height),
    };
    r = launch(opts);
  }
  if (r.viewport.width !== want || r.viewport.height !== wantH) {
    throw new Error(
      `Asked for a ${opts.size} viewport and got ${r.viewport.width}x${r.viewport.height}. ` +
        'Every number below would be measured against the wrong screen.',
    );
  }
  return r;
}

// --- report ----------------------------------------------------------------

function headline(r) {
  const railWidths = r.rail.boxWidths;
  return [
    `${r.state} @ ${r.viewport.width}x${r.viewport.height}${r.broken ? '  [SELF-TEST: PR #155 defect reinstated]' : ''}`,
    `  PAGE_SCROLLS: ${r.PAGE_SCROLLS}   doc ${r.docScrollHeight}px vs viewport ${r.viewport.height}px`,
    `  footer bottom ${r.footerBottom}px   offscreen: ${r.FOOTER_OFFSCREEN}   footer height ${r.footerHeight}px`,
    `  header ${r.headerHeight}px   stage ${r.stage.height}px (scroll ${r.stage.scrollHeight}) overflows: ${r.stage.OVERFLOWS}`,
    `  rail boxes ${Math.min(...railWidths)}–${Math.max(...railWidths)}px   slot ${r.advanceSlotWidth}px   abbreviation clipped: ${r.rail.abbreviationClipped.some(Boolean)}`,
    r.endStatus ? `  end status ${r.endStatus.clientWidth}/${r.endStatus.scrollWidth}px truncated: ${r.endStatus.TRUNCATED}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

let failures = 0;
const results = [];

try {
  if (selfTest) {
    const r = run({ size: sizes[0], state: 'moderator', broken: true });
    results.push(r);
    console.log(headline(r));
    if (!r.PAGE_SCROLLS) {
      console.error(
        '\nSELF-TEST FAILED: with `h-screen` instead of the inline height the page did NOT scroll.\n' +
          'The rig is blind — most likely the LiveKit stylesheet is no longer being linked, or no longer second.',
      );
      failures++;
    } else {
      console.log('\nSELF-TEST PASSED: the rig still sees the PR #155 defect.');
    }
  } else {
    for (const size of sizes) {
      for (const state of states) {
        const r = run({ size, state });
        results.push(r);
        console.log(headline(r));
        console.log('');
        if (r.PAGE_SCROLLS || r.FOOTER_OFFSCREEN || r.stage.OVERFLOWS) failures++;
      }
    }
    console.log(
      failures === 0
        ? 'OK — no page scroll, no stage overflow, footer on screen, in every state measured.'
        : `${failures} state(s) scrolled, overflowed or pushed the footer off screen. Report it; do not patch it from here.`,
    );
    // Last, so `… | sed -n '/^\[/,$p'` gets the whole array and nothing else.
    if (flag('json')) console.log(JSON.stringify(results, null, 2));
  }
} finally {
  if (keep) {
    console.log(`\nStaged fixture kept at: ${stage}`);
    writeFileSync(join(stage, 'README.txt'), `Stylesheets: ${sheets.names.join(' then ')}\n`);
  } else {
    rmSync(stage, { recursive: true, force: true });
  }
}

process.exit(failures === 0 ? 0 : 1);
